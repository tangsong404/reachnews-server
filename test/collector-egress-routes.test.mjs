import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCollectorEgress } from '../src/collector-egress.mjs';
import { egressOptionsForSkill, allowedEgressHost } from '../src/collector-egress-routes.mjs';

function tempSocket() {
  const dir = mkdtempSync(join(tmpdir(), 'egress-route-'));
  return { dir, path: join(dir, 'proxy.sock') };
}

async function fakeProxy(t) {
  const connections = [];
  const server = net.createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      if (buffer.includes('\r\n\r\n')) {
        connections.push(buffer.split('\r\n')[0]);
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        socket.removeAllListeners('data');
        socket.on('data', data => socket.write(data));
        buffer = '';
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  return { port: server.address().port, connections };
}

function connectThrough(socketPath, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, method: 'CONNECT', path: `${targetHost}:${targetPort}`,
      headers: { host: `${targetHost}:${targetPort}` },
    });
    req.on('connect', (res, socket) => resolve({ status: res.statusCode, socket }));
    req.on('response', res => resolve({ status: res.statusCode }));
    req.on('error', reject);
    req.end();
  });
}

test('route selection is opt-in and domain allowlist matches suffix only', () => {
  const previous = process.env.X_RESEARCH_EGRESS_PROXY;
  delete process.env.X_RESEARCH_EGRESS_PROXY;
  assert.deepEqual(egressOptionsForSkill({ name: 'x-research' }), {}, 'no proxy configured means direct');
  process.env.X_RESEARCH_EGRESS_PROXY = 'http://user:pass@127.0.0.1:17890';
  try {
    const options = egressOptionsForSkill({ name: 'x-research' });
    assert.equal(options.upstream.host, '127.0.0.1');
    assert.equal(options.upstream.port, 17890);
    assert.match(options.upstream.authorization, /^Basic /);
    assert.ok(options.allowedHosts.includes('x.com'));
    assert.deepEqual(egressOptionsForSkill({ name: 'rednote-research' }), {}, 'other connectors stay direct');
  } finally {
    if (previous === undefined) delete process.env.X_RESEARCH_EGRESS_PROXY;
    else process.env.X_RESEARCH_EGRESS_PROXY = previous;
  }
  assert.equal(allowedEgressHost('x.com', ['x.com']), true);
  assert.equal(allowedEgressHost('api.x.com', ['x.com']), true);
  assert.equal(allowedEgressHost('evilx.com', ['x.com']), false, 'suffix alone must not match');
  assert.equal(allowedEgressHost('x.com.evil.test', ['x.com']), false);
});

test('allowed CONNECT tunnels through the upstream proxy exactly once', async t => {
  const proxy = await fakeProxy(t);
  const { dir, path } = tempSocket();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const egress = await startCollectorEgress(path, {
    upstream: { host: '127.0.0.1', port: proxy.port, authorization: null },
    allowedHosts: ['x.com'],
  });
  t.after(() => egress.close());
  const { status, socket } = await connectThrough(path, 'x.com', 443);
  assert.equal(status, 200);
  assert.deepEqual(proxy.connections, ['CONNECT x.com:443 HTTP/1.1']);
  const echoed = await new Promise(resolve => {
    socket.once('data', data => resolve(data.toString()));
    socket.write('ping');
  });
  assert.equal(echoed, 'ping');
  socket.destroy();
});

test('hosts outside the connector allowlist are rejected before any tunnel opens', async t => {
  const proxy = await fakeProxy(t);
  const { dir, path } = tempSocket();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const egress = await startCollectorEgress(path, {
    upstream: { host: '127.0.0.1', port: proxy.port, authorization: null },
    allowedHosts: ['x.com'],
  });
  t.after(() => egress.close());
  const blocked = await connectThrough(path, 'example.com', 443);
  assert.equal(blocked.status, 403);
  assert.deepEqual(proxy.connections, []);
});
