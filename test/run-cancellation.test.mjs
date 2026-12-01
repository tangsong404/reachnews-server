import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../src/db.mjs';
import { createUser, createChannel, createRun, addItem, publishBrief, transitionRun, requestRunCancellation, settleStaleRuns, RUN_OVERALL_TIMEOUT_MS, RUN_STALE_GRACE_MS } from '../src/domain.mjs';
import { createRecorder } from '../src/trace.mjs';
import { makeRunEngine } from '../src/run-engine.mjs';
import { replaceSkillFiles, approveCollectorSkill, collectorPackage } from '../src/collector-skills.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 4000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const value = fn(); if (value) return value; await delay(10); }
  throw new Error('timed out waiting for cancellation condition');
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'reach-cancel-')), file = join(root, 'test.sqlite');
  const db = openDatabase(file); seedCollectorSkills(db);
  const user = createUser(db, { name: 'owner' });
  const channelId = createChannel(db, user.id, { name: 'Cancellation fixture', collectorSkillIds: [TEST_COLLECTORS[0].id] });
  return { root, file, db, user, channelId };
}
function writingRun(db, channelId) {
  const runId = createRun(db, channelId); transitionRun(db, runId, 'collecting'); transitionRun(db, runId, 'writing'); return runId;
}

test('durable queued cancellation is atomic, owner checked and idempotent across connections/engines', async () => {
  const { db, file, channelId, user } = fixture(), other = openDatabase(file);
  try {
    const runId = createRun(db, channelId), engine = makeRunEngine(db), remote = makeRunEngine(other);
    assert.throws(() => requestRunCancellation(other, runId, { userId: 'someone-else' }), { code: 'run_not_found', status: 404 });
    assert.deepEqual(requestRunCancellation(other, runId, { userId: user.id, reason: 'Stop queued' }), { status: 'cancelled', runId, state: 'cancelled' });
    assert.equal(remote.cancel(runId).status, 'cancelled');
    assert.equal((await engine.executeRun(runId, channelId)).state, 'cancelled');
    assert.equal(await engine.drain(), 0);
    const row = db.prepare('SELECT * FROM runs WHERE id=?').get(runId);
    assert.equal(row.started_at, null); assert.equal(row.cancel_requested_by, user.id); assert.ok(row.finished_at);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.cancel_requested'").get(runId).n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.cancelled'").get(runId).n, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM agent_traces WHERE run_id=?').get(runId).n, 0);
    assert.throws(() => engine.resume(runId), { code: 'run_cancelled' });
    assert.throws(() => requestRunCancellation(db, 'missing'), { code: 'run_not_found' });
  } finally { other.close(); db.close(); }
});

test('lost workers finish requested cancellation only after the existing overall timeout plus grace', () => {
  const { db, channelId } = fixture();
  try {
    const runId = writingRun(db, channelId), recorder = createRecorder(db, runId);
    const traceId = recorder.startTrace({ role: 'writer', label: 'Lost worker' });
    recorder.startStep({ traceId, kind: 'turn', title: 'Interrupted model request' });
    requestRunCancellation(db, runId, { reason: 'Admin stopped this run' });
    const startedAt = Date.parse(db.prepare('SELECT started_at FROM runs WHERE id=?').get(runId).started_at);
    const deadline = startedAt + RUN_OVERALL_TIMEOUT_MS + RUN_STALE_GRACE_MS;
    assert.deepEqual(settleStaleRuns(db, { now_: deadline - 1 }), []);
    assert.equal(db.prepare('SELECT state FROM runs WHERE id=?').get(runId).state, 'writing');
    assert.equal(db.prepare('SELECT status FROM agent_traces WHERE id=?').get(traceId).status, 'running');
    assert.deepEqual(settleStaleRuns(db, { now_: deadline + 1 }), [runId]);
    const finished = db.prepare('SELECT state,finished_at,missed_reason FROM runs WHERE id=?').get(runId);
    assert.equal(finished.state, 'cancelled'); assert.ok(finished.finished_at); assert.equal(finished.missed_reason, 'Admin stopped this run');
    assert.equal(db.prepare('SELECT status FROM agent_traces WHERE id=?').get(traceId).status, 'aborted');
    assert.equal(db.prepare("SELECT count(*) n FROM agent_steps WHERE run_id=? AND status='running'").get(runId).n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.failed'").get(runId).n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.cancelled'").get(runId).n, 1);
    assert.deepEqual(settleStaleRuns(db, { now_: deadline + 1000 }), []);
    assert.equal(requestRunCancellation(db, runId).status, 'cancelled');
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.cancelled'").get(runId).n, 1);
    // It no longer occupies the channel's busy slot; no engine work need start.
    assert.equal(makeRunEngine(db, { maxTotal: 0 }).start(channelId).state, 'queued');
  } finally { db.close(); }
});

test('cancel request blocks publication and new material but preserves historical items/briefs', () => {
  const { db, file, root, channelId } = fixture(), other = openDatabase(file);
  try {
    const historical = writingRun(db, channelId);
    const briefId = publishBrief(db, { runId: historical, channelId, title: 'Published history', sections: [] });
    const runId = writingRun(db, channelId);
    const itemId = addItem(db, { runId, connectorId: 'fixture', title: 'Evidence', url: 'https://example.com', content: 'keep', root });
    assert.equal(requestRunCancellation(other, runId, { userId: 'admin', admin: true }).status, 'requested');
    assert.equal(requestRunCancellation(other, runId).status, 'requested');
    assert.throws(() => publishBrief(db, { runId, channelId, title: 'Must not publish', sections: [] }), { code: 'run_cancelled', status: 409 });
    assert.throws(() => addItem(db, { runId, connectorId: 'fixture', title: 'Late evidence', url: 'https://example.com/late', root }), { code: 'run_cancelled' });
    assert.throws(() => transitionRun(db, runId, 'failed'), { code: 'run_cancelled' });
    assert.equal(db.prepare('SELECT count(*) n FROM briefs WHERE run_id=?').get(runId).n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM sessions').get().n, 1);
    assert.ok(db.prepare('SELECT id FROM briefs WHERE id=?').get(briefId));
    assert.ok(existsSync(db.prepare('SELECT content_path FROM items WHERE id=?').get(itemId).content_path));
    assert.deepEqual(requestRunCancellation(db, historical), { status: 'already_finished', runId: historical, state: 'published' });
    assert.equal(db.prepare('SELECT cancel_requested_at FROM runs WHERE id=?').get(historical).cancel_requested_at, null);
  } finally { other.close(); db.close(); }
});

test('publication wins the write lock atomically: concurrent cancellation cannot relabel or leave partial publication', async () => {
  const { db, file, channelId } = fixture();
  const runId = writingRun(db, channelId), gate = new SharedArrayBuffer(4), ready = new Int32Array(gate);
  const dbUrl = new URL('../src/db.mjs', import.meta.url).href, domainUrl = new URL('../src/domain.mjs', import.meta.url).href;
  // Open the worker connection before taking the publication lock (openDatabase migrates).
  const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');(async()=>{const {openDatabase}=await import(workerData.dbUrl);const {requestRunCancellation}=await import(workerData.domainUrl);const db=openDatabase(workerData.file);parentPort.postMessage('ready');parentPort.once('message',()=>{Atomics.store(new Int32Array(workerData.gate),0,1);Atomics.notify(new Int32Array(workerData.gate),0);try{parentPort.postMessage(requestRunCancellation(db,workerData.runId));}finally{db.close();}});})();`, { eval: true, workerData: { file, runId, gate, dbUrl, domainUrl } });
  try {
    await once(worker, 'message');
    db.exec('BEGIN IMMEDIATE');
    const reply = once(worker, 'message'); worker.postMessage('cancel');
    assert.notEqual(Atomics.wait(ready, 0, 0, 4000), 'timed-out');
    const briefId = publishBrief(db, { runId, channelId, title: 'Lock winner', sections: [] });
    db.exec('COMMIT');
    assert.deepEqual((await reply)[0], { status: 'already_finished', runId, state: 'published' });
    assert.ok(db.prepare('SELECT id FROM briefs WHERE id=?').get(briefId));
    assert.equal(db.prepare('SELECT count(*) n FROM sessions WHERE brief_id=?').get(briefId).n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='brief.published'").get(runId).n, 1);
  } finally { if (db.isTransaction) db.exec('ROLLBACK'); await worker.terminate(); db.close(); }
});

async function runningCancellation(mode) {
  const { db, file, root, channelId, user } = fixture(), other = openDatabase(file);
  let requests = 0, closed = false, seq = 0;
  const server = createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    requests++;
    if (mode === 'model' || mode === 'model-local' || mode === 'fallback') { res.on('close', () => { closed = true; }); return; }
    const body = JSON.parse(text), messages = body.messages || [];
    const called = messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).map(c => c.function.name);
    const name = called.includes('read_skill') ? 'shell' : 'read_skill';
    const args = name === 'shell' ? { command: 'sh', args: ['scripts/fetch.sh'] } : {};
    const tool = { id: `call_${++seq}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ id: 'completion', object: 'chat.completion.chunk', model: 'test', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, ...tool }] }, finish_reason: null }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ id: 'completion', object: 'chat.completion.chunk', model: 'test', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const previous = Object.fromEntries(['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_PROTOCOL', 'ITEM_ROOT'].map(key => [key, process.env[key]]));
  Object.assign(process.env, { LLM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, LLM_API_KEY: 'test', LLM_MODEL: 'test', LLM_PROTOCOL: 'openai', ITEM_ROOT: join(root, 'items') });
  try {
    if (mode === 'shell') {
      const skillId = TEST_COLLECTORS[0].id;
      replaceSkillFiles(db, skillId, [{ path: 'scripts/fetch.sh', content: 'sleep 30\nprintf "%s\\n" "[]" > result.json\n' }]);
      approveCollectorSkill(db, skillId, { version: collectorPackage(db, skillId).version, scripts: ['scripts/fetch.sh'] });
    }
    const runId = createRun(db, channelId, mode === 'fallback' ? 'resume' : 'manual');
    if (mode === 'fallback') addItem(db, { runId, connectorId: TEST_COLLECTORS[0].id, title: 'Keep evidence', url: 'https://example.com', content: 'raw history', root });
    const engine = makeRunEngine(db), remote = makeRunEngine(other);
    // Direct execution must install its own controller/poll/finally, not just start().
    const execution = engine.executeRun(runId, channelId);
    if (mode === 'shell') {
      await waitFor(() => db.prepare("SELECT 1 FROM agent_steps WHERE run_id=? AND title='shell' AND status='running'").get(runId));
      await delay(75);
    } else await waitFor(() => requests > 0);
    const started = Date.now();
    if (mode === 'model-local') {
      assert.equal(engine.cancel(runId).status, 'requested');
    } else if (mode === 'fallback') {
      // A genuine separate Node process models the admin/API connection while
      // this process owns the scheduler engine and its in-flight writer fetch.
      const dbUrl = new URL('../src/db.mjs', import.meta.url).href, domainUrl = new URL('../src/domain.mjs', import.meta.url).href;
      const script = `const {openDatabase}=await import(${JSON.stringify(dbUrl)});const {requestRunCancellation}=await import(${JSON.stringify(domainUrl)});const db=openDatabase(${JSON.stringify(file)});try{console.log(JSON.stringify(requestRunCancellation(db,${JSON.stringify(runId)},{userId:${JSON.stringify(user.id)}})));}finally{db.close();}`;
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script]);
      assert.equal(JSON.parse(stdout).status, 'requested');
    } else {
      assert.equal(requestRunCancellation(other, runId, { userId: user.id }).status, 'requested');
      assert.equal(remote.cancel(runId).status, 'requested'); // Different engine: DB polling must deliver it.
    }
    assert.deepEqual(await execution, { runId, state: 'cancelled' });
    assert.ok(Date.now() - started < 2000, 'cancellation must not wait for the 30s shell / model timeout');
    if (mode !== 'shell') await waitFor(() => closed);
    assert.equal(db.prepare('SELECT state,resume_count FROM runs WHERE id=?').get(runId).state, 'cancelled');
    assert.equal(db.prepare('SELECT resume_count FROM runs WHERE id=?').get(runId).resume_count, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM agent_traces WHERE run_id=? AND status='running'").get(runId).n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM agent_steps WHERE run_id=? AND status='running'").get(runId).n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.cancelled'").get(runId).n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run_id=? AND type='run.failed'").get(runId).n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM briefs WHERE run_id=?').get(runId).n, 0);
    if (mode === 'shell') {
      const call = db.prepare("SELECT is_error,result_text FROM agent_tool_calls WHERE run_id=? AND tool_name='shell'").get(runId);
      assert.equal(call.is_error, 1); assert.ok(call.result_text);
    }
    await delay(1100);
    assert.equal(db.prepare('SELECT count(*) n FROM runs WHERE channel_id=?').get(channelId).n, 1, 'user cancellation must never schedule failure retry');
    assert.equal(db.prepare('SELECT count(*) n FROM items WHERE run_id=?').get(runId).n, mode === 'fallback' ? 1 : 0);
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); other.close(); db.close();
  }
}

test('local engine.cancel durably requests and aborts an in-flight real model fetch', () => runningCancellation('model-local'));
test('another DB/engine cancellation aborts an in-flight real model fetch, with no failed event/retry', () => runningCancellation('model'));
test('another DB/engine cancellation awaits shell termination and cleans every running trace before cancelled', () => runningCancellation('shell'));
test('separate-process request cancels resumed writing fallback fetch and retains its original material', () => runningCancellation('fallback'));

test('automatic retry inherits a finite budget and stale timers never restart a cancelled/retired run', async () => {
  const { db, channelId } = fixture();
  const previous = { key: process.env.LLM_API_KEY, base: process.env.LLM_BASE_URL };
  delete process.env.LLM_API_KEY; delete process.env.LLM_BASE_URL;
  try {
    const runId = createRun(db, channelId); db.prepare('UPDATE runs SET resume_count=2 WHERE id=?').run(runId);
    const engine = makeRunEngine(db);
    assert.equal((await engine.executeRun(runId, channelId)).state, 'failed');
    await waitFor(() => db.prepare('SELECT count(*) n FROM runs WHERE channel_id=?').get(channelId).n === 2, 6000);
    const retry = db.prepare("SELECT * FROM runs WHERE channel_id=? AND trigger='failure-retry'").get(channelId);
    await waitFor(() => db.prepare('SELECT state FROM runs WHERE id=?').get(retry.id).state === 'failed');
    assert.equal(retry.resume_count, 3);
    const stale = createRun(db, channelId);
    assert.equal((await engine.executeRun(stale, channelId)).state, 'failed');
    // Existing domain transition is still legal for a retired failed run; its old
    // timer must reread authoritative state instead of reviving it later.
    transitionRun(db, stale, 'cancelled', 'retired before retry');
    const disabled = createRun(db, channelId);
    assert.equal((await engine.executeRun(disabled, channelId)).state, 'failed');
    db.prepare('UPDATE channels SET enabled=0 WHERE id=?').run(channelId);
    await delay(1300);
    assert.equal(db.prepare('SELECT count(*) n FROM runs WHERE channel_id=?').get(channelId).n, 4, 'neither a retired run nor a disabled channel may be retried');
  } finally {
    for (const [key, value] of Object.entries(previous)) { const name = key === 'key' ? 'LLM_API_KEY' : 'LLM_BASE_URL'; if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    db.close();
  }
});
