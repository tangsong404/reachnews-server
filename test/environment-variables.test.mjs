import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { saveSkill, deleteSkill, setSkillEnabled, setSkillAgents } from '../src/skills.mjs';
import { collectorPackage, collectorPermission, approveCollectorSkill, collectorCapability, assertCollectorCapability, replaceSkillFiles,
  saveCollectorCredential, clearCollectorCredential, collectorCredentials, collectorCredentialDisplay } from '../src/collector-skills.mjs';
import { listEnvironmentVariables, saveEnvironmentVariable, deleteEnvironmentVariable, setEnvironmentGrants,
  listEnvironmentGrantCandidates, collectorEnvironmentSources } from '../src/environment-variables.mjs';

const secret = 'a'.repeat(64);
const key = 'API_TOKEN';
function fixture(t) {
  const file = join(mkdtempSync(join(tmpdir(), 'reach-environment-test-')), 'db.sqlite');
  const db = openDatabase(file);
  t.after(() => db.close());
  const create = (name, keys = [key], approved = true) => {
    const id = saveSkill(db, { name, description: 'isolated test collector', body: 'Run scripts/fetch.sh', agents: ['collector'] });
    replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: 'printf \"%s\\n\" \"fixture\"' }]);
    if (approved) approve(db, id, keys);
    return id;
  };
  const id = create('first-collector');
  return { db, file, id, create };
}
function approve(db, id, keys = [key]) {
  return approveCollectorSkill(db, id, { version: collectorPackage(db, id).version, scripts: ['scripts/fetch.sh'], keys });
}
function save(db, value = 'central-private-value-TAIL') {
  return saveEnvironmentVariable(db, { key, value, secret, userId: 'admin' });
}
function bind(db, id) { save(db); return setEnvironmentGrants(db, key, [id], { userId: 'admin' }); }

test('central values are encrypted; all metadata APIs expose no ciphertext, plaintext or tail', t => {
  const { db, id } = fixture(t);
  assert.deepEqual(listEnvironmentVariables(db), []);
  const metadata = bind(db, id);
  assert.deepEqual(Object.keys(metadata).sort(), ['grants', 'key', 'updatedAt']);
  assert.deepEqual(metadata.grants, [{ skillId: id, name: 'first-collector', approved: true }]);
  const row = db.prepare('SELECT * FROM collector_environment_variables').get();
  assert.match(row.encrypted_value, /^v1:/);
  assert.doesNotMatch(row.encrypted_value, /central-private|TAIL/);
  assert.equal(row.updated_by, 'admin');
  const display = collectorCredentialDisplay(db, id, { secret: 'wrong-secret' });
  assert.deepEqual(display, [{ key, configured: true, mask: '', source: 'environment', granted: true, approved: true }]);
  assert.deepEqual(collectorEnvironmentSources(db, id), [{ key, source: 'environment', configured: true, environmentExists: true, granted: true, approved: true }]);
  assert.doesNotMatch(JSON.stringify([metadata, listEnvironmentVariables(db), display, collectorEnvironmentSources(db, id)]), /central-private|TAIL|encrypted_value|v1:/);
});

test('all variable key entrypoints reuse the credential key guard', t => {
  const { db } = fixture(t);
  for (const invalid of ['', 'A', 'api_token', 'A'.repeat(81), null, 'PATH', 'NODE_OPTIONS', 'PYTHONPATH', 'REACH_CREDENTIAL_KEY', 'HTTP_PROXY', 'LLM_API_KEY']) {
    for (const invoke of [
      () => saveEnvironmentVariable(db, { key: invalid, value: 'secret', secret }),
      () => deleteEnvironmentVariable(db, invalid),
      () => setEnvironmentGrants(db, invalid, []),
      () => listEnvironmentGrantCandidates(db, invalid),
    ]) assert.throws(invoke, { code: 'invalid_credential_key' });
  }
  assert.deepEqual(listEnvironmentVariables(db), []);
});

test('empty, null, NUL, overlong and nonstring values are rejected without overwriting a good value', t => {
  const { db, id } = fixture(t); bind(db, id);
  const encrypted = db.prepare('SELECT encrypted_value FROM collector_environment_variables').get().encrypted_value;
  for (const value of ['', '   ', null, undefined, 42, {}, 'bad\u0000value', 'x'.repeat(16385)]) {
    assert.throws(() => saveEnvironmentVariable(db, { key, value, secret }), { code: 'invalid_credential' });
  }
  assert.equal(db.prepare('SELECT encrypted_value FROM collector_environment_variables').get().encrypted_value, encrypted);
  assert.equal(saveEnvironmentVariable(db, { key: 'LONG_TOKEN', value: 'x'.repeat(16384), secret }).key, 'LONG_TOKEN');
});

test('missing or whitespace master keys cannot create or overwrite values', t => {
  const { db } = fixture(t); save(db);
  const before = db.prepare('SELECT encrypted_value FROM collector_environment_variables').get().encrypted_value;
  for (const master of ['', null, '  ']) {
    assert.throws(() => saveEnvironmentVariable(db, { key, value: 'replacement', secret: master }), { code: 'credential_key_required' });
    assert.throws(() => saveEnvironmentVariable(db, { key: 'OTHER_TOKEN', value: 'replacement', secret: master }), { code: 'credential_key_required' });
  }
  assert.equal(db.prepare('SELECT encrypted_value FROM collector_environment_variables').get().encrypted_value, before);
  assert.equal(listEnvironmentVariables(db).length, 1);
});

test('only approved, enabled collectors declaring the key may receive a grant; replacement validates before changing grants', t => {
  const { db, id, create } = fixture(t); bind(db, id);
  const unapproved = create('unapproved', [key], false);
  const undeclared = create('undeclared', []);
  const disabled = create('disabled'); setSkillEnabled(db, disabled, false);
  const writer = create('writer'); setSkillAgents(db, writer, ['writer']);
  for (const invalid of [unapproved, undeclared, disabled, writer, 'missing']) {
    assert.throws(() => setEnvironmentGrants(db, key, [invalid]), { code: 'credential_not_permitted' });
    assert.deepEqual(listEnvironmentVariables(db)[0].grants.map(g => g.skillId), [id]);
  }
  for (const invalid of [null, {}, 'id', [null], [''], ['x'.repeat(201)], Array(1001).fill(id)]) {
    assert.throws(() => setEnvironmentGrants(db, key, invalid), { code: 'invalid_collector_skill' });
  }
  assert.throws(() => setEnvironmentGrants(db, 'MISSING_TOKEN', []), { code: 'environment_variable_not_found' });
  assert.deepEqual(listEnvironmentGrantCandidates(db, key), [{ id, name: 'first-collector', packageHash: collectorPackage(db, id).version, granted: true }]);
  assert.equal(setEnvironmentGrants(db, key, [id, id]).grants.length, 1);
});

test('reviewed package snapshots reject stale or missing hashes without changing any old grants', t => {
  const { db, id, create } = fixture(t); bind(db, id);
  const other = create('other-collector');
  const reviewed = Object.fromEntries(listEnvironmentGrantCandidates(db, key).map(candidate => [candidate.id, candidate.packageHash]));
  const originalGrants = db.prepare('SELECT * FROM collector_environment_grants ORDER BY skill_id,key').all();
  replaceSkillFiles(db, other, [{ path: 'scripts/fetch.sh', content: 'printf \"%s\\n\" \"newly-approved-version\"' }]);
  approve(db, other);
  for (const expectedVersions of [reviewed, {}, null, [], 'invalid', { [id]: reviewed[id], [other]: null }]) {
    assert.throws(() => setEnvironmentGrants(db, key, [id, other], { expectedVersions }), { code: 'skill_version_changed' });
    assert.deepEqual(db.prepare('SELECT * FROM collector_environment_grants ORDER BY skill_id,key').all(), originalGrants);
  }
  const inherited = Object.create({ [id]: reviewed[id], [other]: collectorPackage(db, other).version });
  assert.throws(() => setEnvironmentGrants(db, key, [id, other], { expectedVersions: inherited }), { code: 'skill_version_changed' });
  assert.deepEqual(db.prepare('SELECT * FROM collector_environment_grants ORDER BY skill_id,key').all(), originalGrants);
  const current = Object.fromEntries(listEnvironmentGrantCandidates(db, key).map(candidate => [candidate.id, candidate.packageHash]));
  assert.equal(setEnvironmentGrants(db, key, [id, other], { expectedVersions: current }).grants.length, 2);
  assert.equal(db.prepare('SELECT package_hash FROM collector_environment_grants WHERE skill_id=? AND key=?').get(other, key).package_hash, current[other]);
});

test('grant replacement rolls back even when SQLite insertion fails after old bindings were removed', t => {
  const { db, id, create } = fixture(t); bind(db, id);
  const other = create('other-collector');
  db.exec("CREATE TRIGGER reject_environment_grant BEFORE INSERT ON collector_environment_grants BEGIN SELECT RAISE(ABORT, 'test-rejection'); END");
  assert.throws(() => setEnvironmentGrants(db, key, [other]), /test-rejection/);
  assert.deepEqual(listEnvironmentVariables(db)[0].grants.map(g => g.skillId), [id]);
});

test('explicit central grants isolate connectors and never broadcast undeclared keys', t => {
  const { db, id, create } = fixture(t); bind(db, id);
  const other = create('other-collector');
  const noKeys = create('no-keys', []);
  assert.deepEqual(collectorCredentials(db, collectorCapability(db, id), { secret }), { [key]: 'central-private-value-TAIL' });
  assert.throws(() => collectorCredentials(db, collectorCapability(db, other), { secret }), { code: 'credential_required' });
  assert.deepEqual(collectorCredentials(db, collectorCapability(db, noKeys), { secret }), {});
  assert.deepEqual(listEnvironmentGrantCandidates(db, key), [
    { id, name: 'first-collector', packageHash: collectorPackage(db, id).version, granted: true }, { id: other, name: 'other-collector', packageHash: collectorPackage(db, other).version, granted: false },
  ]);
});

test('binding cannot silently replace local credentials and clearing local credentials does not revoke central grants', t => {
  const { db, id } = fixture(t); save(db);
  saveCollectorCredential(db, id, key, 'old-local-private', { secret });
  assert.throws(() => setEnvironmentGrants(db, key, [id]), { code: 'local_credential_conflict' });
  assert.equal(listEnvironmentVariables(db)[0].grants.length, 0);
  assert.deepEqual(collectorCredentials(db, collectorCapability(db, id), { secret }), { [key]: 'old-local-private' });
  clearCollectorCredential(db, id, key);
  setEnvironmentGrants(db, key, [id]);
  assert.throws(() => saveCollectorCredential(db, id, key, 'silent-override', { secret }), { code: 'environment_credential_bound' });
  clearCollectorCredential(db, id, key);
  assert.equal(listEnvironmentVariables(db)[0].grants.length, 1);
  assert.deepEqual(collectorCredentials(db, collectorCapability(db, id), { secret }), { [key]: 'central-private-value-TAIL' });
});

test('capability snapshots invalidate queued work on new, changed and revoked bindings', t => {
  const { db, id } = fixture(t); save(db);
  const localCap = collectorCapability(db, id);
  assert.deepEqual(localCap.environmentGrants, []);
  setEnvironmentGrants(db, key, [id]);
  const boundCap = collectorCapability(db, id);
  assert.deepEqual(boundCap.environmentGrants, [{ key, packageHash: boundCap.version }]);
  assert.throws(() => assertCollectorCapability(db, localCap), { code: 'skill_permission_changed' });
  assert.throws(() => collectorCredentials(db, localCap, { secret }), { code: 'skill_permission_changed' });
  const missingSnapshot = { ...boundCap }; delete missingSnapshot.environmentGrants;
  assert.throws(() => assertCollectorCapability(db, missingSnapshot), { code: 'skill_permission_changed' });
  setEnvironmentGrants(db, key, []);
  assert.throws(() => assertCollectorCapability(db, boundCap), { code: 'skill_permission_changed' });
  assert.throws(() => collectorCredentials(db, collectorCapability(db, id), { secret }), { code: 'credential_required' });
});

test('new package approval does not upgrade old grant hash, requiring explicit reauthorization', t => {
  const { db, id } = fixture(t); bind(db, id);
  const before = collectorCapability(db, id);
  replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: 'printf \"%s\\n\" \"updated\"' }]);
  assert.equal(collectorPermission(db, id).approved, false);
  assert.equal(listEnvironmentVariables(db)[0].grants[0].approved, false);
  assert.deepEqual(listEnvironmentGrantCandidates(db, key), []);
  approve(db, id);
  const stale = collectorCapability(db, id);
  assert.notEqual(stale.version, before.version);
  assert.equal(stale.environmentGrants[0].packageHash, before.version);
  assert.throws(() => collectorCredentials(db, stale, { secret }), { code: 'environment_grant_stale' });
  assert.equal(collectorCredentialDisplay(db, id)[0].configured, false);
  assert.equal(collectorEnvironmentSources(db, id)[0].approved, false);
  assert.deepEqual(listEnvironmentGrantCandidates(db, key), [{ id, name: 'first-collector', packageHash: collectorPackage(db, id).version, granted: true }]);
  setEnvironmentGrants(db, key, [id]);
  assert.throws(() => assertCollectorCapability(db, stale), { code: 'skill_permission_changed' });
  assert.equal(collectorCredentials(db, collectorCapability(db, id), { secret })[key], 'central-private-value-TAIL');
});

test('value rotation preserves grant hashes and cap validity, supplies the next task with the rotated value', t => {
  const { db, id } = fixture(t); bind(db, id);
  const cap = collectorCapability(db, id);
  const runningTaskValues = collectorCredentials(db, cap, { secret });
  const grants = listEnvironmentVariables(db)[0].grants;
  save(db, 'rotated-private-value-NEXT');
  assert.doesNotThrow(() => assertCollectorCapability(db, cap));
  assert.deepEqual(listEnvironmentVariables(db)[0].grants, grants);
  assert.equal(runningTaskValues[key], 'central-private-value-TAIL');
  assert.equal(collectorCredentials(db, collectorCapability(db, id), { secret })[key], 'rotated-private-value-NEXT');
});

test('deleting a variable cascades grants, invalidates old caps and cannot revive old local credentials', t => {
  const { db, id } = fixture(t); save(db);
  saveCollectorCredential(db, id, key, 'old-local-private', { secret });
  assert.throws(() => setEnvironmentGrants(db, key, [id]), { code: 'local_credential_conflict' });
  clearCollectorCredential(db, id, key); setEnvironmentGrants(db, key, [id]);
  const cap = collectorCapability(db, id);
  assert.equal(deleteEnvironmentVariable(db, key), true);
  assert.equal(deleteEnvironmentVariable(db, key), false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM collector_environment_grants').get().n, 0);
  assert.throws(() => collectorCredentials(db, cap, { secret }), { code: 'skill_permission_changed' });
  assert.throws(() => collectorCredentials(db, collectorCapability(db, id), { secret }), { code: 'credential_required' });
  save(db, 'recreated-value');
  assert.throws(() => collectorCredentials(db, collectorCapability(db, id), { secret }), { code: 'credential_required' });
});

test('central decryption failures and stale grants never fall back even with an out-of-band local row', t => {
  const { db, id } = fixture(t); bind(db, id);
  // Simulate an inconsistent legacy/manual DB edit; all supported APIs prohibit this coexistence.
  db.prepare('INSERT INTO collector_skill_credentials SELECT ?,key,encrypted_value,updated_at,updated_by FROM collector_environment_variables').run(id);
  const cap = collectorCapability(db, id);
  db.prepare("UPDATE collector_environment_variables SET encrypted_value='corrupt'").run();
  assert.throws(() => collectorCredentials(db, cap, { secret }), /密文格式/);
  db.prepare("UPDATE collector_environment_grants SET package_hash='stale'").run();
  assert.throws(() => collectorCredentials(db, collectorCapability(db, id), { secret }), { code: 'environment_grant_stale' });
});

test('legacy per-skill credentials remain compatible and database reopen does not migrate them', t => {
  const { db, file, id } = fixture(t);
  saveCollectorCredential(db, id, key, 'legacy-local-value', { secret });
  save(db);
  const reopened = openDatabase(file);
  t.after(() => reopened.close());
  assert.deepEqual(collectorCapability(reopened, id).environmentGrants, []);
  assert.equal(collectorCredentials(reopened, collectorCapability(reopened, id), { secret })[key], 'legacy-local-value');
  assert.equal(collectorCredentialDisplay(reopened, id, { secret })[0].source, 'local');
  assert.equal(collectorEnvironmentSources(reopened, id)[0].granted, false);
  assert.equal(listEnvironmentVariables(reopened)[0].grants.length, 0);
});

test('local credential writes validate keys, values and master key, and repeated writes preserve compatibility', t => {
  const { db, id } = fixture(t);
  assert.throws(() => saveCollectorCredential(db, id, 'PATH', 'value', { secret }), { code: 'invalid_credential_key' });
  assert.throws(() => clearCollectorCredential(db, id, 'PATH'), { code: 'invalid_credential_key' });
  for (const value of ['', ' ', null, 'bad\u0000value', 'x'.repeat(16385)]) {
    assert.throws(() => saveCollectorCredential(db, id, key, value, { secret }), { code: 'invalid_credential' });
  }
  for (const master of ['', null, ' ']) {
    assert.throws(() => saveCollectorCredential(db, id, key, 'value', { secret: master }), { code: 'credential_key_required' });
  }
  saveCollectorCredential(db, id, key, 'first-local-value', { secret });
  saveCollectorCredential(db, id, key, 'second-local-value', { secret });
  assert.equal(collectorCredentials(db, collectorCapability(db, id), { secret })[key], 'second-local-value');
  assert.equal(db.prepare('SELECT count(*) AS n FROM collector_skill_credentials').get().n, 1);
});

test('deleting a skill cascades its grants but preserves central variables and other connector grants', t => {
  const { db, id, create } = fixture(t); bind(db, id);
  const other = create('other-collector');
  setEnvironmentGrants(db, key, [id, other]);
  assert.equal(deleteSkill(db, id), true);
  assert.deepEqual(listEnvironmentVariables(db)[0].grants, [{ skillId: other, name: 'other-collector', approved: true }]);
  assert.equal(collectorCredentials(db, collectorCapability(db, other), { secret })[key], 'central-private-value-TAIL');
  assert.equal(deleteSkill(db, other), true);
  assert.equal(listEnvironmentVariables(db).length, 1);
  assert.deepEqual(listEnvironmentVariables(db)[0].grants, []);
});
