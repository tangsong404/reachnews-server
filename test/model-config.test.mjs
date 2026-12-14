import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { saveModelConfig, clearModelConfig, modelConfigForDisplay, resolveModelConfig, MODEL_SECRET_KEY } from '../src/model-config.mjs';

const SECRET = 'aa'.repeat(32);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'model-config-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  return { db, done() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('admin model config is encrypted, masked, and resolved ahead of env', () => {
  const f = fixture();
  const saved = saveModelConfig(f.db, {
    baseUrl: 'https://gateway.example/v1', model: 'deepseek/deepseek-v4.1-flash',
    protocol: 'openai-compatible', apiKey: 'sk-live-secret-value',
  }, { userId: 'usr_test', secret: SECRET });
  assert.equal(saved.changed, true);
  assert.equal(saved.hasKey, true);
  const row = f.db.prepare('SELECT value_encrypted FROM app_settings_secret WHERE key=?').get(MODEL_SECRET_KEY);
  assert.ok(row?.value_encrypted.startsWith('v1:'));
  assert.equal(row.value_encrypted.includes('sk-live-secret-value'), false, 'key is never stored in plaintext');

  const display = modelConfigForDisplay(f.db);
  assert.equal(display.source, 'admin');
  assert.equal(display.hasKey, true);
  assert.equal(JSON.stringify(display).includes('sk-live-secret-value'), false, 'page DTO has no key');

  const previous = { base: process.env.LLM_BASE_URL, key: process.env.LLM_API_KEY };
  process.env.LLM_BASE_URL = 'https://env.example/v1';
  process.env.LLM_API_KEY = 'env-key';
  try {
    const runtime = resolveModelConfig(f.db, { secret: SECRET });
    assert.equal(runtime.source, 'admin');
    assert.equal(runtime.baseUrl, 'https://gateway.example/v1');
    assert.equal(runtime.key, 'sk-live-secret-value');
    assert.equal(runtime.model, 'deepseek/deepseek-v4.1-flash');
  } finally {
    if (previous.base === undefined) delete process.env.LLM_BASE_URL; else process.env.LLM_BASE_URL = previous.base;
    if (previous.key === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = previous.key;
  }
  f.done();
});

test('blank key keeps the previous key; identical save is a truthful no-op', () => {
  const f = fixture();
  saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'openai-compatible', apiKey: 'k-1' }, { secret: SECRET });
  const before = f.db.prepare('SELECT value_encrypted, updated_at FROM app_settings_secret WHERE key=?').get(MODEL_SECRET_KEY);
  const same = saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'openai-compatible', apiKey: '' }, { secret: SECRET });
  assert.equal(same.changed, false);
  const after = f.db.prepare('SELECT value_encrypted, updated_at FROM app_settings_secret WHERE key=?').get(MODEL_SECRET_KEY);
  assert.deepEqual(after, before, 'blank key and identical settings do not rewrite ciphertext or timestamps');
  assert.equal(resolveModelConfig(f.db, { secret: SECRET }).key, 'k-1');
  f.done();
});

test('changing only the model keeps the key and marks a real change', () => {
  const f = fixture();
  saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'openai-compatible', apiKey: 'k-1' }, { secret: SECRET });
  const before = f.db.prepare('SELECT value_encrypted FROM app_settings_secret WHERE key=?').get(MODEL_SECRET_KEY).value_encrypted;
  const changed = saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm2', protocol: 'openai-compatible', apiKey: '' }, { secret: SECRET });
  assert.equal(changed.changed, true);
  const after = f.db.prepare('SELECT value_encrypted FROM app_settings_secret WHERE key=?').get(MODEL_SECRET_KEY).value_encrypted;
  assert.equal(after, before, 'unchanged key is not re-encrypted');
  assert.equal(modelConfigForDisplay(f.db).model, 'm2');
  f.done();
});

test('clear removes admin config and falls back to environment; wrong key fails closed', () => {
  const f = fixture();
  saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'anthropic', apiKey: 'k-1' }, { secret: SECRET });
  const previous = { base: process.env.LLM_BASE_URL, key: process.env.LLM_API_KEY, model: process.env.LLM_MODEL, protocol: process.env.LLM_PROTOCOL };
  process.env.LLM_BASE_URL = 'https://env.example/v1';
  process.env.LLM_API_KEY = 'env-key';
  process.env.LLM_MODEL = 'env-model';
  process.env.LLM_PROTOCOL = 'openai-compatible';
  try {
    assert.throws(() => resolveModelConfig(f.db, { secret: 'bb'.repeat(32) }), /无法解密/);
    assert.equal(clearModelConfig(f.db).changed, true);
    const display = modelConfigForDisplay(f.db);
    assert.equal(display.source, 'env');
    const runtime = resolveModelConfig(f.db, { secret: SECRET });
    assert.equal(runtime.source, 'env');
    assert.equal(runtime.key, 'env-key');
    assert.equal(runtime.model, 'env-model');
    assert.equal(clearModelConfig(f.db).changed, false);
  } finally {
    for (const [k, v] of Object.entries({ LLM_BASE_URL: previous.base, LLM_API_KEY: previous.key, LLM_MODEL: previous.model, LLM_PROTOCOL: previous.protocol })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
  f.done();
});

test('invalid URL, empty model and weak protocol are rejected without partial writes', () => {
  const f = fixture();
  assert.throws(() => saveModelConfig(f.db, { baseUrl: 'http://gateway.example/v1', model: 'm', protocol: 'openai-compatible', apiKey: 'k' }, { secret: SECRET }), /HTTPS/);
  assert.throws(() => saveModelConfig(f.db, { baseUrl: 'https://u:p@gw.example/v1', model: 'm', protocol: 'openai-compatible', apiKey: 'k' }, { secret: SECRET }), /账号密码/);
  assert.throws(() => saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: '', protocol: 'openai-compatible', apiKey: 'k' }, { secret: SECRET }), /模型名称/);
  assert.throws(() => saveModelConfig(f.db, { baseUrl: 'https://gw.example/v1', model: 'm', protocol: 'unknown', apiKey: 'k' }, { secret: SECRET }), /协议/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM admin_settings').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM app_settings_secret').get().n, 0);
  f.done();
});
