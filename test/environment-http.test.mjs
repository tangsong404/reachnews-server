import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openDatabase } from '../src/db.mjs';
import { createUser, hashToken } from '../src/domain.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';
import { collectorPackage, approveCollectorSkill, collectorCapability, collectorCredentials } from '../src/collector-skills.mjs';

// All database and materialized files belong to a disposable fixture, never production.
test('environment admin CRUD, explicit grants, authorization and secret-free responses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'environment-http-'));
  const file = join(root, 'db.sqlite');
  const db = openDatabase(file);
  seedCollectorSkills(db);
  createUser(db, { name: 'env-admin', password: 'password-123', tier: 'admin' });
  const free = createUser(db, { name: 'env-free', password: 'password-123', tier: 'free' });
  createUser(db, { name: 'env-pro', password: 'password-123', tier: 'pro' });
  // A pre-existing admin-scope cookie must not bypass a later tier restriction.
  db.prepare('INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)')
    .run('legacy-free-session', free.id, hashToken('legacy-free-cookie'), 'admin', '2099-01-01T00:00:00Z', new Date().toISOString());
  const id = TEST_COLLECTORS[0].id;
  approveCollectorSkill(db, id, { version: collectorPackage(db, id).version, scripts: ['scripts/fetch.sh'], keys: ['NEWS_TOKEN'] });
  db.close();
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, DB_PATH: file, PORT: '0', REACH_CREDENTIAL_KEY: 'fixture-encryption-key', ITEM_ROOT: join(root, 'items'), SKILL_ROOT: join(root, 'skills') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; let diagnostics = ''; let timer;
  child.stderr.on('data', c => { diagnostics += c; });
  const ready = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('fixture server readiness timeout: ' + diagnostics)), 15000);
    child.once('error', reject);
    child.once('exit', () => reject(new Error('fixture exited: ' + diagnostics)));
    child.stdout.on('data', chunk => { output += chunk; const match = /"listeningPort":(\d+)/.exec(output); if (match) resolve(Number(match[1])); });
  });
  try {
    const base = `http://127.0.0.1:${await ready}`; clearTimeout(timer);
    const login = async username => {
      const r = await fetch(base + '/admin/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username, password: 'password-123' }) });
      assert.equal(r.status, 303); return r.headers.get('set-cookie');
    };
    const cookie = await login('env-admin'); const freeCookie = 'reach_admin_session=legacy-free-cookie';
    for (const username of ['env-free', 'env-pro']) {
      const denied = await fetch(base + '/admin/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ username, password: 'password-123' }) });
      assert.equal(denied.status, 401); assert.equal(denied.headers.get('set-cookie'), null);
    }
    const initialHtml = await fetch(base + '/admin/environment', { headers: { cookie } }).then(r => r.text());
    const csrf = /name="csrf" value="([a-f0-9]+)"/.exec(initialHtml)[1];
    const post = (path, values, headers = { cookie }) => fetch(base + path, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams({ csrf, ...values }) });
    const page = headers => fetch(base + '/admin/environment', { redirect: 'manual', headers });
    assert.equal((await page({})).status, 302);
    assert.equal((await page({ cookie: freeCookie })).status, 302);
    assert.equal((await post('/admin/environment', { key: 'NEWS_TOKEN', value: 'denied' }, { cookie: freeCookie })).status, 302);
    assert.equal((await post(`/admin/users/${free.id}/tier`, { tier: 'admin' }, { cookie: freeCookie })).status, 302);
    assert.equal((await post(`/admin/skills/${id}/approve`, {}, { cookie: freeCookie })).status, 302);
    assert.equal((await fetch(base + '/admin/api/users', { headers: { cookie: freeCookie } })).status, 401);
    assert.equal((await post('/admin/environment', { key: 'NEWS_TOKEN', value: 'denied' }, { cookie, origin: 'https://evil.test' })).status, 403);
    const mobile = await fetch(base + '/api/v1/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'env-admin', password: 'password-123' }) }).then(r => r.json());
    assert.equal((await page({ authorization: `Bearer ${mobile.token}` })).status, 302);
    assert.equal((await post('/admin/environment', { key: 'NEWS_TOKEN', value: 'denied' }, { authorization: `Bearer ${mobile.token}` })).status, 302);
    const secret = 'fixture-private-credential-unique';
    const saved = await post('/admin/environment', { key: 'NEWS_TOKEN', value: secret });
    assert.match(saved.headers.get('location'), /ok=/);
    const r = await page({ cookie }); const html = await r.text();
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(html, /添加环境变量/); assert.match(html, /管理连接器授权/);
    assert.match(html, /NEWS_TOKEN/); assert.doesNotMatch(html, /fixture-private|unique|value="fixture/);
    const probe = openDatabase(file);
    assert.doesNotMatch(probe.prepare('SELECT encrypted_value FROM collector_environment_variables').get().encrypted_value, /fixture-private/);
    assert.throws(() => collectorCredentials(probe, collectorCapability(probe, id), { secret: 'fixture-encryption-key' }), { code: 'credential_required' });
    assert.equal((await post('/admin/environment', { key: 'NEWS_TOKEN', value: secret, csrf: '' })).status, 403);
    assert.equal((await post('/admin/environment', { key: 'NEWS_TOKEN', value: secret, csrf: 'wrong' })).status, 403);
    const version = collectorPackage(probe, id).version;
    const grants = await post('/admin/environment/NEWS_TOKEN/grants', { skillIds: `${id}:${version}` }); assert.match(grants.headers.get('location'), /ok=/);
    const stalePage = await post('/admin/environment/NEWS_TOKEN/grants', { skillIds: `${id}:${'0'.repeat(64)}` });
    assert.match(stalePage.headers.get('location'), /error=/);
    assert.equal(probe.prepare('SELECT package_hash FROM collector_environment_grants WHERE skill_id=?').get(id).package_hash, version);
    assert.deepEqual(collectorCredentials(probe, collectorCapability(probe, id), { secret: 'fixture-encryption-key' }), { NEWS_TOKEN: secret });
    const detail = await fetch(base + `/admin/connectors?view=${id}`, { headers: { cookie } }).then(r => r.text());
    assert.match(detail, /集中环境变量：已授权/); assert.doesNotMatch(detail, /fixture-private/);
    assert.match((await post('/admin/environment/NEWS_TOKEN/save', { value: 'fixture-rotated-secret' })).headers.get('location'), /ok=/);
    assert.equal(collectorCredentials(probe, collectorCapability(probe, id), { secret: 'fixture-encryption-key' }).NEWS_TOKEN, 'fixture-rotated-secret');
    assert.match((await post('/admin/environment', { key: 'NODE_OPTIONS', value: secret })).headers.get('location'), /error=/);
    const invalid = await post('/admin/environment', { key: 'NEWS_TOKEN', value: '' }); assert.match(invalid.headers.get('location'), /error=/);
    assert.doesNotMatch(JSON.stringify(probe.prepare('SELECT * FROM audit_log').all()), /fixture-private|fixture-rotated/);
    assert.equal(probe.prepare('SELECT count(*) c FROM form_drafts').get().c, 0);
    assert.match((await post('/admin/environment/NEWS_TOKEN/delete', {})).headers.get('location'), /ok=/);
    assert.equal(probe.prepare('SELECT count(*) c FROM collector_environment_variables').get().c, 0);
    assert.equal(probe.prepare('SELECT count(*) c FROM collector_environment_grants').get().c, 0);
    assert.equal(probe.prepare('SELECT tier FROM users WHERE id=?').get(free.id).tier, 'free');
    probe.prepare("UPDATE users SET tier='free' WHERE name='env-admin'").run();
    assert.equal((await page({ cookie })).status, 302, 'demotion invalidates an existing administrator cookie immediately');
    assert.equal((await fetch(base + '/admin/api/users', { headers: { cookie } })).status, 401);
    probe.close();
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
  }
});
