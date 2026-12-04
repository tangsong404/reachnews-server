import { randomUUID } from 'node:crypto';
import * as store from './ask-store.mjs';
import { getAskAgent } from './ask-agent-store.mjs';

const fail = (status, code) => Object.assign(new Error(code), { status, code });
const now = () => new Date().toISOString();
let serial = 0;
function atomic(db, fn) {
  const nested = db.isTransaction;
  const point = `ask_agent_events_${++serial}`;
  db.exec(nested ? `SAVEPOINT ${point}` : 'BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec(nested ? `RELEASE SAVEPOINT ${point}` : 'COMMIT');
    return value;
  } catch (error) {
    if (nested) { db.exec(`ROLLBACK TO SAVEPOINT ${point}`); db.exec(`RELEASE SAVEPOINT ${point}`); }
    else db.exec('ROLLBACK');
    throw error;
  }
}

/** Call after the store's base schema migration. Does not start any worker/model. */
export function ensureAskAgentEventsSchema(db) {
  return atomic(db, () => {
    const columns = new Set(db.prepare('PRAGMA table_info(ask_messages)').all().map(row => row.name));
    for (const column of ['segment_seq', 'is_final']) {
      if (!columns.has(column)) db.exec(`ALTER TABLE ask_messages ADD COLUMN ${column} INTEGER`);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS ask_agent_status_heads (
        agent_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        epoch TEXT NOT NULL, revision INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        payload_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ask_agent_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        epoch TEXT NOT NULL, revision INTEGER NOT NULL, type TEXT NOT NULL,
        payload_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(agent_id,revision));
      CREATE INDEX IF NOT EXISTS idx_ask_agent_events_owner ON ask_agent_events(user_id,agent_id,id);
      CREATE TABLE IF NOT EXISTS ask_segment_keys (
        execution_id TEXT NOT NULL REFERENCES ask_executions(id), segment_key TEXT NOT NULL,
        model_message_id TEXT, segment_seq INTEGER NOT NULL,
        message_id TEXT NOT NULL REFERENCES ask_messages(id),
        PRIMARY KEY(execution_id,segment_key), UNIQUE(execution_id,segment_seq));
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ask_segment_model_message
        ON ask_segment_keys(execution_id,model_message_id) WHERE model_message_id IS NOT NULL;
    `);
  });
}

// Never publish raw activity title/args/results. Even a trusted tool event may
// include a private URL, prompt, host path, connector result or credential.
const activityTitles = Object.freeze({
  get_brief: '读取本篇日报', read_item: '读取引用资料', read_file: '读取对话文件',
  write_file: '整理对话文件', list_files: '查看对话文件', present_file: '交付文件',
  web_search: '查询联网搜索可用性', list_channels: '查看频道', propose_action: '请求操作授权',
});
function activityDto(row) {
  if (!row) return null;
  const known = Object.hasOwn(activityTitles, row.tool_name);
  return { id: row.id, toolName: known ? row.tool_name : 'tool',
    title: known ? activityTitles[row.tool_name] : '执行对话工具', status: 'running' };
}

function camel(row) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), value]));
}

/** TRUSTED runtime input only: text must be the complete, public text content
 * of one assistant message, never a thinking delta, tool result or transcript.
 * Supplying modelMessageId is required for idempotent retries. Without it each
 * successful invocation deliberately allocates a new execution-local segment.
 * Final execution/transcript commit remains the parent's responsibility. */
export function emitPublicAssistantSegment(db, {
  userId, conversationId, executionId, workerToken, text, isFinal = false, modelMessageId = null,
} = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 200000) throw fail(400, 'invalid_assistant_text');
  if (typeof isFinal !== 'boolean') throw fail(400, 'invalid_segment_final');
  if (modelMessageId !== null && (typeof modelMessageId !== 'string' || !modelMessageId.trim() || modelMessageId.length > 512)) throw fail(400, 'invalid_model_message_id');
  return atomic(db, () => {
    store.assertAskAccess(db, userId, conversationId);
    const execution = db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId);
    if (!execution) throw fail(404, 'not_found');
    if (!currentWorker(db, userId, conversationId, execution, workerToken)) return false;
    const segmentKey = modelMessageId === null ? null : `model:${modelMessageId}`;
    if (segmentKey !== null) {
      const existing = db.prepare(`SELECT m.* FROM ask_segment_keys k JOIN ask_messages m ON m.id=k.message_id
        WHERE k.execution_id=? AND k.segment_key=?`).get(executionId, segmentKey);
      if (existing) {
        if (existing.text !== text) throw fail(409, 'segment_key_conflict');
        return { message: camel(existing), reused: true };
      }
    }
    const segmentSeq = db.prepare('SELECT COALESCE(MAX(segment_seq),0)+1 AS n FROM ask_segment_keys WHERE execution_id=?').get(executionId).n;
    const seq = db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS n FROM ask_messages WHERE conversation_id=?').get(conversationId).n;
    const id = `amsg_${randomUUID()}`, createdAt = now();
    db.prepare(`INSERT INTO ask_messages(id,conversation_id,execution_id,seq,role,text,status,created_at,kind,segment_seq,is_final)
      VALUES(?,?,?,?,'assistant',?,'completed',?,'text',?,?)`).run(id, conversationId, executionId, seq, text, createdAt, segmentSeq, isFinal ? 1 : 0);
    db.prepare(`INSERT INTO ask_segment_keys(execution_id,segment_key,model_message_id,segment_seq,message_id)
      VALUES(?,?,?,?,?)`).run(executionId, segmentKey ?? `seq:${segmentSeq}`, modelMessageId, segmentSeq, id);
    const message = camel(db.prepare('SELECT * FROM ask_messages WHERE id=?').get(id));
    db.prepare('UPDATE ask_conversations SET updated_at=? WHERE id=?').run(createdAt, conversationId);
    db.prepare(`INSERT INTO ask_events(conversation_id,execution_id,type,payload_json,created_at)
      VALUES(?,?,'message.created',?,?)`).run(conversationId, executionId, JSON.stringify({ message }), createdAt);
    return { message, reused: false };
  });
}

// Filled from the store's owner/context generation contract, never from a
// caller-supplied agent id or a model configuration.
function currentWorker(db, userId, conversationId, execution, workerToken) {
  if (execution.status !== 'running' || !workerToken || execution.worker_token !== workerToken || execution.cancel_requested_at) return false;
  if (!Number.isFinite(Date.parse(execution.lease_until)) || Date.parse(execution.lease_until) <= Date.now()) return false;
  return agentContextMatches(db, userId, conversationId, execution);
}

function ownedAgent(db, userId) {
  if (!db.prepare('SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL').get(userId)) throw fail(404, 'not_found');
  const agent = db.prepare('SELECT * FROM ask_agents WHERE user_id=?').get(userId);
  if (!agent) throw fail(404, 'not_found');
  return agent;
}

function agentContextMatches(db, userId, conversationId, execution) {
  const conversation = db.prepare('SELECT kind FROM ask_conversations WHERE id=? AND user_id=?').get(conversationId, userId);
  // Compatibility: a legacy brief-bound conversation is not promoted to, or
  // blocked on, a newly created per-user Agent. Parent only streams agent kind.
  if (conversation?.kind !== 'agent') return false;
  const agent = ownedAgent(db, userId);
  return agent.active_conversation_id === conversationId
    && Number.isSafeInteger(agent.context_generation)
    && execution.context_generation === agent.context_generation;
}

function deriveStatus(db, userId) {
  const agent = getAskAgent(db, userId);
  const generation = agent.contextGeneration;
  if (!Number.isSafeInteger(generation) || generation < 1) throw fail(500, 'ask_agent_generation_invalid');
  const conversationId = agent.activeConversationId ?? null;
  const status = { agentId: agent.id, conversationId, epoch: `${agent.id}:${generation}`,
    phase: 'idle', queueCount: 0, activeExecutionId: null, waitingRequestId: null, runningActivity: null };
  if (!conversationId) return status;
  try { store.assertAskAccess(db, userId, conversationId); }
  catch (error) {
    if (!['not_found', 'source_access_revoked'].includes(error.code)) throw error;
    return { ...status, conversationId: null, phase: 'restricted' };
  }
  const executions = db.prepare(`SELECT * FROM ask_executions
    WHERE conversation_id=? AND context_generation=? ORDER BY rowid`).all(conversationId, generation);
  status.queueCount = executions.filter(row => row.status === 'queued' && !row.cancel_requested_at).length;
  const active = executions.find(row => ['running', 'waiting_approval'].includes(row.status));
  if (!active) {
    if (status.queueCount) status.phase = 'queued';
    else if (executions.at(-1)?.status === 'failed') {
      status.phase = 'error';
      const error = executions.at(-1).error;
      status.lastError = ['access_revoked', 'execution_failed', 'interrupted'].includes(error) ? error : 'execution_failed';
    }
    return status;
  }
  status.activeExecutionId = active.id;
  if (active.cancel_requested_at) status.phase = 'cancelling';
  else if (active.status === 'waiting_approval') { status.phase = 'waiting_approval'; status.waitingRequestId = active.waiting_request_id ?? null; }
  else {
    status.phase = 'running';
    const activity = db.prepare(`SELECT * FROM ask_activities WHERE conversation_id=? AND execution_id=? AND status='running' ORDER BY rowid DESC LIMIT 1`).get(conversationId, active.id);
    status.runningActivity = activityDto(activity);
    if (status.runningActivity) status.phase = 'tool_running';
  }
  return status;
}

function reconcile(db, userId) {
  const status = deriveStatus(db, userId);
  const fingerprint = JSON.stringify(status);
  const old = db.prepare('SELECT * FROM ask_agent_status_heads WHERE agent_id=? AND user_id=?').get(status.agentId, userId);
  if (old?.fingerprint === fingerprint) return { status: { ...status, revision: old.revision }, changed: false, event: null };
  const revision = (old?.revision ?? 0) + 1, createdAt = now();
  const payload = { ...status, revision }, payloadJson = JSON.stringify(payload);
  db.prepare(`INSERT INTO ask_agent_status_heads(agent_id,user_id,epoch,revision,fingerprint,payload_json,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET user_id=excluded.user_id,epoch=excluded.epoch,
    revision=excluded.revision,fingerprint=excluded.fingerprint,payload_json=excluded.payload_json,updated_at=excluded.updated_at`)
    .run(status.agentId, userId, status.epoch, revision, fingerprint, payloadJson, createdAt);
  const inserted = db.prepare(`INSERT INTO ask_agent_events(user_id,agent_id,epoch,revision,type,payload_json,created_at)
    VALUES(?,?,?,?,'agent.status',?,?)`).run(userId, status.agentId, status.epoch, revision, payloadJson, createdAt);
  return { status: payload, changed: true, event: { id: Number(inserted.lastInsertRowid), type: 'agent.status', payload, createdAt } };
}

/** Reconciles a durable snapshot; revision survives restarts/context changes.
 * Phases derive solely from persisted state, never elapsed-time/model guesses. */
export function getAskAgentStatus(db, userId) {
  return atomic(db, () => reconcile(db, userId).status);
}

/** Call after committed enqueue/pump/tool/message/pause/cancel/decision hooks.
 * Best effort by design: shutdown/closed DB or an absent/deleted owner cannot
 * turn an otherwise committed operation into a failure. Never returns errors. */
export function publishAskAgentStatus(db, userId) {
  try { return atomic(db, () => reconcile(db, userId)); }
  catch { return null; }
}

/** Owner-scoped status-only replay. The HTTP layer owns its independent SSE
 * cursor; do not mix these ids with the conversation's ask_events ids.
 * Old context payloads are excluded, including after source ACL revocation. */
export function listAskAgentStatusEvents(db, userId, { afterId = 0, limit = 100 } = {}) {
  return atomic(db, () => {
    const status = reconcile(db, userId).status;
    const after = Number.isSafeInteger(afterId) && afterId >= 0 ? afterId : 0;
    const count = Number.isSafeInteger(limit) && limit > 0 ? Math.min(100, limit) : 100;
    // Filter before LIMIT so a page of now-private historical rows cannot
    // strand the cursor forever in front of the restricted snapshot.
    const rows = db.prepare(`SELECT * FROM ask_agent_events WHERE user_id=? AND agent_id=? AND epoch=? AND id>?
      AND (?=0 OR revision=?) ORDER BY id LIMIT ?`)
      .all(userId, status.agentId, status.epoch, after, status.phase === 'restricted' ? 1 : 0, status.revision, count + 1);
    const events = rows.slice(0, count).map(row => ({ id: row.id, type: row.type, payload: JSON.parse(row.payload_json), createdAt: row.created_at }));
    return { status, events, nextEventId: events.at(-1)?.id ?? after, hasMore: rows.length > count };
  });
}
