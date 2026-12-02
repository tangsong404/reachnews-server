import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {openDatabase} from '../src/db.mjs';
import {createUser, createChannel, createRun, addItem} from '../src/domain.mjs';
import {ensureAskSchema, enqueueAskMessage, claimAskExecution, getAskConversation} from '../src/ask-store.mjs';
import {buildAskTools, readAskArtifact} from '../src/ask-tools.mjs';

const source = 'historical-source';
function folderId(id) {
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 32);
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20)}`;
}
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), 'ask-tools-'));
  const db = openDatabase(join(root, 'db.sqlite')); ensureAskSchema(db);
  const user = createUser(db, {name: 'ask-tools-owner'}), other = createUser(db, {name: 'ask-tools-other'});
  const channel = createChannel(db, user.id, {name: 'ask-tools', enabled: false});
  const run = createRun(db, channel), foreignRun = createRun(db, channel);
  const item = addItem(db, {runId: run, connectorId: source, title: 'cited', url: 'https://example.com/cited', content: 'cited source text', metadata: {collectorSkill: {version: 'historical-package'}}, root: join(root, 'items')});
  const uncited = addItem(db, {runId: run, connectorId: 'uncited-source', title: 'uncited', url: 'https://example.com/uncited', content: 'not cited', root: join(root, 'items')});
  const foreign = addItem(db, {runId: foreignRun, connectorId: 'foreign-source', title: 'foreign', url: 'https://example.com/foreign', content: 'foreign data', root: join(root, 'items')});
  const brief = 'brf_' + randomUUID();
  db.prepare('INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES(?,?,?,?,?,?)').run(brief, run, channel, 'fixture', JSON.stringify([{items: [{itemIds: [item, foreign]}]}]), new Date().toISOString());
  const queued = enqueueAskMessage(db, user.id, brief, {message: 'query fixture', requestId: 'fixture'});
  const execution = claimAskExecution(db, 'test-worker');
  const workspaceRoot = join(root, 'workspaces');
  const options = {db, userId: user.id, conversationId: queued.conversation.id, executionId: execution.id, workerToken: 'test-worker', workspaceRoot};
  const work = join(workspaceRoot, folderId(options.conversationId), 'work');
  return {root, db, user, other, channel, run, brief, item, uncited, foreign, options, work, async close(scope) {await scope?.dispose(); db.close(); /* fixtures retained by test runner diagnostics */}};
}
async function call(scope, name, params = {}) {
  const result = await scope.tools.find(tool => tool.name === name).execute('test', params);
  return {...result, data: JSON.parse(result.content[0].text)};
}
function snapshot(db) {
  return Object.fromEntries(['items','briefs','runs','events','agent_traces','agent_steps','agent_tool_calls'].map(table => [table, JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())]));
}

test('Ask tools are typed, private, same-run referenced and search explicitly unavailable', async () => {
  const f = fixture(); const before = snapshot(f.db); const scope = await buildAskTools(f.options);
  try {
    assert.ok(scope.tools.every(tool => tool.parameters.type === 'object'));
    assert.deepEqual(scope.context.itemIds, [f.item]);
    const read = await call(scope, 'read_item', {itemId: f.item}); assert.equal(read.data.content, 'cited source text');
    for (const itemId of [f.uncited, f.foreign, '/etc/passwd']) assert.equal((await call(scope, 'read_item', {itemId})).isError, true);
    assert.deepEqual((await call(scope, 'web_search', {query: 'not configured'})).data, {available: false, code: 'search_not_configured'});
    assert.deepEqual(scope.tools.map(tool => tool.name), ['get_brief','read_item','web_search','read_file','write_file','list_files','present_file']);
    assert.equal(scope.tools.some(tool => /submit|publish_brief|addItem|manage/.test(tool.name)), false);
    assert.deepEqual(snapshot(f.db), before);
  } finally {await f.close(scope);}
});

test('access, cancellation, current owner and post-tool access are rechecked', async () => {
  const f = fixture();
  try {
    await assert.rejects(buildAskTools({...f.options, userId: f.other.id}), {code: 'not_found'});
    await assert.rejects(buildAskTools({...f.options, workerToken: 'stale-worker'}), {code: 'ask_inactive'});
    let active = true;
    const scope = await buildAskTools({...f.options, checkActive: () => active});
    active = false; assert.equal((await call(scope, 'get_brief')).isError, true); active = true;
    f.db.prepare('UPDATE ask_executions SET cancel_requested_at=? WHERE id=?').run(new Date().toISOString(), f.options.executionId);
    assert.equal((await call(scope, 'write_file', {path: 'cancelled.txt', content: 'no'})).isError, true);
    assert.equal(fs.existsSync(join(f.work, 'cancelled.txt')), false);
    f.db.prepare('UPDATE ask_executions SET cancel_requested_at=NULL WHERE id=?').run(f.options.executionId);
    f.db.prepare('UPDATE briefs SET deleted_at=? WHERE id=?').run(new Date().toISOString(), f.brief);
    assert.equal((await call(scope, 'get_brief')).isError, true); await scope.dispose();
  } finally {await f.close();}
});

test('tools fail closed for missing, malformed, expired leases and missing or changed worker ownership', async () => {
  const f = fixture(); let scope;
  try {
    scope = await buildAskTools({...f.options, workerToken: undefined});
    const live = f.db.prepare('SELECT worker_token,lease_until FROM ask_executions WHERE id=?').get(f.options.executionId);
    for (const [worker, lease] of [[null,live.lease_until],['',live.lease_until],['test-worker',null],['test-worker','not-a-date'],['test-worker',new Date(0).toISOString()],['replacement-worker',live.lease_until]]) {
      f.db.prepare('UPDATE ask_executions SET worker_token=?,lease_until=? WHERE id=?').run(worker, lease, f.options.executionId);
      assert.equal((await call(scope, 'get_brief')).data.code, 'ask_inactive');
      assert.equal((await call(scope, 'present_file', {path:'no.txt'})).data.code, 'ask_inactive');
    }
    f.db.prepare('UPDATE ask_executions SET worker_token=?,lease_until=? WHERE id=?').run(live.worker_token, live.lease_until, f.options.executionId);
    assert.equal((await call(scope, 'get_brief')).isError, false);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM ask_artifacts').get().n, 0);
  } finally {await f.close(scope);}
});

test('private file and artifact filesystem writes hold the SQLite writer transaction', async () => {
  const f = fixture(); let scope;
  const originalWrite = fs.writeFileSync; let writes = 0;
  try {
    scope = await buildAskTools(f.options);
    fs.writeFileSync = (...args) => {writes++; assert.equal(f.db.isTransaction, true); return originalWrite(...args);};
    assert.equal((await call(scope, 'write_file', {path:'locked.txt',content:'inside transaction'})).isError, false);
    assert.equal((await call(scope, 'present_file', {path:'locked.txt'})).isError, false);
    assert.ok(writes >= 2);
    assert.equal(f.db.isTransaction, false);
  } finally {fs.writeFileSync = originalWrite; await f.close(scope);}
});

test('a cancellation committed after async guards but before the write lock forbids any filesystem mutation', async () => {
  for (const tool of ['write_file', 'present_file']) {
    const f = fixture(), external = new DatabaseSync(join(f.root, 'db.sqlite'));
    let scope, inject = false, intercepted = false;
    const db = new Proxy(f.db, {get(target, key) {
      if (key === 'exec') return sql => {
        if (inject && sql === 'BEGIN IMMEDIATE') {
          inject = false; intercepted = true;
          // This connection commits between the async guard and writer-lock acquisition.
          external.prepare('UPDATE ask_executions SET cancel_requested_at=? WHERE id=?').run(new Date().toISOString(), f.options.executionId);
        }
        return target.exec(sql);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
    try {
      scope = await buildAskTools({...f.options, db});
      await call(scope, 'write_file', {path:'existing.txt',content:'original'});
      inject = true;
      const result = await call(scope, tool, tool === 'write_file' ? {path:'existing.txt',content:'changed',overwrite:true} : {path:'existing.txt'});
      assert.equal(intercepted, true);
      assert.equal(result.data.code, 'ask_inactive');
      assert.equal(fs.readFileSync(join(f.work, 'existing.txt'), 'utf8'), 'original');
      assert.equal(fs.existsSync(join(f.work, '.artifacts')), false);
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM ask_artifacts').get().n, 0);
      assert.equal(f.db.prepare("SELECT count(*) AS n FROM ask_events WHERE type='artifact.created'").get().n, 0);
    } finally {external.close(); await f.close(scope);}
  }
});

test('private workspace persists across execution disposal; traversal and FD symlinks are denied', async () => {
  const f = fixture(); let scope = await buildAskTools(f.options);
  try {
    assert.equal((await call(scope, 'write_file', {path: 'notes/draft.md', content: 'model analysis is private'})).isError, false);
    const metadata = fs.statSync(f.work); assert.equal(metadata.mode & 0o777, 0o700);
    const original = join(f.root, 'host.txt'); fs.writeFileSync(original, 'host secret');
    fs.symlinkSync(original, join(f.work, 'host-link'));
    fs.symlinkSync('/proc/self/fd', join(f.work, 'fd-link'));
    for (const path of ['../host.txt', original, 'host-link', 'fd-link/0']) {
      assert.equal((await call(scope, 'read_file', {path})).isError, true);
      assert.equal((await call(scope, 'write_file', {path, content: 'cannot escape', overwrite: true})).isError, true);
    }
    assert.equal(fs.readFileSync(original, 'utf8'), 'host secret');
    const files = (await call(scope, 'list_files')).data.files; assert.deepEqual(files, [{path: 'notes/draft.md', bytes: 25}]);
    await scope.dispose(); assert.equal(fs.existsSync(f.work), true);
    scope = await buildAskTools(f.options);
    assert.equal((await call(scope, 'read_file', {path: 'notes/draft.md'})).data.content, 'model analysis is private');
    const artifact = (await call(scope, 'present_file', {path: 'notes/draft.md'})).data.artifact;
    assert.deepEqual(Object.keys(artifact).sort(), ['bytes','id','mime','name']);
    const internal = f.db.prepare('SELECT path FROM ask_artifacts WHERE id=?').get(artifact.id).path;
    for (const path of ['.artifacts', internal, '.artifacts/new.txt']) {
      assert.equal((await call(scope, 'read_file', {path})).isError, true);
      assert.equal((await call(scope, 'write_file', {path, content:'overwrite snapshot', overwrite:true})).isError, true);
      assert.equal((await call(scope, 'present_file', {path})).isError, true);
    }
    assert.equal((await call(scope, 'list_files')).data.files.some(file => file.path === '.artifacts' || file.path.startsWith('.artifacts/')), false);
    assert.equal(readAskArtifact(f.db, {...f.options, artifactId: artifact.id}).content.toString(), 'model analysis is private');
    await call(scope, 'write_file', {path: 'notes/draft.md', content: 'later changed', overwrite: true});
    assert.equal(readAskArtifact(f.db, {...f.options, artifactId: artifact.id}).content.toString(), 'model analysis is private', 'artifact snapshots do not change when source is overwritten');
    assert.throws(() => readAskArtifact(f.db, {...f.options, userId: f.other.id, artifactId: artifact.id}), {code: 'not_found'});
    const event = f.db.prepare("SELECT * FROM ask_events WHERE type='artifact.created'").get(); assert.equal(JSON.parse(event.payload_json).artifact.id, artifact.id);
    const nextBrief = 'brf_' + randomUUID();
    f.db.prepare('INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES(?,?,?,?,?,?)').run(nextBrief, f.run, f.channel, 'other brief', '[]', new Date().toISOString());
    const otherConversation = getAskConversation(f.db, f.user.id, nextBrief);
    assert.throws(() => readAskArtifact(f.db, {...f.options, conversationId: otherConversation.id, artifactId: artifact.id}), {code: 'not_found'});
  } finally {await f.close(scope);}
});

test('workspace root symlinks and item DB symlinks are rejected', async () => {
  const f = fixture();
  try {
    const target = join(f.root, 'real'); fs.mkdirSync(target); fs.symlinkSync(target, join(f.root, 'alias'));
    await assert.rejects(buildAskTools({...f.options, workspaceRoot: join(f.root, 'alias')}), {code: 'ask_file_denied'});
    const scope = await buildAskTools(f.options);
    const row = f.db.prepare('SELECT content_path FROM items WHERE id=?').get(f.item);
    const link = join(f.root, 'item-link'); fs.symlinkSync(row.content_path, link);
    f.db.prepare('UPDATE items SET content_path=? WHERE id=?').run(link, f.item);
    assert.equal((await call(scope, 'read_item', {itemId: f.item})).isError, true); await scope.dispose();
  } finally {await f.close();}
});

test('Ask never reads connector credentials and needs no credential master key', async () => {
  const f = fixture(), previous = process.env.REACH_CREDENTIAL_KEY;
  delete process.env.REACH_CREDENTIAL_KEY;
  const queries = [], before = snapshot(f.db);
  const db = new Proxy(f.db, {get(target, key) {
    if (key === 'prepare') return sql => {queries.push(sql); assert.doesNotMatch(sql, /collector_|connector_credentials|app_settings_secret|encrypted_value/i); return target.prepare(sql);};
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  let scope;
  try {
    scope = await buildAskTools({...f.options, db});
    assert.equal((await call(scope, 'get_brief')).isError, false);
    assert.equal((await call(scope, 'read_item', {itemId: f.item})).isError, false);
    assert.equal((await call(scope, 'web_search')).data.code, 'search_not_configured');
    const content = 'A useful model-authored analysis. 字节分页。';
    assert.equal((await call(scope, 'write_file', {path:'draft.txt',content})).isError, false);
    assert.equal((await call(scope, 'read_file', {path:'draft.txt'})).data.content, content);
    const artifact = (await call(scope, 'present_file', {path:'draft.txt'})).data.artifact;
    assert.equal(readAskArtifact(db, {...f.options,artifactId:artifact.id}).content.toString(), content);
    assert.equal(scope.redact(content), content);
    assert.deepEqual(snapshot(f.db), before);
    assert.ok(queries.length > 0);
    assert.equal(scope.tools.some(tool => /collector|shell|skill|submit|publish/.test(tool.name)), false);
    for (const tool of scope.tools) assert.equal(tool.parameters.additionalProperties, false);
    assert.equal((await call(scope, 'read_item', {itemId:f.item,userId:f.other.id})).data.code, 'ask_invalid_params');
  } finally {
    if (previous === undefined) delete process.env.REACH_CREDENTIAL_KEY; else process.env.REACH_CREDENTIAL_KEY = previous;
    await f.close(scope);
  }
});
