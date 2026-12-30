import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { saveModelConfig, clearModelConfig, clearModelHeaders, modelConfigForDisplay, resolveModelConfig, MODEL_SECRET_KEY } from '../src/model-config.mjs';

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

test('custom model request headers are parsed, encrypted, displayed by name and resolved', () => {
  const f = fixture();
  const saved = saveModelConfig(f.db, {
    baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'openai-compatible', apiKey: 'k-1',
    headers: 'X-Tenant: acme\nX-Trace: trace:with:colons\n\nX-Empty-Line-After: ok',
  }, { userId: 'usr_test', secret: SECRET });
  assert.equal(saved.changed, true);
  assert.equal(saved.hasHeaders, true);
  assert.deepEqual(saved.headerNames, ['X-Tenant', 'X-Trace', 'X-Empty-Line-After']);
  const rows = f.db.prepare("SELECT key, value_encrypted FROM app_settings_secret WHERE key LIKE 'modelHeader:%' ORDER BY rowid").all();
  assert.deepEqual(rows.map(row => row.key), ['modelHeader:X-Tenant', 'modelHeader:X-Trace', 'modelHeader:X-Empty-Line-After']);
  assert.ok(rows.every(row => row.value_encrypted.startsWith('v1:')));
  assert.equal(JSON.stringify(rows).includes('acme'), false, 'header values are never stored in plaintext');
  assert.equal(JSON.stringify(rows).includes('trace:with:colons'), false);

  const display = modelConfigForDisplay(f.db);
  assert.equal(display.source, 'admin');
  assert.equal(display.hasHeaders, true);
  assert.deepEqual(display.headerNames, ['X-Tenant', 'X-Trace', 'X-Empty-Line-After']);
  assert.equal(JSON.stringify(display).includes('acme'), false, 'page DTO only exposes header names');
  assert.equal(JSON.stringify(display).includes('trace:with:colons'), false);

  const runtime = resolveModelConfig(f.db, { secret: SECRET });
  assert.deepEqual(runtime.headers, { 'X-Tenant': 'acme', 'X-Trace': 'trace:with:colons', 'X-Empty-Line-After': 'ok' });
  f.done();
});

test('blank headers leave existing headers untouched; new headers replace them; clear removes only headers', () => {
  const f = fixture();
  const base = { baseUrl: 'https://gw.example/v1', model: 'm1', protocol: 'openai-compatible' };
  saveModelConfig(f.db, { ...base, apiKey: 'k-1', headers: 'X-One: 1\nX-Two: 2' }, { secret: SECRET });
  const before = f.db.prepare("SELECT key, value_encrypted, updated_at FROM app_settings_secret WHERE key LIKE 'modelHeader:%' ORDER BY rowid").all();
  const unchanged = saveModelConfig(f.db, { ...base, apiKey: '', headers: '   \n  ' }, { secret: SECRET });
  assert.equal(unchanged.changed, false);
  assert.deepEqual(f.db.prepare("SELECT key, value_encrypted, updated_at FROM app_settings_secret WHERE key LIKE 'modelHeader:%' ORDER BY rowid").all(), before);
  assert.deepEqual(resolveModelConfig(f.db, { secret: SECRET }).headers, { 'X-One': '1', 'X-Two': '2' });

  const replaced = saveModelConfig(f.db, { ...base, apiKey: '', headers: [{ name: 'X-New', value: 'value-new' }] }, { secret: SECRET });
  assert.equal(replaced.changed, true);
  assert.deepEqual(replaced.headerNames, ['X-New']);
  assert.deepEqual(resolveModelConfig(f.db, { secret: SECRET }).headers, { 'X-New': 'value-new' });

  const clearedHeaders = clearModelHeaders(f.db);
  assert.equal(clearedHeaders.changed, true);
  assert.equal(clearModelHeaders(f.db).changed, false);
  assert.equal(resolveModelConfig(f.db, { secret: SECRET }).key, 'k-1', 'clearing headers keeps the model API key');
  assert.deepEqual(resolveModelConfig(f.db, { secret: SECRET }).headers, {});
  assert.equal(modelConfigForDisplay(f.db).hasHeaders, false);

  saveModelConfig(f.db, { ...base, apiKey: '', headers: { 'X-Keep-For-Clear': 'v' } }, { secret: SECRET });
  const clearedAll = clearModelConfig(f.db);
  assert.equal(clearedAll.changed, true);
  assert.equal(f.db.prepare("SELECT count(*) n FROM app_settings_secret WHERE key LIKE 'modelHeader:%'").get().n, 0);
  f.done();
});

test('invalid custom headers are rejected without partial writes and corrupted header ciphertext fails closed', () => {
  const f = fixture();
  const base = { baseUrl: 'https://gw.example/v1', model: 'm', protocol: 'openai-compatible', apiKey: 'k' };
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: 'Bad Header: v' }, { secret: SECRET }), /请求头名称不合法/);
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: 'NoColon' }, { secret: SECRET }), /格式不正确/);
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: 'X-Test:' }, { secret: SECRET }), /值不能为空/);
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: 'Host: evil.example' }, { secret: SECRET }), /不允许设置/);
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: [{ name: 'X-Test', value: 'v1' }, { name: 'x-test', value: 'v2' }] }, { secret: SECRET }), /重复/);
  assert.throws(() => saveModelConfig(f.db, { ...base, headers: [{ name: 'X-Test', value: 'v\r\nInjected: 1' }] }, { secret: SECRET }), /非法字符/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM admin_settings').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM app_settings_secret').get().n, 0);

  saveModelConfig(f.db, { ...base, headers: 'X-Test: v' }, { secret: SECRET });
  f.db.prepare("UPDATE app_settings_secret SET value_encrypted='v1:broken' WHERE key='modelHeader:X-Test'").run();
  assert.throws(() => resolveModelConfig(f.db, { secret: SECRET }), /自定义请求头无法解密/);
  f.done();
});
