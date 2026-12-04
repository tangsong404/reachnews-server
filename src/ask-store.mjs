import { randomUUID } from 'node:crypto';
import { liveBrief } from './domain.mjs';

const stamp = () => new Date().toISOString();
const key = prefix => `${prefix}_${randomUUID()}`;
const terminal = new Set(['completed', 'failed', 'cancelled']);
let savepointId = 0;

// Public store operations are synchronous: never hold a transaction across model/tool work.
// Nested callers (notably proposal decisions) retain their outer transaction and lock.
function atomic(db, fn) {
  const nested = db.isTransaction;
  const savepoint = `ask_store_${++savepointId}`;
  db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
    return result;
  } catch (error) {
    if (nested) {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    } else db.exec('ROLLBACK');
    throw error;
  }
}
function fail(status, code, message = code) { return Object.assign(new Error(message), { status, code }); }
function json(value, fallback = null) { try { return JSON.parse(value); } catch { return fallback; } }
function camel(row) {
  if (!row) return null;
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), value]));
}
function executionDto(row) {
  if (!row) return null;
  const { worker_token, checkpoint_json, personal_prompt, ...safe } = row;
  return camel(safe);
}
function eventDto(row) {
  if (!row) return null;
  const { payload_json, ...rest } = row;
  return { ...camel(rest), payload: json(payload_json, {}) };
}
function visibleUserBrief(db, userId, briefId) {
  const user = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(userId);
  const brief = user && liveBrief(db, briefId, userId);
  if (!brief) throw fail(404, 'not_found');
  return { user, brief };
}
function ownedAccess(db, conversationId) {
  const conversation = db.prepare('SELECT * FROM ask_conversations WHERE id=?').get(conversationId);
  if (!conversation) throw fail(404, 'not_found');
  return assertAskAccess(db, conversation.user_id, conversationId);
}
function executionRow(db, id) { return db.prepare('SELECT * FROM ask_executions WHERE id=?').get(id); }
function checkExecutionScope(db, conversationId, executionId) {
  if (executionId != null && !db.prepare('SELECT 1 FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId)) throw fail(404, 'not_found');
}

export function ensureAskSchema(db) {
  return atomic(db, () => { db.exec(`
CREATE TABLE IF NOT EXISTS ask_conversations (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), brief_id TEXT REFERENCES briefs(id),
 kind TEXT NOT NULL DEFAULT 'brief' CHECK(kind IN ('brief','agent')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id,brief_id));
CREATE TABLE IF NOT EXISTS ask_messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), execution_id TEXT,
 seq INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(conversation_id,seq));
CREATE TABLE IF NOT EXISTS ask_executions (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), message_id TEXT NOT NULL REFERENCES ask_messages(id),
 request_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','completed','failed','cancelled')),
 cancel_requested_at TEXT, worker_token TEXT, lease_until TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(conversation_id,request_id));
CREATE TABLE IF NOT EXISTS ask_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), execution_id TEXT,
 type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ask_activities (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), execution_id TEXT NOT NULL REFERENCES ask_executions(id),
 tool_name TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL DEFAULT '{}',
 result_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE IF NOT EXISTS ask_artifacts (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), execution_id TEXT REFERENCES ask_executions(id),
 path TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ask_transcripts (
 execution_id TEXT PRIMARY KEY REFERENCES ask_executions(id), messages_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ask_proposals (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), execution_id TEXT NOT NULL REFERENCES ask_executions(id),
 operation TEXT NOT NULL, payload_json TEXT NOT NULL, baseline_json TEXT NOT NULL, status TEXT NOT NULL,
 result_json TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
CREATE TABLE IF NOT EXISTS ask_follow_links (
 channel_id TEXT PRIMARY KEY REFERENCES channels(id), user_id TEXT NOT NULL REFERENCES users(id),
 brief_id TEXT NOT NULL REFERENCES briefs(id), event_key TEXT NOT NULL, UNIQUE(user_id,event_key));
CREATE INDEX IF NOT EXISTS idx_ask_queue ON ask_executions(status,created_at);
CREATE INDEX IF NOT EXISTS idx_ask_execution_conversation ON ask_executions(conversation_id,status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ask_one_running ON ask_executions(conversation_id) WHERE status='running';
CREATE INDEX IF NOT EXISTS idx_ask_events_conversation ON ask_events(conversation_id,id);
CREATE INDEX IF NOT EXISTS idx_ask_activities_conversation ON ask_activities(conversation_id);
CREATE INDEX IF NOT EXISTS idx_ask_artifacts_conversation ON ask_artifacts(conversation_id);
CREATE INDEX IF NOT EXISTS idx_ask_proposals_conversation ON ask_proposals(conversation_id);
`);
    // Introspection and DDL share the same IMMEDIATE lock. Never toggle foreign_keys
    // (SQLite ignores that inside a transaction). Preserve child FKs, rowids, and
    // every user index/trigger by replacing the table without renaming the old one.
    const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ask_executions'").get().sql;
    if (!definition.includes("'waiting_approval'")) {
      const dependent = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='ask_executions' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      // A nonstandard cascading FK would fire on DROP and destroy child rows.
      // Fail closed rather than silently damage extension-owned data.
      for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
        const quoted = table.name.replaceAll('"','""');
        if (db.prepare(`PRAGMA foreign_key_list("${quoted}")`).all().some(fk => fk.table === 'ask_executions' && !['NO ACTION','RESTRICT'].includes(fk.on_delete))) throw fail(500, 'ask_migration_unsafe_foreign_key');
      }
      const deferred = db.prepare('PRAGMA defer_foreign_keys').get().defer_foreign_keys;
      db.exec('PRAGMA defer_foreign_keys=ON');
      const replacement = definition.replace(/CREATE TABLE\s+(?:"ask_executions"|ask_executions)/i, 'CREATE TABLE ask_executions_v2').replace(/'running'/, "'running','waiting_approval'");
      db.exec(replacement);
      const columns = db.prepare('PRAGMA table_info(ask_executions)').all().map(r => `"${r.name.replaceAll('"','""')}"`).join(',');
      db.exec(`INSERT INTO ask_executions_v2(rowid,${columns}) SELECT rowid,${columns} FROM ask_executions; DROP TABLE ask_executions; ALTER TABLE ask_executions_v2 RENAME TO ask_executions;`);
      for (const { sql } of dependent) db.exec(sql);
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw fail(500, 'ask_migration_foreign_key');
      // DROP records deferred violations even when the replacement restores them.
      // Only reset the deferred counter AFTER checking the actual complete graph.
      db.exec(`PRAGMA defer_foreign_keys=OFF; PRAGMA defer_foreign_keys=${deferred ? 'ON' : 'OFF'}`);
    }
    // Same safe replacement technique as the execution CHECK migration above.
    // Never rename the original: SQLite would rewrite every child FK to that name.
    const conversationColumns = db.prepare('PRAGMA table_info(ask_conversations)').all();
    if (conversationColumns.find(c => c.name === 'brief_id')?.notnull) {
      const original = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ask_conversations'").get().sql;
      const replacement = original.replace(/CREATE TABLE\s+(?:"ask_conversations"|ask_conversations)/i, 'CREATE TABLE ask_conversations_v3')
        .replace(/((?:"brief_id"|`brief_id`|\[brief_id\]|\bbrief_id\b)\s+TEXT\s+)NOT\s+NULL\s*/i, '$1');
      if (replacement === original || /(?:"brief_id"|`brief_id`|\[brief_id\]|\bbrief_id\b)\s+TEXT\s+NOT\s+NULL/i.test(replacement)) throw fail(500, 'ask_migration_unsupported_schema');
      const dependent = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='ask_conversations' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
        const quoted = table.name.replaceAll('"','""');
        if (db.prepare(`PRAGMA foreign_key_list("${quoted}")`).all().some(fk => fk.table === 'ask_conversations' && !['NO ACTION','RESTRICT'].includes(fk.on_delete))) throw fail(500, 'ask_migration_unsafe_foreign_key');
      }
      const deferred = db.prepare('PRAGMA defer_foreign_keys').get().defer_foreign_keys;
      db.exec('PRAGMA defer_foreign_keys=ON');
      db.exec(replacement);
      if (db.prepare('PRAGMA table_info(ask_conversations_v3)').all().find(c => c.name === 'brief_id')?.notnull) throw fail(500, 'ask_migration_unsupported_schema');
      const columns = conversationColumns.map(c => `"${c.name.replaceAll('"','""')}"`).join(',');
      db.exec(`INSERT INTO ask_conversations_v3(rowid,${columns}) SELECT rowid,${columns} FROM ask_conversations; DROP TABLE ask_conversations; ALTER TABLE ask_conversations_v3 RENAME TO ask_conversations;`);
      for (const { sql } of dependent) db.exec(sql);
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw fail(500, 'ask_migration_foreign_key');
      db.exec(`PRAGMA defer_foreign_keys=OFF; PRAGMA defer_foreign_keys=${deferred ? 'ON' : 'OFF'}`);
    }
    // Restored artifacts are inert files: do not manufacture runnable executions.
    const artifactColumns = db.prepare('PRAGMA table_info(ask_artifacts)').all();
    if (artifactColumns.find(c => c.name === 'execution_id')?.notnull) {
      const original = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ask_artifacts'").get().sql;
      const replacement = original.replace(/CREATE TABLE\s+(?:"ask_artifacts"|ask_artifacts)/i, 'CREATE TABLE ask_artifacts_v3')
        .replace(/((?:"execution_id"|`execution_id`|\[execution_id\]|\bexecution_id\b)\s+TEXT\s+)NOT\s+NULL\s*/i, '$1');
      if (replacement === original || /(?:"execution_id"|`execution_id`|\[execution_id\]|\bexecution_id\b)\s+TEXT\s+NOT\s+NULL/i.test(replacement)) throw fail(500, 'ask_migration_unsupported_schema');
      const dependent = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='ask_artifacts' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      for (const table of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
        const quoted = table.name.replaceAll('"','""');
        if (db.prepare(`PRAGMA foreign_key_list("${quoted}")`).all().some(fk => fk.table === 'ask_artifacts' && !['NO ACTION','RESTRICT'].includes(fk.on_delete))) throw fail(500, 'ask_migration_unsafe_foreign_key');
      }
      const deferred = db.prepare('PRAGMA defer_foreign_keys').get().defer_foreign_keys;
      db.exec('PRAGMA defer_foreign_keys=ON');
      db.exec(replacement);
      if (db.prepare('PRAGMA table_info(ask_artifacts_v3)').all().find(c => c.name === 'execution_id')?.notnull) throw fail(500, 'ask_migration_unsupported_schema');
      const columns = artifactColumns.map(c => `"${c.name.replaceAll('"','""')}"`).join(',');
      db.exec(`INSERT INTO ask_artifacts_v3(rowid,${columns}) SELECT rowid,${columns} FROM ask_artifacts; DROP TABLE ask_artifacts; ALTER TABLE ask_artifacts_v3 RENAME TO ask_artifacts;`);
      for (const { sql } of dependent) db.exec(sql);
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw fail(500, 'ask_migration_foreign_key');
      db.exec(`PRAGMA defer_foreign_keys=OFF; PRAGMA defer_foreign_keys=${deferred ? 'ON' : 'OFF'}`);
    }
    for (const [table, columns] of Object.entries({
      ask_conversations: { kind: "TEXT NOT NULL DEFAULT 'brief' CHECK(kind IN ('brief','agent'))" },
      ask_executions: { context_generation: 'INTEGER', source_brief_id: 'TEXT REFERENCES briefs(id)', personal_prompt: "TEXT NOT NULL DEFAULT ''", personal_prompt_version: 'INTEGER NOT NULL DEFAULT 0', waiting_request_id: 'TEXT', resume_reason: 'TEXT', checkpoint_json: "TEXT NOT NULL DEFAULT '[]'" },
      ask_messages: { segment_seq: 'INTEGER', is_final: 'INTEGER', kind: "TEXT NOT NULL DEFAULT 'text'", proposal_id: 'TEXT', decision: 'TEXT' },
      ask_proposals: { tool_call_id: 'TEXT', summary: 'TEXT', effects_json: "TEXT NOT NULL DEFAULT '[]'", warnings_json: "TEXT NOT NULL DEFAULT '[]'", version: 'INTEGER NOT NULL DEFAULT 1', decision: 'TEXT', action_status: "TEXT NOT NULL DEFAULT 'not_started'", decision_request_id: 'TEXT', decided_by: 'TEXT', applied_at: 'TEXT' },
    })) {
      const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      for (const [name, type] of Object.entries(columns)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS ask_context_sources (
      conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), brief_id TEXT NOT NULL REFERENCES briefs(id),
      PRIMARY KEY(conversation_id,brief_id));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ask_execution_tool_call ON ask_proposals(execution_id,tool_call_id) WHERE tool_call_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ask_decisions (
      actor TEXT NOT NULL REFERENCES users(id), conversation_id TEXT NOT NULL REFERENCES ask_conversations(id),
      proposal_id TEXT NOT NULL REFERENCES ask_proposals(id), request_id TEXT NOT NULL, decision TEXT NOT NULL,
      expected_version INTEGER NOT NULL, receipt_json TEXT NOT NULL, PRIMARY KEY(actor,conversation_id,request_id));`);
  });
}

export function assertAskAccess(db, userId, conversationId) {
  const row = db.prepare('SELECT * FROM ask_conversations WHERE id=? AND user_id=?').get(conversationId, userId);
  if (!row) throw fail(404, 'not_found');
  const user = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(userId);
  if (!user) throw fail(404, 'not_found');
  const brief = row.brief_id == null ? null : visibleUserBrief(db, userId, row.brief_id).brief;
  if ((row.kind === 'agent') !== (row.brief_id == null)) throw fail(500, 'ask_context_invalid');
  for (const source of db.prepare('SELECT brief_id FROM ask_context_sources WHERE conversation_id=?').all(conversationId)) {
    if (!liveBrief(db, source.brief_id, userId)) throw fail(403, 'source_access_revoked');
  }
  return { conversation: camel(row), brief, user };
}
/** Re-resolve the execution's frozen source, never a conversation's latest source. */
export function assertAskExecutionAccess(db, userId, conversationId, executionId) {
  const access = assertAskAccess(db, userId, conversationId);
  const execution = db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId);
  if (!execution) throw fail(404, 'not_found');
  if (access.conversation.kind === 'agent') {
    const agent = db.prepare('SELECT active_conversation_id,context_generation FROM ask_agents WHERE user_id=?').get(userId);
    if (!agent || agent.active_conversation_id !== conversationId || execution.context_generation !== agent.context_generation) throw fail(409, 'ask_context_inactive');
  }
  const sourceId = execution.source_brief_id ?? (access.conversation.kind === 'brief' ? access.conversation.briefId : null);
  if (sourceId == null) return { ...access, brief: null };
  if (access.conversation.kind === 'agent' && !db.prepare('SELECT 1 FROM ask_context_sources WHERE conversation_id=? AND brief_id=?').get(conversationId, sourceId)) throw fail(403, 'source_access_revoked');
  if (access.conversation.kind === 'brief' && sourceId !== access.conversation.briefId) throw fail(403, 'source_access_revoked');
  const brief = liveBrief(db, sourceId, userId);
  if (!brief) throw fail(403, 'source_access_revoked');
  return { ...access, brief };
}

export function getAskConversation(db, userId, briefId) {
  return atomic(db, () => {
    visibleUserBrief(db, userId, briefId);
    const t = stamp();
    db.prepare('INSERT INTO ask_conversations(id,user_id,brief_id,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id,brief_id) DO NOTHING').run(key('aconv'), userId, briefId, t, t);
    return camel(db.prepare('SELECT * FROM ask_conversations WHERE user_id=? AND brief_id=?').get(userId, briefId));
  });
}
function addMessage(db, conversationId, { executionId = null, role, text, status = 'completed', kind = 'text', proposalId = null, decision = null, segmentSeq = null, isFinal = null }) {
  if (!['user', 'assistant', 'system'].includes(role) || typeof text !== 'string') throw fail(400, 'invalid_message');
  if ((segmentSeq !== null && (!Number.isSafeInteger(segmentSeq) || segmentSeq < 0)) || ![null, true, false, 0, 1].includes(isFinal)) throw fail(400, 'invalid_message_segment');
  checkExecutionScope(db, conversationId, executionId);
  const seq = db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM ask_messages WHERE conversation_id=?').get(conversationId).seq;
  const id = key('amsg'), t = stamp();
  db.prepare('INSERT INTO ask_messages(id,conversation_id,execution_id,seq,role,text,status,created_at,kind,proposal_id,decision,segment_seq,is_final) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, conversationId, executionId, seq, role, text, status, t, kind, proposalId, decision, segmentSeq, isFinal == null ? null : Number(isFinal));
  db.prepare('UPDATE ask_conversations SET updated_at=? WHERE id=?').run(t, conversationId);
  return camel(db.prepare('SELECT * FROM ask_messages WHERE id=?').get(id));
}
function addEvent(db, conversationId, executionId, type, payload) {
  checkExecutionScope(db, conversationId, executionId);
  const result = db.prepare('INSERT INTO ask_events(conversation_id,execution_id,type,payload_json,created_at) VALUES(?,?,?,?,?)').run(conversationId, executionId, type, JSON.stringify(payload ?? {}), stamp());
  return eventDto(db.prepare('SELECT * FROM ask_events WHERE id=?').get(result.lastInsertRowid));
}
/** TRUSTED INTERNAL ONLY. Never expose these append helpers as actor-authenticated routes.
 * Model replies must use finishAskExecution, not an append-then-complete sequence. */
export function appendAskMessage(db, conversationId, input) {
  return atomic(db, () => { ownedAccess(db, conversationId); return addMessage(db, conversationId, input); });
}
/** TRUSTED INTERNAL ONLY; the caller must have authorized the current worker/action. */
export function appendAskEvent(db, conversationId, executionId, type, payload) {
  return atomic(db, () => { ownedAccess(db, conversationId); return addEvent(db, conversationId, executionId, type, payload); });
}
export function enqueueAskMessage(db, userId, briefId, { message, requestId } = {}) {
  if (typeof message !== 'string' || !message.trim() || message.length > 20000) throw fail(400, 'invalid_message');
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) throw fail(400, 'invalid_request_id');
  return atomic(db, () => {
    const conversation = getAskConversation(db, userId, briefId);
    const old = db.prepare('SELECT * FROM ask_executions WHERE conversation_id=? AND request_id=?').get(conversation.id, requestId);
    if (old) {
      const oldMessage = db.prepare('SELECT * FROM ask_messages WHERE id=?').get(old.message_id);
      if (oldMessage.text !== message) throw fail(409, 'request_id_conflict');
      return { conversation, execution: executionDto(old), message: camel(oldMessage), reused: true };
    }
    const count = db.prepare("SELECT count(*) AS n FROM ask_executions e JOIN ask_conversations c ON c.id=e.conversation_id WHERE c.user_id=? AND e.status='queued'").get(userId).n;
    if (count >= 20) throw fail(429, 'queue_full');
    const msg = addMessage(db, conversation.id, { role: 'user', text: message });
    const id = key('aexec'), t = stamp();
    db.prepare("INSERT INTO ask_executions(id,conversation_id,message_id,request_id,status,created_at,updated_at,source_brief_id) VALUES(?,?,?,?,'queued',?,?,?)").run(id, conversation.id, msg.id, requestId, t, t, briefId);
    db.prepare('UPDATE ask_messages SET execution_id=? WHERE id=?').run(id, msg.id);
    msg.executionId = id;
    const execution = executionDto(executionRow(db, id));
    addEvent(db, conversation.id, id, 'execution.queued', { execution, message: msg });
    return { conversation, execution, message: msg, reused: false };
  });
}

function cursor(value, fallback = 0) { return Number.isSafeInteger(value) && value >= 0 ? value : fallback; }
/** `after` is the event id; messageAfter is an independent message seq cursor.
 * Every list has a separate numeric next* cursor and hasMore flag; limit is capped at 100. */
export function readAskConversation(db, userId, briefId, options = {}) {
  return atomic(db, () => readContext(db, userId, getAskConversation(db, userId, briefId).id, options, 2));
}
export function readAskContext(db, userId, conversationId, options = {}) {
  return atomic(db, () => readContext(db, userId, conversationId, options, 3));
}
function readContext(db, userId, conversationId, options, protocolVersion) {
    const { conversation } = assertAskAccess(db, userId, conversationId);
    const limit = Math.max(1, Math.min(100, cursor(options.limit, 100)));
    const page = (table, column, after, dto) => {
      const rows = db.prepare(`SELECT rowid AS _cursor,* FROM ${table} WHERE conversation_id=? AND ${column}>? ORDER BY ${column} LIMIT ?`).all(conversation.id, cursor(after), limit + 1);
      const more = rows.length > limit;
      const items = rows.slice(0, limit).map(row => { const { _cursor, ...data } = row; return dto(data); });
      const last = rows[Math.min(rows.length, limit) - 1];
      return { items, more, next: last ? (column === 'rowid' ? last._cursor : last[column]) : cursor(after) };
    };
    const messages = page('ask_messages', 'seq', options.messageAfter ?? options.afterSeq, camel);
    const events = page('ask_events', 'id', options.after, eventDto);
    const executions = page('ask_executions', 'rowid', options.executionAfter, executionDto);
    const activities = page('ask_activities', 'rowid', options.activityAfter, row => {
      const { args_json, result_json, ...rest } = row;
      return { ...camel(rest), args: json(args_json, {}), result: json(result_json, {}) };
    });
    const proposals = page('ask_proposals', 'rowid', options.proposalAfter, askProposalDto);
    const artifacts = page('ask_artifacts', 'rowid', options.artifactAfter, row => {
      const { path, ...safe } = row; return camel(safe);
    });
    return {
      protocolVersion, capabilities: { approvalContinuation: true, askPromptEditable: true, ...(protocolVersion === 3 ? { persistentAgent: true, contextSnapshots: true, messageSegments: true } : {}) },
      conversation, messages: messages.items, events: events.items, executions: executions.items,
      activities: activities.items, proposals: proposals.items, artifacts: artifacts.items,
      nextEventId: events.next, nextMessageSeq: messages.next,
      nextExecutionCursor: executions.next, nextActivityCursor: activities.next,
      nextProposalCursor: proposals.next, nextArtifactCursor: artifacts.next,
      hasMore: { messages: messages.more, events: events.more, executions: executions.more,
        activities: activities.more, proposals: proposals.more, artifacts: artifacts.more },
    };
}
function markTerminal(db, row, status, error = null) {
  const t = stamp();
  db.prepare('UPDATE ask_executions SET status=?,error=?,worker_token=NULL,lease_until=NULL,updated_at=? WHERE id=?').run(status, error, t, row.id);
  db.prepare("UPDATE ask_activities SET status=?,finished_at=? WHERE execution_id=? AND status IN ('running','waiting_approval')").run(status === 'completed' ? 'completed' : status, t, row.id);
  if(status !== 'completed') {
    for(const proposal of db.prepare("SELECT id FROM ask_proposals WHERE execution_id=? AND status='pending'").all(row.id)) {
      db.prepare("UPDATE ask_proposals SET status='invalidated',action_status='skipped',result_json=?,decided_at=?,version=version+1 WHERE id=? AND status='pending'").run(JSON.stringify({decision:null,status:'skipped',reason:'execution_stopped',result:null}),t,proposal.id);
      addEvent(db,row.conversation_id,row.id,'proposal.invalidated',{proposalId:proposal.id,status:'invalidated',code:'execution_stopped'});
    }
  }
  if (status !== 'completed') {
    for (const proposal of db.prepare("SELECT * FROM ask_proposals WHERE execution_id=? AND decision IS NOT NULL AND applied_at IS NULL").all(row.id)) {
      const result = { decision: proposal.decision, status: 'skipped', reason: 'execution_stopped', result: null };
      db.prepare("UPDATE ask_proposals SET action_status='skipped',result_json=?,applied_at=?,version=version+1 WHERE id=? AND applied_at IS NULL").run(JSON.stringify(result), t, proposal.id);
      addEvent(db, row.conversation_id, row.id, 'approval.action_skipped', { proposal: askProposalDto(db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(proposal.id)) });
    }
  }
  addEvent(db, row.conversation_id, row.id, `execution.${status}`, { executionId: row.id, status, error });
}
function canAccessExecution(db, row) {
  try {
    const owner = db.prepare('SELECT user_id FROM ask_conversations WHERE id=?').get(row.conversation_id);
    if (!owner) return false;
    assertAskExecutionAccess(db, owner.user_id, row.conversation_id, row.id); return true;
  } catch (error) { if (['not_found', 'source_access_revoked', 'ask_context_inactive'].includes(error.code)) return false; throw error; }
}
function validLease(row) { return row.lease_until && Number.isFinite(Date.parse(row.lease_until)) && Date.parse(row.lease_until) > Date.now(); }
function leaseDuration(value) { return Number.isFinite(value) && value > 0 ? value : 30000; }
/** Trusted worker API. Returns a raw snake_case row; all actor-facing DTOs are camelCase.
 * The owner userId comes ONLY from the persisted conversation, never from worker input. */
export function claimAskExecution(db, workerToken, { leaseMs = 30000, maxActive = 2, maxGlobalActive } = {}) {
  if (typeof workerToken !== 'string' || !workerToken) throw fail(400, 'invalid_worker_token');
  const cap = maxGlobalActive ?? maxActive;
  if (!Number.isSafeInteger(cap) || cap < 1) throw fail(400, 'invalid_max_active');
  return atomic(db, () => {
    // Expired work is interrupted, not replayed: tools may have already mutated external state.
    for (const row of db.prepare("SELECT * FROM ask_executions WHERE status='running'").all()) {
      if (!validLease(row)) markTerminal(db, row, row.cancel_requested_at ? 'cancelled' : 'failed', row.cancel_requested_at ? null : 'interrupted');
      else if (!canAccessExecution(db, row)) markTerminal(db, row, 'failed', 'access_revoked');
    }
    for (const row of db.prepare("SELECT * FROM ask_executions WHERE status='waiting_approval'").all()) {
      if (row.cancel_requested_at) { markTerminal(db, row, 'cancelled'); continue; }
      if (!canAccessExecution(db, row)) { markTerminal(db, row, 'failed', 'access_revoked'); continue; }
      const proposal = db.prepare('SELECT * FROM ask_proposals WHERE id=? AND execution_id=?').get(row.waiting_request_id, row.id);
      if (!proposal) { markTerminal(db, row, 'failed', 'approval_missing'); continue; }
      if (!Number.isFinite(Date.parse(proposal.expires_at)) || Date.parse(proposal.expires_at) <= Date.now()) {
        const result = { decision: null, status: 'skipped', reason: 'proposal_expired', result: null };
        db.prepare("UPDATE ask_proposals SET status='expired',action_status='skipped',result_json=?,version=version+1 WHERE id=? AND status='pending'").run(JSON.stringify(result), proposal.id);
        addEvent(db, row.conversation_id, row.id, 'approval.action_skipped', { proposal: askProposalDto(db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(proposal.id)) });
        db.prepare("UPDATE ask_executions SET status='queued',resume_reason='approval_expired',updated_at=? WHERE id=?").run(stamp(), row.id);
        addEvent(db, row.conversation_id, row.id, 'execution.resumed', { execution: executionDto(executionRow(db, row.id)), resumeReason: 'approval_expired' });
      }
    }
    // Fail revoked queued work even when the active cap is full; it must not poison FIFO.
    const candidates = [];
    for (const row of db.prepare("SELECT * FROM ask_executions WHERE status='queued' ORDER BY rowid").all()) {
      if (!canAccessExecution(db, row)) markTerminal(db, row, 'failed', 'access_revoked');
      else if (row.cancel_requested_at) markTerminal(db, row, 'cancelled');
      else candidates.push(row);
    }
    if (db.prepare("SELECT count(*) AS n FROM ask_executions WHERE status='running'").get().n >= cap) return null;
    for (const row of candidates) {
      if (db.prepare("SELECT 1 FROM ask_executions WHERE conversation_id=? AND status IN ('running','waiting_approval')").get(row.conversation_id)) continue;
      const t = stamp(), lease = new Date(Date.now() + leaseDuration(leaseMs)).toISOString();
      db.prepare("UPDATE ask_executions SET status='running',worker_token=?,lease_until=?,updated_at=? WHERE id=? AND status='queued'").run(workerToken, lease, t, row.id);
      addEvent(db, row.conversation_id, row.id, 'execution.running', { executionId: row.id, status: 'running' });
      return executionRow(db, row.id);
    }
    return null;
  });
}
export function heartbeatAskExecution(db, id, workerToken, leaseMs = 30000) {
  return atomic(db, () => {
    const row = executionRow(db, id);
    if (!row || row.status !== 'running' || !workerToken || row.worker_token !== workerToken || !validLease(row)) return false;
    if (!canAccessExecution(db, row) || row.cancel_requested_at) return false;
    db.prepare('UPDATE ask_executions SET lease_until=?,updated_at=? WHERE id=?').run(new Date(Date.now() + leaseDuration(leaseMs)).toISOString(), stamp(), id);
    return true;
  });
}
export function requestAskCancellation(db, userId, conversationId, executionId) {
  return atomic(db, () => {
    assertAskAccess(db, userId, conversationId);
    const row = db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId);
    if (!row) throw fail(404, 'not_found');
    if (!terminal.has(row.status) && !row.cancel_requested_at) {
      const t = stamp();
      db.prepare('UPDATE ask_executions SET cancel_requested_at=?,updated_at=? WHERE id=?').run(t, t, row.id);
      if (['queued', 'waiting_approval'].includes(row.status)) markTerminal(db, row, 'cancelled');
      else addEvent(db, conversationId, row.id, 'execution.cancel_requested', { executionId: row.id, cancelRequestedAt: t });
    }
    return executionDto(executionRow(db, executionId));
  });
}
/** Atomically publishes an answer ONLY with current ownership, lease, visibility and no cancel.
 * Returns true when this owner terminalized its execution (including a requested cancel),
 * false for stale/expired/non-owner work. Failed/cancelled calls never store assistantText.
 * `transcript` must already be sanitized by the trusted runtime; never return it in snapshots. */
export function finishAskExecution(db, id, workerToken, { status = 'completed', error = null, assistantText, transcript = [] } = {}) {
  if (!terminal.has(status)) throw fail(400, 'invalid_execution_status');
  return atomic(db, () => {
    const row = executionRow(db, id);
    if (!row || row.status !== 'running' || !workerToken || row.worker_token !== workerToken) return false;
    if (!validLease(row)) {
      markTerminal(db, row, row.cancel_requested_at ? 'cancelled' : 'failed', row.cancel_requested_at ? null : 'interrupted');
      return false;
    }
    const allowed = canAccessExecution(db, row);
    if (row.cancel_requested_at) status = 'cancelled';
    else if (!allowed) { status = 'failed'; error = 'access_revoked'; }
    // Do not persist arbitrary exception/SDK strings: these routinely contain URLs or keys.
    const safeError = status === 'failed' ? (error === 'access_revoked' ? 'access_revoked' : 'execution_failed') : null;
    if (status === 'completed' && assistantText !== undefined) {
      if (typeof assistantText !== 'string') throw fail(400, 'invalid_assistant_text');
      const segmentSeq = db.prepare('SELECT COALESCE(MAX(segment_seq),0)+1 AS seq FROM ask_messages WHERE execution_id=?').get(id).seq;
      const message = addMessage(db, row.conversation_id, { executionId: id, role: 'assistant', text: assistantText, segmentSeq, isFinal: true });
      addEvent(db, row.conversation_id, id, 'message.created', { message });
    }
    if (allowed && status !== 'cancelled') {
      if (!Array.isArray(transcript)) throw fail(400, 'invalid_transcript');
      db.prepare('INSERT INTO ask_transcripts(execution_id,messages_json) VALUES(?,?) ON CONFLICT(execution_id) DO UPDATE SET messages_json=excluded.messages_json').run(id, JSON.stringify(transcript));
    }
    markTerminal(db, row, status, safeError);
    return true;
  });
}
export function completeAskExecution(db, id, workerToken, options = {}) {
  // Compatibility for worker failures/no-answer completions; never publishes a message.
  const { status = 'completed', error = null, transcript = [] } = options;
  return finishAskExecution(db, id, workerToken, { status, error, transcript });
}

/** Safe actor DTO: never serialize baseline, worker secrets, or checkpoint. */
export function askProposalDto(row) {
  if (!row) return null;
  const preview = json(row.baseline_json, {})?.preview || null;
  return { id: row.id, conversationId: row.conversation_id, executionId: row.execution_id,
    toolCallId: row.tool_call_id ?? null, operation: row.operation, payload: json(row.payload_json, {}), preview,
    summary: row.summary || null, target: preview?.target || null,
    effects: json(row.effects_json, []), warnings: json(row.warnings_json, []), version: row.version ?? 1,
    status: row.status, decision: row.decision ?? null, actionStatus: row.action_status || 'not_started',
    result: json(row.result_json), expiresAt: row.expires_at, createdAt: row.created_at,
    decidedAt: row.decided_at, appliedAt: row.applied_at ?? null };
}

export function pauseAskExecution(db, id, workerToken, { proposalId, toolCallId, checkpoint } = {}) {
  return atomic(db, () => {
    const row = executionRow(db, id);
    if (!row || row.status !== 'running' || !workerToken || row.worker_token !== workerToken || !validLease(row) || row.cancel_requested_at || !canAccessExecution(db, row)) return false;
    const proposal = db.prepare("SELECT * FROM ask_proposals WHERE id=? AND execution_id=? AND conversation_id=? AND status='pending' AND tool_call_id=?").get(proposalId, id, row.conversation_id, toolCallId);
    if (!proposal || !Array.isArray(checkpoint) || !checkpoint.some(m => m?.role === 'assistant' && Array.isArray(m.content) && m.content.some(c => c?.type === 'toolCall' && c.id === toolCallId && c.name === 'propose_action'))) throw fail(409, 'invalid_approval_checkpoint');
    db.prepare("UPDATE ask_executions SET status='waiting_approval',waiting_request_id=?,resume_reason=NULL,checkpoint_json=?,worker_token=NULL,lease_until=NULL,updated_at=? WHERE id=?").run(proposalId, JSON.stringify(checkpoint), stamp(), id);
    addEvent(db, row.conversation_id, id, 'execution.waiting_approval', { execution: executionDto(executionRow(db, id)) });
    return true;
  });
}
export function getAskCheckpoint(db, id, workerToken) {
  const row = executionRow(db, id);
  if (!row || row.status !== 'running' || !workerToken || row.worker_token !== workerToken || !validLease(row) || row.cancel_requested_at || !canAccessExecution(db, row)) throw fail(409, 'execution_not_active');
  return json(row.checkpoint_json, []);
}
