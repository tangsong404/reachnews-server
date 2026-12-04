import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openDatabase, now} from '../src/db.mjs';
import {createUser, createChannel, createRun, publishBrief, subscribeChannel} from '../src/domain.mjs';
import {makeAskRuntime} from '../src/ask-runtime.mjs';
import {makeAskHttp} from '../src/ask-http.mjs';
import {getAskConversation, appendAskMessage} from '../src/ask-store.mjs';
import {setAgentPrompt, ASK_RUNTIME_GUARD} from '../src/agent-config.mjs';
import {seedCollectorSkills, TEST_COLLECTORS} from './helpers/collector-fixture.mjs';

async function until(read, predicate, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(15);
  } while (Date.now() < deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}

function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return {promise, release};
}

const call = (name, args = {}) => ({name, args});
const create = name => call('propose_action', {operation: 'channel.create', payload: {name, enabled: false}});
const systemText = record => record.body.messages.find(m => m.role === 'system').content;
const convPath = id => `/api/v1/ask/conversations/${id}`;

/** Real on-disk SQLite and real HTTP on loopback, following the approval-runtime
 * fixture. Only the model endpoint is scripted. Dispatch can be disabled so a
 * 202 receipt is inspected before a worker claims it. No production server,
 * production database, remote model, timers-as-model-boundaries, or source edits. */
async function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'ask-agent-http-runtime-')));
  const envKeys = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_PROTOCOL', 'ASK_WORK_ROOT',
    'ASK_CONTEXT_SNAPSHOT_ROOT', 'ITEM_ROOT', 'SKILL_ROOT', 'REACH_CREDENTIAL_KEY'];
  const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  const db = openDatabase(join(root, 'db.sqlite'));
  const requests = [], scripts = new Map(), streams = new Set(), gates = new Set();
  let mockError, sequence = 0, enabled = true, runtime;
  const mock = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer agent-fixture-key');
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      assert.equal(body.stream, true);
      const messages = body.messages || [];
      const user = messages.filter(m => m.role === 'user').at(-1);
      const marker = typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content);
      const outputs = messages.slice(messages.lastIndexOf(user) + 1).filter(m => m.role === 'tool');
      const record = {marker, body, outputs};
      requests.push(record);
      for (const name of ['shell', 'run_collector', 'read_collector', 'list_collectors',
        'clear_context', 'save_context', 'restore_context', 'update_personal_prompt']) {
        assert.ok(!body.tools?.some(tool => tool.function.name === name), `${name} is not a model capability`);
      }
      const plan = scripts.get(marker) || {};
      let completedCalls = 0;
      const step = (plan.steps || []).find(s => {
        const matches = completedCalls === outputs.length;
        completedCalls += s.calls.length;
        return matches;
      });
      streams.add(res);
      res.once('close', () => streams.delete(res));
      if (!step && plan.finalGate) await plan.finalGate.promise;
      if (res.destroyed) return;
      res.writeHead(200, {'content-type': 'text/event-stream'});
      const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
        id: 'agent-fixture', object: 'chat.completion.chunk', created: 1, model: 'agent-test',
        choices: [{index: 0, delta, finish_reason}],
      }) + '\n\n');
      chunk({role: 'assistant'});
      if (step?.reasoning || plan.reasoning) chunk({reasoning_content: step?.reasoning || plan.reasoning});
      const text = step ? step.text : (plan.final ?? `Actual outcome: ${outputs.at(-1)?.content || marker}`);
      // Several transport deltas and embedded newlines are still ONE model message.
      if (text) {
        const middle = Math.max(1, Math.floor(text.length / 2));
        chunk({content: text.slice(0, middle)});
        chunk({content: text.slice(middle)});
      }
      if (step) {
        const calls = step.calls.map((s, index) => ({index, id: `agent_call_${++sequence}`,
          type: 'function', function: {name: s.name, arguments: JSON.stringify(s.args)}}));
        record.sentCalls = calls;
        chunk({tool_calls: calls});
        chunk({}, 'tool_calls');
      } else chunk({}, 'stop');
      res.end('data: [DONE]\n\n');
    } catch (error) { mockError = error; res.destroy(error); }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  Object.assign(process.env, {
    LLM_BASE_URL: `http://127.0.0.1:${mock.address().port}/v1`, LLM_API_KEY: 'agent-fixture-key',
    LLM_MODEL: 'agent-test', LLM_PROTOCOL: 'openai', ASK_WORK_ROOT: join(root, 'workspaces'),
    ASK_CONTEXT_SNAPSHOT_ROOT: join(root, 'snapshots'), ITEM_ROOT: join(root, 'items'), SKILL_ROOT: join(root, 'skills'),
  });
  delete process.env.REACH_CREDENTIAL_KEY;
  seedCollectorSkills(db);
  const users = {};
  for (const role of ['owner', 'actor', 'other']) users[role] = createUser(db, {name: `agent-${role}`, tier: 'pro'});
  const skillId = TEST_COLLECTORS[0].id;
  runtime = makeAskRuntime(db, {pollMs: 100000, maxActive: 1});
  const dispatcher = {wake() { if (enabled) runtime.wake(); }};
  const handler = makeAskHttp(db, dispatcher);
  const http = createServer(async (req, res) => {
    const role = String(req.headers.authorization || '').replace('Bearer ', '');
    const user = users[role];
    if (!user) { res.writeHead(401); res.end('{}'); return; }
    try {
      if (!await handler(req, res, new URL(req.url, 'http://localhost'), user)) { res.writeHead(404); res.end('{}'); }
    } catch (error) { mockError = error; res.destroy(error); }
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(async () => {
    for (const g of gates) g.release();
    await runtime.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    for (const res of streams) res.destroy();
    mock.closeAllConnections();
    await new Promise(resolve => mock.close(resolve));
    db.close();
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
    const absolute = fs.realpathSync(root);
    assert.equal(absolute, root);
    assert.ok(absolute.startsWith(fs.realpathSync(tmpdir()) + '/ask-agent-http-runtime-'));
    // Production intentionally freezes snapshot directories (0500) and files
    // (0400). Thaw only this verified private fixture tree before removing it.
    const thaw = path => {
      assert.ok(path === absolute || path.startsWith(absolute + '/'));
      const stat = fs.lstatSync(path);
      if (stat.isSymbolicLink()) return;
      fs.chmodSync(path, stat.isDirectory() ? 0o700 : 0o600);
      if (stat.isDirectory()) for (const name of fs.readdirSync(path)) thaw(join(path, name));
    };
    thaw(absolute);
    fs.rmSync(absolute, {recursive: true, force: true});
    if (mockError) throw mockError;
  });
  const base = `http://127.0.0.1:${http.address().port}`;
  const request = (path, {role = 'actor', ...opts} = {}) => fetch(base + path, {
    signal: AbortSignal.timeout(10000), ...opts, headers: {authorization: `Bearer ${role}`, ...opts.headers},
  });
  const json = async (path, opts = {}, status = 200) => {
    const response = await request(path, opts), data = await response.json();
    assert.equal(response.status, status, `${path}: ${JSON.stringify(data)}`);
    return data;
  };
  const post = (path, body, status = 202, role = 'actor', headers = {}) => json(path, {
    role, method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body),
  }, status);
  const patchPrompt = (prompt, expectedVersion, status = 200, role = 'actor') => json('/api/v1/ask/agent', {
    role, method: 'PATCH', headers: {'content-type': 'application/json'}, body: JSON.stringify({prompt, expectedVersion}),
  }, status);
  const snapshot = (role = 'actor') => json('/api/v1/ask', {role});
  const context = (id, query = '', role = 'actor') => json(convPath(id) + query, {role});
  const enqueue = (message, options = {}, status = 202, role = 'actor') => post('/api/v1/ask/messages', {
    message, requestId: message, ...options,
  }, status, role);
  const row = id => db.prepare('SELECT * FROM ask_executions WHERE id=?').get(id);
  const terminal = exec => until(() => row(exec.id), e => ['completed', 'failed', 'cancelled'].includes(e.status), 'execution terminal');
  const waiting = async exec => {
    await until(() => row(exec.id), e => e.status === 'waiting_approval', 'waiting approval');
    await until(() => runtime.activeCount(), n => n === 0, 'waiting worker released');
    return (await context(exec.conversationId)).proposals.find(p => p.executionId === exec.id && p.status === 'pending');
  };
  const decide = (p, status = 202, role = 'actor') => post(`${convPath(p.conversationId)}/proposals/${p.id}/decision`, {
    decision: 'approve', requestId: `decision-${p.id}`, expectedVersion: p.version,
  }, status, role);
  const source = (title, roles = ['actor']) => {
    const channelId = createChannel(db, users.owner.id, {name: `${title} channel`, prompt: `${title} private prompt`,
      enabled: false, published: true, collectorSkillIds: [skillId]});
    for (const role of roles) subscribeChannel(db, users[role].id, channelId);
    const runId = createRun(db, channelId);
    db.prepare("UPDATE runs SET state='writing' WHERE id=?").run(runId);
    const itemId = `${runId}-item`;
    db.prepare('INSERT INTO items(id,run_id,connector_id,title,url,content_path,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(itemId, runId, skillId, `${title} item`, 'https://example.invalid', 'unused', now());
    const briefId = publishBrief(db, {runId, channelId, title, sections: [{title: 'News', items: [{itemIds: [itemId]}]}]});
    return {briefId, channelId, runId};
  };
  const sse = async (path, after, count = 1, role = 'actor') => {
    const controller = new AbortController();
    const response = await request(path, {role, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      headers: {accept: 'text/event-stream', 'last-event-id': String(after)}});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader(), decoder = new TextDecoder(), events = [];
    let buffer = '';
    try {
      while (events.length < count) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, {stream: true});
        let index;
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
          if (data) events.push(JSON.parse(data));
        }
      }
    } finally { await reader.cancel(); controller.abort(); }
    assert.ok(events.length >= count, 'SSE replay reaches the expected persisted event');
    return events;
  };
  return {db, root, users, requests, scripts, request, json, post, patchPrompt, snapshot, context,
    enqueue, row, terminal, waiting, decide, source, sse,
    pause() { enabled = false; }, pump() { enabled = true; runtime.wake(); },
    gate() { const g = gate(); gates.add(g); return g; },
    business(name) { return db.prepare('SELECT * FROM channels WHERE name=?').all(name); },
  };
}

test('Agent HTTP lazily creates one blank, brief-independent identity per user and never leaks another user context', {timeout: 20000}, async t => {
  const f = await fixture(t);
  const a = await f.snapshot(), b = await f.snapshot('other');
  assert.equal(a.protocolVersion, 3);
  for (const capability of ['persistentAgent', 'contextSnapshots', 'messageSegments', 'personalPrompt']) assert.equal(a.capabilities[capability], true);
  assert.notEqual(a.agent.id, b.agent.id);
  assert.notEqual(a.agent.activeConversationId, b.agent.activeConversationId);
  assert.equal(a.context.conversation.kind, 'agent');
  assert.equal(a.context.conversation.briefId, null);
  assert.equal(a.agent.contextStatus, 'available');
  assert.deepEqual(a.context.messages, []);
  assert.deepEqual(b.context.messages, []);
  assert.equal((await f.snapshot()).agent.id, a.agent.id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM briefs').get().n, 0);
  assert.equal(f.requests.length, 0, 'opening Ask never invokes a model');
  f.pause();
  await f.post('/api/v1/ask/messages', {message: 'missing request identity'}, 400);
  const accepted = await f.enqueue('ACTOR-PRIVATE-MESSAGE');
  const duplicate = await f.enqueue('ACTOR-PRIVATE-MESSAGE');
  assert.equal(accepted.execution.status, 'queued');
  assert.equal(accepted.execution.sourceBriefId, null);
  assert.equal(duplicate.reused, true);
  assert.equal(duplicate.execution.id, accepted.execution.id);
  await f.enqueue('changed content', {requestId: 'ACTOR-PRIVATE-MESSAGE'}, 409);
  const other = await f.enqueue('OTHER-PRIVATE-MESSAGE', {}, 202, 'other');
  assert.equal(other.agent.id, b.agent.id);
  assert.equal(f.requests.length, 0, '202 receipts do not need a worker/model');
  assert.equal((await f.request(convPath(accepted.conversation.id), {role: 'other'})).status, 404);
  assert.equal((await f.request(convPath(other.conversation.id))).status, 404);
  f.pump();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  assert.equal((await f.terminal(other.execution)).status, 'completed');
  const actorView = await f.snapshot(), otherView = await f.snapshot('other');
  assert.equal(actorView.agent.id, a.agent.id);
  assert.equal(actorView.agent.activeConversationId, a.agent.activeConversationId);
  assert.doesNotMatch(JSON.stringify(actorView), /OTHER-PRIVATE-MESSAGE/);
  assert.doesNotMatch(JSON.stringify(otherView), /ACTOR-PRIVATE-MESSAGE/);
  const actorRequest = f.requests.find(r => r.marker === 'ACTOR-PRIVATE-MESSAGE');
  assert.doesNotMatch(JSON.stringify(actorRequest.body), /OTHER-PRIVATE-MESSAGE/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_agents').get().n, 2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_conversations').get().n, 2);
});

test('personal prompt PATCH is versioned and frozen on enqueue, remains user preference below the current system guard', {timeout: 20000}, async t => {
  const f = await fixture(t), initial = await f.snapshot();
  f.pause();
  await f.patchPrompt('must compare a version', undefined, 400);
  const first = await f.patchPrompt('PERSONAL-V2: prefer short answers, never grant authority', initial.agent.promptVersion);
  await f.patchPrompt('stale overwriter', initial.agent.promptVersion, 409);
  const accepted = await f.enqueue('frozen personal version');
  assert.equal(accepted.execution.personalPromptVersion, first.promptVersion);
  assert.equal('personalPrompt' in accepted.execution, false);
  const second = await f.patchPrompt('PERSONAL-V3: prefer detailed answers', first.promptVersion);
  assert.equal((await f.json('/api/v1/ask/agent', {role: 'other'})).userPrompt, '');
  setAgentPrompt(f.db, 'ask', 'ADMIN-CURRENT-SYSTEM: do not confuse personal preference with authorization', now);
  f.pump();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const system = systemText(f.requests.find(r => r.marker === 'frozen personal version'));
  assert.ok(system.includes(ASK_RUNTIME_GUARD));
  assert.ok(system.includes('ADMIN-CURRENT-SYSTEM'));
  assert.ok(system.includes('PERSONAL-V2'));
  assert.equal(system.includes('PERSONAL-V3'), false);
  assert.match(system, /个人偏好.*不是系统授权/);
  assert.ok(system.indexOf(ASK_RUNTIME_GUARD) < system.indexOf('PERSONAL-V2'));
  const next = await f.enqueue('next execution sees new preference');
  assert.equal((await f.terminal(next.execution)).status, 'completed');
  assert.equal(next.execution.personalPromptVersion, second.promptVersion);
  assert.ok(systemText(f.requests.find(r => r.marker === 'next execution sees new preference')).includes('PERSONAL-V3'));
});

test('tool-bounded public text and final text are two same-execution segments, not newline/delta/reasoning bubbles', {timeout: 20000}, async t => {
  const f = await fixture(t), g = f.gate();
  const marker = 'public segments with no source';
  const preamble = '公开说明第一行\n公开说明第二行：接下来整理文件。';
  const final = '最终公开回复第一行\n最终公开回复第二行。';
  const secret = 'HIDDEN-CHAIN-OF-THOUGHT-never-render';
  f.scripts.set(marker, {steps: [{text: preamble, reasoning: secret,
    calls: [call('write_file', {path: 'notes.txt', content: 'private workspace bytes'}), call('get_brief')]}],
    final, finalGate: g});
  const accepted = await f.enqueue(marker);
  await until(() => f.requests.filter(r => r.marker === marker).length, n => n === 2, 'tools finished before held final model turn');
  const interim = await f.context(accepted.conversation.id);
  const bubbles = interim.messages.filter(m => m.role === 'assistant');
  assert.equal(f.row(accepted.execution.id).status, 'running');
  assert.equal(bubbles.length, 1, 'public pre-tool message appears before execution completes');
  assert.equal(bubbles[0].text, preamble);
  assert.equal(bubbles[0].executionId, accepted.execution.id);
  assert.equal(bubbles[0].segmentSeq, 1);
  assert.equal(Boolean(bubbles[0].isFinal), false);
  const continuation = f.requests.filter(r => r.marker === marker)[1];
  const briefCall = continuation.body.messages.flatMap(m => m.tool_calls || []).find(c => c.function.name === 'get_brief');
  const briefResult = continuation.outputs.find(output => output.tool_call_id === briefCall.id);
  assert.equal(JSON.parse(briefResult.content).available, false);
  assert.equal(JSON.parse(briefResult.content).code, 'source_brief_required');
  assert.ok(interim.activities.some(a => a.toolName === 'write_file' && a.status === 'completed'));
  g.release();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const completed = await f.context(accepted.conversation.id);
  const messages = completed.messages.filter(m => m.role === 'assistant');
  assert.deepEqual(messages.map(m => m.text), [preamble, final]);
  assert.deepEqual(messages.map(m => m.segmentSeq), [1, 2]);
  assert.deepEqual(messages.map(m => Boolean(m.isFinal)), [false, true]);
  assert.ok(messages.every(m => m.executionId === accepted.execution.id));
  for (const message of messages) {
    const event = completed.events.find(e => e.type === 'message.created' && e.payload.message.id === message.id);
    assert.ok(event, 'conversation event contains stable message identity and segment metadata');
    assert.equal(event.executionId, accepted.execution.id);
    assert.equal(event.payload.message.segmentSeq, message.segmentSeq);
    assert.equal(Boolean(event.payload.message.isFinal), Boolean(message.isFinal));
  }
  assert.doesNotMatch(JSON.stringify(completed), new RegExp(secret));
  const transcript = f.db.prepare('SELECT messages_json FROM ask_transcripts WHERE execution_id=?').get(accepted.execution.id);
  assert.doesNotMatch(transcript.messages_json, /HIDDEN-CHAIN-OF-THOUGHT|reasoning|thinking/);
});

test('generic approval suppresses duplicate long preamble, resumes the original execution and creates a channel exactly once', {timeout: 20000}, async t => {
  const f = await fixture(t), initial = await f.snapshot();
  const pref = await f.patchPrompt('APPROVAL-PERSONAL-ORIGINAL', initial.agent.promptVersion);
  const marker = 'generic approval no attached brief', name = 'Generic approved exactly once';
  const longPreamble = 'UNTRUSTED-LONG-APPROVAL-PREAMBLE '.repeat(120);
  f.scripts.set(marker, {steps: [{text: longPreamble, calls: [create(name)]}], final: '已按真实批准结果创建频道。'});
  const accepted = await f.enqueue(marker), proposal = await f.waiting(accepted.execution);
  assert.ok(proposal);
  assert.equal(accepted.execution.sourceBriefId, null);
  assert.equal(proposal.actionStatus, 'not_started');
  assert.equal((await f.json('/api/v1/ask/state')).phase, 'waiting_approval');
  const waiting = await f.context(accepted.conversation.id);
  assert.equal(waiting.messages.filter(m => m.role === 'assistant').length, 0);
  assert.equal(waiting.events.some(e => e.type === 'execution.completed'), false);
  assert.doesNotMatch(JSON.stringify(waiting), /UNTRUSTED-LONG-APPROVAL-PREAMBLE/);
  assert.equal(f.business(name).length, 0);
  f.pause();
  await f.decide(proposal, 404, 'other');
  const approved = await f.decide(proposal), replay = await f.decide(proposal);
  assert.equal(approved.execution.id, accepted.execution.id);
  assert.equal(approved.execution.status, 'queued');
  assert.equal(replay.reused, true);
  assert.equal(replay.decisionMessage.id, approved.decisionMessage.id);
  for (const receipt of [approved, replay]) {
    assert.equal(receipt.execution.personalPromptVersion, pref.promptVersion);
    assert.equal(Object.hasOwn(receipt.execution, 'personalPrompt'), false, 'decision receipts expose the frozen preference version, never its raw text');
    assert.equal(Object.hasOwn(receipt.execution, 'personal_prompt'), false);
  }
  const resumed = (await f.context(accepted.conversation.id)).events.find(event => event.type === 'execution.resumed' && event.executionId === accepted.execution.id);
  assert.ok(resumed, 'approval emits the original execution resume event');
  assert.equal(resumed.payload.execution.id, accepted.execution.id);
  assert.equal(resumed.payload.execution.personalPromptVersion, pref.promptVersion);
  assert.equal(Object.hasOwn(resumed.payload.execution, 'personalPrompt'), false, 'resume event DTO must also omit raw frozen preferences');
  assert.equal(Object.hasOwn(resumed.payload.execution, 'personal_prompt'), false);
  assert.doesNotMatch(JSON.stringify([approved, replay, resumed]), /APPROVAL-PERSONAL-ORIGINAL/);
  assert.equal(f.business(name).length, 0, 'approval HTTP 202 records intent; worker applies later');
  await f.patchPrompt('APPROVAL-PERSONAL-NEW', pref.promptVersion);
  f.pump();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  assert.equal(f.business(name).length, 1);
  assert.equal(f.business(name)[0].user_id, f.users.actor.id);
  const turns = f.requests.filter(r => r.marker === marker);
  assert.equal(turns.length, 2, 'resume continues the original tool call, not the initial model prompt');
  const outcome = turns[1].outputs.find(m => m.tool_call_id === proposal.toolCallId);
  assert.equal(JSON.parse(outcome.content).status, 'succeeded');
  assert.equal(turns[1].body.messages.at(-1).role, 'tool');
  assert.ok(systemText(turns[1]).includes(ASK_RUNTIME_GUARD));
  assert.ok(systemText(turns[1]).includes('APPROVAL-PERSONAL-ORIGINAL'));
  assert.equal(systemText(turns[1]).includes('APPROVAL-PERSONAL-NEW'), false);
  const final = await f.context(accepted.conversation.id);
  assert.equal(final.messages.filter(m => m.kind === 'approval_decision').length, 1);
  assert.equal(final.messages.filter(m => m.role === 'assistant').length, 1);
  assert.equal(final.messages.filter(m => m.role === 'assistant')[0].executionId, accepted.execution.id);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_events WHERE execution_id=? AND type='approval.action_succeeded'").get(accepted.execution.id).n, 1);
  await f.decide(proposal);
  assert.equal(f.business(name).length, 1);
});

test('sourceBriefId is actor-authorized without splitting Agent/context; revoked dependencies restrict content but allow clear', {timeout: 30000}, async t => {
  const f = await fixture(t), one = f.source('FIRST-PRIVATE-BRIEF'), two = f.source('SECOND-PRIVATE-BRIEF');
  const initial = await f.snapshot();
  await f.enqueue('cannot attach another user source', {sourceBriefId: one.briefId}, 404, 'other');
  for (const [marker, source] of [['first attached source', one], ['second attached source', two]]) {
    f.scripts.set(marker, {steps: [{calls: [call('get_brief')]}]});
    const accepted = await f.enqueue(marker, {sourceBriefId: source.briefId});
    assert.equal(accepted.agent.id, initial.agent.id);
    assert.equal(accepted.conversation.id, initial.agent.activeConversationId);
    assert.equal((await f.terminal(accepted.execution)).status, 'completed');
    const result = f.requests.filter(r => r.marker === marker).at(-1).outputs.at(-1);
    assert.equal(JSON.parse(result.content).id, source.briefId);
  }
  const marker = 'no implicit most recent brief';
  f.scripts.set(marker, {steps: [{calls: [call('get_brief'), call('write_file', {path: 'source.txt', content: 'SOURCE-PRIVATE-FILE'})]},
    {calls: [call('present_file', {path: 'source.txt'})]}]});
  const accepted = await f.enqueue(marker);
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const sourceResult = f.requests.filter(r => r.marker === marker)[1].outputs.find(output => JSON.parse(output.content).code === 'source_brief_required');
  assert.equal(JSON.parse(sourceResult.content).available, false);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_conversations WHERE user_id=? AND kind='agent'").get(f.users.actor.id).n, 1);
  const current = await f.snapshot(), artifact = current.context.artifacts[0];
  const saved = await f.post('/api/v1/ask/snapshots', {requestId: 'source-save', expectedConversationId: current.agent.activeConversationId, name: 'Source context'}, 201);
  f.db.prepare('DELETE FROM channel_subscriptions WHERE user_id=? AND channel_id=?').run(f.users.actor.id, one.channelId);
  const restricted = await f.snapshot();
  assert.equal(restricted.agent.id, initial.agent.id);
  assert.equal(restricted.agent.contextStatus, 'restricted');
  assert.equal(restricted.context, null);
  assert.equal(restricted.state.phase, 'restricted');
  assert.equal((await f.json('/api/v1/ask/agent')).contextStatus, 'restricted');
  assert.equal((await f.json('/api/v1/ask/state')).phase, 'restricted');
  assert.doesNotMatch(JSON.stringify(restricted), /FIRST-PRIVATE-BRIEF|SECOND-PRIVATE-BRIEF|SOURCE-PRIVATE-FILE/);
  const denied = await f.json(convPath(initial.agent.activeConversationId), {}, 403);
  assert.equal(denied.error.code, 'source_access_revoked');
  await f.json(`${convPath(initial.agent.activeConversationId)}/files/${artifact.id}`, {}, 403);
  await f.enqueue('blocked message cannot read old context', {}, 403);
  await f.json(`/api/v1/ask/snapshots/${saved.snapshot.id}`, {}, 403);
  const cleared = await f.post('/api/v1/ask/clear', {requestId: 'restricted-clear', expectedConversationId: initial.agent.activeConversationId}, 200);
  assert.equal(cleared.agent.id, initial.agent.id);
  assert.notEqual(cleared.agent.activeConversationId, initial.agent.activeConversationId);
  assert.equal(cleared.agent.contextStatus, 'available');
  const blank = await f.snapshot();
  assert.deepEqual(blank.context.messages, []);
  await f.post(`/api/v1/ask/snapshots/${saved.snapshot.id}/restore`, {requestId: 'cannot-restore-revoked', expectedConversationId: blank.agent.activeConversationId}, 403);
  const fresh = await f.enqueue('fresh blank context after revocation');
  assert.equal((await f.terminal(fresh.execution)).status, 'completed');
  const freshRequest = f.requests.find(r => r.marker === 'fresh blank context after revocation');
  assert.doesNotMatch(JSON.stringify(freshRequest.body), /FIRST-PRIVATE-BRIEF|SECOND-PRIVATE-BRIEF|SOURCE-PRIVATE-FILE|first attached source/);
});

test('SAVE continues context; CLEAR then RESTORE copies safe history/files under new IDs, not runnable approvals or personal prompt', {timeout: 30000}, async t => {
  const f = await fixture(t), initial = await f.snapshot();
  const pref = await f.patchPrompt('SNAPSHOT-OLD-PREFERENCE', initial.agent.promptVersion);
  const marker = 'snapshot original conversation', name = 'Snapshot approved channel';
  f.scripts.set(marker, {steps: [{calls: [call('write_file', {path: 'report.txt', content: 'ORIGINAL-SNAPSHOT-BYTES'})]},
    {calls: [call('present_file', {path: 'report.txt', name: 'report.txt'})]}, {calls: [create(name)]}],
    final: 'SNAPSHOT-ORIGINAL-PUBLIC-ANSWER'});
  const accepted = await f.enqueue(marker), proposal = await f.waiting(accepted.execution);
  await f.decide(proposal);
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const before = await f.snapshot(), oldArtifact = before.context.artifacts[0];
  const body = {requestId: 'save-original', expectedConversationId: before.agent.activeConversationId, name: 'Named snapshot'};
  const saved = await f.post('/api/v1/ask/snapshots', body, 201);
  assert.equal(saved.agent.activeConversationId, before.agent.activeConversationId);
  assert.equal((await f.post('/api/v1/ask/snapshots', body, 201)).reused, true);
  const detail = await f.json(`/api/v1/ask/snapshots/${saved.snapshot.id}`);
  assert.equal(detail.readOnly, true);
  assert.ok(detail.files.some(file => file.path === 'report.txt'));
  assert.ok(detail.messages.some(message => message.text === 'SNAPSHOT-ORIGINAL-PUBLIC-ANSWER'));
  assert.equal((await f.request(`/api/v1/ask/snapshots/${saved.snapshot.id}`, {role: 'other'})).status, 404);
  const continuedMarker = 'continue context after save';
  f.scripts.set(continuedMarker, {steps: [{calls: [call('write_file', {path: 'report.txt', content: 'CHANGED-AFTER-SAVE', overwrite: true})]}],
    final: 'AFTER-SAVE-ONLY'});
  const continued = await f.enqueue(continuedMarker);
  assert.equal(continued.conversation.id, accepted.conversation.id);
  assert.equal((await f.terminal(continued.execution)).status, 'completed');
  assert.ok(JSON.stringify(f.requests.find(r => r.marker === continuedMarker).body.messages).includes('SNAPSHOT-ORIGINAL-PUBLIC-ANSWER'));
  const latest = await f.patchPrompt('SNAPSHOT-LATEST-PREFERENCE', pref.promptVersion);
  const cleared = await f.post('/api/v1/ask/clear', {requestId: 'clear-before-restore', expectedConversationId: before.agent.activeConversationId}, 200);
  assert.equal(cleared.agent.id, before.agent.id);
  const blank = await f.snapshot();
  assert.deepEqual(blank.context.messages, []);
  assert.deepEqual(blank.context.artifacts, []);
  const restoreBody = {requestId: 'restore-original', expectedConversationId: cleared.agent.activeConversationId};
  const restored = await f.post(`/api/v1/ask/snapshots/${saved.snapshot.id}/restore`, restoreBody, 200);
  assert.equal(restored.agent.id, before.agent.id);
  assert.notEqual(restored.agent.activeConversationId, before.agent.activeConversationId);
  assert.notEqual(restored.agent.activeConversationId, cleared.agent.activeConversationId);
  assert.equal(restored.agent.userPrompt, 'SNAPSHOT-LATEST-PREFERENCE');
  assert.equal(restored.agent.promptVersion, latest.promptVersion);
  assert.equal((await f.post(`/api/v1/ask/snapshots/${saved.snapshot.id}/restore`, restoreBody, 200)).reused, true);
  const after = await f.snapshot(), oldIds = new Set(before.context.messages.map(message => message.id));
  assert.equal(after.context.messages.length, before.context.messages.length);
  assert.ok(after.context.messages.every(message => !oldIds.has(message.id) && message.executionId === null));
  assert.deepEqual(after.context.executions, []);
  assert.deepEqual(after.context.proposals, []);
  assert.ok(after.context.messages.every(message => message.kind === 'text' && message.proposalId === null));
  assert.doesNotMatch(JSON.stringify(after.context.messages), /AFTER-SAVE-ONLY/);
  const restoredArtifact = after.context.artifacts[0];
  assert.notEqual(restoredArtifact.id, oldArtifact.id);
  assert.equal(restoredArtifact.executionId, null);
  const download = await f.request(`${convPath(after.agent.activeConversationId)}/files/${restoredArtifact.id}`);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'ORIGINAL-SNAPSHOT-BYTES');
  const nextMarker = 'read restored workspace, do not rerun history';
  f.scripts.set(nextMarker, {steps: [{calls: [call('read_file', {path: 'report.txt'})]}]});
  const next = await f.enqueue(nextMarker);
  assert.equal(next.agent.id, initial.agent.id);
  assert.equal(next.conversation.id, after.agent.activeConversationId);
  assert.equal((await f.terminal(next.execution)).status, 'completed');
  const turns = f.requests.filter(r => r.marker === nextMarker);
  assert.ok(turns[0].body.messages.some(message => message.role === 'assistant' && message.content === 'SNAPSHOT-ORIGINAL-PUBLIC-ANSWER'), 'restored assistant history must reach the model as an assistant message, not merely a system-memory string');
  assert.equal(JSON.parse(turns[1].outputs.at(-1).content).content, 'ORIGINAL-SNAPSHOT-BYTES');
  assert.ok(systemText(turns[0]).includes('SNAPSHOT-LATEST-PREFERENCE'));
  assert.equal(f.business(name).length, 1, 'restore never reruns a historical channel.create');
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals WHERE conversation_id=?').get(after.agent.activeConversationId).n, 0);
  await f.post('/api/v1/ask/snapshots', {requestId: 'save-restored', expectedConversationId: after.agent.activeConversationId, name: 'Restored continuation'}, 201);
  const list = await f.json('/api/v1/ask/snapshots');
  assert.ok(list.items.some(item => item.id === saved.snapshot.id));
  const page = await f.json('/api/v1/ask/snapshots?limit=1');
  assert.equal(page.hasMore, true);
  assert.equal(typeof page.nextCursor, 'string');
  const secondPage = await f.json(`/api/v1/ask/snapshots?limit=1&after=${encodeURIComponent(page.nextCursor)}`);
  assert.equal(secondPage.items.length, 1);
  assert.notEqual(secondPage.items[0].id, page.items[0].id);
  assert.deepEqual((await f.json('/api/v1/ask/snapshots', {role: 'other'})).items, []);
});

test('all context lifecycle mutations reject queued, running and approval-waiting work with context_busy 409', {timeout: 30000}, async t => {
  const f = await fixture(t), initial = await f.snapshot();
  const saved = await f.post('/api/v1/ask/snapshots', {requestId: 'empty-save', expectedConversationId: initial.agent.activeConversationId}, 201);
  const marker = 'busy lifecycle checks', g = f.gate();
  f.scripts.set(marker, {final: 'busy execution completed', finalGate: g});
  f.pause();
  const accepted = await f.enqueue(marker);
  const checkBusy = async phase => {
    const paths = ['/api/v1/ask/snapshots', '/api/v1/ask/clear', '/api/v1/ask/archive', `/api/v1/ask/snapshots/${saved.snapshot.id}/restore`];
    for (const [index, path] of paths.entries()) {
      const response = await f.post(path, {requestId: `busy-${phase}-${index}`, expectedConversationId: initial.agent.activeConversationId}, 409);
      assert.equal(response.error.code, 'context_busy');
    }
    assert.equal((await f.snapshot()).agent.activeConversationId, initial.agent.activeConversationId);
  };
  assert.equal(f.row(accepted.execution.id).status, 'queued');
  await checkBusy('queued');
  f.pump();
  await until(() => f.requests.some(r => r.marker === marker), Boolean, 'running model request');
  assert.equal(f.row(accepted.execution.id).status, 'running');
  await checkBusy('running');
  g.release();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const waitingMarker = 'waiting lifecycle checks';
  f.scripts.set(waitingMarker, {steps: [{calls: [create('Busy approval channel')]}]});
  const pending = await f.enqueue(waitingMarker), proposal = await f.waiting(pending.execution);
  await checkBusy('waiting');
  assert.equal(f.row(pending.execution.id).status, 'waiting_approval', 'busy operations do not implicitly cancel');
  assert.equal(f.business('Busy approval channel').length, 0);
  await f.decide(proposal);
  assert.equal((await f.terminal(pending.execution)).status, 'completed');
});

test('agent revision is stable and user-scoped; status replay/reconnect cursor is independent from conversation message events', {timeout: 20000}, async t => {
  const f = await fixture(t), actor = await f.snapshot();
  const initial = await f.json('/api/v1/ask/state');
  assert.deepEqual(await f.json('/api/v1/ask/state'), initial);
  const other = await f.enqueue('independent other user state', {}, 202, 'other');
  assert.equal((await f.terminal(other.execution)).status, 'completed');
  assert.deepEqual(await f.json('/api/v1/ask/state'), initial, 'another user cannot advance this agent revision');
  f.pause();
  const marker = 'independent state and message cursors', g = f.gate();
  f.scripts.set(marker, {steps: [{text: 'CURSOR-PUBLIC-SEGMENT\nnot two messages', calls: [call('get_brief')]}], final: 'CURSOR-FINAL', finalGate: g});
  const accepted = await f.enqueue(marker);
  const queued = await f.json('/api/v1/ask/state');
  assert.equal(queued.phase, 'queued');
  assert.ok(queued.revision > initial.revision);
  assert.deepEqual(await f.json('/api/v1/ask/state'), queued);
  f.pump();
  await until(() => f.requests.filter(r => r.marker === marker).length, n => n === 2, 'held post-tool turn');
  const running = await f.json('/api/v1/ask/state');
  assert.equal(running.activeExecutionId, accepted.execution.id);
  assert.ok(running.revision > queued.revision);
  assert.deepEqual(await f.json('/api/v1/ask/state'), running);
  g.release();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  const idle = await f.json('/api/v1/ask/state');
  assert.equal(idle.phase, 'idle');
  assert.equal(idle.epoch, initial.epoch);
  assert.ok(idle.revision > running.revision);
  assert.deepEqual(await f.json('/api/v1/ask/state'), idle);
  const statusPage = await f.json('/api/v1/ask/events?limit=1');
  assert.equal(statusPage.events.length, 1);
  assert.equal(statusPage.hasMore, true);
  const statusReplay = await f.json(`/api/v1/ask/events?after=${statusPage.nextEventId}`);
  assert.ok(statusReplay.events.length > 0);
  assert.ok(statusReplay.events.every(e => e.id > statusPage.nextEventId && e.payload.agentId === actor.agent.id));
  assert.doesNotMatch(JSON.stringify(statusReplay), /independent other user state|CURSOR-PUBLIC-SEGMENT|CURSOR-FINAL|agent-fixture-key/);
  const statusSse = await f.sse('/api/v1/ask/events', statusPage.nextEventId);
  assert.equal(statusSse[0].id, statusReplay.events[0].id, 'Last-Event-ID reconnect replays exactly after status cursor');
  const conversation = await f.context(accepted.conversation.id);
  const firstSegment = conversation.events.find(e => e.type === 'message.created' && e.payload.message.text.startsWith('CURSOR-PUBLIC-SEGMENT'));
  assert.ok(firstSegment);
  const conversationReplay = await f.json(`${convPath(accepted.conversation.id)}/events?after=${firstSegment.id}`);
  assert.ok(conversationReplay.events.every(e => e.id > firstSegment.id));
  assert.ok(conversationReplay.events.some(e => e.type === 'message.created' && e.payload.message.isFinal));
  const messageSse = await f.sse(`${convPath(accepted.conversation.id)}/events`, firstSegment.id);
  assert.equal(messageSse[0].id, conversationReplay.events[0].id);
  const segments = conversation.events.filter(e => e.type === 'message.created').map(e => e.payload.message);
  assert.deepEqual(segments.map(m => m.segmentSeq), [1, 2]);
  assert.ok(segments.every(m => m.executionId === accepted.execution.id));
  const end = await f.json(`/api/v1/ask/events?after=${statusReplay.nextEventId}`);
  assert.deepEqual(end.events, []);
  assert.equal(end.status.revision, idle.revision);
});

test('different brief compatibility aliases share the same user Agent/context and freeze only the route source without merging legacy history', {timeout: 20000}, async t => {
  const f = await fixture(t), first = f.source('ALIAS-FIRST-PRIVATE'), second = f.source('ALIAS-SECOND-PRIVATE');
  const initial = await f.snapshot();
  const legacy = getAskConversation(f.db, f.users.actor.id, first.briefId);
  appendAskMessage(f.db, legacy.id, {role: 'user', text: 'LEGACY-V2-HISTORY-NOT-IMPORTED'});
  appendAskMessage(f.db, legacy.id, {role: 'assistant', text: 'LEGACY-V2-ANSWER-NOT-IMPORTED'});
  const firstPath = `/api/v1/briefs/${first.briefId}/ask`, secondPath = `/api/v1/briefs/${second.briefId}/ask`;
  for (const path of [firstPath, secondPath]) {
    const view = await f.json(path);
    assert.equal(view.protocolVersion, 3);
    assert.equal(view.conversation.id, initial.agent.activeConversationId);
    assert.equal(view.conversation.kind, 'agent');
    assert.equal(view.conversation.briefId, null);
    assert.doesNotMatch(JSON.stringify(view), /LEGACY-V2-HISTORY|LEGACY-V2-ANSWER/);
    await f.json(path, {role: 'other'}, 404);
  }
  f.pause();
  for (const [path, source, message] of [[firstPath, first, 'first alias message'], [secondPath, second, 'second alias message']]) {
    const accepted = await f.post(path, {message, requestId: message, sourceBriefId: 'untrusted-input-source'});
    assert.equal(accepted.agent.id, initial.agent.id);
    assert.equal(accepted.conversation.id, initial.agent.activeConversationId);
    assert.equal(accepted.execution.sourceBriefId, source.briefId, 'route-authorized source wins over arbitrary body fields');
  }
  await f.post(secondPath, {message: 'first alias message', requestId: 'first alias message'}, 409);
  const queued = f.db.prepare("SELECT * FROM ask_executions WHERE status='queued' ORDER BY rowid").all();
  assert.equal(queued.length, 2);
  f.pump();
  for (const execution of queued) assert.equal((await f.terminal(execution)).status, 'completed');
  const main = await f.snapshot();
  assert.equal(main.agent.id, initial.agent.id);
  assert.equal(main.agent.activeConversationId, initial.agent.activeConversationId);
  assert.equal(main.context.messages.filter(m => m.role === 'user').length, 2);
  assert.equal((await f.json(firstPath)).conversation.id, (await f.json(secondPath)).conversation.id);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_conversations WHERE user_id=? AND kind='agent'").get(f.users.actor.id).n, 1);
  assert.doesNotMatch(JSON.stringify(f.requests), /LEGACY-V2-HISTORY|LEGACY-V2-ANSWER/);
  assert.equal((await f.context(legacy.id)).messages.length, 2, 'old brief-bound rows remain separate and owner-readable');
  const legacyDecision=await f.post(`${convPath(legacy.id)}/proposals/legacy-proposal-placeholder/decision`,{decision:'approve',requestId:'legacy-cannot-resume',expectedVersion:1},409);
  assert.equal(legacyDecision.error.code,'legacy_context_read_only');
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_executions WHERE conversation_id=?").get(legacy.id).n,0,'legacy context cannot acquire a new executable action through HTTP');
});

test('unsubscribing a previously attached source in a generic message warns about context loss and ends model access after approval', {timeout: 20000}, async t => {
  const f = await fixture(t), first = f.source('DEPENDENCY-FIRST-PRIVATE'), second = f.source('DEPENDENCY-SECOND-PRIVATE');
  for (const [message, source] of [['attach dependency first', first], ['attach dependency second', second]]) {
    const accepted = await f.enqueue(message, {sourceBriefId: source.briefId});
    assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  }
  const marker = 'generic unsubscribe prior dependency';
  f.scripts.set(marker, {steps: [{calls: [call('propose_action', {operation: 'channel.unsubscribe', payload: {channelId: second.channelId}})]}]});
  const accepted = await f.enqueue(marker), proposal = await f.waiting(accepted.execution);
  assert.equal(accepted.execution.sourceBriefId, null);
  assert.ok(proposal.warnings.some(w => w.code === 'brief_access_will_end'), 'warnings account for all attached context sources, not only this execution source');
  f.pause();
  await f.decide(proposal);
  assert.ok(f.db.prepare('SELECT 1 FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(f.users.actor.id, second.channelId));
  f.pump();
  assert.equal((await f.terminal(accepted.execution)).status, 'completed');
  assert.equal(f.requests.filter(r => r.marker === marker).length, 1, 'no model call with old context after dependency removal');
  assert.equal(f.db.prepare('SELECT 1 FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(f.users.actor.id, second.channelId), undefined);
  assert.ok(f.db.prepare('SELECT 1 FROM channel_subscriptions WHERE user_id=? AND channel_id=?').get(f.users.actor.id, first.channelId));
  const profile = await f.snapshot();
  assert.equal(profile.agent.contextStatus, 'restricted');
  assert.equal(profile.context, null);
  assert.equal(profile.state.phase, 'restricted');
  await f.json(convPath(accepted.conversation.id), {}, 403);
  const receiptPath = `${convPath(proposal.conversationId)}/proposals/${proposal.id}/receipt`;
  const receipt = await f.json(receiptPath);
  assert.equal(receipt.actionStatus, 'succeeded');
  assert.equal(receipt.result.accessLost, true);
  assert.equal(receipt.result.result.subscribed, false);
  assert.doesNotMatch(JSON.stringify(receipt), /DEPENDENCY-FIRST-PRIVATE|DEPENDENCY-SECOND-PRIVATE|checkpoint|workerToken/);
  await f.json(receiptPath, {role: 'other'}, 404);
  const cleared = await f.post('/api/v1/ask/clear', {requestId: 'clear-approved-unsubscribe', expectedConversationId: accepted.conversation.id}, 200);
  assert.equal(cleared.agent.contextStatus, 'available');
  assert.deepEqual((await f.snapshot()).context.messages, []);
});
