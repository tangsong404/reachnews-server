import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '@mariozechner/pi-agent-core';
import { openDatabase } from '../src/db.mjs';
import { saveModelConfig } from '../src/model-config.mjs';
import { makeModelRuntime, runWriterFallback } from '../src/agent.mjs';

const SECRET = 'cc'.repeat(32);

test('custom model request headers reach both pi-ai agent requests and chatOnce writer fallback', async t => {
  const root = mkdtempSync(join(tmpdir(), 'model-headers-runtime-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  const previousSecret = process.env.REACH_CREDENTIAL_KEY;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.REACH_CREDENTIAL_KEY; else process.env.REACH_CREDENTIAL_KEY = previousSecret;
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const requests = [];
  const writerReply = JSON.stringify({
    title: '标题测试', summary: '摘要测试',
    body: { paragraphs: [
      { segments: [{ type: 'text', text: '## 一个小标题' }] },
      { segments: [{ type: 'text', text: '正文内容足够支撑这一期。' }] },
    ] },
  });
  const server = createServer((req, res) => {
    req.setEncoding('utf8');
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url, headers: req.headers, body });
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = payload => res.write(`data: ${JSON.stringify(payload)}\n\n`);
        chunk({ id: 'hdr-test', object: 'chat.completion.chunk', created: 1, model: 'hdr-model', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
        chunk({ id: 'hdr-test', object: 'chat.completion.chunk', created: 1, model: 'hdr-model', choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: null }] });
        chunk({ id: 'hdr-test', object: 'chat.completion.chunk', created: 1, model: 'hdr-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: writerReply } }] }));
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.REACH_CREDENTIAL_KEY = SECRET;
  saveModelConfig(db, {
    baseUrl, model: 'hdr-model', protocol: 'openai-compatible', apiKey: 'sk-model-key',
    headers: 'X-Tenant: acme\nX-Custom-Trace: trace-value',
  }, { userId: 'usr_test', secret: SECRET });

  const { model, streamFn } = makeModelRuntime(db);
  const agent = new Agent({
    streamFn,
    initialState: { model, systemPrompt: 'test', messages: [], tools: [] },
    sessionId: 'headers-runtime-test',
  });
  await agent.prompt('ping');

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].headers['x-tenant'], 'acme');
  assert.equal(requests[0].headers['x-custom-trace'], 'trace-value');
  assert.equal(requests[0].headers.authorization, 'Bearer sk-model-key');
  assert.equal(requests[0].body.stream, true);

  const output = JSON.parse(await runWriterFallback({
    db,
    channel: { name: '测试频道', prompt: '只写事实', tone: '克制' },
    items: [{ id: 'item-1', title: '真实素材', url: 'https://example.test/item', connector_id: 'connector-1', content: '素材正文' }],
  }));
  assert.equal(output.title, '标题测试');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, '/v1/chat/completions');
  assert.equal(requests[1].headers['x-tenant'], 'acme');
  assert.equal(requests[1].headers['x-custom-trace'], 'trace-value');
  assert.equal(requests[1].headers.authorization, 'Bearer sk-model-key');
  assert.equal(requests[1].body.stream, undefined);
});
