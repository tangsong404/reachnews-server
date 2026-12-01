import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { openDatabase } from '../src/db.mjs';
import {
  addItem, createChannel, createRun, createUser, hashToken, publishBrief, transitionRun,
} from '../src/domain.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';

// Disposable database/materialized files and a loopback PORT=0 server only.
// Do not drain the fixture queue: no model, collector or production service is used.
test('admin run cancellation HTTP authorization, CSRF, preserved history and active-only controls', async t => {
  const root = mkdtempSync(join(tmpdir(), 'run-cancel-http-'));
  const file = join(root, 'db.sqlite');
  const db = openDatabase(file);
  let child;
  let timer;
  try {
    seedCollectorSkills(db);
    const admin = createUser(db, { name: 'cancel-admin', password: 'password-123', tier: 'admin' });
    const free = createUser(db, { name: 'cancel-free', password: 'password-123', tier: 'free' });
    const owner = createUser(db, { name: 'cancel-owner', password: 'password-123', tier: 'pro' });
    // Legacy admin-scoped sessions must not turn a free user into an administrator.
    db.prepare('INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)')
      .run('cancel-free-session', free.id, hashToken('cancel-free-cookie'), 'admin', '2099-01-01T00:00:00Z', new Date().toISOString());
    const connectorId = TEST_COLLECTORS[0].id;
    const channelId = createChannel(db, owner.id, {
      name: '取消测试频道', prompt: 'fixture only', collectorSkillIds: [connectorId],
    });
    const runs = {};
    for (const state of ['queued', 'collecting', 'writing', 'published', 'failed', 'missed', 'cancelled']) {
      const runId = createRun(db, channelId);
      runs[state] = runId;
      if (['collecting', 'writing', 'published', 'failed'].includes(state)) transitionRun(db, runId, 'collecting');
      if (['writing', 'published'].includes(state)) transitionRun(db, runId, 'writing');
      if (state === 'published') {
        publishBrief(db, { runId, channelId, title: '已发布历史日报', sections: [], memorySummary: '保留历史' });
      } else if (['failed', 'missed', 'cancelled'].includes(state)) {
        transitionRun(db, runId, state, `fixture ${state}`);
      }
    }
    // addItem deliberately allows queued fixtures: cancellation must not delete
    // previously materialized raw evidence, even before a worker starts.
    const itemId = addItem(db, {
      runId: runs.queued, connectorId, title: '取消前保留素材', url: 'https://fixture.test/preserved',
      content: 'fixture raw material kept after cancellation', root: join(root, 'items'),
    });
    const itemBefore = db.prepare('SELECT * FROM items WHERE id=?').get(itemId);
    const historyBefore = db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY id').all(runs.queued);
    const originalRunIds = db.prepare('SELECT id FROM runs ORDER BY id').all();
    const historySnapshot = () => ({
      runs: db.prepare('SELECT * FROM runs ORDER BY id').all(),
      items: db.prepare('SELECT * FROM items ORDER BY id').all(),
      events: db.prepare('SELECT * FROM events ORDER BY id').all(),
      briefs: db.prepare('SELECT * FROM briefs ORDER BY id').all(),
      sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all(),
      audit: db.prepare('SELECT * FROM audit_log ORDER BY id').all(),
    });

    child = spawn(process.execPath, ['src/server.mjs'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env, DB_PATH: file, PORT: '0', REACH_CREDENTIAL_KEY: 'cancel-fixture-key',
        ITEM_ROOT: join(root, 'items'), SKILL_ROOT: join(root, 'skills'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    const ready = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('fixture server readiness timeout: ' + diagnostics)), 15000);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('fixture server exited before ready: ' + diagnostics)));
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = /"listeningPort":(\d+)/.exec(output);
        if (match) resolve(Number(match[1]));
      });
    });
    const base = `http://127.0.0.1:${await ready}`;
    clearTimeout(timer);
    const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
    const login = username => request('/admin/login', {
      method: 'POST', body: new URLSearchParams({ username, password: 'password-123' }),
    });
    const signedIn = await login('cancel-admin');
    assert.equal(signedIn.status, 303);
    const setCookie = signedIn.headers.get('set-cookie');
    assert.match(setCookie, /reach_admin_session=/);
    const cookie = setCookie.split(';')[0];
    const page = path => request(path, { headers: { cookie } });
    const list = await page('/admin/runs');
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const listHtml = await list.text();
    const csrfMatch = /name="csrf" value="([a-f0-9]+)"/.exec(listHtml);
    assert.ok(csrfMatch, 'GET /admin/runs supplies the cancellation form token');
    const csrf = csrfMatch[1];
    const sessionToken = cookie.slice('reach_admin_session='.length);
    assert.equal(csrf, hashToken(`${sessionToken}:run-cancel-csrf`));
    const cancel = (runId, values = {}, headers = { cookie }) => request(`/admin/runs/${runId}/cancel`, {
      method: 'POST', headers, body: new URLSearchParams({ csrf, ...values }),
    });
    const assertFlash = (response, path, kind) => {
      assert.equal(response.status, 303);
      const target = new URL(response.headers.get('location'), base);
      assert.equal(target.pathname, path);
      assert.ok(target.searchParams.get(kind), `${kind} flash must explain the outcome`);
      return target;
    };

    await t.test('anonymous, free accounts and mobile bearer credentials cannot cancel', async () => {
      for (const username of ['cancel-free', 'cancel-owner']) {
        const denied = await login(username);
        assert.equal(denied.status, 401, 'non-admin tiers cannot obtain backend sessions');
        assert.equal(denied.headers.get('set-cookie'), null);
      }
      const mobileResponse = await request('/api/v1/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'cancel-admin', password: 'password-123' }),
      });
      assert.equal(mobileResponse.status, 200);
      const mobile = await mobileResponse.json();
      assert.ok(mobile.token);
      const before = historySnapshot();
      for (const headers of [{}, { cookie: 'reach_admin_session=cancel-free-cookie' }, { authorization: `Bearer ${mobile.token}` }]) {
        const deniedPage = await request('/admin/runs', { headers });
        assert.equal(deniedPage.status, 302);
        assert.match(deniedPage.headers.get('location'), /\/admin\/login/);
        const denied = await cancel(runs.queued, {}, headers);
        assert.equal(denied.status, 302);
        assert.match(denied.headers.get('location'), /\/admin\/login/);
      }
      assert.deepEqual(historySnapshot(), before, 'authorization failures must not mutate any run evidence');
    });

    await t.test('missing, incorrect and cross-session CSRF are rejected without mutation', async () => {
      const secondLogin = await login('cancel-admin');
      assert.equal(secondLogin.status, 303);
      const otherCookie = secondLogin.headers.get('set-cookie').split(';')[0];
      const before = historySnapshot();
      const missing = await request(`/admin/runs/${runs.queued}/cancel`, {
        method: 'POST', headers: { cookie }, body: new URLSearchParams({ returnTo: 'list' }),
      });
      assert.equal(missing.status, 403);
      for (const invalid of ['', 'wrong', hashToken(`${sessionToken}:environment-csrf`)]) {
        assert.equal((await cancel(runs.queued, { csrf: invalid })).status, 403);
      }
      assert.equal((await cancel(runs.queued, {}, { cookie: otherCookie })).status, 403);
      assert.equal((await cancel(runs.queued, {}, { cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
      assert.deepEqual(historySnapshot(), before, 'invalid form tokens must not change runs, history or audit');
    });

    await t.test('list and detail expose termination only for active states', async () => {
      const forms = [...listHtml.matchAll(/<form\b[^>]*action="\/admin\/runs\/([^/"]+)\/cancel"[^>]*>[\s\S]*?<\/form>/g)];
      assert.deepEqual(forms.map(match => match[1]).sort(), [runs.queued, runs.collecting, runs.writing].sort());
      for (const form of forms) {
        assert.match(form[0], /终止运行/);
        assert.ok(form[0].includes(`name="csrf" value="${csrf}"`));
        assert.match(form[0], /name="returnTo" value="list"/);
      }
      assert.match(listHtml, /href="\/admin\/runs\?state=cancelled"/);
      for (const [state, runId] of Object.entries(runs)) {
        const response = await page(`/admin/runs/${runId}`);
        assert.equal(response.status, 200);
        const html = await response.text();
        const formAction = `action="/admin/runs/${runId}/cancel"`;
        assert.equal(html.includes(formAction), ['queued', 'collecting', 'writing'].includes(state), state);
        if (['queued', 'collecting', 'writing'].includes(state)) {
          assert.match(html, /终止运行/);
          assert.ok(html.includes(`name="csrf" value="${csrf}"`));
          assert.match(html, /name="returnTo" value="detail"/);
        }
      }
    });

    await t.test('queued cancellation preserves raw items and history and repeat requests are idempotent', async () => {
      const response = await cancel(runs.queued, { returnTo: 'list' });
      const target = assertFlash(response, '/admin/runs', 'ok');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const row = db.prepare('SELECT * FROM runs WHERE id=?').get(runs.queued);
      assert.equal(row.state, 'cancelled');
      assert.ok(row.cancel_requested_at);
      assert.equal(row.cancel_requested_by, admin.id, 'admin may terminate another user\'s channel run');
      assert.ok(row.cancel_reason);
      assert.ok(row.finished_at);
      assert.equal(row.resume_count, 0);
      assert.deepEqual(db.prepare('SELECT * FROM items WHERE id=?').get(itemId), itemBefore);
      assert.equal(readFileSync(itemBefore.content_path, 'utf8'), 'fixture raw material kept after cancellation');
      const events = db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY id').all(runs.queued);
      assert.deepEqual(events.slice(0, historyBefore.length), historyBefore);
      assert.equal(events.filter(event => event.type === 'run.cancel_requested').length, 1);
      assert.equal(events.filter(event => event.type === 'run.cancelled').length, 1);
      const flashed = await page(target.pathname + target.search);
      assert.equal(flashed.status, 200);
      assert.match(await flashed.text(), /运行已终止/);
      const repeated = await cancel(runs.queued);
      assertFlash(repeated, `/admin/runs/${runs.queued}`, 'ok');
      assert.deepEqual(db.prepare('SELECT * FROM runs WHERE id=?').get(runs.queued), row);
      assert.deepEqual(db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY id').all(runs.queued), events);
      assert.deepEqual(db.prepare('SELECT id FROM runs ORDER BY id').all(), originalRunIds, 'cancel must not enqueue a retry');
      assert.equal(db.prepare("SELECT count(*) c FROM runs WHERE trigger IN ('retry','failure-retry')").get().c, 0);
      assert.equal(db.prepare('SELECT count(*) c FROM briefs WHERE run_id=?').get(runs.queued).c, 0);
      const detail = await page(`/admin/runs/${runs.queued}`).then(r => r.text());
      assert.match(detail, /取消前保留素材/);
      assert.match(detail, /run\.cancel_requested/);
      assert.match(detail, /run\.cancelled/);
      for (const action of ['cancel', 'resume', 'retry']) {
        assert.ok(!detail.includes(`action="/admin/runs/${runs.queued}/${action}"`), `cancelled runs have no ${action} control`);
      }
    });

    await t.test('published and failed runs cannot be cancelled or accidentally retried', async () => {
      const before = historySnapshot();
      for (const state of ['published', 'failed', 'missed']) {
        const response = await cancel(runs[state]);
        const target = assertFlash(response, `/admin/runs/${runs[state]}`, 'error');
        assert.match(target.searchParams.get('error'), /已结束|不能终止/);
      }
      assert.deepEqual(historySnapshot(), before);
      assert.deepEqual(db.prepare('SELECT id FROM runs ORDER BY id').all(), originalRunIds);
    });

    await t.test('cancelled list filter keeps cancelled history without active controls', async () => {
      const response = await page('/admin/runs?state=cancelled');
      assert.equal(response.status, 200);
      const html = await response.text();
      for (const state of ['queued', 'cancelled']) assert.ok(html.includes(`href="/admin/runs/${runs[state]}"`));
      for (const state of ['collecting', 'writing', 'published', 'failed', 'missed']) {
        assert.ok(!html.includes(`href="/admin/runs/${runs[state]}"`), `${state} must not leak into cancelled filter`);
      }
      assert.doesNotMatch(html, /action="\/admin\/runs\/[^/"]+\/cancel"/);
      const unfiltered = await page('/admin/runs').then(r => r.text());
      assert.ok(!unfiltered.includes(`action="/admin/runs/${runs.queued}/cancel"`));
      assert.deepEqual(db.prepare('SELECT id FROM runs ORDER BY id').all(), originalRunIds);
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
