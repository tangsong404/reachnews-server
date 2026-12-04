/** Explicit actor-only context lifecycle. No model tool imports this module.
 * Snapshot content is immutable; restoring never copies runnable execution state.
 * All fences, ACL checks, bounded synchronous filesystem I/O and activation share
 * one BEGIN IMMEDIATE lock. Files abandoned by a rollback stay private/inactive. */
import {randomUUID} from 'node:crypto';
import {getAskAgent, createGenericAskContext, readAskContext, ensureAskAgentSchema} from './ask-agent-store.mjs';
import {assertAskAccess} from './ask-store.mjs';
import {liveBrief} from './domain.mjs';
import {askWorkspacePath, askSnapshotPath, hashSnapshotBytes, readSnapshotTree, writeSnapshotTree, verifySnapshotTree} from './ask-context-snapshot-files.mjs';

const now = () => new Date().toISOString();
const fail = (status, code) => Object.assign(new Error(code), {status, code});
const parse = (text, fallback = null) => {try { return JSON.parse(text); } catch { return fallback; }};
const camel = row => Object.fromEntries(Object.entries(row).map(([k,v]) => [k.replace(/_([a-z])/g, (_,c) => c.toUpperCase()),v]));
function atomic(db, fn) {
  // Entry points require their own writer transaction, not a deferred outer lock.
  if (db.isTransaction) throw fail(409, 'snapshot_transaction_active');
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function ensureAskContextSnapshotSchema(db) {
  ensureAskAgentSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS ask_context_snapshots (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES ask_agents(id), user_id TEXT NOT NULL REFERENCES users(id),
    conversation_id TEXT NOT NULL REFERENCES ask_conversations(id), name TEXT NOT NULL, created_at TEXT NOT NULL,
    manifest_json TEXT NOT NULL, content_json TEXT NOT NULL, source_ids_json TEXT NOT NULL, digest TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_ask_context_snapshots_owner ON ask_context_snapshots(user_id,agent_id,id);
  CREATE TABLE IF NOT EXISTS ask_context_snapshot_requests (
    agent_id TEXT NOT NULL REFERENCES ask_agents(id), request_id TEXT NOT NULL, params_hash TEXT NOT NULL,
    response_json TEXT NOT NULL, PRIMARY KEY(agent_id,request_id));
  CREATE TABLE IF NOT EXISTS ask_restored_context (
    conversation_id TEXT PRIMARY KEY REFERENCES ask_conversations(id), snapshot_id TEXT NOT NULL REFERENCES ask_context_snapshots(id),
    content_json TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS ask_snapshot_immutable_update BEFORE UPDATE ON ask_context_snapshots BEGIN SELECT RAISE(ABORT,'snapshot immutable'); END;
  CREATE TRIGGER IF NOT EXISTS ask_snapshot_immutable_delete BEFORE DELETE ON ask_context_snapshots BEGIN SELECT RAISE(ABORT,'snapshot immutable'); END;`);
}
function owner(db, userId) { return getAskAgent(db, userId); }
function active(db, agent, expectedConversationId) {
  if (typeof expectedConversationId !== 'string' || !expectedConversationId) throw fail(400, 'expected_conversation_required');
  if (agent.activeConversationId !== expectedConversationId) throw fail(409, 'context_changed');
  const conv = db.prepare("SELECT * FROM ask_conversations WHERE id=? AND user_id=? AND kind='agent'").get(expectedConversationId, agent.userId);
  if (!conv) throw fail(409, 'context_changed');
  if (db.prepare("SELECT 1 FROM ask_executions WHERE conversation_id=? AND status IN ('queued','running','waiting_approval','waiting') LIMIT 1").get(conv.id)) throw fail(409, 'context_busy');
  return camel(conv);
}
function sourceIds(db, conversationId) {
  return db.prepare('SELECT brief_id FROM ask_context_sources WHERE conversation_id=? ORDER BY brief_id').all(conversationId).map(r => r.brief_id);
}
function validateSources(db, userId, ids) {
  const user = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(userId);
  if (!user) throw fail(404, 'not_found');
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw fail(409,'snapshot_integrity_failed');
  for (const id of ids) if (!liveBrief(db,id,userId)) throw fail(403,'source_access_revoked');
}
const forbidden = /thinking|reasoning|provider|api.?key|token|secret|password|credential|authorization|cookie|signature|checkpoint|lease|tool.?calls?/i;
function safeValue(value, depth = 0) {
  if (depth > 16) return null;
  if (Array.isArray(value)) return value.map(v => safeValue(v,depth+1)).filter(v => v !== null);
  if (value && typeof value === 'object' && typeof value.type === 'string' && forbidden.test(value.type)) return null;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !forbidden.test(k) && k !== '__proto__' && k !== 'constructor').map(([k,v]) => [k,safeValue(v,depth+1)]));
  return value;
}
function safeTranscript(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(message => {
    if (!['user','assistant','toolResult'].includes(message?.role)) return [];
    const content = typeof message.content === 'string' ? [{type:'text',text:message.content}] : (Array.isArray(message.content) ? message.content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => ({type:'text',text:c.text})) : []);
    return content.length ? [{role:message.role,content}] : [];
  });
}
function contentFor(db, userId, conversationId) {
  // Invoke the supported actor reader first; raw SQL below deliberately projects
  // only durable public fields, independent of its 100-row pagination defaults.
  readAskContext(db,userId,conversationId,{limit:1});
  const messages = db.prepare('SELECT id,seq,role,text,status,kind,created_at FROM ask_messages WHERE conversation_id=? ORDER BY seq').all(conversationId).filter(m => ['user','assistant','system'].includes(m.role) && !/thinking|reasoning/i.test(m.kind)).map(camel);
  const safeTools = new Set(['get_brief','read_item','read_file','write_file','list_files','present_file','web_search']);
  const activities = db.prepare('SELECT tool_name,title,status,args_json,result_json,created_at,finished_at FROM ask_activities WHERE conversation_id=? ORDER BY rowid').all(conversationId).filter(r => safeTools.has(r.tool_name) && r.status === 'completed').map(r => safeValue({toolName:r.tool_name,title:r.title,status:r.status,args:parse(r.args_json,{}),result:parse(r.result_json,{}),createdAt:r.created_at,finishedAt:r.finished_at}));
  const auditReceipts = db.prepare('SELECT id,operation,summary,status,decision,action_status,result_json,created_at,decided_at,applied_at FROM ask_proposals WHERE conversation_id=? ORDER BY rowid').all(conversationId).map(r => ({...safeValue({...camel(r),result:parse(r.result_json)}),resultJson:undefined,readOnly:true}));
  const transcript = db.prepare('SELECT t.messages_json FROM ask_transcripts t JOIN ask_executions e ON e.id=t.execution_id WHERE e.conversation_id=? ORDER BY e.rowid').all(conversationId).flatMap(r => safeTranscript(parse(r.messages_json,[])));
  const inheritedRow = db.prepare('SELECT snapshot_id,content_json FROM ask_restored_context WHERE conversation_id=?').get(conversationId);
  const inherited = inheritedRow ? safeValue(parse(inheritedRow.content_json,{})) : {};
  const eventHighWater = db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM ask_events WHERE conversation_id=?').get(conversationId).n;
  return {version:1,messages,activities:[...(inherited.activities||[]),...activities],auditReceipts:[...(inherited.auditReceipts||[]),...auditReceipts],transcript:[...(inherited.transcript||[]),...transcript],
    origins:[...(inherited.origins||[]),...(inheritedRow?[{snapshotId:inheritedRow.snapshot_id,eventHighWater:inherited.eventHighWater}]:[])],eventHighWater,readOnly:true};
}
function artifactsFor(db, conversationId, tree) {
  return db.prepare('SELECT id,path,name,mime,bytes,created_at FROM ask_artifacts WHERE conversation_id=? ORDER BY rowid').all(conversationId).map(r => {
    // Only the known immutable internal layout is accepted. A DB row is not an
    // authority to read arbitrary files, nor a mutable original model path.
    if (!/^\.artifacts\/[0-9a-f-]{36}\.txt$/.test(r.path)) throw fail(409,'snapshot_files_invalid');
    const entry = tree.manifest.find(e => e.path === r.path && e.type === 'file');
    if (!entry || entry.bytes !== r.bytes) throw fail(409,'snapshot_files_invalid');
    return {id:r.id,path:r.path,name:r.name,mime:r.mime,bytes:r.bytes,createdAt:r.created_at};
  });
}
function snapshotRow(db, userId, id, agent) {
  if (typeof id!=='string'||!/^asnap_[0-9a-f-]{36}$/.test(id)) throw fail(404,'not_found');
  const row = db.prepare('SELECT * FROM ask_context_snapshots WHERE id=? AND user_id=? AND agent_id=?').get(id,userId,agent.id);
  if (!row) throw fail(404,'not_found');
  return row;
}
function metadata(db, userId, row) {
  let available = true;
  try { validateSources(db,userId,parse(row.source_ids_json)); }
  catch (error) { if (error.code !== 'source_access_revoked') throw error; available = false; }
  const manifest = parse(row.manifest_json,[]);
  return {id:row.id,name:row.name,createdAt:row.created_at,available,status:available?'available':'restricted',fileCount:manifest.filter(e => e.type==='file').length,bytes:manifest.reduce((n,e) => n+(e.bytes||0),0),readOnly:true};
}
function freeze(db, userId, agent, conversation, name, prepared = null) {
  assertAskAccess(db,userId,conversation.id);
  const tree = prepared?.tree || readSnapshotTree(askWorkspacePath(conversation.id),{allowMissing:true});
  const content = prepared?.content || contentFor(db,userId,conversation.id);
  content.artifacts = artifactsFor(db,conversation.id,tree);
  const ids = sourceIds(db,conversation.id), id = `asnap_${randomUUID()}`, created = now();
  const manifestJson=JSON.stringify(tree.manifest),contentJson=JSON.stringify(content),sourceJson=JSON.stringify(ids);
  if (Buffer.byteLength(contentJson)>20*1024*1024) throw fail(413,'snapshot_context_too_large');
  const digest=hashSnapshotBytes(JSON.stringify([manifestJson,contentJson,sourceJson]));
  writeSnapshotTree(askSnapshotPath(id),tree,{immutable:true});
  assertAskAccess(db,userId,conversation.id);
  db.prepare('INSERT INTO ask_context_snapshots(id,agent_id,user_id,conversation_id,name,created_at,manifest_json,content_json,source_ids_json,digest) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,agent.id,userId,conversation.id,name,created,manifestJson,contentJson,sourceJson,digest);
  return metadata(db,userId,snapshotRow(db,userId,id,agent));
}
function request(db,userId,input,operation,snapshotId,fn) {
  const allowed=['requestId','expectedConversationId',...(['save','archive'].includes(operation)?['name','action']:[])];
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(k=>!allowed.includes(k))) throw fail(400,'invalid_snapshot_input');
  if (typeof input.requestId!=='string'||!input.requestId.trim()||input.requestId.length>128) throw fail(400,'invalid_request_id');
  if (typeof input.expectedConversationId!=='string'||!input.expectedConversationId) throw fail(400,'expected_conversation_required');
  const name=input.name??'';
  if (typeof name!=='string'||name.length>240||/[\p{Cc}\p{Cf}]/u.test(name)) throw fail(400,'invalid_snapshot_name');
  ensureAskContextSnapshotSchema(db);
  return atomic(db,()=>{
    const agent=owner(db,userId), paramsHash=hashSnapshotBytes(JSON.stringify({operation,snapshotId:snapshotId??null,expectedConversationId:input.expectedConversationId,name}));
    const old=db.prepare('SELECT * FROM ask_context_snapshot_requests WHERE agent_id=? AND request_id=?').get(agent.id,input.requestId);
    if(old){
      if(old.params_hash!==paramsHash) throw fail(409,'request_id_conflict');
      const result=parse(old.response_json);
      // Replays never reactivate an old context or disclose revoked snapshot data.
      if(result.snapshot) result.snapshot=metadata(db,userId,snapshotRow(db,userId,result.snapshot.id,agent));
      return {...result,agent,reused:true};
    }
    const conversation=active(db,agent,input.expectedConversationId);
    const result=fn({agent,conversation,name});
    const response={...result,agent:owner(db,userId),reused:false};
    db.prepare('INSERT INTO ask_context_snapshot_requests(agent_id,request_id,params_hash,response_json) VALUES(?,?,?,?)').run(agent.id,input.requestId,paramsHash,JSON.stringify(response));
    return response;
  });
}
function activate(db,agent,conversation,next) {
  const t=now();
  const changed=db.prepare('UPDATE ask_agents SET active_conversation_id=?,context_generation=context_generation+1,updated_at=? WHERE id=? AND user_id=? AND active_conversation_id=?').run(next.id,t,agent.id,agent.userId,conversation.id);
  if(changed.changes!==1) throw fail(409,'context_changed');
  db.prepare('INSERT INTO ask_events(conversation_id,execution_id,type,payload_json,created_at) VALUES(?,NULL,?,?,?)').run(next.id,'context.activated',JSON.stringify({conversationId:next.id,previousConversationId:conversation.id}),t);
  return next;
}
export function saveAskContext(db,userId,input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw fail(400,'invalid_snapshot_input');
  const action=input.action??'save';
  if(!['save','archive'].includes(action)) throw fail(400,'invalid_snapshot_action');
  return request(db,userId,input,action,null,({agent,conversation,name})=>{
    const snapshot=freeze(db,userId,agent,conversation,name);
    const next=action==='archive'?activate(db,agent,conversation,createGenericAskContext(db,userId)):conversation;
    return {snapshot,conversation:next};
  });
}
export function clearAskContext(db,userId,input={}) {
  return request(db,userId,input,'clear',null,({agent,conversation})=>({conversation:activate(db,agent,conversation,createGenericAskContext(db,userId))}));
}
export function restoreAskContext(db,userId,snapshotId,input={}) {
  return request(db,userId,input,'restore',snapshotId,({agent,conversation})=>{
    assertAskAccess(db,userId,conversation.id);
    const row=snapshotRow(db,userId,snapshotId,agent),ids=parse(row.source_ids_json);
    validateSources(db,userId,ids);
    // Check the pinned dependency set live, not the source conversation's later
    // additions: continuing after SAVE must not mutate an older snapshot's ACL.
    if(hashSnapshotBytes(JSON.stringify([row.manifest_json,row.content_json,row.source_ids_json]))!==row.digest) throw fail(409,'snapshot_integrity_failed');
    const tree=verifySnapshotTree(askSnapshotPath(row.id),parse(row.manifest_json,[])),content=parse(row.content_json);
    if(!content||content.version!==1) throw fail(409,'snapshot_integrity_failed');
    const current={tree:readSnapshotTree(askWorkspacePath(conversation.id),{allowMissing:true}),content:contentFor(db,userId,conversation.id)};
    const nonempty=current.tree.manifest.length||current.content.messages.length||current.content.activities.length||current.content.auditReceipts.length||current.content.transcript.length||current.content.origins.length;
    const safety=nonempty?freeze(db,userId,agent,conversation,'Before restore',current):null;
    const next=createGenericAskContext(db,userId),t=now();
    for(const id of ids) db.prepare('INSERT INTO ask_context_sources(conversation_id,brief_id) VALUES(?,?)').run(next.id,id);
    assertAskAccess(db,userId,next.id);
    writeSnapshotTree(askWorkspacePath(next.id),tree);
    let seq=0;
    for(const message of content.messages) {
      // Even approval bubbles become inert historical text, never live decisions.
      db.prepare("INSERT INTO ask_messages(id,conversation_id,execution_id,seq,role,text,status,created_at,kind,proposal_id,decision) VALUES(?,?,NULL,?,?,?,'completed',?,'text',NULL,NULL)").run(`amsg_${randomUUID()}`,next.id,++seq,message.role,message.text,t);
    }
    for(const artifact of content.artifacts||[]) {
      const entry=tree.manifest.find(e=>e.path===artifact.path&&e.type==='file');
      if(!entry||entry.bytes!==artifact.bytes||!/^\.artifacts\/[0-9a-f-]{36}\.txt$/.test(artifact.path)) throw fail(409,'snapshot_files_invalid');
      db.prepare('INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES(?,?,NULL,?,?,?,?,?)').run(randomUUID(),next.id,artifact.path,artifact.name,artifact.mime,artifact.bytes,t);
    }
    db.prepare('INSERT INTO ask_restored_context(conversation_id,snapshot_id,content_json) VALUES(?,?,?)').run(next.id,row.id,JSON.stringify({...content,messages:undefined,artifacts:undefined,readOnly:true}));
    // Final fence under the same lock that excludes all competing claims/writes.
    active(db,agent,conversation.id); assertAskAccess(db,userId,next.id);
    activate(db,agent,conversation,next);
    return {snapshot:metadata(db,userId,row),conversation:next,safetySnapshotId:safety?.id??null};
  });
}
export function listAskContextSnapshots(db,userId,{after,limit=50}={}) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||(after!==undefined&&typeof after!=='string')) throw fail(400,'invalid_snapshot_cursor');
  ensureAskContextSnapshotSchema(db);
  return atomic(db,()=>{
    const agent=owner(db,userId);
    const rows=db.prepare('SELECT * FROM ask_context_snapshots WHERE user_id=? AND agent_id=? AND id>? ORDER BY id LIMIT ?').all(userId,agent.id,after??'',limit+1);
    const items=rows.slice(0,limit).map(row=>metadata(db,userId,row));
    return {items,hasMore:rows.length>limit,nextCursor:rows.length>limit?items.at(-1).id:null};
  });
}
export function getAskContextSnapshot(db,userId,snapshotId) {
  ensureAskContextSnapshotSchema(db);
  return atomic(db,()=>{
    const agent=owner(db,userId),row=snapshotRow(db,userId,snapshotId,agent);
    validateSources(db,userId,parse(row.source_ids_json));
    if(hashSnapshotBytes(JSON.stringify([row.manifest_json,row.content_json,row.source_ids_json]))!==row.digest) throw fail(409,'snapshot_integrity_failed');
    verifySnapshotTree(askSnapshotPath(row.id),parse(row.manifest_json,[]));
    return {...metadata(db,userId,row),files:parse(row.manifest_json,[]),...parse(row.content_json),readOnly:true};
  });
}
/** Runtime memory only: historical evidence/receipts are data, never tool calls. */
export function readRestoredAskContext(db,userId,conversationId) {
  assertAskAccess(db,userId,conversationId);
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ask_restored_context'").get();
  if(!exists) return null;
  const row=db.prepare('SELECT content_json FROM ask_restored_context WHERE conversation_id=?').get(conversationId);
  return row?{...parse(row.content_json,{}),readOnly:true}:null;
}
