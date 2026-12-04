import { randomUUID } from 'node:crypto';
import { liveBrief } from './domain.mjs';
import { ensureAskSchema, assertAskAccess, appendAskMessage, appendAskEvent, readAskContext } from './ask-store.mjs';

export { readAskContext };
const stamp = () => new Date().toISOString();
const key = prefix => `${prefix}_${randomUUID()}`;
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const camel = row => row && Object.fromEntries(Object.entries(row).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), v]));
let transactionId = 0;
function atomic(db, fn) {
  const nested = db.isTransaction, name = `ask_agent_${++transactionId}`;
  db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? `RELEASE ${name}` : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
    throw error;
  }
}
function owner(db, userId) {
  const user = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(userId);
  if (!user) throw fail(404, 'not_found');
  return user;
}
function executionDto(row) {
  const { worker_token, checkpoint_json, personal_prompt, ...safe } = row;
  return camel(safe);
}

export function ensureAskAgentSchema(db) {
  return atomic(db, () => {
    ensureAskSchema(db);
    db.exec(`CREATE TABLE IF NOT EXISTS ask_agents (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
      active_conversation_id TEXT NOT NULL REFERENCES ask_conversations(id),
      user_prompt TEXT NOT NULL DEFAULT '', prompt_version INTEGER NOT NULL DEFAULT 1,
      context_generation INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ask_agent_requests (
      agent_id TEXT NOT NULL REFERENCES ask_agents(id), request_id TEXT NOT NULL,
      execution_id TEXT NOT NULL UNIQUE REFERENCES ask_executions(id),
      PRIMARY KEY(agent_id,request_id));`);
    if (!db.prepare('PRAGMA table_info(ask_agents)').all().some(c => c.name === 'context_generation')) db.exec('ALTER TABLE ask_agents ADD COLUMN context_generation INTEGER NOT NULL DEFAULT 1');
  });
}

/** Creates a blank context. Does not move any Agent's active pointer or import legacy data. */
export function createGenericAskContext(db, userId) {
  return atomic(db, () => {
    owner(db, userId);
    const id = key('aconv'), t = stamp();
    db.prepare("INSERT INTO ask_conversations(id,user_id,brief_id,kind,created_at,updated_at) VALUES(?,?,NULL,'agent',?,?)").run(id, userId, t, t);
    return camel(db.prepare('SELECT * FROM ask_conversations WHERE id=?').get(id));
  });
}
function getOrCreate(db, userId) {
  owner(db, userId);
  let row = db.prepare('SELECT * FROM ask_agents WHERE user_id=?').get(userId);
  if (!row) {
    const context = createGenericAskContext(db, userId), t = stamp();
    db.prepare('INSERT INTO ask_agents(id,user_id,active_conversation_id,created_at,updated_at) VALUES(?,?,?,?,?)').run(key('aagent'), userId, context.id, t, t);
    row = db.prepare('SELECT * FROM ask_agents WHERE user_id=?').get(userId);
  }
  // Owner-only structural validation deliberately does NOT read private context rows.
  const context = db.prepare("SELECT id FROM ask_conversations WHERE id=? AND user_id=? AND kind='agent' AND brief_id IS NULL").get(row.active_conversation_id, userId);
  if (!context) throw fail(500, 'ask_agent_context_invalid');
  return row;
}
function profile(db, row) {
  let contextStatus = 'available';
  try { assertAskAccess(db, row.user_id, row.active_conversation_id); }
  catch (error) {
    if (error.code !== 'source_access_revoked') throw error;
    contextStatus = 'restricted';
  }
  return { ...camel(row), contextStatus };
}
export function getAskAgent(db, userId) {
  return atomic(db, () => {
    ensureAskAgentSchema(db);
    return profile(db, getOrCreate(db, userId));
  });
}
export function updateAskAgentPrompt(db, userId, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['prompt', 'expectedVersion'].includes(k)) || typeof input.prompt !== 'string' || input.prompt.length > 20000 || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw fail(400, 'invalid_personal_prompt');
  return atomic(db, () => {
    ensureAskAgentSchema(db);
    const row = getOrCreate(db, userId);
    if (row.prompt_version !== input.expectedVersion) throw fail(409, 'prompt_version_conflict');
    db.prepare('UPDATE ask_agents SET user_prompt=?,prompt_version=prompt_version+1,updated_at=? WHERE id=? AND user_id=? AND prompt_version=?').run(input.prompt, stamp(), row.id, userId, input.expectedVersion);
    return profile(db, db.prepare('SELECT * FROM ask_agents WHERE id=?').get(row.id));
  });
}

/** Agent-wide durable idempotency survives context clear/restore and never queues old work again. */
export function enqueueAgentAskMessage(db, userId, { message, requestId, sourceBriefId = null } = {}) {
  if (typeof message !== 'string' || !message.trim() || message.length > 20000) throw fail(400, 'invalid_message');
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) throw fail(400, 'invalid_request_id');
  if (sourceBriefId !== null && (typeof sourceBriefId !== 'string' || !sourceBriefId.trim())) throw fail(400, 'invalid_source_brief_id');
  return atomic(db, () => {
    ensureAskAgentSchema(db);
    const row = getOrCreate(db, userId);
    const prior = db.prepare('SELECT e.* FROM ask_agent_requests r JOIN ask_executions e ON e.id=r.execution_id WHERE r.agent_id=? AND r.request_id=?').get(row.id, requestId);
    if (prior) {
      const oldMessage = db.prepare('SELECT * FROM ask_messages WHERE id=? AND conversation_id=?').get(prior.message_id, prior.conversation_id);
      if (!oldMessage || oldMessage.text !== message || prior.source_brief_id !== sourceBriefId) throw fail(409, 'request_id_conflict');
      const { conversation } = assertAskAccess(db, userId, prior.conversation_id);
      return { agent: profile(db, row), conversation, execution: executionDto(prior), message: camel(oldMessage), reused: true };
    }
    const { conversation } = assertAskAccess(db, userId, row.active_conversation_id);
    if (sourceBriefId !== null) {
      if (!liveBrief(db, sourceBriefId, userId)) throw fail(404, 'not_found');
      db.prepare('INSERT INTO ask_context_sources(conversation_id,brief_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(conversation.id, sourceBriefId);
    }
    const count = db.prepare("SELECT count(*) AS n FROM ask_executions e JOIN ask_conversations c ON c.id=e.conversation_id WHERE c.user_id=? AND e.status='queued'").get(userId).n;
    if (count >= 20) throw fail(429, 'queue_full');
    const msg = appendAskMessage(db, conversation.id, { role: 'user', text: message });
    const id = key('aexec'), t = stamp();
    db.prepare("INSERT INTO ask_executions(id,conversation_id,message_id,request_id,status,created_at,updated_at,source_brief_id,personal_prompt,personal_prompt_version,context_generation) VALUES(?,?,?,?,'queued',?,?,?,?,?,?)").run(id, conversation.id, msg.id, requestId, t, t, sourceBriefId, row.user_prompt, row.prompt_version, row.context_generation);
    db.prepare('UPDATE ask_messages SET execution_id=? WHERE id=?').run(id, msg.id);
    db.prepare('INSERT INTO ask_agent_requests(agent_id,request_id,execution_id) VALUES(?,?,?)').run(row.id, requestId, id);
    msg.executionId = id;
    const execution = executionDto(db.prepare('SELECT * FROM ask_executions WHERE id=?').get(id));
    appendAskEvent(db, conversation.id, id, 'execution.queued', { execution, message: msg });
    return { agent: profile(db, row), conversation, execution, message: msg, reused: false };
  });
}
