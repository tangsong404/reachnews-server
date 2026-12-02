import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openDatabase } from '../src/db.mjs';
import {
  ensureAskSchema, assertAskAccess, getAskConversation, appendAskMessage, appendAskEvent,
  enqueueAskMessage, readAskConversation, claimAskExecution, heartbeatAskExecution,
  requestAskCancellation, completeAskExecution, finishAskExecution,
} from '../src/ask-store.mjs';

function fixture(t, { file = false } = {}) {
  let root;
  if (file) root = mkdtempSync(join(tmpdir(), 'reach-ask-store-'));
  const path = root ? join(root, 'test.sqlite') : ':memory:';
  const db = openDatabase(path);
  t.after(() => {
    db.close();
    if (root) {
      const target = realpathSync(root);
      assert.ok(target.startsWith(`${realpathSync(tmpdir())}/reach-ask-store-`));
      rmSync(target, { recursive: true });
    }
  });
  for (const user of ['owner', 'alice', 'bob']) db.prepare('INSERT INTO users(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(user, user, user, '2026-01-01');
  db.exec(`INSERT INTO channels(id,user_id,name,prompt,published,created_at,updated_at) VALUES('channel','owner','channel','prompt',1,'2026-01-01','2026-01-01');
    INSERT INTO channel_subscriptions(id,user_id,channel_id,created_at) VALUES('sa','alice','channel','2026-01-01'),('sb','bob','channel','2026-01-01');
    INSERT INTO runs(id,channel_id,state,trigger,created_at) VALUES('run','channel','completed','manual','2026-01-01');
    INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES('brief','run','channel','brief','[]','2026-01-01');
    INSERT INTO sessions(id,brief_id,summary,created_at) VALUES('legacy-session','brief','private legacy summary','2026-01-01');
    INSERT INTO asks(id,session_id,role,message,created_at) VALUES('legacy-ask','legacy-session','assistant','legacy shared secret','2026-01-01');`);
  ensureAskSchema(db);
  return { db, path };
}
const enqueue = (db, requestId, userId = 'alice', message = `message ${requestId}`) => enqueueAskMessage(db, userId, 'brief', { message, requestId });
const row = (db, id) => db.prepare('SELECT * FROM ask_executions WHERE id=?').get(id);
const notFound = fn => assert.throws(fn, { status: 404, code: 'not_found' });
const expire = (db, id) => db.prepare("UPDATE ask_executions SET lease_until='2000-01-01' WHERE id=?").run(id);

function subprocess(path, body, data = {}) {
  const moduleUrl = new URL('../src/ask-store.mjs', import.meta.url).href;
  const program = `import {DatabaseSync} from 'node:sqlite';
    import * as store from ${JSON.stringify(moduleUrl)};
    const data=JSON.parse(process.argv[1]); const db=new DatabaseSync(data.path);
    db.exec('PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON;');
    store.ensureAskSchema(db);
    const value=(${body})(db,store,data); console.log(JSON.stringify(value));db.close();`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, JSON.stringify({ path, ...data })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', value => { output += value; });
    child.stderr.on('data', value => { errors += value; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error(`child exited ${code}: ${errors}`));
      else { try { resolve(JSON.parse(output)); } catch (error) { reject(error); } }
    });
  });
}

test('schema is idempotent, nested savepoints keep outer transaction, shared legacy remains untouched', t => {
  const { db } = fixture(t);
  const before = ['sessions', 'asks'].map(table => db.prepare(`SELECT * FROM ${table}`).all());
  db.exec('BEGIN IMMEDIATE');
  ensureAskSchema(db);
  ensureAskSchema(db);
  const first = enqueue(db, 'nested');
  assert.equal(db.isTransaction, true);
  assert.equal(assertAskAccess(db, 'alice', first.conversation.id).conversation.userId, 'alice');
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_conversations').get().n, 0);
  assert.deepEqual(['sessions', 'asks'].map(table => db.prepare(`SELECT * FROM ${table}`).all()), before);
  for (const table of ['ask_proposals', 'ask_follow_links', 'ask_transcripts', 'ask_activities', 'ask_artifacts']) assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table));
});

test('private per-user conversations never read or migrate legacy sessions/asks', t => {
  const { db } = fixture(t);
  const a = getAskConversation(db, 'alice', 'brief'), b = getAskConversation(db, 'bob', 'brief');
  assert.notEqual(a.id, b.id);
  assert.equal(getAskConversation(db, 'alice', 'brief').id, a.id);
  assert.deepEqual(readAskConversation(db, 'alice', 'brief').messages, []);
  notFound(() => assertAskAccess(db, 'bob', a.id));
  const one = enqueue(db, 'one');
  assert.equal(readAskConversation(db, 'bob', 'brief').messages.length, 0);
  notFound(() => requestAskCancellation(db, 'bob', a.id, one.execution.id));
  notFound(() => requestAskCancellation(db, 'alice', b.id, one.execution.id));
  assert.equal(JSON.stringify(readAskConversation(db, 'alice', 'brief')).includes('legacy'), false);
});

test('each actor operation rechecks live user, live brief, live channel and subscription', t => {
  const { db } = fixture(t);
  const a = enqueue(db, 'one');
  for (const [remove, restore] of [
    ["UPDATE users SET deleted_at='x' WHERE id='alice'", "UPDATE users SET deleted_at=NULL WHERE id='alice'"],
    ["UPDATE briefs SET deleted_at='x' WHERE id='brief'", "UPDATE briefs SET deleted_at=NULL WHERE id='brief'"],
    ["UPDATE channels SET deleted_at='x' WHERE id='channel'", "UPDATE channels SET deleted_at=NULL WHERE id='channel'"],
    ["UPDATE channels SET published=0 WHERE id='channel'", "UPDATE channels SET published=1 WHERE id='channel'"],
    ["DELETE FROM channel_subscriptions WHERE id='sa'", "INSERT INTO channel_subscriptions(id,user_id,channel_id,created_at) VALUES('sa','alice','channel','2026-01-01')"],
  ]) {
    db.exec(remove);
    notFound(() => assertAskAccess(db, 'alice', a.conversation.id));
    notFound(() => getAskConversation(db, 'alice', 'brief'));
    notFound(() => readAskConversation(db, 'alice', 'brief'));
    notFound(() => enqueue(db, 'second'));
    notFound(() => requestAskCancellation(db, 'alice', a.conversation.id, a.execution.id));
    notFound(() => appendAskMessage(db, a.conversation.id, { role: 'assistant', text: 'bad' }));
    notFound(() => appendAskEvent(db, a.conversation.id, null, 'bad', {}));
    db.exec(restore);
  }
  notFound(() => getAskConversation(db, 'missing', 'brief'));
  notFound(() => getAskConversation(db, 'alice', 'missing'));
});

test('request idempotency and conflict are atomic; validate length and queue <=20 per user', t => {
  const { db } = fixture(t);
  const one = enqueue(db, 'req', 'alice', 'hello');
  const again = enqueue(db, 'req', 'alice', 'hello');
  assert.equal(again.reused, true);
  assert.equal(again.execution.id, one.execution.id);
  assert.equal(again.message.executionId, one.execution.id);
  assert.throws(() => enqueue(db, 'req', 'alice', 'different'), { status: 409, code: 'request_id_conflict' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_messages').get().n, 1);
  for (const message of ['', ' ', 'x'.repeat(20001), null]) assert.throws(() => enqueue(db, 'invalid', 'alice', message), { code: 'invalid_message' });
  for (const requestId of ['', ' ', 'x'.repeat(129), null]) assert.throws(() => enqueue(db, requestId), { code: 'invalid_request_id' });
  for (let i = 1; i < 20; i++) enqueue(db, `req${i}`);
  assert.throws(() => enqueue(db, 'over'), { status: 429, code: 'queue_full' });
  assert.equal(enqueue(db, 'req', 'alice', 'hello').reused, true, 'idempotent retries allowed when queue is full');
  enqueue(db, 'other', 'bob');
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_executions WHERE status='queued'").get().n, 21);
  requestAskCancellation(db, 'alice', one.conversation.id, one.execution.id);
  enqueue(db, 'new-slot');
});

test('nested failed enqueue rolls back only its savepoint', t => {
  const { db } = fixture(t);
  enqueue(db, 'same');
  db.exec('BEGIN IMMEDIATE');
  appendAskEvent(db, getAskConversation(db, 'alice', 'brief').id, null, 'outer', {});
  assert.throws(() => enqueue(db, 'same', 'alice', 'conflict'), { code: 'request_id_conflict' });
  assert.equal(db.isTransaction, true);
  db.exec('COMMIT');
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_events WHERE type='outer'").get().n, 1);
});

test('FIFO per conversation, global active cap, raw worker row and owner heartbeats', t => {
  const { db } = fixture(t);
  const a1 = enqueue(db, 'a1'), a2 = enqueue(db, 'a2'), b1 = enqueue(db, 'b1', 'bob'), o1 = enqueue(db, 'o1', 'owner');
  const a = claimAskExecution(db, 'wa', { maxActive: 2 });
  assert.equal(a.id, a1.execution.id);
  assert.equal(a.worker_token, 'wa');
  assert.equal(a.conversation_id, a1.conversation.id);
  assert.equal(claimAskExecution(db, 'wb').id, b1.execution.id);
  assert.equal(claimAskExecution(db, 'wc'), null);
  assert.equal(heartbeatAskExecution(db, a.id, 'wrong'), false);
  assert.equal(heartbeatAskExecution(db, a.id, 'wa'), true);
  assert.equal(finishAskExecution(db, a.id, 'wrong', { assistantText: 'wrong' }), false);
  assert.equal(finishAskExecution(db, a.id, 'wa', { assistantText: 'answer' }), true);
  assert.equal(claimAskExecution(db, 'wa2').id, a2.execution.id);
  assert.equal(claimAskExecution(db, 'wo', { maxActive: 3 }).id, o1.execution.id);
  assert.equal('workerToken' in readAskConversation(db, 'alice', 'brief').executions[0], false);
});

test('expired lease fails interrupted, never resurrects or replays original execution', t => {
  const { db } = fixture(t);
  const a = enqueue(db, 'old'), next = enqueue(db, 'next');
  claimAskExecution(db, 'old-worker');
  expire(db, a.execution.id);
  assert.equal(heartbeatAskExecution(db, a.execution.id, 'old-worker'), false);
  assert.equal(claimAskExecution(db, 'new-worker').id, next.execution.id);
  assert.equal(row(db, a.execution.id).status, 'failed');
  assert.equal(row(db, a.execution.id).error, 'interrupted');
  assert.equal(finishAskExecution(db, a.execution.id, 'old-worker', { assistantText: 'unsafe' }), false);
  assert.equal(enqueue(db, 'old').execution.status, 'failed');
  assert.equal(readAskConversation(db, 'alice', 'brief').messages.length, 2);
  expire(db, next.execution.id);
  assert.equal(finishAskExecution(db, next.execution.id, 'new-worker', { assistantText: 'unsafe2' }), false);
  assert.equal(row(db, next.execution.id).error, 'interrupted');
});

test('revoked queued work fails without blocking other user FIFO, active work cannot heartbeat or answer', t => {
  const { db } = fixture(t);
  const a = enqueue(db, 'a'), b = enqueue(db, 'b', 'bob');
  db.exec("DELETE FROM channel_subscriptions WHERE user_id='alice'");
  assert.equal(claimAskExecution(db, 'wb').id, b.execution.id);
  assert.equal(row(db, a.execution.id).status, 'failed');
  assert.equal(row(db, a.execution.id).error, 'access_revoked');
  db.exec("DELETE FROM channel_subscriptions WHERE user_id='bob'");
  assert.equal(heartbeatAskExecution(db, b.execution.id, 'wb'), false);
  assert.equal(finishAskExecution(db, b.execution.id, 'wb', { assistantText: 'must not persist' }), true);
  assert.equal(row(db, b.execution.id).error, 'access_revoked');
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_messages WHERE role='assistant'").get().n, 0);
});

test('queued/running/terminal cancellation is durable, idempotent and never saves supplied answer', t => {
  const { db } = fixture(t);
  const queued = enqueue(db, 'queued');
  assert.equal(requestAskCancellation(db, 'alice', queued.conversation.id, queued.execution.id).status, 'cancelled');
  const cancelledBefore = row(db, queued.execution.id);
  requestAskCancellation(db, 'alice', queued.conversation.id, queued.execution.id);
  assert.deepEqual(row(db, queued.execution.id), cancelledBefore);
  assert.equal(claimAskExecution(db, 'w'), null);
  const running = enqueue(db, 'running');
  claimAskExecution(db, 'w');
  const cancellation = requestAskCancellation(db, 'alice', running.conversation.id, running.execution.id);
  assert.equal(cancellation.status, 'running');
  assert.ok(cancellation.cancelRequestedAt);
  const events = db.prepare('SELECT count(*) AS n FROM ask_events').get().n;
  requestAskCancellation(db, 'alice', running.conversation.id, running.execution.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_events').get().n, events);
  assert.equal(heartbeatAskExecution(db, running.execution.id, 'w'), false);
  assert.equal(finishAskExecution(db, running.execution.id, 'w', { assistantText: 'cancelled answer', transcript: [{ content: 'private' }] }), true);
  assert.equal(row(db, running.execution.id).status, 'cancelled');
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_transcripts').get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_messages WHERE role='assistant'").get().n, 0);
  const done = enqueue(db, 'done');
  claimAskExecution(db, 'w');
  finishAskExecution(db, done.execution.id, 'w', { assistantText: 'done' });
  const before = row(db, done.execution.id);
  assert.equal(requestAskCancellation(db, 'alice', done.conversation.id, done.execution.id).status, 'completed');
  assert.deepEqual(row(db, done.execution.id), before);
});

test('finish is atomic with assistant, transcript, terminal event; failed and stale writes cannot fake answer', t => {
  const { db } = fixture(t);
  const a = enqueue(db, 'a');
  claimAskExecution(db, 'w');
  db.exec("CREATE TEMP TRIGGER fail_finish BEFORE UPDATE OF status ON ask_executions WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
  assert.throws(() => finishAskExecution(db, a.execution.id, 'w', { assistantText: 'atomic answer', transcript: [{ role: 'assistant' }] }), /test rollback/);
  assert.equal(row(db, a.execution.id).status, 'running');
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_messages WHERE role='assistant'").get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_transcripts').get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_events WHERE type='message.created'").get().n, 0);
  db.exec('DROP TRIGGER fail_finish');
  assert.equal(finishAskExecution(db, a.execution.id, 'w', { assistantText: 'atomic answer', transcript: [{ role: 'assistant', content: 'sanitized' }] }), true);
  assert.equal(finishAskExecution(db, a.execution.id, 'w', { assistantText: 'duplicate answer' }), false);
  assert.equal(row(db, a.execution.id).status, 'completed');
  assert.equal(row(db, a.execution.id).worker_token, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_transcripts').get().n, 1);
  const failed = enqueue(db, 'failed');
  claimAskExecution(db, 'wf');
  finishAskExecution(db, failed.execution.id, 'wf', { status: 'failed', error: 'api_key=secret', assistantText: 'fake answer' });
  assert.equal(row(db, failed.execution.id).error, 'execution_failed');
  assert.deepEqual(readAskConversation(db, 'alice', 'brief').messages.map(m => m.text), ['message a', 'atomic answer', 'message failed']);
  const compat = enqueue(db, 'compat');
  claimAskExecution(db, 'wc');
  completeAskExecution(db, compat.execution.id, 'wc', { status: 'failed', error: 'secret' });
  assert.equal(row(db, compat.execution.id).status, 'failed');
});

test('message seq and event recovery cursors paginate independently with cap100', t => {
  const { db } = fixture(t);
  const c = getAskConversation(db, 'alice', 'brief');
  for (let i = 0; i < 105; i++) {
    appendAskMessage(db, c.id, { role: 'assistant', text: `m${i}` });
    appendAskEvent(db, c.id, null, 'fixture', { index: i });
  }
  const first = readAskConversation(db, 'alice', 'brief', { limit: 1000 });
  assert.equal(first.messages.length, 100);
  assert.equal(first.events.length, 100);
  assert.equal(first.nextMessageSeq, 100);
  assert.equal(first.hasMore.events, true);
  const second = readAskConversation(db, 'alice', 'brief', { messageAfter: first.nextMessageSeq, after: first.nextEventId, limit: 100 });
  assert.deepEqual(second.messages.map(m => m.seq), [101, 102, 103, 104, 105]);
  assert.equal(second.events.length, 5);
  assert.equal(second.events[0].payload.index, 100);
  assert.equal(second.hasMore.messages, false);
  const empty = readAskConversation(db, 'alice', 'brief', { messageAfter: second.nextMessageSeq, after: second.nextEventId });
  assert.equal(empty.events.length, 0);
  assert.equal(empty.nextEventId, second.nextEventId);
  assert.equal(empty.nextMessageSeq, 105);
  const run = enqueue(db, 'activity');
  db.prepare("INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES('artifact',?,?, '/private/path','safe.txt','text/plain',1,'x')").run(c.id, run.execution.id);
  db.prepare("INSERT INTO ask_activities(id,conversation_id,execution_id,tool_name,title,status,created_at) VALUES('act',?,?,'tool','safe','completed','x')").run(c.id, run.execution.id);
  db.prepare("INSERT INTO ask_proposals(id,conversation_id,execution_id,operation,payload_json,baseline_json,status,expires_at,created_at) VALUES('prop',?,?,'channel.create','{}','{\"internal\":\"secret\"}','pending','x','x')").run(c.id, run.execution.id);
  const page = readAskConversation(db, 'alice', 'brief', { limit: 1 });
  assert.equal(page.artifacts[0].path, undefined);
  assert.equal(page.proposals[0].baselineJson, undefined);
  const after = readAskConversation(db, 'alice', 'brief', { executionAfter: page.nextExecutionCursor, activityAfter: page.nextActivityCursor, artifactAfter: page.nextArtifactCursor, proposalAfter: page.nextProposalCursor });
  assert.deepEqual([after.executions.length, after.activities.length, after.artifacts.length, after.proposals.length], [0, 0, 0, 0]);
});

test('multiprocess enqueue requestId is unique, conflict remains deterministic', async t => {
  const { db, path } = fixture(t, { file: true });
  const body = `(db,s,d)=>{try {return s.enqueueAskMessage(db,'alice','brief',{message:d.message,requestId:'race'});}catch(e){return {code:e.code,status:e.status};}}`;
  const results = await Promise.all(Array.from({ length: 6 }, () => subprocess(path, body, { message: 'same' })));
  assert.equal(results.filter(r => !r.reused).length, 1);
  assert.equal(new Set(results.map(r => r.execution.id)).size, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_executions').get().n, 1);
  const conflict = await subprocess(path, body, { message: 'different' });
  assert.deepEqual(conflict, { code: 'request_id_conflict', status: 409 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_messages').get().n, 1);
});

test('multiprocess claims are unique, globally <=2 and per-conversation FIFO', async t => {
  const { db, path } = fixture(t, { file: true });
  const a = enqueue(db, 'a1');
  const a2 = enqueue(db, 'a2');
  const b = enqueue(db, 'b1', 'bob');
  enqueue(db, 'o1', 'owner');
  const body = `(db,s,d)=>s.claimAskExecution(db,d.token,{maxActive:2})`;
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => subprocess(path, body, { token: `worker-${i}` })));
  const claims = results.filter(Boolean);
  assert.equal(claims.length, 2);
  assert.deepEqual(new Set(claims.map(r => r.id)), new Set([a.execution.id, b.execution.id]));
  assert.equal(new Set(claims.map(r => r.conversation_id)).size, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_executions WHERE status='running'").get().n, 2);
  const claimedA = claims.find(r => r.id === a.execution.id);
  finishAskExecution(db, claimedA.id, claimedA.worker_token, { assistantText: 'first' });
  const next = await subprocess(path, body, { token: 'next' });
  assert.equal(next.id, a2.execution.id);
});
