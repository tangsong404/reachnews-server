import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { createUser } from '../src/domain.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';
import { replaceSkillFiles, collectorPackage, approveCollectorSkill, collectorCapability, revokeCollectorSkill } from '../src/collector-skills.mjs';
import { saveEnvironmentVariable, setEnvironmentGrants } from '../src/environment-variables.mjs';
import {
  saveUserConnectorCredential, clearUserConnectorCredential, readUserConnectorCredentials,
  userConnectorCredentialStatus, listUserConnectorConnections, userConnectorCredentialUsage,
} from '../src/user-connector-credentials.mjs';
import { saveSkill } from '../src/skills.mjs';

const SECRET = 'aa'.repeat(32);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'user-connector-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  seedCollectorSkills(db);
  const id = TEST_COLLECTORS[0].id;
  replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: "printf '[]' > result.json\n" }]);
  approveCollectorSkill(db, id, { version: collectorPackage(db, id).version, scripts: ['scripts/fetch.sh'], keys: ['API_TOKEN', 'EXTRA_KEY'] });
  const alice = createUser(db, { name: 'alice' });
  const bob = createUser(db, { name: 'bob' });
  return { db, id, alice, bob, done() { db.close(); } };
}

test('per-user credentials are encrypted, isolated, and listed without values', () => {
  const f = fixture();
  saveUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN', 'alice-private-value-111', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.alice.id, f.id, 'EXTRA_KEY', 'alice-extra', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.bob.id, f.id, 'API_TOKEN', 'bob-private-value-222', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.bob.id, f.id, 'EXTRA_KEY', 'bob-extra', { secret: SECRET });
  const row = f.db.prepare('SELECT encrypted_value FROM user_connector_credentials WHERE user_id=? AND skill_id=? AND key=?').get(f.alice.id, f.id, 'API_TOKEN');
  assert.ok(row.encrypted_value.startsWith('v1:'));
  assert.equal(row.encrypted_value.includes('alice-private-value-111'), false);
  const cap = collectorCapability(f.db, f.id);
  assert.deepEqual(readUserConnectorCredentials(f.db, cap, f.alice.id, { secret: SECRET }), { API_TOKEN: 'alice-private-value-111', EXTRA_KEY: 'alice-extra' });
  assert.deepEqual(readUserConnectorCredentials(f.db, cap, f.bob.id, { secret: SECRET }), { API_TOKEN: 'bob-private-value-222', EXTRA_KEY: 'bob-extra' });
  assert.throws(() => readUserConnectorCredentials(f.db, cap, createUser(f.db, { name: 'carol' }).id, { secret: SECRET }), { code: 'credential_required' });
  assert.throws(() => readUserConnectorCredentials(f.db, cap, f.alice.id, { secret: 'bb'.repeat(32) }), { code: 'credential_invalid' });

  assert.deepEqual(userConnectorCredentialStatus(f.db, f.id, f.alice.id), [
    { key: 'API_TOKEN', configured: true }, { key: 'EXTRA_KEY', configured: true },
  ]);
  const carol = createUser(f.db, { name: 'carol-list' });
  assert.deepEqual(userConnectorCredentialStatus(f.db, f.id, carol.id), [
    { key: 'API_TOKEN', configured: false }, { key: 'EXTRA_KEY', configured: false },
  ]);
  const connector = listUserConnectorConnections(f.db, f.alice.id).find(item => item.id === f.id);
  assert.deepEqual(connector.keys, [{ key: 'API_TOKEN', configured: true }, { key: 'EXTRA_KEY', configured: true }]);
  assert.equal(connector.connected, true);
  assert.equal(JSON.stringify(listUserConnectorConnections(f.db, f.alice.id)).includes('alice-private'), false);
  assert.equal(listUserConnectorConnections(f.db, carol.id).find(item => item.id === f.id).connected, false);
  assert.deepEqual(userConnectorCredentialUsage(f.db, f.id), [{ key: 'API_TOKEN', users: 2 }, { key: 'EXTRA_KEY', users: 2 }]);
});

test('admin central variables do not satisfy a user run', () => {
  const f = fixture();
  saveEnvironmentVariable(f.db, { key: 'API_TOKEN', value: 'central-admin-value', secret: SECRET });
  setEnvironmentGrants(f.db, 'API_TOKEN', [f.id]);
  const cap = collectorCapability(f.db, f.id);
  assert.throws(() => readUserConnectorCredentials(f.db, cap, f.alice.id, { secret: SECRET }), { code: 'credential_required' });
  // Legacy snapshot still resolves, proving the new runtime path simply ignores the grant.
  assert.equal(f.db.prepare('SELECT count(*) n FROM collector_environment_variables WHERE key=?').get('API_TOKEN').n, 1);
});

test('clear only removes one user and never leaves a fallback value', () => {
  const f = fixture();
  saveUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN', 'alice-1', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.alice.id, f.id, 'EXTRA_KEY', 'alice-extra', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.bob.id, f.id, 'API_TOKEN', 'bob-1', { secret: SECRET });
  saveUserConnectorCredential(f.db, f.bob.id, f.id, 'EXTRA_KEY', 'bob-extra', { secret: SECRET });
  assert.equal(clearUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN').changed, true);
  assert.equal(clearUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN').changed, false);
  const cap = collectorCapability(f.db, f.id);
  assert.throws(() => readUserConnectorCredentials(f.db, cap, f.alice.id, { secret: SECRET }), { code: 'credential_required' });
  assert.deepEqual(readUserConnectorCredentials(f.db, cap, f.bob.id, { secret: SECRET }), { API_TOKEN: 'bob-1', EXTRA_KEY: 'bob-extra' });
});

test('saving rejects unknown keys, invalid values, unapproved packages and deleted users', () => {
  const f = fixture();
  assert.throws(() => saveUserConnectorCredential(f.db, f.alice.id, f.id, 'NOT_APPROVED', 'x', { secret: SECRET }), { code: 'credential_not_permitted' });
  assert.throws(() => saveUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN', '', { secret: SECRET }), { code: 'invalid_credential' });
  assert.throws(() => saveUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN', 'x'.repeat(16385), { secret: SECRET }), { code: 'invalid_credential' });
  assert.throws(() => saveUserConnectorCredential(f.db, 'usr_missing', f.id, 'API_TOKEN', 'x', { secret: SECRET }), { code: 'user_not_found' });
  saveUserConnectorCredential(f.db, f.alice.id, f.id, 'API_TOKEN', 'alice-1', { secret: SECRET });
  revokeCollectorSkill(f.db, f.id);
  assert.throws(() => saveUserConnectorCredential(f.db, f.bob.id, f.id, 'API_TOKEN', 'x', { secret: SECRET }), { code: 'skill_approval_required' });
  const unapproved = saveSkill(f.db, { name: 'not-yet-approved', description: 'x', body: 'x', agents: ['collector'] });
  replaceSkillFiles(f.db, unapproved, [{ path: 'scripts/fetch.sh', content: "printf '[]'\n" }]);
  assert.throws(() => saveUserConnectorCredential(f.db, f.alice.id, unapproved, 'API_TOKEN', 'x', { secret: SECRET }), { code: 'skill_approval_required' });
  assert.equal(f.db.prepare('SELECT count(*) n FROM user_connector_credentials WHERE key=?').get('API_TOKEN').n, 1);
  f.done();
});
