import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { getAskAgent, createGenericAskContext, enqueueAgentAskMessage } from '../src/ask-agent-store.mjs';
import { claimAskExecution, enqueueAskMessage } from '../src/ask-store.mjs';
import {
  ensureAskAgentEventsSchema, getAskAgentStatus, publishAskAgentStatus,
  listAskAgentStatusEvents, emitPublicAssistantSegment,
} from '../src/ask-agent-events.mjs';

function fixture(t, { file = false } = {}) {
  const root = file ? mkdtempSync(join(tmpdir(), 'reach-ask-events-')) : null;
  const path = root ? join(root, 'test.sqlite') : ':memory:';
  const db = openDatabase(path), connections = [db];
  t.after(() => {
    for (const connection of connections.reverse()) connection.close();
    if (root) {
      const target = realpathSync(root);
      assert.ok(target.startsWith(`${realpathSync(tmpdir())}/reach-ask-events-`));
      rmSync(target, { recursive: true });
    }
  });
  for (const user of ['alice', 'bob', 'owner']) db.prepare('INSERT INTO users(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(user, user, user, '2026-01-01');
  const agent = getAskAgent(db, 'alice');
  ensureAskAgentEventsSchema(db);
  return { db, agent, conversationId: agent.activeConversationId,
    sibling() { assert.ok(root); const connection = openDatabase(path); connections.push(connection); return connection; } };
}
function queued(db, id = 'one') {
  return enqueueAgentAskMessage(db, 'alice', { message: `question ${id}`, requestId: id });
}
function running(db, id = 'one') {
  const queuedResult = queued(db, id);
  const execution = claimAskExecution(db, `worker:${id}`);
  assert.equal(execution.id, queuedResult.execution.id);
  return execution;
}
function segmentInput(execution, extra = {}) {
  return { userId: 'alice', conversationId: execution.conversation_id, executionId: execution.id,
    workerToken: execution.worker_token, text: 'Public answer', modelMessageId: 'model-1', ...extra };
}
function counts(db) {
  return ['ask_messages', 'ask_events', 'ask_segment_keys'].map(table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
}
function addActivity(db, execution) {
  db.prepare(`INSERT INTO ask_activities(id,conversation_id,execution_id,tool_name,title,status,args_json,result_json,created_at)
    VALUES('private-activity',?,?,'read_file','PRIVATE TITLE','running','{"apiKey":"PRIVATE KEY"}','{"thinking":"PRIVATE THINKING"}','2026-01-01')`)
    .run(execution.conversation_id, execution.id);
}
function attachSource(db, conversationId) {
  db.exec(`INSERT INTO channels(id,user_id,name,prompt,published,created_at,updated_at) VALUES('channel','owner','channel','prompt',1,'2026-01-01','2026-01-01');
    INSERT INTO channel_subscriptions(id,user_id,channel_id,created_at) VALUES('sub','alice','channel','2026-01-01');
    INSERT INTO runs(id,channel_id,state,trigger,created_at) VALUES('run','channel','completed','manual','2026-01-01');
    INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES('brief','run','channel','PRIVATE BRIEF','[]','2026-01-01');`);
  db.prepare('INSERT INTO ask_context_sources(conversation_id,brief_id) VALUES(?,?)').run(conversationId, 'brief');
}

test('schema is idempotent and nullable metadata does not change legacy messages', t => {
  const { db, conversationId } = fixture(t);
  db.prepare(`INSERT INTO ask_messages(id,conversation_id,seq,role,text,status,created_at) VALUES('legacy',?,1,'assistant','old bubble','completed','2026-01-01')`).run(conversationId);
  db.exec('BEGIN IMMEDIATE');
  ensureAskAgentEventsSchema(db);
  ensureAskAgentEventsSchema(db);
  assert.equal(db.isTransaction, true);
  db.exec('ROLLBACK');
  const legacy = db.prepare("SELECT segment_seq,is_final,text FROM ask_messages WHERE id='legacy'").get();
  assert.deepEqual({ ...legacy }, { segment_seq: null, is_final: null, text: 'old bubble' });
});

test('idle status uses no model and durable changed-only revision is shared across calls', t => {
  const { db, agent, conversationId } = fixture(t);
  db.prepare("UPDATE ask_agents SET user_prompt='PRIVATE PROMPT' WHERE id=?").run(agent.id);
  const first = getAskAgentStatus(db, 'alice');
  assert.deepEqual(first, { agentId: agent.id, conversationId, epoch: `${agent.id}:1`, phase: 'idle',
    queueCount: 0, activeExecutionId: null, waitingRequestId: null, runningActivity: null, revision: 1 });
  assert.deepEqual(getAskAgentStatus(db, 'alice'), first);
  assert.equal(publishAskAgentStatus(db, 'alice').changed, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_agent_events').get().n, 1);
  assert.equal(JSON.stringify(first).includes('PRIVATE'), false);
  assert.throws(() => getAskAgentStatus(db, 'missing'), { code: 'not_found', status: 404 });
  assert.equal(publishAskAgentStatus(db, 'missing'), null);
});

test('independent database connections share revision and suppress duplicate publication', t => {
  const { db, sibling } = fixture(t, { file: true });
  const other = sibling();
  const before = getAskAgentStatus(db, 'alice');
  assert.deepEqual(getAskAgentStatus(other, 'alice'), before);
  queued(db);
  const published = publishAskAgentStatus(other, 'alice');
  assert.equal(published.changed, true);
  assert.equal(published.status.revision, before.revision + 1);
  assert.deepEqual(getAskAgentStatus(db, 'alice'), published.status);
  assert.equal(publishAskAgentStatus(db, 'alice').changed, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_agent_events').get().n, 2);
});

test('legacy brief execution is not promoted to an agent or published as a segment', t => {
  const { db, conversationId } = fixture(t);
  attachSource(db, conversationId);
  const legacy = enqueueAskMessage(db, 'owner', 'brief', { message: 'legacy question', requestId: 'legacy' });
  const execution = claimAskExecution(db, 'legacy-worker');
  assert.equal(execution.id, legacy.execution.id);
  const before = counts(db);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution, { userId: 'owner' })), false);
  assert.deepEqual(counts(db), before);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ask_agents WHERE user_id='owner'").get().n, 0);
});

test('queue, persisted execution, approval and safe running activity determine phase, not timers', t => {
  const { db } = fixture(t);
  const first = queued(db);
  let status = getAskAgentStatus(db, 'alice');
  assert.equal(status.phase, 'queued');
  assert.equal(status.queueCount, 1);
  const execution = claimAskExecution(db, 'worker');
  queued(db, 'two');
  status = getAskAgentStatus(db, 'alice');
  assert.equal(status.phase, 'running');
  assert.equal(status.activeExecutionId, first.execution.id);
  assert.equal(status.queueCount, 1);
  addActivity(db, execution);
  status = getAskAgentStatus(db, 'alice');
  assert.equal(status.phase, 'tool_running');
  assert.deepEqual(status.runningActivity, { id: 'private-activity', toolName: 'read_file', title: '读取对话文件', status: 'running' });
  assert.equal(JSON.stringify(status).includes('PRIVATE'), false);
  db.exec("UPDATE ask_activities SET tool_name='PRIVATE CONNECTOR URL'");
  const unknown = getAskAgentStatus(db, 'alice');
  assert.equal(unknown.runningActivity.toolName, 'tool');
  assert.equal(unknown.runningActivity.title, '执行对话工具');
  assert.equal(JSON.stringify(unknown).includes('PRIVATE'), false);
  db.exec("UPDATE ask_activities SET tool_name='read_file'");
  status = getAskAgentStatus(db, 'alice');
  const revision = status.revision;
  db.prepare("UPDATE ask_executions SET lease_until='2000-01-01' WHERE id=?").run(execution.id);
  assert.equal(getAskAgentStatus(db, 'alice').revision, revision, 'expiry alone must not guess a terminal phase');
  db.prepare("UPDATE ask_executions SET status='waiting_approval',waiting_request_id='approval' WHERE id=?").run(execution.id);
  status = getAskAgentStatus(db, 'alice');
  assert.equal(status.phase, 'waiting_approval');
  assert.equal(status.waitingRequestId, 'approval');
  assert.equal(status.runningActivity, null);
  db.prepare("UPDATE ask_executions SET cancel_requested_at='2026-01-01' WHERE id=?").run(execution.id);
  assert.equal(getAskAgentStatus(db, 'alice').phase, 'cancelling');
});

test('a persisted failure exposes only a safe error code and a new queued task clears it', t => {
  const { db } = fixture(t);
  const execution = running(db);
  db.prepare("UPDATE ask_executions SET status='failed',error='PRIVATE PROVIDER KEY AND URL' WHERE id=?").run(execution.id);
  const status = getAskAgentStatus(db, 'alice');
  assert.equal(status.phase, 'error');
  assert.equal(status.lastError, 'execution_failed');
  assert.equal(JSON.stringify(status).includes('PRIVATE'), false);
  queued(db, 'recovery');
  const next = getAskAgentStatus(db, 'alice');
  assert.equal(next.phase, 'queued');
  assert.equal(Object.hasOwn(next, 'lastError'), false);
});

test('context generation changes epoch without resetting revision; old context events are excluded', t => {
  const { db, agent } = fixture(t);
  const execution = running(db);
  const previous = getAskAgentStatus(db, 'alice');
  const other = createGenericAskContext(db, 'alice');
  db.prepare('UPDATE ask_agents SET active_conversation_id=?,context_generation=context_generation+1 WHERE id=?').run(other.id, agent.id);
  const next = getAskAgentStatus(db, 'alice');
  assert.equal(next.phase, 'idle');
  assert.notEqual(next.epoch, previous.epoch);
  assert.equal(next.revision, previous.revision + 1);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution)), false);
  db.prepare('UPDATE ask_agents SET active_conversation_id=?,context_generation=context_generation+1 WHERE id=?').run(execution.conversation_id, agent.id);
  const restored = listAskAgentStatusEvents(db, 'alice');
  assert.equal(restored.status.phase, 'idle', 'restoring a conversation must not revive its old generation');
  assert.equal(restored.events.length, 1);
  assert.equal(restored.events[0].payload.epoch, restored.status.epoch);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution)), false);
});

test('source revocation returns owner-safe restricted status and never replays private activity', t => {
  const { db, conversationId } = fixture(t);
  attachSource(db, conversationId);
  const execution = running(db);
  addActivity(db, execution);
  const before = getAskAgentStatus(db, 'alice');
  assert.equal(before.phase, 'tool_running');
  db.exec("DELETE FROM channel_subscriptions WHERE id='sub'");
  const replay = listAskAgentStatusEvents(db, 'alice', { limit: 1 });
  assert.equal(replay.status.phase, 'restricted');
  assert.equal(replay.status.conversationId, null);
  assert.equal(replay.status.activeExecutionId, null);
  assert.equal(replay.status.queueCount, 0);
  assert.equal(replay.status.runningActivity, null);
  assert.equal(replay.events.length, 1);
  const serialized = JSON.stringify(replay);
  assert.equal(serialized.includes('private-activity'), false);
  assert.equal(serialized.includes('PRIVATE'), false);
  assert.throws(() => emitPublicAssistantSegment(db, segmentInput(execution)), { code: 'source_access_revoked' });
  const bob = listAskAgentStatusEvents(db, 'bob');
  assert.notEqual(bob.status.agentId, replay.status.agentId);
  assert.equal(JSON.stringify(bob).includes(execution.id), false);
});

test('each complete public assistant segment is an independent durable bubble with stable dedup key', t => {
  const { db } = fixture(t);
  const execution = running(db);
  const one = emitPublicAssistantSegment(db, segmentInput(execution));
  assert.equal(one.reused, false);
  assert.equal(one.message.segmentSeq, 1);
  assert.equal(one.message.isFinal, 0);
  const beforeRetry = counts(db);
  const retry = emitPublicAssistantSegment(db, segmentInput(execution));
  assert.equal(retry.reused, true);
  assert.deepEqual(retry.message, one.message);
  assert.deepEqual(counts(db), beforeRetry);
  assert.throws(() => emitPublicAssistantSegment(db, segmentInput(execution, { text: 'different' })), { code: 'segment_key_conflict' });
  const two = emitPublicAssistantSegment(db, segmentInput(execution, { modelMessageId: 'model-2', text: 'Second bubble', isFinal: true }));
  assert.notEqual(two.message.id, one.message.id);
  assert.equal(two.message.segmentSeq, 2);
  assert.equal(two.message.isFinal, 1);
  assert.equal(two.message.seq, one.message.seq + 1);
  const three = emitPublicAssistantSegment(db, segmentInput(execution, { modelMessageId: null, text: 'No retry key' }));
  const four = emitPublicAssistantSegment(db, segmentInput(execution, { modelMessageId: null, text: 'No retry key' }));
  assert.equal(three.message.segmentSeq, 3);
  assert.equal(four.message.segmentSeq, 4);
  const events = db.prepare("SELECT payload_json FROM ask_events WHERE type='message.created' ORDER BY id").all();
  assert.equal(events.length, 4);
  assert.equal(JSON.parse(events[0].payload_json).message.segmentSeq, 1);
  assert.equal(JSON.parse(events[1].payload_json).message.isFinal, 1);
});

test('publication atomically refuses wrong owner, stale worker, cancel, expired lease and generation', t => {
  const { db } = fixture(t);
  const execution = running(db);
  const before = counts(db);
  assert.throws(() => emitPublicAssistantSegment(db, segmentInput(execution, { userId: 'bob' })), { code: 'not_found' });
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution, { workerToken: 'wrong' })), false);
  db.prepare("UPDATE ask_executions SET cancel_requested_at='2026-01-01' WHERE id=?").run(execution.id);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution)), false);
  db.prepare("UPDATE ask_executions SET cancel_requested_at=NULL,lease_until='2000-01-01' WHERE id=?").run(execution.id);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution)), false);
  db.prepare('UPDATE ask_executions SET lease_until=?,context_generation=context_generation+1 WHERE id=?').run(new Date(Date.now() + 60000).toISOString(), execution.id);
  assert.equal(emitPublicAssistantSegment(db, segmentInput(execution)), false);
  assert.deepEqual(counts(db), before);
});

test('message, segment key and created event roll back as one unit, including nested transactions', t => {
  const { db } = fixture(t);
  const execution = running(db);
  const before = counts(db);
  db.exec(`CREATE TRIGGER reject_segment_event BEFORE INSERT ON ask_events WHEN NEW.type='message.created'
    BEGIN SELECT RAISE(ABORT,'event rejected'); END;`);
  assert.throws(() => emitPublicAssistantSegment(db, segmentInput(execution)), /event rejected/);
  assert.deepEqual(counts(db), before);
  db.exec('DROP TRIGGER reject_segment_event; BEGIN IMMEDIATE');
  emitPublicAssistantSegment(db, segmentInput(execution));
  getAskAgentStatus(db, 'alice');
  assert.equal(db.isTransaction, true);
  db.exec('ROLLBACK');
  assert.deepEqual(counts(db), before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ask_agent_events').get().n, 0);
});

test('best effort publisher tolerates closed databases without leaking shutdown errors', () => {
  const db = openDatabase(':memory:');
  db.close();
  assert.equal(publishAskAgentStatus(db, 'alice'), null);
});
