import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openDatabase } from '../src/db.mjs';
import {
  addItem, createChannel, createRun, createUser, publishBrief, softDeleteChannel,
  subscribeChannel, transitionRun,
} from '../src/domain.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';

// Real admin cookies and mobile bearer sessions, but a disposable database and
// PORT=0 loopback listener only. Never drain runs or invoke collectors/models.
test('admin ownership transfers preserve history and revoke stale owner mutations over HTTP', async t => {
  const root = mkdtempSync(join(tmpdir(), 'channel-ownership-http-'));
  const file = join(root, 'db.sqlite');
  const db = openDatabase(file);
  let child;
  let timer;
  try {
    seedCollectorSkills(db);
    const password = 'ownership-password-123';
    const admin = createUser(db, { name: 'ownership-admin', password, tier: 'admin' });
    const oldOwner = createUser(db, { name: 'ownership-old', password, tier: 'pro' });
    const newOwner = createUser(db, { name: 'ownership-new', password, tier: 'pro' });
    const subscriber = createUser(db, { name: 'ownership-subscriber', password, tier: 'free' });
    const fullTarget = createUser(db, { name: 'ownership-full', password, tier: 'free' });
    const disabledTarget = createUser(db, { name: 'ownership-disabled', password, tier: 'pro' });
    db.prepare('UPDATE users SET deleted_at=? WHERE id=?').run(new Date().toISOString(), disabledTarget.id);
    const collectorId = TEST_COLLECTORS[0].id;
    const makeChannel = (name, ownerId = oldOwner.id) => createChannel(db, ownerId, {
      name, prompt: 'Original fixture prompt', tone: 'Original tone', published: true,
      schedule: { mon: ['08:00'] }, collectorSkillIds: [collectorId],
    });
    const channelId = makeChannel('Transfer with retained history');
    const controlId = makeChannel('Same-owner and legacy forms');
    const invalidId = makeChannel('Rejected transfers must be atomic');
    const deletedId = makeChannel('Deleted channel must stay deleted');
    softDeleteChannel(db, deletedId);
    makeChannel('Free target already owns its one channel', fullTarget.id);
    subscribeChannel(db, newOwner.id, channelId, '#111111');
    subscribeChannel(db, subscriber.id, channelId, '#222222');
    const subscriberBefore = db.prepare('SELECT * FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(subscriber.id, channelId);

    const runId = createRun(db, channelId);
    transitionRun(db, runId, 'collecting');
    const itemId = addItem(db, {
      runId, connectorId: collectorId, title: 'Historical fixture evidence',
      url: 'https://fixture.test/ownership-evidence', content: 'Historical ownership evidence remains intact',
      root: join(root, 'items'),
    });
    transitionRun(db, runId, 'writing');
    const briefId = publishBrief(db, {
      runId, channelId, title: 'Historical ownership brief', memorySummary: 'Keep original history',
      sections: [{ title: 'Evidence', items: [{ title: 'Retained source', summary: 'Fixture only', itemIds: [itemId] }] }],
    });
    const row = id => db.prepare('SELECT * FROM channels WHERE id=?').get(id);
    const subscriptions = id => db.prepare('SELECT * FROM channel_subscriptions WHERE channel_id=? ORDER BY id').all(id);
    const history = () => ({
      runs: db.prepare('SELECT * FROM runs WHERE channel_id=? ORDER BY id').all(channelId),
      briefs: db.prepare('SELECT * FROM briefs WHERE channel_id=? ORDER BY id').all(channelId),
      items: db.prepare('SELECT * FROM items WHERE run_id=? ORDER BY id').all(runId),
      events: db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY id').all(runId),
      sessions: db.prepare('SELECT * FROM sessions WHERE brief_id=? ORDER BY id').all(briefId),
    });
    const historyBefore = history();
    const rawPath = historyBefore.items[0].content_path;
    const rawBefore = readFileSync(rawPath, 'utf8');
    const active = ['queued', 'collecting', 'writing'].map(state => {
      const id = makeChannel(`Active ${state}`);
      const run = createRun(db, id);
      if (state !== 'queued') transitionRun(db, run, 'collecting');
      if (state === 'writing') transitionRun(db, run, 'writing');
      return { id, run, state };
    });

    child = spawn(process.execPath, ['src/server.mjs'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env, DB_PATH: file, PORT: '0', REACH_CREDENTIAL_KEY: 'ownership-disposable-key',
        ITEM_ROOT: join(root, 'items'), SKILL_ROOT: join(root, 'skills'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Fixture readiness timeout: ' + diagnostics)), 15000);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Fixture server exited before ready: ' + diagnostics)));
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = /"listeningPort":(\d+)/.exec(output);
        if (match) resolve(Number(match[1]));
      });
    });
    clearTimeout(timer);
    const base = `http://127.0.0.1:${port}`;
    const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
    const login = await request('/admin/login', {
      method: 'POST', body: new URLSearchParams({ username: admin.name, password }),
    });
    assert.equal(login.status, 303);
    assert.match(login.headers.get('set-cookie'), /reach_admin_session=/);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const tokens = {};
    for (const [role, user] of Object.entries({ oldOwner, newOwner, subscriber })) {
      const response = await request('/api/v1/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: user.name, password }),
      });
      assert.equal(response.status, 200);
      tokens[role] = (await response.json()).token;
      assert.ok(tokens[role]);
    }
    const api = (path, role = 'oldOwner', method = 'GET', values) => request(path, {
      method, headers: { authorization: `Bearer ${tokens[role]}`, ...(values === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(values === undefined ? {} : { body: JSON.stringify(values) }),
    });
    const get = async (path, role) => {
      const response = await api(path, role);
      assert.equal(response.status, 200, path);
      return response.json();
    };
    const form = (overrides = {}) => ({
      name: 'Edited ownership channel', prompt: 'Edited fixture prompt', tone: 'Edited tone',
      kind: 'channel', enabled: '1', published: '1', sched_tue: '09:15',
      collectorSkillIds: collectorId, ...overrides,
    });
    const edit = (id, values) => request(`/admin/channels/${id}/edit`, {
      method: 'POST', headers: { cookie }, body: new URLSearchParams(values),
    });
    const assertFlash = (response, kind) => {
      assert.equal(response.status, 303);
      const target = new URL(response.headers.get('location'), base);
      assert.ok(target.searchParams.get(kind), `${kind} flash must explain the outcome: ${target}`);
      return target;
    };
    const assertHistory = () => {
      assert.deepEqual(history(), historyBefore, 'transfer, unsubscribe and soft deletion must preserve all historical records');
      assert.equal(readFileSync(rawPath, 'utf8'), rawBefore);
    };

    await t.test('real admin edit saves the new owner and cleans only its redundant subscription', async () => {
      const staleDetail = await get(`/api/v1/channels/${channelId}`, 'oldOwner');
      assert.equal(staleDetail.owner, 'creator', 'keep this pre-transfer mobile identity stale');
      const response = await edit(channelId, form({ userId: newOwner.id }));
      assertFlash(response, 'ok');
      const saved = row(channelId);
      assert.equal(saved.user_id, newOwner.id, 'the form userId must actually be persisted');
      assert.equal(saved.name, 'Edited ownership channel');
      assert.equal(saved.prompt, 'Edited fixture prompt');
      assert.equal(saved.tone, 'Edited tone');
      assert.deepEqual(JSON.parse(saved.schedule_json), { tue: ['09:15'] });
      assert.equal(saved.deleted_at, null);
      assert.equal(saved.published, 1);
      assert.deepEqual(subscriptions(channelId), [subscriberBefore], 'do not auto-subscribe the old owner or disturb other subscribers');
      assert.equal((await get(`/api/v1/channels/${channelId}`, 'newOwner')).owner, 'creator');
      const discovered = (await get('/api/v1/channels?discover=1', 'subscriber')).items.find(item => item.id === channelId);
      assert.deepEqual(discovered.creator, { id: newOwner.id, name: newOwner.name, avatarUrl: null });
      assert.equal((await get(`/api/v1/channels/${channelId}`, 'subscriber')).owner, 'subscriber');
      assertHistory();
    });

    await t.test('former owner has no implicit read grant and stale DELETE/PATCH cannot mutate the channel', async () => {
      for (const path of [`/api/v1/channels/${channelId}`, `/api/v1/channels/${channelId}/briefs`, `/api/v1/briefs/${briefId}`, `/api/v1/briefs/${briefId}/items/${itemId}`]) {
        assert.equal((await api(path, 'oldOwner')).status, 404, path);
      }
      const before = row(channelId);
      const staleDelete = await api(`/api/v1/channels/${channelId}`, 'oldOwner', 'DELETE');
      assert.ok([403, 404].includes(staleDelete.status), 'stale owner DELETE is not an unsubscribe alias');
      assert.equal((await api(`/api/v1/channels/${channelId}`, 'oldOwner', 'PATCH', { name: 'Unauthorized old owner edit' })).status, 403);
      assert.deepEqual(row(channelId), before);
      assert.equal(row(channelId).deleted_at, null);
      assert.deepEqual(subscriptions(channelId), [subscriberBefore]);
      assertHistory();
    });

    await t.test('explicit subscription restores subscriber-only reads, and DELETE subscribe only removes that relation', async () => {
      assert.equal((await api(`/api/v1/channels/${channelId}/subscribe`, 'oldOwner', 'POST', { color: '#333333' })).status, 201);
      const detail = await get(`/api/v1/channels/${channelId}`, 'oldOwner');
      assert.equal(detail.owner, 'subscriber');
      assert.equal(detail.subscribed, true);
      assert.equal((await get(`/api/v1/briefs/${briefId}`, 'oldOwner')).id, briefId);
      const before = row(channelId);
      const relations = subscriptions(channelId);
      const staleDelete = await api(`/api/v1/channels/${channelId}`, 'oldOwner', 'DELETE');
      assert.ok([403, 404].includes(staleDelete.status));
      assert.deepEqual(subscriptions(channelId), relations, 'channel DELETE must not silently cancel a subscription either');
      assert.equal((await api(`/api/v1/channels/${channelId}`, 'oldOwner', 'PATCH', { prompt: 'Subscriber must not edit' })).status, 403);
      const cancelled = await api(`/api/v1/channels/${channelId}/subscribe`, 'oldOwner', 'DELETE');
      assert.equal(cancelled.status, 200);
      assert.equal((await cancelled.json()).subscribed, false);
      assert.deepEqual(row(channelId), before, 'unsubscribe must not delete or rewrite the channel body');
      assert.deepEqual(subscriptions(channelId), [subscriberBefore]);
      assert.equal((await api(`/api/v1/channels/${channelId}`, 'oldOwner')).status, 404);
      assert.equal((await get(`/api/v1/channels/${channelId}`, 'subscriber')).subscribed, true);
      assert.equal((await get(`/api/v1/briefs/${briefId}/items/${itemId}`, 'newOwner')).content, rawBefore);
      assertHistory();
    });

    await t.test('new owner can edit and soft-delete an idle channel without losing history', async () => {
      const edited = await api(`/api/v1/channels/${channelId}`, 'newOwner', 'PATCH', { name: 'New owner mobile edit', tone: 'New owner tone' });
      assert.equal(edited.status, 200);
      assert.equal((await edited.json()).owner, 'creator');
      assert.equal(row(channelId).name, 'New owner mobile edit');
      assert.equal(row(channelId).user_id, newOwner.id);
      assert.equal(db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c, 0);
      const response = await api(`/api/v1/channels/${channelId}`, 'newOwner', 'DELETE');
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { id: channelId, deleted: true });
      assert.ok(row(channelId).deleted_at);
      assert.equal(row(channelId).enabled, 0);
      for (const role of ['oldOwner', 'newOwner', 'subscriber']) assert.equal((await api(`/api/v1/channels/${channelId}`, role)).status, 404);
      assertHistory();
    });

    await t.test('invalid, disabled, empty and quota-full targets reject every submitted field atomically', async () => {
      for (const userId of [disabledTarget.id, 'usr_does_not_exist', '', '   ', fullTarget.id]) {
        const before = row(invalidId);
        const relations = subscriptions(invalidId);
        const response = await edit(invalidId, form({
          userId, name: 'Must not partially save', prompt: 'Must not save prompt', tone: 'Must not save tone',
          kind: 'follow', enabled: '0', published: '0', sched_tue: '23:59', collectorSkillIds: TEST_COLLECTORS[1].id,
        }));
        assertFlash(response, 'error');
        assert.deepEqual(row(invalidId), before, `invalid target ${JSON.stringify(userId)} must leave all fields untouched`);
        assert.deepEqual(subscriptions(invalidId), relations);
      }
    });

    await t.test('same owner and legacy forms still edit, but deleted channels never edit or resurrect', async () => {
      assertFlash(await edit(controlId, form({ userId: oldOwner.id, name: 'Same owner edit' })), 'ok');
      assert.equal(row(controlId).user_id, oldOwner.id);
      assert.equal(row(controlId).name, 'Same owner edit');
      assertFlash(await edit(controlId, form({ name: 'Legacy form has no userId' })), 'ok');
      assert.equal(row(controlId).user_id, oldOwner.id);
      assert.equal(row(controlId).name, 'Legacy form has no userId');
      const before = row(deletedId);
      for (const values of [form({ userId: newOwner.id, name: 'Must not resurrect' }), form({ name: 'Legacy must not rewrite deleted row' })]) {
        assertFlash(await edit(deletedId, values), 'error');
        assert.deepEqual(row(deletedId), before);
      }
    });

    await t.test('each active state blocks transfer and owner DELETE with no partial mutation', async () => {
      for (const { id, run, state } of active) {
        const before = row(id);
        const runBefore = db.prepare('SELECT * FROM runs WHERE id=?').get(run);
        assertFlash(await edit(id, form({ userId: newOwner.id, name: `Must not transfer ${state}` })), 'error');
        assert.deepEqual(row(id), before, `${state} cannot transfer or save other fields`);
        const response = await api(`/api/v1/channels/${id}`, 'oldOwner', 'DELETE');
        assert.equal(response.status, 409, `${state} deletion must report busy`);
        assert.deepEqual(row(id), before);
        assert.deepEqual(db.prepare('SELECT * FROM runs WHERE id=?').get(run), runBefore);
        assert.equal((await api(`/api/v1/channels/${id}`, 'newOwner')).status, 404);
      }
    });
  } finally {
    clearTimeout(timer);
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    db.close();
  }
});
