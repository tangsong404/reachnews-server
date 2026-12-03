import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase, now } from '../src/db.mjs';
import { createUser, createChannel, createRun, publishBrief, subscribeChannel, ownedChannelCount } from '../src/domain.mjs';
import { ensureAskSchema, enqueueAskMessage, claimAskExecution, getAskConversation, requestAskCancellation } from '../src/ask-store.mjs';
import { proposeAskAction, decideLegacyAskAction as decideAskAction, listAskChannels, previewAskProposal } from '../src/ask-actions.mjs';
import { replaceSkillFiles, approveCollectorSkill, collectorPackage } from '../src/collector-skills.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';

function fixture(t, { subscriber = false, tier = 'admin' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ask-actions-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  t.after(() => { db.close(); const absolute = realpathSync(root); assert.ok(absolute.startsWith(`${realpathSync(tmpdir())}/ask-actions-`)); rmSync(absolute, { recursive: true, force: true }); });
  seedCollectorSkills(db); ensureAskSchema(db);
  const actor = createUser(db, { name: `actor-${randomUUID()}`, tier });
  const other = createUser(db, { name: `other-${randomUUID()}` });
  const owner = subscriber ? other : actor;
  const skillId = TEST_COLLECTORS[0].id;
  const channelId = createChannel(db, owner.id, { name: 'Source', prompt: 'SOURCE PRIVATE PROMPT', enabled: false, published: subscriber, collectorSkillIds: [skillId] });
  const runId = createRun(db, channelId);
  const itemId = `item-${randomUUID()}`;
  db.prepare('INSERT INTO items(id,run_id,connector_id,title,url,content_path,created_at) VALUES(?,?,?,?,?,?,?)').run(itemId, runId, skillId, 'Item', 'https://example.invalid/item', 'unused', now());
  db.prepare("UPDATE runs SET state='writing' WHERE id=?").run(runId);
  const briefId = publishBrief(db, { runId, channelId, title: 'Source brief', sections: [{ title: 'News', items: [{ itemIds: [itemId] }] }] });
  if (subscriber) subscribeChannel(db, actor.id, channelId);
  const queued = enqueueAskMessage(db, actor.id, briefId, { message: 'Help me', requestId: randomUUID() });
  const execution = claimAskExecution(db, 'test-worker', { leaseMs: 600_000 });
  assert.equal(execution.id, queued.execution.id);
  const scope = { userId: actor.id, conversationId: queued.conversation.id, executionId: execution.id };
  const propose = (operation, payload) => proposeAskAction(db, { ...scope, operation, payload });
  const decide = (proposal, decision = 'approve', extra = {}) => decideAskAction(db, { userId: actor.id, conversationId: scope.conversationId, proposalId: proposal.id, decision, ...extra });
  const channel = id => db.prepare('SELECT * FROM channels WHERE id=?').get(id);
  return { db, actor, other, channelId, briefId, runId, itemId, skillId, scope, propose, decide, channel };
}

test('create is proposal-only, private disabled, scoped, audited and repeated confirms do not recreate', t => {
  const f = fixture(t), before = ownedChannelCount(f.db, f.actor.id);
  const p = f.propose('channel.create', { name: 'Draft' });
  assert.equal(p.status, 'pending'); assert.equal(ownedChannelCount(f.db, f.actor.id), before);
  assert.equal(f.propose('channel.create', { name: 'Draft' }).id, p.id);
  assert.equal('baseline' in p, false);
  const first = f.decide(p), second = f.decide(p);
  assert.deepEqual(second, first); assert.equal(first.status, 'approved');
  const row = f.channel(first.result.channelId);
  assert.equal(row.user_id, f.actor.id); assert.equal(row.enabled, 0); assert.equal(row.published, 0);
  assert.equal(ownedChannelCount(f.db, f.actor.id), before + 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM audit_log WHERE entity_id=? AND action='ask.proposal.approved'").get(p.id).n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_events WHERE type='proposal.approved'").get().n, 1);
});

test('a stopped execution cannot have its pending business proposal approved later', t=>{
 const f=fixture(t),p=f.propose('channel.create',{name:'Do not create'}),before=ownedChannelCount(f.db,f.actor.id);
 requestAskCancellation(f.db,f.actor.id,f.scope.conversationId,f.scope.executionId);
 const outcome=f.decide(p);assert.equal(outcome.status,'invalidated');assert.equal(ownedChannelCount(f.db,f.actor.id),before);
});

test('every operation remains inert until human decision; reject is idempotent', t => {
  const f = fixture(t, { subscriber: true });
  const own = createChannel(f.db, f.actor.id, { name: 'Mine', enabled: false });
  const follow = createChannel(f.db, f.actor.id, { name: 'Follow', kind: 'follow', enabled: true, collectorSkillIds: [f.skillId] });
  const publicId = createChannel(f.db, f.other.id, { name: 'Public', published: true, enabled: false });
  const proposals = [
    f.propose('channel.edit', { channelId: own, name: 'Changed' }), f.propose('channel.delete', { channelId: own }),
    f.propose('channel.subscribe', { channelId: publicId }), f.propose('channel.unsubscribe', { channelId: f.channelId }),
    f.propose('follow.create', { name: 'Event', collectorSkillIds: [f.skillId] }), f.propose('follow.cancel', { channelId: follow }),
  ];
  assert.equal(f.channel(own).name, 'Mine'); assert.equal(f.channel(own).deleted_at, null); assert.equal(f.channel(follow).enabled, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_subscriptions WHERE user_id=?').get(f.actor.id).n, 1);
  for (const p of proposals) { const rejected = f.decide(p, 'reject'); assert.equal(rejected.status, 'rejected'); assert.deepEqual(f.decide(p), rejected); }
  assert.equal(f.channel(own).name, 'Mine'); assert.equal(f.channel(follow).enabled, 1);
});

test('scope requires same current user, conversation and a real active leased execution', t => {
  const f = fixture(t);
  const invalid = extra => assert.throws(() => proposeAskAction(f.db, { ...f.scope, operation: 'channel.create', payload: { name: 'No' }, ...extra }));
  invalid({ executionId: 'invented' }); invalid({ userId: f.other.id });
  f.db.prepare('UPDATE channels SET published=1 WHERE id=?').run(f.channelId);
  subscribeChannel(f.db, f.other.id, f.channelId);
  const theirs = getAskConversation(f.db, f.other.id, f.briefId);
  invalid({ conversationId: theirs.id });
  f.db.prepare("UPDATE ask_executions SET status='completed' WHERE id=?").run(f.scope.executionId); invalid({});
  f.db.prepare("UPDATE ask_executions SET status='running',lease_until=? WHERE id=?").run('2000-01-01T00:00:00.000Z', f.scope.executionId); invalid({});
  f.db.prepare('UPDATE ask_executions SET lease_until=?,cancel_requested_at=? WHERE id=?').run('2999-01-01T00:00:00.000Z', now(), f.scope.executionId); invalid({});
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals').get().n, 0);
});

test('cross-user confirmation, changed scope and decision tampering cannot act', t => {
  const f = fixture(t), p = f.propose('channel.create', { name: 'Safe' });
  assert.throws(() => f.decide(p, 'approve', { userId: f.other.id }), { code: 'not_found' });
  assert.throws(() => f.decide(p, 'approve', { conversationId: 'invented' }), { code: 'not_found' });
  assert.throws(() => f.decide(p, 'yes'), { code: 'invalid_input' });
  const approved = f.decide(p, 'approve', { payload: { name: 'Tampered', published: true }, operation: 'channel.delete' });
  assert.equal(f.channel(approved.result.channelId).name, 'Safe'); assert.equal(f.channel(approved.result.channelId).published, 0);
});

test('strict allowlists and typed bounded schedules prevent privilege/config injection', t => {
  const f = fixture(t);
  const bad = [
    { name: 'x', user_id: f.other.id }, { name: 'x', published: true }, { name: 'x', tier: 'admin' }, { name: 'x', kind: 'follow' },
    { name: 'x', connectorIds: [] }, { name: 'x', enabled: 1 }, { name: '' }, { name: 'x'.repeat(161) },
    { name: 'x', collectorSkillIds: [2] }, { name: 'x', collectorSkillIds: Array.from({ length: 21 }, (_, n) => `s${n}`) },
    { name: 'x', schedule: [] }, { name: 'x', schedule: { monday: ['08:00'] } }, { name: 'x', schedule: { mon: [800] } },
    { name: 'x', schedule: { mon: ['24:00'] } }, { name: 'x', schedule: { mon: '08:00' } }, { name: 'x', enabled: true },
    { name: 'x', enabled: true, collectorSkillIds: [f.skillId], schedule: {} },
  ];
  for (const payload of bad) assert.throws(() => f.propose('channel.create', payload));
  assert.throws(() => f.propose('approve', {}));
  const p = f.propose('channel.create', { name: 'Scheduled', enabled: true, collectorSkillIds: [f.skillId], schedule: { mon: ['08:00'] } });
  assert.equal(f.channel(f.decide(p).result.channelId).enabled, 1);
});

test('subscriber follow uses only actual current-brief source IDs, never modifies source and deduplicates event', t => {
  const f = fixture(t, { subscriber: true }); const original = f.channel(f.channelId);
  assert.throws(() => f.propose('follow.create', { name: 'Missing explicit sources' }), { code: 'collector_skill_required' });
  assert.throws(() => f.propose('follow.create', { name: 'Wrong source', collectorSkillIds: [TEST_COLLECTORS[1].id] }), { code: 'source_not_in_brief' });
  const payload = { name: 'Track story', prompt: 'Watch updates', collectorSkillIds: [f.skillId], eventKey: 'story-1', enabled: true, schedule: { tue: ['09:30'] } };
  const first = f.decide(f.propose('follow.create', payload));
  const row = f.channel(first.result.channelId);
  assert.equal(row.kind, 'follow'); assert.equal(row.user_id, f.actor.id); assert.equal(row.published, 0);
  assert.deepEqual(f.channel(f.channelId), original);
  const link = f.db.prepare('SELECT * FROM ask_follow_links WHERE channel_id=?').get(row.id);
  assert.equal(link.brief_id, f.briefId); assert.equal(link.event_key, 'story-1');
  const repeated = f.decide(f.propose('follow.create', payload));
  assert.equal(repeated.result.channelId, row.id); assert.equal(repeated.result.reused, true);
  assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
  const cancel = f.decide(f.propose('follow.cancel', { channelId: row.id }));
  assert.equal(cancel.status, 'approved'); assert.equal(f.channel(row.id).enabled, 0); assert.equal(f.channel(row.id).deleted_at, null);
  assert.ok(f.db.prepare('SELECT * FROM ask_follow_links WHERE channel_id=?').get(row.id));
  assert.throws(() => f.propose('follow.cancel', { channelId: f.channelId }));
});

test('quota counts every owned live channel including disabled; confirmation rechecks changed tier/count', t => {
  const f = fixture(t, { subscriber: true, tier: 'free' });
  const p = f.propose('channel.create', { name: 'Proposed' });
  createChannel(f.db, f.actor.id, { name: 'Quota consumed', enabled: false });
  assert.equal(f.decide(p).status, 'invalidated'); assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
  assert.throws(() => f.propose('channel.create', { name: 'Overflow' }), { code: 'channel_quota_exceeded' });
  assert.throws(() => f.propose('follow.create', { name: 'Overflow follow', collectorSkillIds: [f.skillId] }), { code: 'channel_quota_exceeded' });
  f.db.prepare("UPDATE users SET tier='pro' WHERE id=?").run(f.actor.id);
  const downgrade = f.propose('channel.create', { name: 'Before downgrade' });
  f.db.prepare("UPDATE users SET tier='free' WHERE id=?").run(f.actor.id);
  assert.equal(f.decide(downgrade).status, 'invalidated');
  f.db.prepare("UPDATE users SET tier='pro' WHERE id=?").run(f.actor.id);
  for (let n = 0; n < 9; n++) createChannel(f.db, f.actor.id, { name: `Draft ${n}`, enabled: false });
  assert.throws(() => f.propose('channel.create', { name: 'Eleventh' }), { code: 'channel_quota_exceeded' });
  f.db.prepare("UPDATE users SET tier='admin' WHERE id=?").run(f.actor.id);
  assert.equal(f.decide(f.propose('channel.create', { name: 'Unlimited admin' })).status, 'approved');
});

test('owner transfer, config changes and busy runs invalidate rather than partially mutate', t => {
  for (const operation of ['channel.edit', 'channel.delete', 'follow.cancel']) {
    const f = fixture(t), target = createChannel(f.db, f.actor.id, { name: 'Target', enabled: false, kind: 'follow' });
    const payload = { channelId: target, ...(operation === 'channel.edit' ? { name: 'Changed' } : {}) };
    const p = f.propose(operation, payload);
    f.db.prepare('UPDATE channels SET user_id=? WHERE id=?').run(f.other.id, target);
    assert.equal(f.decide(p).status, 'invalidated'); assert.equal(f.channel(target).name, 'Target'); assert.equal(f.channel(target).deleted_at, null);
    assert.throws(() => f.propose(operation, payload), { code: 'not_found' });
  }
  const f = fixture(t), p = f.propose('channel.edit', { channelId: f.channelId, name: 'Stale' });
  f.db.prepare('UPDATE channels SET prompt=? WHERE id=?').run('baseline changed without timestamp', f.channelId);
  assert.equal(f.decide(p).status, 'invalidated'); assert.equal(f.channel(f.channelId).name, 'Source');
  const busy = f.propose('channel.delete', { channelId: f.channelId }); createRun(f.db, f.channelId);
  assert.equal(f.decide(busy).status, 'invalidated'); assert.equal(f.channel(f.channelId).deleted_at, null);
  assert.throws(() => f.propose('channel.edit', { channelId: f.channelId, tone: 'new' }), { code: 'channel_busy' });
});

test('follow approval fails on source revoke/version/reference changes and deleted brief', t => {
  for (const change of ['revoke', 'version', 'reference', 'deleted']) {
    const f = fixture(t, { subscriber: true }), p = f.propose('follow.create', { name: 'Event', collectorSkillIds: [f.skillId], eventKey: 'event' });
    if (change === 'revoke') f.db.prepare('DELETE FROM collector_skill_approvals WHERE skill_id=?').run(f.skillId);
    if (change === 'version') { replaceSkillFiles(f.db, f.skillId, [{ path: 'scripts/fetch.sh', content: 'printf changed' }]); approveCollectorSkill(f.db, f.skillId, { version: collectorPackage(f.db, f.skillId).version, scripts: ['scripts/fetch.sh'] }); }
    if (change === 'reference') f.db.prepare('UPDATE briefs SET sections_json=? WHERE id=?').run('[]', f.briefId);
    if (change === 'deleted') f.db.prepare('UPDATE briefs SET deleted_at=? WHERE id=?').run(now(), f.briefId);
    if (change === 'deleted') assert.throws(() => f.decide(p), { code: 'not_found' }); else assert.equal(f.decide(p).status, 'invalidated');
    assert.equal(ownedChannelCount(f.db, f.actor.id), 0); assert.equal(f.db.prepare('SELECT count(*) n FROM ask_follow_links').get().n, 0);
  }
});

test('expired proposals and tampered persisted payloads never write business state', t => {
  const f = fixture(t), p = f.propose('channel.create', { name: 'Old' });
  f.db.prepare('UPDATE ask_proposals SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', p.id);
  assert.equal(f.decide(p).status, 'expired'); assert.equal(f.decide(p, 'reject').status, 'expired');
  const tamper = f.propose('channel.create', { name: 'Original' });
  f.db.prepare('UPDATE ask_proposals SET payload_json=? WHERE id=?').run(JSON.stringify({ name: 'Replaced' }), tamper.id);
  assert.equal(f.decide(tamper).status, 'invalidated'); assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
});

test('subscription only public other live channels; unsubscribe only own relation and returns after losing current brief access', t => {
  const f = fixture(t, { subscriber: true });
  assert.throws(() => f.propose('channel.edit', { channelId: f.channelId, name: 'No' }), { code: 'not_found' });
  assert.throws(() => f.propose('channel.delete', { channelId: f.channelId }), { code: 'not_found' });
  const own = createChannel(f.db, f.actor.id, { name: 'Own', enabled: false, published: true });
  const privateId = createChannel(f.db, f.other.id, { name: 'Private', enabled: false });
  assert.throws(() => f.propose('channel.subscribe', { channelId: own }), { code: 'not_found' });
  assert.throws(() => f.propose('channel.subscribe', { channelId: privateId }), { code: 'not_found' });
  const pub = createChannel(f.db, f.other.id, { name: 'Public', enabled: false, published: true });
  assert.throws(() => f.propose('channel.unsubscribe', { channelId: pub }), { code: 'not_found' });
  const stale = f.propose('channel.subscribe', { channelId: pub });
  f.db.prepare('UPDATE channels SET published=0 WHERE id=?').run(pub);
  assert.equal(f.decide(stale).status, 'invalidated');
  f.db.prepare('UPDATE channels SET published=1 WHERE id=?').run(pub);
  const subscribed = f.decide(f.propose('channel.subscribe', { channelId: pub, color: '#fff' })); assert.equal(subscribed.status, 'approved');
  const unsub = f.propose('channel.unsubscribe', { channelId: f.channelId }); const original = f.channel(f.channelId);
  assert.equal(f.decide(unsub).status, 'approved'); assert.deepEqual(f.channel(f.channelId), original);
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(f.actor.id, f.channelId).n, 0);
  assert.ok(f.db.prepare("SELECT 1 FROM audit_log WHERE entity_id=? AND action='ask.proposal.approved'").get(unsub.id));
  assert.throws(() => listAskChannels(f.db, f.scope), { code: 'not_found' });
});

test('unsubscribe removes only actor relation even when a different channel is now private/deleted', t => {
  const f = fixture(t), target = createChannel(f.db, f.other.id, { name: 'Old public', enabled: false, published: true });
  subscribeChannel(f.db, f.actor.id, target);
  const third = createUser(f.db, { name: 'another subscriber' }); subscribeChannel(f.db, third.id, target);
  f.db.prepare('UPDATE channels SET published=0,deleted_at=? WHERE id=?').run(now(), target);
  const original = f.channel(target);
  const result = f.decide(f.propose('channel.unsubscribe', { channelId: target })); assert.equal(result.status, 'approved');
  assert.deepEqual(f.channel(target), original);
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(f.actor.id, target).n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(third.id, target).n, 1);
});

test('approved edit/delete mutate only the current owned target and retain brief history', t => {
  const f = fixture(t), target = createChannel(f.db, f.actor.id, { name: 'Target', enabled: false });
  const edited = f.decide(f.propose('channel.edit', { channelId: target, name: 'Edited', prompt: 'new prompt', tone: 'brief', enabled: true, collectorSkillIds: [f.skillId], schedule: { fri: ['18:00'] } }));
  assert.equal(edited.status, 'approved'); assert.equal(f.channel(target).name, 'Edited'); assert.equal(f.channel(target).enabled, 1);
  assert.equal(f.channel(target).prompt, 'new prompt'); assert.deepEqual(JSON.parse(f.channel(target).schedule_json), { fri: ['18:00'] });
  const deleted = f.decide(f.propose('channel.delete', { channelId: target }));
  assert.equal(deleted.status, 'approved'); assert.ok(f.channel(target).deleted_at); assert.equal(f.channel(target).enabled, 0);
  assert.ok(f.db.prepare('SELECT * FROM briefs WHERE id=?').get(f.briefId)); assert.equal(f.channel(f.channelId).deleted_at, null);
});

test('two pending follow cards for the same event cannot create two objects; source owner change invalidates', t => {
  const f = fixture(t, { subscriber: true });
  const one = f.propose('follow.create', { name: 'First title', eventKey: 'same-event', collectorSkillIds: [f.skillId] });
  const two = f.propose('follow.create', { name: 'Second title', eventKey: 'same-event', collectorSkillIds: [f.skillId] });
  const approved = f.decide(one); assert.equal(approved.status, 'approved');
  assert.equal(f.decide(two).status, 'invalidated'); assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_follow_links').get().n, 1);
  const pending = f.propose('follow.create', { name: 'Before owner transfer', eventKey: 'next-event', collectorSkillIds: [f.skillId] });
  const third = createUser(f.db, { name: 'new source owner' });
  f.db.prepare('UPDATE channels SET user_id=? WHERE id=?').run(third.id, f.channelId);
  assert.equal(f.decide(pending).status, 'invalidated'); assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
});

test('collector permission and item source changes invalidate without leaking capability internals', t => {
  const f = fixture(t, { subscriber: true });
  const p = f.propose('follow.create', { name: 'Watch', collectorSkillIds: [f.skillId] });
  const saved = JSON.parse(f.db.prepare('SELECT baseline_json FROM ask_proposals WHERE id=?').get(p.id).baseline_json);
  assert.ok(saved.sources[0].version); assert.ok(saved.sources[0].permissionHash); assert.equal('scripts' in saved.sources[0], false);
  f.db.prepare('UPDATE collector_skill_approvals SET keys_json=? WHERE skill_id=?').run('["SECRET_NAME"]', f.skillId);
  assert.equal(f.decide(p).status, 'invalidated');
  const reference = f.propose('follow.create', { name: 'Reference', collectorSkillIds: [f.skillId] });
  f.db.prepare('UPDATE items SET connector_id=? WHERE id=?').run(TEST_COLLECTORS[1].id, f.itemId);
  assert.equal(f.decide(reference).status, 'invalidated'); assert.equal(ownedChannelCount(f.db, f.actor.id), 0);
  assert.equal(JSON.stringify(f.db.prepare('SELECT payload_json FROM audit_log WHERE entity_type=?').all('ask_proposal')).includes('SECRET_NAME'), false);
});

test('preview pins actual target config, before/after diff, names, quota and scheduler timezone without baseline leakage', t => {
  const f = fixture(t);
  f.db.prepare('INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?)').run('timeZone', 'America/New_York', now());
  const p = f.propose('channel.edit', { channelId: f.channelId, name: 'Edited', enabled: true, collectorSkillIds: [f.skillId], schedule: { mon: ['08:00'] } });
  assert.deepEqual(p.preview.target, { id: f.channelId, name: 'Source', kind: 'channel' });
  assert.equal(p.preview.before.name, 'Source'); assert.equal(p.preview.before.prompt, 'SOURCE PRIVATE PROMPT');
  assert.equal(p.preview.after.name, 'Edited'); assert.deepEqual(p.preview.schedule, { mon: ['08:00'] }); assert.equal(p.preview.enabled, true);
  assert.equal(p.preview.timeZone, 'America/New_York'); assert.deepEqual(p.preview.quota, { ownedCount: 1, limit: null, afterCount: 1 });
  assert.deepEqual(p.preview.sources, [{ id: f.skillId, name: TEST_COLLECTORS[0].name }]);
  assert.deepEqual(p.preview.changes.find(v => v.field === 'name'), { field: 'name', before: 'Source', after: 'Edited' });
  assert.deepEqual(previewAskProposal(f.db, p), p.preview);
  assert.deepEqual(previewAskProposal(f.db, f.db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(p.id)), p.preview);
  assert.equal(previewAskProposal(f.db, { ...p, conversationId: 'wrong' }), null);
  const serialized = JSON.stringify(p.preview);
  for (const secret of [f.actor.id, f.other.id, 'token_hash', 'scripts/', 'permissionHash', 'worker_token', 'sourceChannel', 'user_id']) assert.equal(serialized.includes(secret), false);
  f.db.prepare('UPDATE channels SET name=? WHERE id=?').run('Changed later', f.channelId);
  assert.equal(previewAskProposal(f.db, p).before.name, 'Source'); assert.equal(f.decide(p).status, 'invalidated');
});

test('create preview applies actual defaults and follow reuse previews no fictitious mutation', t => {
  const f = fixture(t, { subscriber: true, tier: 'free' });
  const draft = f.propose('channel.create', { name: 'Draft' });
  assert.equal(draft.preview.before, null); assert.equal(draft.preview.after.enabled, false); assert.equal(draft.preview.after.published, false);
  assert.deepEqual(draft.preview.after.schedule, {}); assert.deepEqual(draft.preview.after.collectorSkillIds, []);
  assert.deepEqual(draft.preview.quota, { ownedCount: 0, limit: 1, afterCount: 1 }); assert.ok(draft.preview.warnings.length);
  const payload = { name: 'Event', collectorSkillIds: [f.skillId], eventKey: 'preview-event' };
  f.decide(f.propose('follow.create', payload));
  const reuse = f.propose('follow.create', { ...payload, name: 'Not a rename' });
  assert.equal(reuse.preview.target.name, 'Event'); assert.equal(reuse.preview.after.name, 'Event'); assert.deepEqual(reuse.preview.changes, []);
  assert.deepEqual(reuse.preview.quota, { ownedCount: 1, limit: 1, afterCount: 1 });
  assert.equal(f.decide(reuse).status, 'approved');
});

test('subscription preview never leaks public target prompt or its collector configuration; timezone change invalidates', t => {
  const f = fixture(t, { subscriber: true });
  const unsubscribe = f.propose('channel.unsubscribe', { channelId: f.channelId });
  assert.deepEqual(unsubscribe.preview.before, { subscribed: true, color: null });
  assert.deepEqual(unsubscribe.preview.after, { subscribed: false, color: null }); assert.equal(unsubscribe.preview.target.name, 'Source');
  assert.deepEqual(unsubscribe.preview.sources, []); assert.equal(unsubscribe.preview.enabled, null); assert.equal(unsubscribe.preview.schedule, null);
  assert.equal(JSON.stringify(unsubscribe.preview).includes('SOURCE PRIVATE PROMPT'), false);
  f.db.prepare('INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?)').run('timeZone', 'Europe/London', now());
  assert.equal(f.decide(unsubscribe).status, 'invalidated');
  assert.equal(previewAskProposal(f.db, unsubscribe).timeZone, 'Asia/Shanghai');
});

test('dynamic access and safe discovery exclude private others and all source secrets', t => {
  const f = fixture(t, { subscriber: true });
  const privateId = createChannel(f.db, f.other.id, { name: 'Hidden', enabled: false });
  createChannel(f.db, f.actor.id, { name: 'Owned', enabled: false, prompt: 'OWN SECRET', collectorSkillIds: [f.skillId] });
  const result = listAskChannels(f.db, f.scope), serialized = JSON.stringify(result);
  assert.equal(result.some(c => c.id === privateId), false); assert.ok(result.some(c => c.id === f.channelId));
  for (const forbidden of ['SOURCE PRIVATE PROMPT', 'OWN SECRET', 'scripts/', 'keys', 'workerToken', 'token_hash', 'prompt', 'schedule']) assert.equal(serialized.includes(forbidden), false);
  const p = f.propose('channel.create', { name: 'Pending' });
  f.db.prepare('DELETE FROM channel_subscriptions WHERE user_id=? AND channel_id=?').run(f.actor.id, f.channelId);
  assert.throws(() => f.decide(p), { code: 'not_found' }); assert.throws(() => f.propose('channel.create', { name: 'No' }), { code: 'not_found' });
  assert.equal(ownedChannelCount(f.db, f.actor.id), 1);
});
