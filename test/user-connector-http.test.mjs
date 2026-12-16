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
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';
import { replaceSkillFiles, collectorPackage, approveCollectorSkill } from '../src/collector-skills.mjs';

const MASTER_KEY = 'bb'.repeat(32);
const SECRET = 'http-private-token-314159';
const PASSWORD = 'connector-user-password';

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'user-connector-http-'));
  const file = join(root, 'db.sqlite');
  const db = openDatabase(file);
  db.close();
  const setup = openDatabase(file);
  seedCollectorSkills(setup);
  const id = TEST_COLLECTORS[0].id;
  replaceSkillFiles(setup, id, [{ path: 'scripts/fetch.sh', content: "printf '[]' > result.json\n" }]);
  approveCollectorSkill(setup, id, { version: collectorPackage(setup, id).version, scripts: ['scripts/fetch.sh'], keys: ['API_TOKEN'] });
  createUser(setup, { name: 'alice', password: PASSWORD, tier: 'pro' });
  createUser(setup, { name: 'bob', password: PASSWORD, tier: 'pro' });
  setup.close();
  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: root, DB_PATH: file, ITEM_ROOT: join(root, 'items'),
      PORT: '0', SKILL_ROOT: join(root, 'skills'), REACH_CREDENTIAL_KEY: MASTER_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill(); await exited; });
  const lines = createInterface({ input: child.stdout });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${stderr}`)), 15000);
    lines.on('line', line => {
      try {
        const message = JSON.parse(line);
        if (message.listeningPort) { clearTimeout(timer); lines.close(); resolve(message.listeningPort); }
      } catch {}
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const login = async name => {
    const response = await fetch(`${base}/api/v1/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name, password: PASSWORD }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  const [alice, bob] = [await login('alice'), await login('bob')];
  const call = (token, method, path, input) => fetch(base + path, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: input === undefined ? undefined : JSON.stringify(input),
  }).then(async r => ({ status: r.status, body: await r.json(), text: null }));
  const db2 = openDatabase(file);
  t.after(() => db2.close());
  return { base, id, alice, bob, call, db: db2 };
}

test('each signed-in user connects their own credential; nothing is echoed or shared', async t => {
  const f = await fixture(t);
  assert.equal((await f.call(null, 'GET', `/api/v1/connectors/${f.id}/credentials`)).status, 401);

  const before = await f.call(f.alice, 'GET', `/api/v1/connectors/${f.id}/credentials`);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body.keys, [{ key: 'API_TOKEN', configured: false }]);
  const listed = await f.call(f.alice, 'GET', '/api/v1/connectors');
  assert.equal(listed.status, 200);
  assert.ok(listed.body.items.some(item => item.id === f.id && item.connected === false));

  const saved = await f.call(f.alice, 'POST', `/api/v1/connectors/${f.id}/credentials`, { key: 'API_TOKEN', value: SECRET });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { key: 'API_TOKEN', configured: true });
  const stored = f.db.prepare("SELECT encrypted_value FROM user_connector_credentials WHERE skill_id=? AND key='API_TOKEN'").all(f.id);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].encrypted_value.includes(SECRET), false);

  const aliceStatus = await f.call(f.alice, 'GET', `/api/v1/connectors/${f.id}/credentials`);
  assert.deepEqual(aliceStatus.body.keys, [{ key: 'API_TOKEN', configured: true }]);
  assert.equal(JSON.stringify(aliceStatus.body).includes(SECRET), false);

  // Bob sees his own state, not Alice's, even though the connector package is shared.
  const bobStatus = await f.call(f.bob, 'GET', `/api/v1/connectors/${f.id}/credentials`);
  assert.deepEqual(bobStatus.body.keys, [{ key: 'API_TOKEN', configured: false }]);
  const bobList = await f.call(f.bob, 'GET', '/api/v1/connectors');
  assert.ok(bobList.body.items.some(item => item.id === f.id && item.connected === false));
  assert.equal(JSON.stringify(bobList.body).includes(SECRET), false);

  // Bob saves his own value: two independent rows, Alice's value unchanged.
  const bobSaved = await f.call(f.bob, 'POST', `/api/v1/connectors/${f.id}/credentials`, { key: 'API_TOKEN', value: 'bob-private-token-271828' });
  assert.equal(bobSaved.status, 200);
  assert.equal(f.db.prepare("SELECT count(*) n FROM user_connector_credentials WHERE skill_id=? AND key='API_TOKEN'").get(f.id).n, 2);
  const audit = f.db.prepare("SELECT payload_json FROM audit_log WHERE action='connector.credential.save'").all();
  assert.ok(audit.length >= 2);
  assert.equal(audit.some(row => row.payload_json.includes(SECRET) || row.payload_json.includes('bob-private-token')), false);

  // Clear affects only the caller.
  const cleared = await f.call(f.alice, 'DELETE', `/api/v1/connectors/${f.id}/credentials/API_TOKEN`);
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body, { key: 'API_TOKEN', configured: false, changed: true });
  assert.deepEqual((await f.call(f.alice, 'GET', `/api/v1/connectors/${f.id}/credentials`)).body.keys, [{ key: 'API_TOKEN', configured: false }]);
  assert.deepEqual((await f.call(f.bob, 'GET', `/api/v1/connectors/${f.id}/credentials`)).body.keys, [{ key: 'API_TOKEN', configured: true }]);
});

test('credential API rejects unapproved keys and malformed input without exposing values', async t => {
  const f = await fixture(t);
  const badKey = await f.call(f.alice, 'POST', `/api/v1/connectors/${f.id}/credentials`, { key: 'NOT_ALLOWED', value: 'x' });
  assert.equal(badKey.status, 400);
  assert.equal(badKey.body.error.code, 'credential_not_permitted');
  const empty = await f.call(f.alice, 'POST', `/api/v1/connectors/${f.id}/credentials`, { key: 'API_TOKEN', value: '   ' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, 'invalid_credential');
  const missing = await f.call(f.alice, 'POST', '/api/v1/connectors/skl_missing/credentials', { key: 'API_TOKEN', value: 'x' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'skill_not_found');
  assert.equal(f.db.prepare('SELECT count(*) n FROM user_connector_credentials').get().n, 0);
});
