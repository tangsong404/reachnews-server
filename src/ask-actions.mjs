import { createHash } from 'node:crypto';
import { id, now } from './db.mjs';
import { ensureAskSchema, assertAskAccess, assertAskExecutionAccess, pauseAskExecution, askProposalDto, appendAskMessage } from './ask-store.mjs';
import { createChannel, updateChannelCollection, softDeleteChannel, subscribeChannel, unsubscribeChannel, ownedChannelCount } from './domain.mjs';
import { channelLimit } from './plans.mjs';
import { collectorCapability, collectorSkillStatus } from './collector-skills.mjs';
import { briefConnectors } from './brief-connectors.mjs';

const OPERATIONS = new Set(['channel.create', 'channel.edit', 'channel.delete', 'channel.subscribe', 'channel.unsubscribe', 'follow.create', 'follow.cancel']);
const DAYS = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const fail = (code = 'invalid_input', status = 400) => Object.assign(new Error(code === 'not_found' ? '对象不存在或不可访问' : '操作无效，请刷新后重试'), { code, status });
const parse = (value, fallback = null) => { try { return JSON.parse(value); } catch { return fallback; } };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function text(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || (required && !value.trim())) throw fail();
  return value;
}
function identifier(value) { return text(value, 128, true); }
function schedule(value) {
  if (!object(value)) throw fail();
  const out = {};
  for (const [day, times] of Object.entries(value)) {
    if (!DAYS.has(day) || !Array.isArray(times) || times.length > 24 || times.some(t => typeof t !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) throw fail();
    out[day] = [...new Set(times)].sort();
  }
  return out;
}
function payloadFor(operation, input) {
  if (!OPERATIONS.has(operation) || !object(input)) throw fail();
  const create = operation === 'channel.create' || operation === 'follow.create';
  const edit = operation === 'channel.edit';
  const allowed = create || edit ? ['name', 'prompt', 'tone', 'schedule', 'collectorSkillIds', 'enabled', ...(edit ? ['channelId'] : operation === 'follow.create' ? ['eventKey'] : [])] : ['channelId', ...(operation === 'channel.subscribe' ? ['color'] : [])];
  if (Object.keys(input).some(k => !allowed.includes(k))) throw fail();
  const out = {};
  // Fixed field order also gives deterministic proposal/deduplication fingerprints.
  if (!create) out.channelId = identifier(input.channelId);
  for (const [key, max] of [['name', 160], ['prompt', 20000], ['tone', 2000], ['color', 64], ['eventKey', 200]]) {
    if (Object.hasOwn(input, key)) out[key] = text(input[key], max, key === 'name' || key === 'eventKey');
  }
  if (create && !Object.hasOwn(out, 'name')) throw fail();
  if (Object.hasOwn(input, 'schedule')) out.schedule = schedule(input.schedule);
  if (Object.hasOwn(input, 'collectorSkillIds')) {
    const ids = input.collectorSkillIds;
    if (!Array.isArray(ids) || ids.length > 20) throw fail();
    out.collectorSkillIds = [...new Set(ids.map(identifier))].sort();
  }
  if (Object.hasOwn(input, 'enabled')) {
    if (typeof input.enabled !== 'boolean') throw fail();
    out.enabled = input.enabled;
  } else if (create) out.enabled = false;
  if (edit && Object.keys(out).length === 1) throw fail();
  if (out.enabled === true && (!out.collectorSkillIds?.length || !out.schedule || !Object.values(out.schedule).some(v => v.length))) throw fail('schedule_and_source_required');
  if (operation === 'follow.create' && !out.collectorSkillIds?.length) throw fail('collector_skill_required');
  return out;
}
function transaction(db, work) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT ask_action' : 'BEGIN IMMEDIATE');
  try { const result = work(); db.exec(nested ? 'RELEASE ask_action' : 'COMMIT'); return result; }
  catch (error) { db.exec(nested ? 'ROLLBACK TO ask_action; RELEASE ask_action' : 'ROLLBACK'); throw error; }
}
function ensure(db) {
  ensureAskSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS ask_follow_links (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id), user_id TEXT NOT NULL REFERENCES users(id),
    brief_id TEXT NOT NULL REFERENCES briefs(id), event_key TEXT NOT NULL,
    UNIQUE(user_id,event_key)
  )`);
}
function activeExecution(db, conversationId, executionId) {
  identifier(executionId);
  const execution = db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId);
  if (!execution || execution.status !== 'running' || !execution.worker_token || execution.cancel_requested_at || !execution.lease_until || Date.parse(execution.lease_until) <= Date.now() || !Number.isFinite(Date.parse(execution.lease_until))) throw fail('execution_not_active', 409);
}
function quota(db, user) {
  const limit = channelLimit(user.tier);
  if (limit !== null && ownedChannelCount(db, user.id) >= limit) throw fail('channel_quota_exceeded', 409);
}
function notBusy(db, channelId) {
  if (db.prepare("SELECT 1 FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing') LIMIT 1").get(channelId)) throw fail('channel_busy', 409);
}
function sourceVersions(db, ids) {
  return ids.map(skillId => {
    // A capability is validated, but neither package contents nor credential names enter proposals/audit.
    const cap = collectorCapability(db, skillId);
    return { id: skillId, version: cap.version, permissionHash: digest({ scripts: cap.scripts, keys: cap.keys, environmentGrants: cap.environmentGrants }) };
  });
}
function currentTimeZone(db) {
  const value = db.prepare("SELECT value FROM admin_settings WHERE key='timeZone'").get()?.value;
  try { if (value) { new Intl.DateTimeFormat('en-US', { timeZone: value }); return value; } } catch { /* Match scheduler fallback. */ }
  return 'Asia/Shanghai';
}
function channelConfig(row) {
  return { name: row.name, prompt: row.prompt, tone: row.tone, schedule: parse(row.schedule_json, {}),
    collectorSkillIds: parse(row.collector_skill_ids_json, []), enabled: Boolean(row.enabled), kind: row.kind, published: Boolean(row.published), deleted: Boolean(row.deleted_at) };
}
function makePreview(db, access, operation, payload, snapshot) {
  const create = operation === 'channel.create' || operation === 'follow.create';
  const subscription = operation === 'channel.subscribe' || operation === 'channel.unsubscribe';
  const target = snapshot.followTarget || snapshot.target;
  const timeZone = currentTimeZone(db);
  let before = null, after;
  if (subscription) {
    before = { subscribed: Boolean(snapshot.subscription), color: snapshot.subscription?.color || null };
    after = operation === 'channel.unsubscribe' ? { subscribed: false, color: null } : { subscribed: true, color: snapshot.subscription ? snapshot.subscription.color : payload.color || '' };
  } else if (create && !snapshot.followTarget) {
    after = { name: payload.name, prompt: payload.prompt || '', tone: payload.tone || '', schedule: payload.schedule || {}, collectorSkillIds: payload.collectorSkillIds || [], enabled: payload.enabled, kind: operation === 'follow.create' ? 'follow' : 'channel', published: false, deleted: false };
  } else {
    before = channelConfig(target); after = { ...before };
    if (operation === 'channel.edit') for (const field of ['name', 'prompt', 'tone', 'schedule', 'collectorSkillIds', 'enabled']) if (Object.hasOwn(payload, field)) after[field] = payload[field];
    if (operation === 'channel.delete') { after.enabled = false; after.deleted = true; }
    if (operation === 'follow.cancel') after.enabled = false;
  }
  const fields = [...new Set([...Object.keys(before || {}), ...Object.keys(after)])];
  const changes = fields.filter(field => JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after[field] ?? null)).map(field => ({ field, before: before?.[field] ?? null, after: after[field] ?? null }));
  const ownSourceIds = !subscription ? after.collectorSkillIds || [] : [];
  const sources = ownSourceIds.map(skillId => ({ id: skillId, name: db.prepare('SELECT name FROM skills WHERE id=?').get(skillId)?.name || null }));
  const ownedCount = ownedChannelCount(db, access.user.id), limit = channelLimit(access.user.tier);
  const adds = create && !snapshot.followTarget ? 1 : operation === 'channel.delete' ? -1 : 0;
  return { operation, target: { id: target?.id || null, name: target?.name || payload.name, kind: target?.kind || after.kind },
    before, after, changes, sources, enabled: subscription ? null : after.enabled, schedule: subscription ? null : after.schedule,
    timeZone, quota: { ownedCount, limit, afterCount: ownedCount + adds },
    warnings: [...(create && !snapshot.followTarget ? ['创建后占用自建频道/事件配额；确认时重新校验'] : []), ...(snapshot.followTarget ? ['同一事件已存在；复用现有跟踪，不修改配置'] : []), ...(operation === 'channel.delete' ? ['软删除频道，保留历史运行与日报'] : []), ...(operation === 'follow.cancel' ? ['停止跟踪，保留全部历史'] : [])] };
}
function baseline(db, access, operation, payload, { checkQuota = true } = {}) {
  const { conversation, brief, user } = access;
  let target = null, subscription = null, followTarget = null;
  const create = operation === 'channel.create' || operation === 'follow.create';
  if (!create) {
    target = db.prepare(`SELECT * FROM channels WHERE id=?${operation === 'channel.unsubscribe' ? '' : ' AND deleted_at IS NULL'}`).get(payload.channelId);
    if (!target) throw fail('not_found', 404);
    const own = target.user_id === user.id;
    if (['channel.edit', 'channel.delete', 'follow.cancel'].includes(operation)) {
      if (!own) throw fail('not_found', 404);
      if (operation === 'follow.cancel' && target.kind !== 'follow') throw fail('not_follow', 409);
      notBusy(db, target.id);
    } else {
      subscription = db.prepare('SELECT * FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(user.id, target.id) || null;
      if (operation === 'channel.subscribe' && (own || !target.published || !db.prepare('SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL').get(target.user_id))) throw fail('not_found', 404);
      // Removing an actor's own relation is allowed even if that other channel
      // became private/deleted. It never grants visibility or edits its owner.
      if (operation === 'channel.unsubscribe' && !subscription) throw fail('not_found', 404);
    }
  }
  let link = null;
  if (operation === 'follow.create') {
    if(!brief) throw fail('source_brief_required',400);
    const actual = new Set(briefConnectors(db, brief).map(s => s.id));
    if (payload.collectorSkillIds.some(skillId => !actual.has(skillId))) throw fail('source_not_in_brief', 400);
    const key = payload.eventKey || `brief:${brief.id}:${digest(payload)}`;
    link = db.prepare('SELECT * FROM ask_follow_links WHERE user_id=? AND event_key=?').get(user.id, key) || null;
    if (link) {
      const channel = db.prepare('SELECT * FROM channels WHERE id=? AND user_id=? AND deleted_at IS NULL AND kind=\'follow\'').get(link.channel_id, user.id);
      if (!channel || link.brief_id !== brief.id) throw fail('follow_conflict', 409);
      followTarget = channel;
    }
  }
  if (create && checkQuota && !link) quota(db, user);
  const ids = create ? payload.collectorSkillIds || [] : operation === 'channel.edit' ? payload.collectorSkillIds ?? parse(target.collector_skill_ids_json, []) : [];
  if (!Array.isArray(ids) || ids.length > 20 || ids.some(v => typeof v !== 'string')) throw fail();
  const sources = sourceVersions(db, ids);
  if ((payload.enabled === true || (operation === 'channel.edit' && target.enabled && payload.enabled !== false)) && !sources.length) throw fail('collector_skill_required');
  const snapshot = {
    actorId: user.id, conversationId: conversation.id, briefId: brief?.id ?? null,
    briefHash: brief ? digest(brief) : null, target, subscription,
    // Also pin the source owner/config: transferring or reconfiguring the source
    // must not silently authorize a proposal under its earlier provenance.
    sourceChannel: brief ? db.prepare('SELECT * FROM channels WHERE id=? AND deleted_at IS NULL').get(brief.channel_id) || null : null,
    sources, followLink: link, followTarget, timeZone: currentTimeZone(db), payloadHash: digest({ operation, payload }),
  };
  if(conversation.kind==='agent')snapshot.contextSourceChannels=db.prepare('SELECT DISTINCT b.channel_id FROM ask_context_sources s JOIN briefs b ON b.id=s.brief_id WHERE s.conversation_id=? ORDER BY b.channel_id').all(conversation.id).map(r=>r.channel_id);
  snapshot.preview = makePreview(db, access, operation, payload, snapshot);
  return snapshot;
}
function versionedBaseline(snapshot) {
  // Quota is live-rechecked, not a stale counter lock: unrelated channel creates
  // need not invalidate an otherwise valid edit or an admin's create proposal.
  const { preview, ...versioned } = snapshot;
  return JSON.stringify(versioned);
}
const dto = askProposalDto;

function audit(db, userId, row, action, result) {
  const data = { proposalId: row.id, operation: row.operation, status: row.status, ...(result?.channelId ? { channelId: result.channelId } : {}), ...(result?.code ? { code: result.code } : {}) };
  // Outer transaction already authenticated the actor and scope. A successful unsubscribe
  // may revoke access to this very brief; persist its audit without a second access check.
  db.prepare('INSERT INTO ask_events(conversation_id,execution_id,type,payload_json,created_at) VALUES(?,?,?,?,?)').run(row.conversation_id, row.execution_id, `proposal.${action}`, JSON.stringify(data), now());
  db.prepare('INSERT INTO audit_log(user_id,action,entity_type,entity_id,payload_json,created_at) VALUES(?,?,?,?,?,?)').run(userId, `ask.proposal.${action}`, 'ask_proposal', row.id, JSON.stringify(data), now());
}
function finish(db, userId, row, status, result) {
  db.prepare('UPDATE ask_proposals SET status=?,result_json=?,decided_at=? WHERE id=? AND status=\'pending\'').run(status, JSON.stringify(result), now(), row.id);
  const current = db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(row.id);
  audit(db, userId, current, status, result);
  return dto(current);
}

/** Trusted snapshot mapper, not an endpoint: call only after authenticating the
 * snapshot's actor. Accepts a store DTO or raw row; returns the pinned preview,
 * never the baseline rows. No import from actions is needed in ask-store. */
export function previewAskProposal(db, proposal) {
  const conversationId = proposal?.conversationId || proposal?.conversation_id;
  if (typeof proposal?.id !== 'string' || typeof conversationId !== 'string') return null;
  const row = db.prepare('SELECT p.baseline_json,c.user_id FROM ask_proposals p JOIN ask_conversations c ON c.id=p.conversation_id WHERE p.id=? AND p.conversation_id=?').get(proposal.id, conversationId);
  if (!row) return null;
  assertAskAccess(db, row.user_id, conversationId);
  return parse(row.baseline_json)?.preview || null;
}

/** Model-facing: creates a reviewable proposal only. It never mutates business objects. */
export function proposeAskAction(db, { userId, conversationId, executionId, operation, payload }) {
  ensure(db);
  const normalized = payloadFor(operation, payload);
  return transaction(db, () => {
    const access = assertAskExecutionAccess(db, userId, conversationId, executionId);
    activeExecution(db, conversationId, executionId);
    const snapshot = baseline(db, access, operation, normalized);
    const stamp = now();
    // Repeated model calls in the same execution share the same pending review card.
    const previous = db.prepare("SELECT * FROM ask_proposals WHERE conversation_id=? AND execution_id=? AND operation=? AND payload_json=? AND status='pending' AND expires_at>? ORDER BY created_at LIMIT 1").get(conversationId, executionId, operation, JSON.stringify(normalized), stamp);
    if (previous && versionedBaseline(parse(previous.baseline_json, {})) === versionedBaseline(snapshot)) return dto(previous);
    const proposalId = id('aprop');
    db.prepare("INSERT INTO ask_proposals(id,conversation_id,execution_id,operation,payload_json,baseline_json,status,result_json,expires_at,created_at,decided_at) VALUES(?,?,?,?,?,?,'pending',NULL,?,?,NULL)").run(proposalId, conversationId, executionId, operation, JSON.stringify(normalized), JSON.stringify(snapshot), new Date(Date.now() + 15 * 60_000).toISOString(), stamp);
    const row = db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(proposalId);
    audit(db, userId, row, 'proposed');
    return dto(row);
  });
}
function apply(db, access, row, payload, snapshot) {
  const { user, brief } = access;
  switch (row.operation) {
    case 'channel.create': return { channelId: createChannel(db, user.id, { ...payload, kind: 'channel' }) };
    case 'follow.create': {
      if (snapshot.followLink) return { channelId: snapshot.followLink.channel_id, reused: true };
      const channelId = createChannel(db, user.id, { ...payload, kind: 'follow' });
      const key = payload.eventKey || `brief:${brief.id}:${digest(payload)}`;
      db.prepare('INSERT INTO ask_follow_links(channel_id,user_id,brief_id,event_key) VALUES(?,?,?,?)').run(channelId, user.id, brief.id, key);
      return { channelId, sourceBriefId: brief.id };
    }
    case 'channel.edit': {
      updateChannelCollection(db, payload.channelId, payload);
      const sets = [], args = [];
      for (const key of ['name', 'prompt', 'tone']) if (Object.hasOwn(payload, key)) { sets.push(`${key}=?`); args.push(payload[key]); }
      if (Object.hasOwn(payload, 'schedule')) { sets.push('schedule_json=?'); args.push(JSON.stringify(payload.schedule)); }
      if (sets.length) db.prepare(`UPDATE channels SET ${sets.join(',')},updated_at=? WHERE id=? AND user_id=? AND deleted_at IS NULL`).run(...args, now(), payload.channelId, user.id);
      return { channelId: payload.channelId };
    }
    case 'channel.delete': return softDeleteChannel(db, payload.channelId, { ownerId: user.id });
    case 'follow.cancel': updateChannelCollection(db, payload.channelId, { enabled: false }); return { channelId: payload.channelId, enabled: false };
    case 'channel.subscribe': subscribeChannel(db, user.id, payload.channelId, payload.color || ''); return { channelId: payload.channelId, subscribed: true };
    case 'channel.unsubscribe': unsubscribeChannel(db, user.id, payload.channelId); return { channelId: payload.channelId, subscribed: false };
    default: throw fail();
  }
}

/** Legacy low-level test helper only. NOT a protocol endpoint or runtime fallback. */
export function decideLegacyAskAction(db, { userId, conversationId, proposalId, decision }) {
  ensure(db);
  identifier(proposalId);
  if (!['approve', 'reject'].includes(decision)) throw fail();
  return transaction(db, () => {
    const access = assertAskAccess(db, userId, conversationId);
    const row = db.prepare('SELECT * FROM ask_proposals WHERE id=? AND conversation_id=?').get(proposalId, conversationId);
    if (!row) throw fail('not_found', 404);
    // Do not check access again after applying: unsubscribing the current source may intentionally remove it.
    if (row.status !== 'pending') return dto(row);
    const originExecution=db.prepare('SELECT status,cancel_requested_at FROM ask_executions WHERE id=? AND conversation_id=?').get(row.execution_id,conversationId);
    if(!originExecution || originExecution.cancel_requested_at || ['failed','cancelled'].includes(originExecution.status)) return finish(db,userId,row,'invalidated',{code:'execution_stopped'});
    if (!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) return finish(db, userId, row, 'expired', { code: 'proposal_expired' });
    if (decision === 'reject') return finish(db, userId, row, 'rejected', { rejected: true });
    let payload, snapshot;
    try {
      payload = payloadFor(row.operation, parse(row.payload_json));
      // Baseline compares current owner/config and full brief reference digest, not just timestamps.
      snapshot = baseline(db, access, row.operation, payload, { checkQuota: false });
      if (versionedBaseline(snapshot) !== versionedBaseline(parse(row.baseline_json, {}))) return finish(db, userId, row, 'invalidated', { code: 'proposal_stale' });
      if (['channel.create', 'follow.create'].includes(row.operation) && !snapshot.followLink) quota(db, access.user);
    } catch (error) {
      if (!error.code) throw error;
      return finish(db, userId, row, 'invalidated', { code: error.code === 'channel_quota_exceeded' ? error.code : 'proposal_stale' });
    }
    // Everything, including domain writes, links and audit, commits under the same write lock.
    const result = apply(db, access, row, payload, snapshot);
    return finish(db, userId, row, 'approved', result);
  });
}

/** Safe discovery only: no scripts, package bodies, configuration, credential keys or user identities. */
export function listAskChannels(db, { userId, conversationId }) {
  ensure(db);
  assertAskAccess(db, userId, conversationId);
  return db.prepare(`SELECT c.*, EXISTS(SELECT 1 FROM channel_subscriptions s WHERE s.channel_id=c.id AND s.user_id=?) AS subscribed
    FROM channels c JOIN users u ON u.id=c.user_id AND u.deleted_at IS NULL
    WHERE c.deleted_at IS NULL AND (c.user_id=? OR c.published=1) ORDER BY c.created_at,c.id LIMIT 200`).all(userId, userId).map(row => ({
      id: row.id, name: row.name, kind: row.kind, owner: row.user_id === userId ? 'creator' : 'public',
      published: Boolean(row.published), enabled: Boolean(row.enabled), subscribed: Boolean(row.subscribed),
      collectorSkills: row.user_id === userId ? (parse(row.collector_skill_ids_json, []) || []).map(skillId => collectorSkillStatus(db, skillId)).map(s => ({ id: s.id, name: s.name || null, available: s.available, version: s.version || null })) : [],
    }));
}

function event(db, row, type, payload) {
  db.prepare('INSERT INTO ask_events(conversation_id,execution_id,type,payload_json,created_at) VALUES(?,?,?,?,?)').run(row.conversation_id, row.execution_id, type, JSON.stringify(payload), now());
}
function executionDTO(row) {
  const { worker_token, checkpoint_json, personal_prompt, ...rest } = row;
  return Object.fromEntries(Object.entries(rest).map(([k,v]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),v]));
}
function approvalPresentation(operation, snapshot) {
  const p = snapshot.preview;
  const verbs = { 'channel.create':'创建频道', 'channel.edit':'修改频道', 'channel.delete':'删除频道', 'channel.subscribe':'订阅频道', 'channel.unsubscribe':'取消订阅频道', 'follow.create':'创建事件跟踪', 'follow.cancel':'停止事件跟踪' };
  const labels = { name:'名称', prompt:'采集要求', tone:'写作风格', schedule:'采集时间', collectorSkillIds:'采集来源', enabled:'启用状态', deleted:'删除状态', subscribed:'订阅状态', color:'订阅颜色', kind:'类型', published:'公开状态' };
  const effects = p.changes.map(c => {
    if (c.field === 'schedule') return `采集时间（${p.timeZone}）：${Object.entries(c.after || {}).map(([day,times]) => `${day} ${times.join('、')}`).join('；') || '不定时采集'}`;
    if (c.field === 'enabled') return c.after ? '启用后按计划采集' : '停止自动采集';
    if (c.field === 'collectorSkillIds') return `采集来源：${p.sources.map(s => s.name || s.id).join('、') || '无'}`;
    if (['prompt','tone'].includes(c.field)) return `${labels[c.field]}：${c.after || '清空（使用默认）'}`;
    return `${labels[c.field] || c.field}：${typeof c.after === 'boolean' ? (c.after ? '是' : '否') : c.after ?? '无'}`;
  });
  const warnings = p.warnings.map((message, i) => ({ code: `operation_notice_${i+1}`, message }));
  if (['channel.delete','follow.cancel'].includes(operation)) warnings.push({ code:'history_retained', message:'已有运行和日报历史保留' });
  if (['channel.unsubscribe','channel.delete'].includes(operation) && (p.target.id === snapshot.sourceChannel?.id || snapshot.contextSourceChannels?.includes(p.target.id))) warnings.push({ code:'brief_access_will_end', message:snapshot.contextSourceChannels?'操作成功后来源将失权，包含该来源的当前上下文及文件将不可访问；Agent仍保留，可另行清空上下文':'操作成功后将无法访问本日报及其私人对话' });
  return { summary:`${verbs[operation]}「${p.target.name}」，可以吗？`, effects, warnings };
}
function checkpointMatches(execution, row) {
  const checkpoint = parse(execution.checkpoint_json);
  if (execution.waiting_request_id !== row.id || !row.tool_call_id || !Array.isArray(checkpoint)) return false;
  const calls = checkpoint.flatMap(m => m?.role === 'assistant' && Array.isArray(m.content) ? m.content.filter(c => c?.type === 'toolCall' && c.id === row.tool_call_id && c.name === 'propose_action') : []);
  if (calls.length !== 1) return false;
  try { return calls[0].arguments?.operation === row.operation && JSON.stringify(payloadFor(row.operation,calls[0].arguments?.payload)) === row.payload_json; }
  catch { return false; }
}
function validateFixed(db, access, row) {
  const payload = payloadFor(row.operation, parse(row.payload_json));
  const snapshot = baseline(db, access, row.operation, payload, { checkQuota:false });
  if (versionedBaseline(snapshot) !== versionedBaseline(parse(row.baseline_json, {}))) throw fail('proposal_stale',409);
  if (['channel.create','follow.create'].includes(row.operation) && !snapshot.followLink) quota(db, access.user);
  return { payload, snapshot };
}

/** Durable model-facing wait boundary. Never performs the proposed business action. */
export function requestAskApproval(db, { userId, conversationId, executionId, workerToken, toolCallId, operation, payload, checkpoint }) {
  ensure(db);
  identifier(toolCallId);
  if (!Array.isArray(checkpoint) || Buffer.byteLength(JSON.stringify(checkpoint)) > 750000) throw fail('invalid_approval_checkpoint');
  const normalized = payloadFor(operation,payload);
  return transaction(db, () => {
    const access = assertAskExecutionAccess(db,userId,conversationId,executionId);
    activeExecution(db,conversationId,executionId);
    const execution = db.prepare('SELECT * FROM ask_executions WHERE id=?').get(executionId);
    if (!workerToken || execution.worker_token !== workerToken) throw fail('execution_not_active',409);
    // A model continuation is NOT a new human instruction. No repeated denial,
    // expired request, successful write, or second tool may reuse the same grant.
    if (db.prepare("SELECT 1 FROM ask_proposals WHERE execution_id=? AND operation=? AND payload_json=? AND (decision IS NOT NULL OR status IN ('expired','invalidated'))").get(executionId,operation,JSON.stringify(normalized))) throw fail('approval_already_resolved',409);
    if (db.prepare("SELECT 1 FROM ask_proposals WHERE conversation_id=? AND status='pending' AND tool_call_id IS NOT NULL").get(conversationId)) throw fail('approval_already_waiting',409);
    const snapshot = baseline(db,access,operation,normalized);
    const presentation = approvalPresentation(operation,snapshot), proposalId = id('aprop');
    db.prepare("INSERT INTO ask_proposals(id,conversation_id,execution_id,operation,payload_json,baseline_json,status,expires_at,created_at,tool_call_id,summary,effects_json,warnings_json) VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?)").run(proposalId,conversationId,executionId,operation,JSON.stringify(normalized),JSON.stringify(snapshot),new Date(Date.now()+15*60000).toISOString(),now(),toolCallId,presentation.summary,JSON.stringify(presentation.effects),JSON.stringify(presentation.warnings));
    const binding = {waiting_request_id:proposalId,checkpoint_json:JSON.stringify(checkpoint)};
    if (!checkpointMatches(binding,db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(proposalId))) throw fail('approval_scope_mismatch',404);
    if (!pauseAskExecution(db,executionId,workerToken,{proposalId,toolCallId,checkpoint})) throw fail('execution_not_active',409);
    const row=db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(proposalId);
    audit(db,userId,row,'proposed'); event(db,row,'approval.requested',{proposal:dto(row)});
    return dto(row);
  });
}

/** Authenticated decision only; apply is exclusively a leased worker operation. */
export function decideAskAction(db, { userId, conversationId, proposalId, decision, requestId, expectedVersion }) {
  ensure(db); identifier(proposalId);
  if (!['approve','reject'].includes(decision)) throw fail('invalid_decision');
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length>128 || /[\u0000-\u001f\u007f]/u.test(requestId)) throw fail('invalid_request_id');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion<1) throw fail('invalid_expected_version');
  return transaction(db,()=>{
    let access=assertAskAccess(db,userId,conversationId);
    let row=db.prepare('SELECT * FROM ask_proposals WHERE id=? AND conversation_id=?').get(proposalId,conversationId);
    if(!row || !row.tool_call_id) throw fail('not_found',404);
    access=assertAskExecutionAccess(db,userId,conversationId,row.execution_id);
    const previous=db.prepare('SELECT * FROM ask_decisions WHERE actor=? AND conversation_id=? AND request_id=?').get(userId,conversationId,requestId);
    if(previous) {
      if(previous.proposal_id!==proposalId || previous.decision!==decision || previous.expected_version!==expectedVersion) throw fail('request_id_conflict',409);
      return {...parse(previous.receipt_json),reused:true};
    }
    const remember=receipt=>{
      db.prepare('INSERT INTO ask_decisions(actor,conversation_id,proposal_id,request_id,decision,expected_version,receipt_json) VALUES(?,?,?,?,?,?,?)').run(userId,conversationId,proposalId,requestId,decision,expectedVersion,JSON.stringify(receipt));
      return receipt;
    };
    if(row.decision_request_id) {
      const winner=db.prepare('SELECT receipt_json FROM ask_decisions WHERE actor=? AND conversation_id=? AND request_id=?').get(row.decided_by,conversationId,row.decision_request_id);
      if (!winner) throw fail('approval_receipt_missing',409);
      return remember({...parse(winner.receipt_json),reused:true});
    }
    if(row.status==='pending' && expectedVersion!==row.version) throw fail('proposal_version_conflict',409);
    let execution=db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(row.execution_id,conversationId);
    let reason=null;
    if(row.status!=='pending') reason=parse(row.result_json)?.reason || parse(row.result_json)?.code || 'proposal_not_pending';
    else if(!execution || execution.cancel_requested_at || execution.status!=='waiting_approval') reason='execution_stopped';
    else if(!checkpointMatches(execution,row)) throw fail('approval_scope_mismatch',404);
    else if(!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at)<=Date.now()) reason='proposal_expired';
    else if(decision==='approve') {
      try { validateFixed(db,access,row); } catch(error) { if(!error.code) throw error; reason=error.code==='channel_quota_exceeded'?error.code:'proposal_stale'; }
    }
    if(reason) {
      if(row.status==='pending') {
        const status=reason==='proposal_expired'?'expired':'invalidated';
        db.prepare("UPDATE ask_proposals SET status=?,action_status='skipped',result_json=?,version=version+1 WHERE id=?").run(status,JSON.stringify({decision:null,status:'skipped',reason,result:null}),row.id);
        row=db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(row.id);
        event(db,row,'approval.action_skipped',{proposal:dto(row)});
        if(execution?.status==='waiting_approval' && !execution.cancel_requested_at && checkpointMatches(execution,row)) {
          db.prepare("UPDATE ask_executions SET status='queued',resume_reason=?,updated_at=? WHERE id=?").run(reason==='proposal_expired'?'approval_expired':'approval_invalidated',now(),execution.id);
          execution=db.prepare('SELECT * FROM ask_executions WHERE id=?').get(execution.id);
          event(db,row,'execution.resumed',{execution:executionDTO(execution)});
        }
      }
      return remember({proposal:dto(row),execution:execution?executionDTO(execution):null,decisionMessage:null,reused:false,code:reason});
    }
    const t=now();
    db.prepare("UPDATE ask_proposals SET status=?,decision=?,version=version+1,action_status='queued',decision_request_id=?,decided_by=?,decided_at=? WHERE id=? AND status='pending'").run(decision==='approve'?'approved':'rejected',decision,requestId,userId,t,row.id);
    const message=appendAskMessage(db,conversationId,{executionId:execution.id,role:'user',kind:'approval_decision',proposalId:row.id,decision,text:decision==='approve'?'同意':'拒绝'});
    db.prepare("UPDATE ask_executions SET status='queued',resume_reason='approval_decision',updated_at=? WHERE id=?").run(t,execution.id);
    row=db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(row.id); execution=db.prepare('SELECT * FROM ask_executions WHERE id=?').get(execution.id);
    const receipt={proposal:dto(row),execution:executionDTO(execution),decisionMessage:message,reused:false};
    event(db,row,'approval.decided',{proposal:receipt.proposal,requestId,decisionMessage:message});
    event(db,row,'message.created',{message}); event(db,row,'execution.resumed',{execution:receipt.execution});
    audit(db,userId,row,'decided'); return remember(receipt);
  });
}

/** Actor identity + proposal ownership ONLY; deliberately never reads brief/history. */
export function readAskApprovalReceipt(db,{userId,conversationId,proposalId}) {
  const row=db.prepare(`SELECT p.id,p.conversation_id,p.execution_id,p.status,p.decision,p.action_status,p.result_json,p.version,p.applied_at
    FROM ask_proposals p JOIN ask_conversations c ON c.id=p.conversation_id JOIN users u ON u.id=c.user_id
    WHERE p.id=? AND p.conversation_id=? AND c.user_id=? AND u.deleted_at IS NULL`).get(proposalId,conversationId,userId);
  if(!row) throw fail('not_found',404);
  const result=parse(row.result_json);
  return {id:row.id,conversationId:row.conversation_id,executionId:row.execution_id,status:row.status,decision:row.decision,actionStatus:row.action_status,version:row.version,appliedAt:row.applied_at,
    result:result?{decision:result.decision??null,status:result.status,reason:result.reason??null,result:result.result?{...(result.result.channelId?{channelId:result.result.channelId}:{}),...(typeof result.result.subscribed==='boolean'?{subscribed:result.result.subscribed}:{})}:null,accessLost:result.accessLost===true}:null};
}

/** Local fixed action + applied receipt commit atomically, and can never be replayed. */
export function applyAskApproval(db,{userId,conversationId,executionId,workerToken}) {
  ensure(db);
  return transaction(db,()=>{
    const execution=db.prepare('SELECT e.*,c.user_id FROM ask_executions e JOIN ask_conversations c ON c.id=e.conversation_id WHERE e.id=? AND e.conversation_id=? AND c.user_id=?').get(executionId,conversationId,userId);
    if(!execution) throw fail('not_found',404);
    if(execution.status!=='running' || !workerToken || execution.worker_token!==workerToken || !Number.isFinite(Date.parse(execution.lease_until)) || Date.parse(execution.lease_until)<=Date.now() || execution.cancel_requested_at) throw fail('execution_not_active',409);
    let row=db.prepare('SELECT * FROM ask_proposals WHERE id=? AND execution_id=? AND conversation_id=?').get(execution.waiting_request_id,executionId,conversationId);
    if(!row || !checkpointMatches(execution,row)) throw fail('approval_scope_mismatch',404);
    const access=assertAskExecutionAccess(db,userId,conversationId,executionId);
    if(row.applied_at) return {proposal:dto(row),toolCallId:row.tool_call_id,toolResult:parse(row.result_json),accessLost:parse(row.result_json)?.accessLost===true};
    let toolResult, accessLost=false;
    if(row.decision) {
      const grant=db.prepare('SELECT * FROM ask_decisions WHERE actor=? AND conversation_id=? AND proposal_id=? AND request_id=?').get(userId,conversationId,row.id,row.decision_request_id);
      const approved=parse(grant?.receipt_json)?.proposal;
      if(!grant || grant.decision!==row.decision || row.decided_by!==userId || !approved || approved.version!==row.version || approved.toolCallId!==row.tool_call_id || approved.executionId!==executionId || approved.operation!==row.operation || JSON.stringify(approved.payload)!==row.payload_json) throw fail('approval_scope_mismatch',404);
    }
    if(row.decision==='reject') toolResult={decision:'reject',status:'skipped',reason:'user_denied',result:null};
    else if(['expired','invalidated'].includes(row.status)) toolResult=parse(row.result_json) || {decision:row.decision,status:'skipped',reason:'proposal_expired',result:null};
    else if(row.status!=='approved' || row.decision!=='approve' || !row.decided_by || row.decided_by!==userId || !row.decision_request_id) throw fail('approval_not_decided',409);
    else if(!Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at)<=Date.now()) toolResult={decision:'approve',status:'skipped',reason:'proposal_expired',result:null};
    else {
      try {
        const {payload,snapshot}=validateFixed(db,access,row);
        event(db,row,'approval.action_started',{proposalId:row.id,actionStatus:'running'});
        // Savepoint protects against domain functions that perform several SQL writes
        // before a validation/constraint failure. Receipt lives in the outer txn.
        const result=transaction(db,()=>apply(db,access,row,payload,snapshot));
        accessLost=['channel.unsubscribe','channel.delete'].includes(row.operation) && payload.channelId===snapshot.sourceChannel?.id;
        if(access.conversation.kind==='agent') { try { assertAskAccess(db,userId,conversationId); } catch(error) { if(error.code==='source_access_revoked')accessLost=true;else throw error; } }
        toolResult={decision:'approve',status:'succeeded',result, ...(accessLost?{accessLost:true}:{})};
      } catch(error) {
        if(!error.code && !String(error.errcode||'').length) throw error;
        toolResult={decision:'approve',status:'failed',reason:error.code==='channel_quota_exceeded'?'channel_quota_exceeded':error.code==='not_found'?'access_revoked':'proposal_stale',result:null};
      }
    }
    const appliedAt=now();
    db.prepare('UPDATE ask_proposals SET action_status=?,result_json=?,applied_at=?,version=version+1 WHERE id=? AND applied_at IS NULL').run(toolResult.status,JSON.stringify(toolResult),appliedAt,row.id);
    // Reuse the already-authorized row; after access loss do not SELECT a full
    // proposal again, since its pinned baseline can contain private source data.
    row={...row,action_status:toolResult.status,result_json:JSON.stringify(toolResult),applied_at:appliedAt,version:row.version+1};
    for (const activity of db.prepare("SELECT id,tool_name FROM ask_activities WHERE execution_id=? AND status='waiting_approval'").all(executionId)) {
      const activityStatus=toolResult.status==='failed'?'failed':'completed';
      db.prepare('UPDATE ask_activities SET status=?,finished_at=? WHERE id=?').run(activityStatus,appliedAt,activity.id);
      event(db,row,'activity.finished',{id:activity.id,toolName:activity.tool_name,status:activityStatus});
    }
    audit(db,userId,row,toolResult.status,toolResult.result);
    event(db,row,`approval.action_${toolResult.status}`,{proposal:accessLost?readAskApprovalReceipt(db,{userId,conversationId,proposalId:row.id}):dto(row)});
    if(accessLost) {
      // The known fixed operation removed current-source access. No access guard,
      // history read, context read, model call, or full proposal may follow it.
      db.prepare("UPDATE ask_executions SET status='completed',worker_token=NULL,lease_until=NULL,updated_at=? WHERE id=?").run(now(),executionId);
      db.prepare("UPDATE ask_activities SET status='completed',finished_at=? WHERE execution_id=? AND status IN ('running','waiting_approval')").run(now(),executionId);
      event(db,row,'execution.completed',{executionId,status:'completed',accessLost:true});
    }
    return {proposal:accessLost?readAskApprovalReceipt(db,{userId,conversationId,proposalId:row.id}):dto(row),toolCallId:row.tool_call_id,toolResult,accessLost};
  });
}
