import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { openDatabase } from '../src/db.mjs';
import { createUser } from '../src/domain.mjs';

const MASTER_KEY = 'aa'.repeat(32);
const KEY_VALUE = 'sk-http-model-secret';
const PASSWORD = 'model-admin-password';

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'model-config-http-'));
  const file = join(root, 'test.sqlite');
  const db = openDatabase(file);
  t.after(() => db.close());
  createUser(db, { name: 'admin', password: PASSWORD });
  const child = spawn(process.execPath, ['src/server.mjs', '--admin'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: root, DB_PATH: file,
      ITEM_ROOT: join(root, 'items'), PORT: '0', REACH_CREDENTIAL_KEY: MASTER_KEY,
      LLM_BASE_URL: '', LLM_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill(); await exited; });
  const lines = createInterface({ input: child.stdout });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${stderr}`)), 10000);
    lines.on('line', line => {
      try {
        const message = JSON.parse(line);
        if (message.listeningPort) { clearTimeout(timer); lines.close(); resolve(message.listeningPort); }
      } catch {}
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/admin/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'admin', password: PASSWORD }),
  });
  assert.equal(login.status, 303);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /reach_admin_session=/);
  const post = (path, fields) => fetch(base + path, {
    method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  return { db, root, base, cookie, post };
}

test('admin can save an encrypted model key and it never appears in the page', async t => {
  const f = await fixture(t);
  const saved = await f.post('/admin/model', {
    baseUrl: 'https://gateway.example/v1', model: 'deepseek/deepseek-v4.1-flash',
    protocol: 'openai-compatible', apiKey: KEY_VALUE,
  });
  assert.equal(saved.status, 303);
  assert.match(saved.headers.get('location') || '', /ok=/);
  const stored = f.db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key='modelApiKey'").get();
  assert.ok(stored?.value_encrypted);
  assert.equal(stored.value_encrypted.includes(KEY_VALUE), false);
  const page = await (await fetch(`${f.base}/admin/providers`, { headers: { cookie: f.cookie } })).text();
  assert.equal(page.includes(KEY_VALUE), false, 'page never echoes the key');
  assert.ok(page.includes('后台配置（优先使用）'));
  assert.ok(page.includes('已配置，留空表示不修改'));
  const auditRow = f.db.prepare("SELECT * FROM audit_log WHERE action='model.config.save' ORDER BY id DESC").get();
  assert.ok(auditRow);
  assert.equal(auditRow.payload_json.includes(KEY_VALUE), false, 'audit never stores the key');
});

test('clear falls back to environment and is protected by admin session', async t => {
  const f = await fixture(t);
  await f.post('/admin/model', {
    baseUrl: 'https://gateway.example/v1', model: 'm1', protocol: 'openai-compatible', apiKey: KEY_VALUE,
  });
  const cleared = await f.post('/admin/model/clear', {});
  assert.equal(cleared.status, 303);
  assert.equal(f.db.prepare("SELECT count(*) n FROM app_settings_secret WHERE key='modelApiKey'").get().n, 0);
  const unauth = await fetch(`${f.base}/admin/model`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ baseUrl: 'https://evil.example/v1', model: 'x', protocol: 'openai-compatible' }),
  });
  assert.equal(unauth.status, 302);
  assert.equal(f.db.prepare("SELECT count(*) n FROM admin_settings WHERE key='modelBaseUrl'").get().n, 0);
});
