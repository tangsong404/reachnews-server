import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openDatabase } from '../src/db.mjs';
import { ensureAskSchema, assertAskAccess, assertAskExecutionAccess, getAskConversation, enqueueAskMessage, readAskConversation, appendAskMessage, claimAskExecution, finishAskExecution } from '../src/ask-store.mjs';
import { ensureAskAgentSchema, getAskAgent, updateAskAgentPrompt, createGenericAskContext, enqueueAgentAskMessage, readAskContext } from '../src/ask-agent-store.mjs';

function fixture(t, { file = false, legacy = false } = {}) {
  const root = file ? mkdtempSync(join(tmpdir(), 'reach-agent-store-')) : null;
  const path = root ? join(root, 'test.sqlite') : ':memory:';
  const db = openDatabase(path);
  t.after(() => {
    db.close();
    if (root) {
      const target = realpathSync(root);
      assert.ok(target.startsWith(`${realpathSync(tmpdir())}/reach-agent-store-`));
      rmSync(target, { recursive: true });
    }
  });
  for (const id of ['owner', 'alice', 'bob']) db.prepare('INSERT INTO users(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(id, id, id, '2026-01-01');
  db.exec(`INSERT INTO channels(id,user_id,name,prompt,published,created_at,updated_at) VALUES('channel','owner','channel','prompt',1,'x','x');
    INSERT INTO channel_subscriptions(id,user_id,channel_id,created_at) VALUES('sa','alice','channel','x'),('sb','bob','channel','x');
    INSERT INTO runs(id,channel_id,state,trigger,created_at) VALUES('run','channel','completed','manual','x');
    INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES('brief','run','channel','private source title','[]','x'),('brief2','run','channel','private second title','[]','x');`);
  if (!legacy) ensureAskAgentSchema(db);
  return { db, path };
}
const enqueue = (db, requestId, options = {}) => enqueueAgentAskMessage(db, 'alice', { message: `message ${requestId}`, requestId, ...options });
function replaceContext(db, userId = 'alice') {
  // Models the owner-authorized pointer swap used by snapshot module B. No history import.
  const next = createGenericAskContext(db, userId);
  db.prepare('UPDATE ask_agents SET active_conversation_id=?,context_generation=context_generation+1 WHERE user_id=?').run(next.id, userId);
  return next;
}
function child(path, userId) {
  const store = new URL('../src/ask-agent-store.mjs', import.meta.url).href;
  const program = `import {DatabaseSync} from 'node:sqlite';import {getAskAgent} from ${JSON.stringify(store)};
    const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=10000');
    console.log(JSON.stringify(getAskAgent(db,process.argv[2])));db.close();`;
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', program, path, userId], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', errors = '';
    proc.stdout.on('data', x => { out += x; }); proc.stderr.on('data', x => { errors += x; });
    proc.on('error', reject); proc.on('close', code => {
      if (code) reject(new Error(`child ${code}: ${errors}`));
      else { try { resolve(JSON.parse(out)); } catch (error) { reject(error); } }
    });
  });
}

test('permanent user identity initializes concurrently once, without importing legacy private contexts', async t => {
  const { db, path } = fixture(t, { file: true });
  const old = enqueueAskMessage(db, 'alice', 'brief', { requestId: 'old', message: 'legacy private context' });
  const original = readAskConversation(db, 'alice', 'brief');
  const profiles = await Promise.all(Array.from({ length: 6 }, () => child(path, 'alice')));
  assert.equal(new Set(profiles.map(p => p.id)).size, 1);
  assert.equal(new Set(profiles.map(p => p.activeConversationId)).size, 1);
  const a = profiles[0], b = getAskAgent(db, 'bob');
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.activeConversationId, old.conversation.id);
  assert.equal(a.contextGeneration, 1);
  assert.equal(a.promptVersion, 1);
  assert.equal(a.userPrompt, '');
  assert.equal(readAskContext(db, 'alice', a.activeConversationId).messages.length, 0);
  assert.deepEqual(readAskConversation(db, 'alice', 'brief'), original);
  assert.equal(db.prepare("SELECT count(*) n FROM ask_conversations WHERE user_id='alice' AND kind='agent'").get().n, 1);
  assert.throws(() => readAskContext(db, 'bob', a.activeConversationId), { code: 'not_found' });
});

test('profile and prompt remain available after source revoke, context and workers fail closed', t => {
  const { db } = fixture(t);
  const one = enqueue(db, 'one', { sourceBriefId: 'brief' });
  enqueue(db, 'two', { sourceBriefId: 'brief2' });
  const worker = claimAskExecution(db, 'worker');
  assert.equal(worker.id, one.execution.id);
  db.exec("DELETE FROM channel_subscriptions WHERE user_id='alice'");
  const agent = getAskAgent(db, 'alice');
  assert.equal(agent.id, one.agent.id);
  assert.equal(agent.contextStatus, 'restricted');
  assert.equal(JSON.stringify(agent).includes('private source title'), false);
  assert.equal(updateAskAgentPrompt(db, 'alice', { prompt: 'still mine', expectedVersion: 1 }).userPrompt, 'still mine');
  for (const fn of [() => assertAskAccess(db, 'alice', one.conversation.id), () => readAskContext(db, 'alice', one.conversation.id), () => enqueue(db, 'blocked')]) assert.throws(fn, { status: 403, code: 'source_access_revoked' });
  assert.equal(finishAskExecution(db, worker.id, 'worker', { assistantText: 'must not persist' }), true);
  assert.equal(db.prepare('SELECT status FROM ask_executions WHERE id=?').get(worker.id).status, 'failed');
  assert.equal(db.prepare("SELECT count(*) n FROM ask_messages WHERE role='assistant'").get().n, 0);
  const blank = replaceContext(db);
  assert.equal(getAskAgent(db, 'alice').contextStatus, 'available');
  assert.equal(readAskContext(db, 'alice', blank.id).messages.length, 0);
  assert.equal(getAskAgent(db, 'alice').userPrompt, 'still mine');
  assert.throws(() => getAskAgent(db, 'missing'), { code: 'not_found' });
  db.exec("UPDATE users SET deleted_at='x' WHERE id='alice'");
  assert.throws(() => getAskAgent(db, 'alice'), { code: 'not_found' });
  assert.throws(() => assertAskAccess(db, 'alice', blank.id), { code: 'not_found' });
});

test('every conservative full-context dependency is checked even when another source is current', t => {
  const { db } = fixture(t);
  const one = enqueue(db, 'one', { sourceBriefId: 'brief' });
  const two = enqueue(db, 'two', { sourceBriefId: 'brief2' });
  assert.equal(assertAskExecutionAccess(db, 'alice', one.conversation.id, one.execution.id).brief.id, 'brief');
  assert.equal(assertAskExecutionAccess(db, 'alice', two.conversation.id, two.execution.id).brief.id, 'brief2');
  db.exec("UPDATE briefs SET deleted_at='x' WHERE id='brief'");
  assert.throws(() => assertAskExecutionAccess(db, 'alice', two.conversation.id, two.execution.id), { code: 'source_access_revoked' });
  assert.equal(getAskAgent(db, 'alice').contextStatus, 'restricted');
});

test('execution source is fixed, must belong to its conversation, and generic source may be null', t => {
  const { db } = fixture(t);
  const generic = enqueue(db, 'generic');
  assert.equal(assertAskAccess(db, 'alice', generic.conversation.id).brief, null);
  assert.equal(assertAskExecutionAccess(db, 'alice', generic.conversation.id, generic.execution.id).brief, null);
  const other = createGenericAskContext(db, 'alice');
  assert.throws(() => assertAskExecutionAccess(db, 'alice', other.id, generic.execution.id), { code: 'not_found' });
  db.prepare('UPDATE ask_executions SET source_brief_id=? WHERE id=?').run('brief', generic.execution.id);
  assert.throws(() => assertAskExecutionAccess(db, 'alice', generic.conversation.id, generic.execution.id), { code: 'source_access_revoked' });
  const old = enqueueAskMessage(db, 'alice', 'brief', { message: 'old', requestId: 'old' });
  assert.equal(assertAskExecutionAccess(db, 'alice', old.conversation.id, old.execution.id).brief.id, 'brief');
  db.prepare('UPDATE ask_executions SET source_brief_id=? WHERE id=?').run('brief2', old.execution.id);
  assert.throws(() => assertAskExecutionAccess(db, 'alice', old.conversation.id, old.execution.id), { code: 'source_access_revoked' });
});

test('personal prompt uses strict actor scope and optimistic version, freezes only fresh executions', t => {
  const { db } = fixture(t);
  const agent = getAskAgent(db, 'alice');
  for (const input of [{ prompt: 'x', expectedVersion: 1, userId: 'bob' }, { prompt: 'x'.repeat(20001), expectedVersion: 1 }, { prompt: null, expectedVersion: 1 }, { prompt: 'x', expectedVersion: '1' }]) assert.throws(() => updateAskAgentPrompt(db, 'alice', input), { code: 'invalid_personal_prompt' });
  assert.equal(updateAskAgentPrompt(db, 'alice', { prompt: 'first private prompt', expectedVersion: 1 }).promptVersion, 2);
  const one = enqueue(db, 'one');
  assert.equal(one.execution.personalPromptVersion, 2);
  assert.equal(one.execution.personalPrompt, undefined);
  assert.equal(db.prepare('SELECT personal_prompt FROM ask_executions WHERE id=?').get(one.execution.id).personal_prompt, 'first private prompt');
  assert.throws(() => updateAskAgentPrompt(db, 'alice', { prompt: 'stale', expectedVersion: 1 }), { status: 409, code: 'prompt_version_conflict' });
  updateAskAgentPrompt(db, 'alice', { prompt: 'second private prompt', expectedVersion: 2 });
  assert.equal(enqueue(db, 'one').execution.personalPromptVersion, 2);
  const next = replaceContext(db);
  const two = enqueue(db, 'two');
  assert.equal(two.execution.personalPromptVersion, 3);
  // Restoring an earlier context pointer never restores that context's old personal prompt.
  db.prepare('UPDATE ask_agents SET active_conversation_id=? WHERE id=?').run(agent.activeConversationId, agent.id);
  assert.equal(getAskAgent(db, 'alice').userPrompt, 'second private prompt');
  assert.equal(getAskAgent(db, 'bob').userPrompt, '');
  assert.equal(JSON.stringify(readAskContext(db, 'alice', next.id)).includes('private prompt'), false);
});

test('stable request identity survives clear and restore, conflicts do not enqueue replays', t => {
  const { db } = fixture(t);
  const one = enqueue(db, 'stable', { sourceBriefId: 'brief' });
  const worker = claimAskExecution(db, 'worker');
  finishAskExecution(db, worker.id, 'worker', { assistantText: 'answer' });
  const next = replaceContext(db);
  const retry = enqueue(db, 'stable', { sourceBriefId: 'brief' });
  assert.equal(retry.reused, true);
  assert.equal(retry.execution.id, one.execution.id);
  assert.equal(retry.execution.status, 'completed');
  assert.equal(retry.conversation.id, one.conversation.id);
  assert.equal(retry.agent.activeConversationId, next.id);
  assert.throws(() => enqueue(db, 'stable', { message: 'different', sourceBriefId: 'brief' }), { code: 'request_id_conflict' });
  assert.throws(() => enqueue(db, 'stable', { sourceBriefId: 'brief2' }), { code: 'request_id_conflict' });
  assert.equal(db.prepare('SELECT count(*) n FROM ask_executions').get().n, 1);
  assert.equal(claimAskExecution(db, 'no-replay'), null);
  assert.equal(readAskContext(db, 'alice', next.id).messages.length, 0);
  const bob = enqueueAgentAskMessage(db, 'bob', { requestId: 'stable', message: 'same id different owner' });
  assert.notEqual(bob.execution.id, one.execution.id);
});

test('execution fences active context id and frozen generation, preventing stale worker writes', t => {
  const { db } = fixture(t);
  const one = enqueue(db, 'fenced');
  assert.equal(one.execution.contextGeneration, 1);
  const worker = claimAskExecution(db, 'worker');
  db.prepare('UPDATE ask_agents SET context_generation=context_generation+1 WHERE user_id=?').run('alice');
  assert.throws(() => assertAskExecutionAccess(db, 'alice', one.conversation.id, one.execution.id), { code: 'ask_context_inactive' });
  assert.equal(finishAskExecution(db, worker.id, 'worker', { assistantText: 'late secret' }), true);
  assert.equal(db.prepare("SELECT count(*) n FROM ask_messages WHERE role='assistant'").get().n, 0);
  const two = enqueue(db, 'next-generation');
  assert.equal(two.execution.contextGeneration, 2);
  replaceContext(db);
  assert.throws(() => assertAskExecutionAccess(db, 'alice', two.conversation.id, two.execution.id), { code: 'ask_context_inactive' });
  assert.equal(claimAskExecution(db, 'no-old-context'), null);
  assert.equal(db.prepare('SELECT status FROM ask_executions WHERE id=?').get(two.execution.id).status, 'failed');
  assert.equal(getAskAgent(db, 'alice').contextGeneration, 3);
});

test('read by context preserves bounded independent pagination and protocol2 wrapper', t => {
  const { db } = fixture(t);
  const a = getAskAgent(db, 'alice');
  for (let i = 0; i < 105; i++) appendAskMessage(db, a.activeConversationId, { role: 'assistant', text: `segment ${i}`, segmentSeq: i, isFinal: i === 104 });
  const first = readAskContext(db, 'alice', a.activeConversationId, { limit: 1000 });
  assert.equal(first.protocolVersion, 3);
  assert.deepEqual(first.capabilities, { approvalContinuation: true, askPromptEditable: true, persistentAgent: true, contextSnapshots: true, messageSegments: true });
  assert.equal(first.messages.length, 100);
  assert.equal(first.messages[0].segmentSeq, 0);
  assert.equal(first.messages[0].isFinal, 0);
  const second = readAskContext(db, 'alice', a.activeConversationId, { messageAfter: first.nextMessageSeq });
  assert.equal(second.messages.length, 5);
  assert.equal(second.messages.at(-1).isFinal, 1);
  assert.equal(second.nextMessageSeq, 105);
  assert.equal(readAskConversation(db, 'alice', 'brief').protocolVersion, 2);
  const e = enqueue(db, 'final');
  assert.equal(e.message.isFinal, null);
  appendAskMessage(db, a.activeConversationId, { executionId: e.execution.id, role: 'assistant', text: 'interim', segmentSeq: 1, isFinal: false });
  claimAskExecution(db, 'worker');
  finishAskExecution(db, e.execution.id, 'worker', { assistantText: 'final' });
  const final = db.prepare("SELECT * FROM ask_messages WHERE execution_id=? AND role='assistant' ORDER BY seq DESC").get(e.execution.id);
  assert.equal(final.segment_seq, 2);
  assert.equal(final.is_final, 1);
});

test('nullable conversation and artifact migrations preserve production-like old rows, rowids, FKs, indexes and triggers', t => {
  const { db } = fixture(t, { legacy: true });
  db.exec(`CREATE TABLE ask_conversations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),brief_id TEXT NOT NULL REFERENCES briefs(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(user_id,brief_id));
    CREATE TABLE ask_messages(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ask_conversations(id),execution_id TEXT,seq INTEGER NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(conversation_id,seq));
    CREATE TABLE ask_executions(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ask_conversations(id),message_id TEXT NOT NULL REFERENCES ask_messages(id),request_id TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled')),cancel_requested_at TEXT,worker_token TEXT,lease_until TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(conversation_id,request_id));
    CREATE TABLE ask_artifacts(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ask_conversations(id),execution_id TEXT NOT NULL REFERENCES ask_executions(id),path TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,created_at TEXT NOT NULL);
    INSERT INTO ask_conversations(rowid,id,user_id,brief_id,created_at,updated_at) VALUES(55,'old-c','alice','brief','before','before');
    INSERT INTO ask_messages(rowid,id,conversation_id,execution_id,seq,role,text,status,created_at) VALUES(66,'old-m','old-c','old-e',1,'user','private prior conversation','completed','before');
    INSERT INTO ask_executions(rowid,id,conversation_id,message_id,request_id,status,created_at,updated_at) VALUES(77,'old-e','old-c','old-m','old-r','completed','before','before');
    INSERT INTO ask_artifacts(rowid,id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES(88,'old-a','old-c','old-e','private/path','old.txt','text/plain',4,'before');
    CREATE INDEX custom_conv_idx ON ask_conversations(updated_at);
    CREATE INDEX custom_artifact_idx ON ask_artifacts(name);
    CREATE TABLE extension_child(id TEXT PRIMARY KEY,conv TEXT REFERENCES ask_conversations(id),artifact TEXT REFERENCES ask_artifacts(id),execution TEXT REFERENCES ask_executions(id));
    INSERT INTO extension_child VALUES('child','old-c','old-a','old-e');
    CREATE TABLE migration_audit(id INTEGER);
    CREATE TRIGGER conv_extension AFTER UPDATE ON ask_conversations BEGIN INSERT INTO migration_audit VALUES(1); END;
    CREATE TRIGGER artifact_extension AFTER UPDATE ON ask_artifacts BEGIN INSERT INTO migration_audit VALUES(2); END;`);
  const baseline = Object.fromEntries(['ask_conversations', 'ask_messages', 'ask_executions', 'ask_artifacts', 'extension_child'].map(table => [table, db.prepare(`SELECT rowid AS original_rowid,* FROM ${table}`).all()]));
  ensureAskAgentSchema(db);
  ensureAskAgentSchema(db);
  for (const [table, rows] of Object.entries(baseline)) {
    for (const row of rows) {
      const after = db.prepare(`SELECT rowid AS original_rowid,* FROM ${table} WHERE rowid=?`).get(row.original_rowid);
      for (const [column, value] of Object.entries(row)) assert.equal(after[column], value, `${table}.${column}`);
    }
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  for (const name of ['custom_conv_idx', 'custom_artifact_idx', 'conv_extension', 'artifact_extension']) assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name));
  assert.equal(db.prepare('SELECT count(*) n FROM migration_audit').get().n, 0);
  const a = getAskAgent(db, 'alice');
  assert.equal(readAskContext(db, 'alice', a.activeConversationId).messages.length, 0);
  assert.equal(getAskConversation(db, 'alice', 'brief').id, 'old-c');
  assert.equal(readAskConversation(db, 'alice', 'brief').messages[0].text, 'private prior conversation');
  db.prepare("INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES('restored',?,NULL,'safe/new','new.txt','text/plain',1,'x')").run(a.activeConversationId);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('unsafe cascading child FK aborts migration without deleting old context', t => {
  const { db } = fixture(t, { legacy: true });
  db.exec(`CREATE TABLE ask_conversations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),brief_id TEXT NOT NULL REFERENCES briefs(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(user_id,brief_id));
    INSERT INTO ask_conversations VALUES('old-c','alice','brief','x','x');
    CREATE TABLE extension_cascade(id TEXT PRIMARY KEY,conversation_id TEXT REFERENCES ask_conversations(id) ON DELETE CASCADE);
    INSERT INTO extension_cascade VALUES('keep','old-c');`);
  assert.throws(() => ensureAskSchema(db), { code: 'ask_migration_unsafe_foreign_key' });
  assert.equal(db.prepare('SELECT count(*) n FROM extension_cascade').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM ask_conversations').get().n, 1);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
});
