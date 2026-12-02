import { createHash } from 'node:crypto';
import { id, now } from './db.mjs';
import { ensureAskSchema, assertAskAccess } from './ask-store.mjs';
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
    actorId: user.id, conversationId: conversation.id, briefId: brief.id,
    briefHash: digest(brief), target, subscription,
    // Also pin the source owner/config: transferring or reconfiguring the source
    // must not silently authorize a proposal under its earlier provenance.
    sourceChannel: db.prepare('SELECT * FROM channels WHERE id=? AND deleted_at IS NULL').get(brief.channel_id) || null,
    sources, followLink: link, followTarget, timeZone: currentTimeZone(db), payloadHash: digest({ operation, payload }),
  };
  snapshot.preview = makePreview(db, access, operation, payload, snapshot);
  return snapshot;
}
function versionedBaseline(snapshot) {
  // Quota is live-rechecked, not a stale counter lock: unrelated channel creates
  // need not invalidate an otherwise valid edit or an admin's create proposal.
  const { preview, ...versioned } = snapshot;
  return JSON.stringify(versioned);
}
function dto(row) {
  return { id: row.id, conversationId: row.conversation_id, executionId: row.execution_id, operation: row.operation,
    payload: parse(row.payload_json, {}), preview: parse(row.baseline_json)?.preview || null, status: row.status, result: parse(row.result_json), expiresAt: row.expires_at, createdAt: row.created_at, decidedAt: row.decided_at };
}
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
    const access = assertAskAccess(db, userId, conversationId);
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

/** HTTP/backend-only: caller MUST pass the authenticated current user, never a model actor. */
export function decideAskAction(db, { userId, conversationId, proposalId, decision }) {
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
