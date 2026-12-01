import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openDatabase } from '../src/db.mjs';
import {
  addItem, createChannel, createRun, createUser, publishBrief, subscribeChannel,
  transitionRun, updateChannelCollection,
} from '../src/domain.mjs';
import { getSkill, listSkills, saveSkill } from '../src/skills.mjs';
import {
  approveCollectorSkill, collectorCapability, collectorPackage, listCollectorSkills,
  replaceSkillFiles, saveCollectorCredential,
} from '../src/collector-skills.mjs';
import { saveCollectorIcon } from '../src/collector-icons.mjs';

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#6366f1"/></svg>';
const PRIVATE_BODY = 'FIXTURE_SKILL_BODY_NOT_A_DISPLAY_FIELD';
const PRIVATE_SCRIPT = 'FIXTURE_SCRIPT_NOT_A_DISPLAY_FIELD';
const PRIVATE_SECRET = 'FIXTURE_SECRET_NOT_A_DISPLAY_FIELD';
const PRIVATE_KEY = 'FIXTURE_API_TOKEN';
const CREDENTIAL_KEY = 'brief-connectors-disposable-test-key';

// Real HTTP server and domain publication, but only a disposable SQLite database,
// PORT=0 loopback listener and synthetic material. Never drain runs or call a model.
test('brief source DTOs retain actual historical collectors and icons after admin deletion', async t => {
  const root = mkdtempSync(join(tmpdir(), 'brief-connectors-http-'));
  const file = join(root, 'db.sqlite');
  const db = openDatabase(file);
  let child;
  let timer;
  try {
    const admin = createUser(db, { name: 'sources-admin', password: 'password-123', tier: 'admin' });
    const owner = createUser(db, { name: 'sources-owner', password: 'password-123', tier: 'pro' });
    const subscriber = createUser(db, { name: 'sources-subscriber', password: 'password-123', tier: 'pro' });
    createUser(db, { name: 'sources-stranger', password: 'password-123', tier: 'pro' });
    const collectors = ['source-primary', 'source-secondary'].map(name => {
      const id = saveSkill(db, { name, description: 'Synthetic test collector', body: PRIVATE_BODY, agents: ['collector'] });
      replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: `# ${PRIVATE_SCRIPT}\nprintf '[]' > result.json\n` }]);
      const version = collectorPackage(db, id).version;
      approveCollectorSkill(db, id, { version, scripts: ['scripts/fetch.sh'], keys: [PRIVATE_KEY], userId: admin.id });
      saveCollectorCredential(db, id, PRIVATE_KEY, PRIVATE_SECRET, { secret: CREDENTIAL_KEY, userId: admin.id });
      return { id, name, version };
    });
    const [primary, secondary] = collectors;
    const { iconUrl } = saveCollectorIcon(db, primary.id, ICON, { userId: admin.id });
    const channelId = createChannel(db, owner.id, {
      name: 'Historical source channel', published: true, collectorSkillIds: [primary.id],
    });
    const privateChannelId = createChannel(db, owner.id, {
      name: 'Private source channel', collectorSkillIds: [secondary.id],
    });
    const dependentChannelId = createChannel(db, owner.id, {
      name: 'Must pause on deletion', collectorSkillIds: [primary.id],
    });
    subscribeChannel(db, subscriber.id, channelId);
    let sequence = 0;
    const publish = (channel, sources, extraReferences = []) => {
      const runId = createRun(db, channel);
      transitionRun(db, runId, 'collecting');
      const items = sources.map((source, index) => addItem(db, {
        runId, connectorId: source.id, title: `Material ${index}`, url: `https://fixture.test/${runId}/${index}`,
        content: 'Synthetic evidence only', root: join(root, 'items'),
        metadata: source.snapshotName ? { collectorSkill: { id: source.id, name: source.snapshotName } } : {},
      }));
      transitionRun(db, runId, 'writing');
      const id = publishBrief(db, {
        runId, channelId: channel, title: `Historical brief ${sequence}`,
        sections: [{ title: 'Sources', items: [{ title: 'Evidence', summary: 'Fixture', itemIds: [...items, ...items, ...extraReferences] }] }],
      });
      // Unique timestamps keep pagination tests deterministic without wall-clock waits.
      db.prepare('UPDATE briefs SET created_at=? WHERE id=?').run(`2026-01-01T00:00:${String(sequence++).padStart(2, '0')}.000Z`, id);
      return { id, runId, items };
    };
    const foreign = publish(privateChannelId, [secondary]);
    const historic = publish(channelId, [{ ...primary, snapshotName: 'Primary at collection time' }], [...foreign.items, 'missing-item']);
    // Unreferenced material from the correct run must not become a displayed source.
    addItem(db, { runId: historic.runId, connectorId: secondary.id, title: 'Not cited', url: 'https://fixture.test/not-cited', content: '', root: join(root, 'items') });
    const multi = publish(channelId, [primary, secondary, primary]);
    const empty = publish(channelId, []);
    db.prepare('INSERT INTO connectors(id,name,kind,config_json,removed,created_at) VALUES(?,?,?,?,?,?)')
      .run('legacy-fixture', 'Legacy source', 'rss', JSON.stringify({ token: PRIVATE_SECRET }), 1, new Date().toISOString());
    const legacy = publish(channelId, [{ id: 'legacy-fixture' }]);
    updateChannelCollection(db, channelId, { collectorSkillIds: [secondary.id] });
    // Mutable Skill names must not replace the material's captured display name.
    db.prepare('UPDATE skills SET name=? WHERE id=?').run('source-primary-renamed', primary.id);
    const ordinaryId = saveSkill(db, { name: 'ordinary-writer', description: 'Non collector', body: 'Fixture writer', agents: ['writer'] });
    replaceSkillFiles(db, ordinaryId, [{ path: 'notes.txt', content: 'Non collector attachment' }]);

    child = spawn(process.execPath, ['src/server.mjs'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, DB_PATH: file, PORT: '0', REACH_CREDENTIAL_KEY: CREDENTIAL_KEY, ITEM_ROOT: join(root, 'items'), SKILL_ROOT: join(root, 'skills') },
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
    const tokens = {};
    for (const role of ['owner', 'subscriber', 'stranger']) {
      const response = await request('/api/v1/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: `sources-${role}`, password: 'password-123' }),
      });
      assert.equal(response.status, 200);
      tokens[role] = (await response.json()).token;
    }
    const login = await request('/admin/login', { method: 'POST', body: new URLSearchParams({ username: 'sources-admin', password: 'password-123' }) });
    assert.equal(login.status, 303);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const get = async (path, role = 'owner') => {
      const response = await request(path, { headers: { authorization: `Bearer ${tokens[role]}` } });
      assert.equal(response.status, 200, path);
      return response.json();
    };
    const post = (id, action, values = {}) => request(`/admin/skills/${id}/${action}`, {
      method: 'POST', headers: { cookie }, body: new URLSearchParams(values),
    });
    const assertSafeSources = sources => {
      assert.ok(Array.isArray(sources), 'every brief DTO has a connectors array');
      for (const source of sources) {
        assert.deepEqual(Object.keys(source).sort(), ['deleted', 'iconUrl', 'id', 'name']);
        assert.equal(typeof source.deleted, 'boolean');
      }
      const serialized = JSON.stringify(sources);
      for (const privateValue of [PRIVATE_BODY, PRIVATE_SCRIPT, PRIVATE_SECRET, PRIVATE_KEY, primary.version, secondary.version]) {
        assert.ok(!serialized.includes(privateValue), 'display source must not leak executable content, secrets or approval metadata');
      }
    };
    const expectedHistorical = deleted => [{ id: primary.id, name: 'Primary at collection time', iconUrl, deleted }];
    const pages = async (path, role = 'owner', headers) => {
      const rows = [];
      let cursor;
      do {
        const url = `${path}${path.includes('?') ? '&' : '?'}limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        let page;
        if (headers) {
          const response = await request(url, { headers });
          assert.equal(response.status, 200, url);
          page = await response.json();
        } else page = await get(url, role);
        rows.push(...page.items);
        cursor = page.nextCursor;
        assert.ok(rows.length <= 10, 'pagination must terminate without duplicates');
      } while (cursor);
      assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
      for (const row of rows) assertSafeSources(row.connectors);
      return rows;
    };
    const assertSurfaces = async deleted => {
      for (const role of ['owner', 'subscriber']) {
        const detail = await get(`/api/v1/briefs/${historic.id}`, role);
        assertSafeSources(detail.connectors);
        assert.deepEqual(detail.connectors, expectedHistorical(deleted));
        const all = await pages('/api/v1/briefs', role);
        const channel = await pages(`/api/v1/channels/${channelId}/briefs`, role);
        const cursor = (await get('/api/v1/cursor', role)).briefs;
        for (const list of [all, channel, cursor]) {
          for (const row of list) assertSafeSources(row.connectors);
          assert.deepEqual(list.find(row => row.id === historic.id)?.connectors, expectedHistorical(deleted));
        }
        for (const list of [all, cursor]) {
          assert.equal(list.some(row => row.id === foreign.id), role === 'owner', 'subscription does not grant private-channel access');
        }
        assert.deepEqual((await get(`/api/v1/channels/${channelId}`, role)).collectorSkillIds, [secondary.id]);
      }
      const adminRows = await pages('/admin/api/briefs', null, { cookie });
      assert.deepEqual(adminRows.find(row => row.id === historic.id)?.connectors, expectedHistorical(deleted));
      assert.ok(adminRows.some(row => row.id === foreign.id), 'administrator can inspect another user\'s private history');
      const multiSources = (await get(`/api/v1/briefs/${multi.id}`)).connectors;
      assertSafeSources(multiSources);
      assert.equal(multiSources.length, 2, 'same connector referenced repeatedly is deduplicated');
      assert.equal(multiSources.find(source => source.id === secondary.id).iconUrl, null, 'no icon means null, not a fabricated URL');
      assert.deepEqual((await get(`/api/v1/briefs/${empty.id}`)).connectors, []);
      assert.deepEqual((await get(`/api/v1/briefs/${legacy.id}`)).connectors, [{ id: 'legacy-fixture', name: 'Legacy source', iconUrl: null, deleted: true }]);
    };

    await t.test('owner/subscriber list, channel, detail, cursor and admin DTOs use only referenced run material', async () => {
      await assertSurfaces(false);
      for (const path of [`/api/v1/briefs/${historic.id}`, `/api/v1/channels/${channelId}/briefs`, `/api/v1/briefs/${foreign.id}`]) {
        assert.equal((await request(path, { headers: { authorization: `Bearer ${tokens.stranger}` } })).status, 404, path);
      }
      assert.deepEqual((await get('/api/v1/briefs', 'stranger')).items, []);
      assert.deepEqual((await get('/api/v1/cursor', 'stranger')).briefs, []);
      assert.equal((await request('/api/v1/briefs')).status, 401);
      assert.equal((await request('/admin/api/briefs', { headers: { authorization: `Bearer ${tokens.owner}` } })).status, 401);
    });

    await t.test('real admin deletion archives collector, pauses dependent channels and preserves public cached SVG', async () => {
      const before = await request(iconUrl);
      assert.equal(before.status, 200);
      const originalSvg = await before.text();
      const etag = before.headers.get('etag');
      assert.ok(etag);
      const response = await post(primary.id, 'delete');
      assert.equal(response.status, 303);
      assert.ok(new URL(response.headers.get('location'), base).searchParams.has('ok'));
      const archived = db.prepare('SELECT * FROM skills WHERE id=?').get(primary.id);
      assert.ok(archived.deleted_at);
      assert.equal(archived.enabled, 0);
      assert.equal(db.prepare('SELECT enabled FROM channels WHERE id=?').get(dependentChannelId).enabled, 0);
      assert.equal(db.prepare('SELECT enabled FROM channels WHERE id=?').get(channelId).enabled, 1, 'unrelated current source is not paused');
      assert.equal(getSkill(db, primary.id), null);
      assert.equal(getSkill(db, archived.name), null);
      assert.ok(!listSkills(db).some(skill => skill.id === primary.id));
      assert.ok(!listCollectorSkills(db, { includeUnavailable: true }).some(skill => skill.id === primary.id));
      assert.throws(() => collectorCapability(db, primary.id), error => error.code === 'skill_deleted');
      for (const path of ['/api/v1/collector-skills', '/admin/api/collector-skills']) {
        const catalog = path.startsWith('/admin')
          ? await request(path, { headers: { cookie } }).then(r => r.json()) : await get(path);
        assert.ok(!catalog.items.some(skill => skill.id === primary.id));
      }
      for (const method of ['GET', 'HEAD']) {
        const image = await request(iconUrl, { method });
        assert.equal(image.status, 200);
        assert.match(image.headers.get('content-type'), /image\/svg\+xml/);
        assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
        assert.match(image.headers.get('content-security-policy'), /default-src 'none'/);
        assert.match(image.headers.get('content-security-policy'), /sandbox/);
        assert.equal(image.headers.get('etag'), etag);
        assert.equal(image.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
        assert.equal(await image.text(), method === 'HEAD' ? '' : originalSvg);
        const cached = await request(iconUrl, { method, headers: { 'if-none-match': etag } });
        assert.equal(cached.status, 304);
        assert.equal(cached.headers.get('x-content-type-options'), 'nosniff');
        assert.match(cached.headers.get('content-security-policy'), /sandbox/);
        assert.equal(await cached.text(), '');
      }
      await assertSurfaces(true);
    });

    await t.test('archived collectors cannot be edited, approved or enabled through backend actions', async () => {
      const before = db.prepare('SELECT * FROM skills WHERE id=?').get(primary.id);
      const iconBefore = db.prepare('SELECT * FROM collector_skill_icons WHERE skill_id=?').get(primary.id);
      const form = new FormData();
      form.set('icon', new Blob([ICON.replace('#6366f1', '#10b981')], { type: 'image/svg+xml' }), 'replacement.svg');
      const upload = await request(`/admin/skills/${primary.id}/icon`, { method: 'POST', headers: { cookie }, body: form });
      assert.equal(upload.status, 303);
      assert.ok(new URL(upload.headers.get('location'), base).searchParams.has('error'));
      for (const [action, values] of [['approve', { version: primary.version, scripts: 'scripts/fetch.sh' }], ['toggle', {}], ['agents', { agents: 'writer' }], ['credentials', { key: PRIVATE_KEY, value: 'must-not-save' }]]) {
        const response = await post(primary.id, action, values);
        assert.equal(response.status, 303);
        assert.ok(new URL(response.headers.get('location'), base).searchParams.has('error'), action);
      }
      // An error response may be JSON rather than a flash, but must never erase the asset.
      const clear = await post(primary.id, 'icon/delete');
      assert.ok(clear.status >= 400 || (clear.status === 303 && new URL(clear.headers.get('location'), base).searchParams.has('error')));
      assert.deepEqual(db.prepare('SELECT * FROM skills WHERE id=?').get(primary.id), before);
      assert.deepEqual(db.prepare('SELECT * FROM collector_skill_icons WHERE skill_id=?').get(primary.id), iconBefore);
      assert.equal(db.prepare('SELECT count(*) c FROM collector_skill_approvals WHERE skill_id=?').get(primary.id).c, 0);
      assert.equal(db.prepare('SELECT count(*) c FROM collector_skill_credentials WHERE skill_id=?').get(primary.id).c, 0);
    });

    await t.test('non-collector deletion retains legacy hard-delete behavior', async () => {
      const response = await post(ordinaryId, 'delete');
      assert.equal(response.status, 303);
      assert.ok(new URL(response.headers.get('location'), base).searchParams.has('ok'));
      assert.equal(db.prepare('SELECT * FROM skills WHERE id=?').get(ordinaryId), undefined);
      assert.equal(db.prepare('SELECT count(*) c FROM skill_files WHERE skill_id=?').get(ordinaryId).c, 0);
      assert.equal((await request(iconUrl)).status, 200, 'unrelated hard deletion does not remove archived collector assets');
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
