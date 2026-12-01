import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openDatabase } from '../src/db.mjs';
import { saveSkill, getSkill, listSkills, deleteSkill, skillContent, skillIndexFor, setSkillEnabled, setSkillAgents } from '../src/skills.mjs';
import { collectorPackage, collectorPermission, collectorSkillStatus, listCollectorSkills, replaceSkillFiles, approveCollectorSkill,
  collectorCapability, assertCollectorCapability, saveCollectorCredential, collectorCredentials } from '../src/collector-skills.mjs';
import { saveCollectorIcon, readCollectorIcon, collectorIconUrl, clearCollectorIcon } from '../src/collector-icons.mjs';
import { saveEnvironmentVariable, setEnvironmentGrants, listEnvironmentVariables, listEnvironmentGrantCandidates } from '../src/environment-variables.mjs';
import { createUser, createChannel, createRun, updateChannelCollection } from '../src/domain.mjs';

const secret = 'test-credential-master-key';
const svg = '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>';
function fixture(t) {
  const file = join(mkdtempSync(join(tmpdir(), 'collector-softdelete-')), 'db.sqlite');
  const db = openDatabase(file);
  t.after(() => db.close());
  const create = name => {
    const id = saveSkill(db, { name, description: 'historical collector', body: 'Run scripts/fetch.sh', agents: ['collector', 'writer'] });
    replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: 'printf fixture' }]);
    approveCollectorSkill(db, id, { version: collectorPackage(db, id).version, scripts: ['scripts/fetch.sh'], keys: ['API_TOKEN', 'LOCAL_TOKEN'] });
    return id;
  };
  return { db, file, create, id: create('original-collector') };
}

test('collector deletion archives identity, source and icon but removes every execution authorization', t => {
  const { db, file, id, create } = fixture(t);
  const other = create('other-collector');
  const original = getSkill(db, id), pkg = collectorPackage(db, id);
  const icon = saveCollectorIcon(db, id, svg).iconUrl;
  saveCollectorCredential(db, id, 'LOCAL_TOKEN', 'old-local-value', { secret });
  saveEnvironmentVariable(db, { key: 'API_TOKEN', value: 'central-value', secret });
  setEnvironmentGrants(db, 'API_TOKEN', [id, other]);
  const cap = collectorCapability(db, id);
  const user = createUser(db, { name: 'owner' });
  const channelId = createChannel(db, user.id, { name: 'history', collectorSkillIds: [id] });
  assert.equal(deleteSkill(db, id), true);
  const archived = getSkill(db, id, { includeDeleted: true });
  assert.equal(archived.id, original.id);
  assert.equal(archived.name, original.name);
  assert.deepEqual(archived.agents, original.agents);
  assert.equal(archived.body, original.body);
  assert.equal(archived.enabled, false);
  assert.ok(archived.deletedAt);
  assert.equal(collectorPackage(db, id).version, pkg.version);
  assert.deepEqual(collectorPackage(db, id).files, pkg.files);
  assert.equal(collectorIconUrl(db, id), icon);
  assert.ok(readCollectorIcon(db, id).svg.includes('M2'));
  assert.equal(getSkill(db, id), null);
  assert.equal(getSkill(db, original.name), null);
  assert.equal(skillContent(db, original.name), null);
  assert.equal(listSkills(db).some(s => s.id === id), false);
  assert.equal(listSkills(db, { includeDeleted: true }).some(s => s.id === id), true);
  assert.equal(skillIndexFor(db, 'writer').some(s => s.name === original.name), false);
  assert.equal(listCollectorSkills(db, { includeUnavailable: true }).some(s => s.id === id), false);
  assert.equal(collectorSkillStatus(db, id).reason, 'skill_deleted');
  assert.equal(collectorPermission(db, id).approved, false);
  for (const table of ['collector_skill_approvals', 'collector_skill_credentials', 'collector_environment_grants']) {
    assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE skill_id=?`).get(id).n, 0, table);
  }
  assert.deepEqual(listEnvironmentVariables(db)[0].grants.map(g => g.skillId), [other]);
  assert.equal(listEnvironmentGrantCandidates(db, 'API_TOKEN').some(s => s.id === id), false);
  assert.throws(() => collectorCapability(db, id), { code: 'skill_deleted' });
  assert.throws(() => assertCollectorCapability(db, cap), { code: 'skill_deleted' });
  assert.throws(() => collectorCredentials(db, cap, { secret }), { code: 'skill_deleted' });
  assert.throws(() => setEnvironmentGrants(db, 'API_TOKEN', [id]), { code: 'credential_not_permitted' });
  assert.throws(() => saveCollectorCredential(db, id, 'LOCAL_TOKEN', 'new-value', { secret }), { code: 'credential_not_permitted' });
  for (const mutate of [
    () => setSkillEnabled(db, id, true), () => setSkillAgents(db, id, ['writer']),
    () => approveCollectorSkill(db, id, { version: pkg.version, scripts: ['scripts/fetch.sh'] }),
    () => replaceSkillFiles(db, id, []), () => saveCollectorIcon(db, id, svg), () => clearCollectorIcon(db, id),
  ]) assert.throws(mutate, { code: 'skill_deleted' });
  assert.throws(() => saveSkill(db, { ...original, body: 'replacement' }), { code: 'skill_name_archived', status: 409 });
  assert.equal(collectorPackage(db, id).body, original.body);
  assert.equal(deleteSkill(db, id), false);
  assert.equal(getSkill(db, id, { includeDeleted: true }).deletedAt, archived.deletedAt);
  const channel = db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);
  assert.equal(channel.enabled, 0);
  assert.ok(channel.collection_paused_reason);
  assert.deepEqual(JSON.parse(channel.collector_skill_ids_json), [id]);
  assert.throws(() => updateChannelCollection(db, channelId, { collectorSkillIds: [id], enabled: true }), { code: 'invalid_collector_skill' });
  const reopened = openDatabase(file);
  try {
    assert.equal(getSkill(reopened, id), null);
    assert.equal(collectorIconUrl(reopened, id), icon);
    assert.ok(readCollectorIcon(reopened, id));
    assert.throws(() => collectorCapability(reopened, id), { code: 'skill_deleted' });
    assert.equal(reopened.prepare('SELECT enabled FROM channels WHERE id=?').get(channelId).enabled, 0);
  } finally { reopened.close(); }
  const replacement = create('replacement-collector');
  assert.notEqual(replacement, id);
});

test('same-name live updates still work and noncollector deletion keeps hard-delete semantics', t => {
  const { db } = fixture(t);
  const spec = { name: 'ordinary-writer', description: 'writer', body: 'original', agents: ['writer'] };
  const id = saveSkill(db, spec);
  assert.equal(saveSkill(db, { ...spec, body: 'updated' }), id);
  replaceSkillFiles(db, id, [{ path: 'references/a.md', content: 'attachment' }]);
  assert.equal(deleteSkill(db, id), true);
  assert.equal(getSkill(db, id, { includeDeleted: true }), null);
  assert.equal(db.prepare('SELECT count(*) n FROM skill_files WHERE skill_id=?').get(id).n, 0);
  assert.notEqual(saveSkill(db, spec), id);
});

test('role-detached collectors retain historical identity based on icons or collected items', t => {
  const { db, id, create } = fixture(t);
  const icon = saveCollectorIcon(db, id, svg).iconUrl;
  setSkillAgents(db, id, ['writer']);
  assert.equal(collectorIconUrl(db, id), icon);
  assert.ok(readCollectorIcon(db, id));
  assert.throws(() => saveCollectorIcon(db, id, svg));
  assert.throws(() => clearCollectorIcon(db, id));
  assert.equal(deleteSkill(db, id), true);
  assert.equal(getSkill(db, id, { includeDeleted: true }).name, 'original-collector');
  assert.equal(collectorIconUrl(db, id), icon);
  const collected = create('collected-without-icon');
  const user = createUser(db, { name: 'history-owner' });
  const channel = createChannel(db, user.id, { name: 'history-channel', collectorSkillIds: [collected] });
  const run = createRun(db, channel);
  db.prepare('INSERT INTO items(id,run_id,connector_id,title,url,content_path,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('history-item', run, collected, 'source', 'https://example.test/', 'unused', new Date().toISOString());
  setSkillAgents(db, collected, []);
  // Items alone must preserve identity even without an icon or retained execution approval.
  db.prepare('DELETE FROM collector_skill_approvals WHERE skill_id=?').run(collected);
  assert.equal(deleteSkill(db, collected), true);
  assert.ok(collectorPackage(db, collected).deletedAt);
  assert.equal(collectorPackage(db, collected).files.length, 1);
});

test('local credential write rechecks lifecycle and approval in the insertion statement', t => {
  const { db, create } = fixture(t);
  for (const change of ['delete', 'revoke', 'role', 'version']) {
    const id = create(`race-${change}`);
    let injected = false;
    // Simulate a second process committing after permission was read but before INSERT.
    const raced = {
      prepare(sql) {
        if (!injected && sql.startsWith('INSERT INTO collector_skill_credentials')) {
          injected = true;
          if (change === 'delete') deleteSkill(db, id);
          else if (change === 'revoke') db.prepare('DELETE FROM collector_skill_approvals WHERE skill_id=?').run(id);
          else if (change === 'role') setSkillAgents(db, id, ['writer']);
          else db.prepare("UPDATE collector_skill_approvals SET package_hash='new-version' WHERE skill_id=?").run(id);
        }
        return db.prepare(sql);
      },
    };
    assert.throws(() => saveCollectorCredential(raced, id, 'LOCAL_TOKEN', 'must-not-persist', { secret }), { code: 'credential_not_permitted' });
    assert.equal(injected, true);
    assert.equal(db.prepare('SELECT count(*) n FROM collector_skill_credentials WHERE skill_id=?').get(id).n, 0);
  }
});

test('old skills table gains deleted_at once across three concurrent process opens without altering rows', async t => {
  const { db, file, id } = fixture(t);
  const original = getSkill(db, id);
  db.exec('ALTER TABLE skills DROP COLUMN deleted_at');
  const code = `import { openDatabase } from './src/db.mjs'; const db = openDatabase(process.argv[1]); if (!db.prepare('PRAGMA table_info(skills)').all().some(c => c.name === 'deleted_at')) throw Error('migration missing'); db.close();`;
  const open = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, file], { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`open exited ${code}: ${stderr}`)));
  });
  await Promise.all([open(), open(), open()]);
  assert.deepEqual(getSkill(db, id), original);
  assert.equal(db.prepare('PRAGMA table_info(skills)').all().filter(c => c.name === 'deleted_at').length, 1);
});
