/** Private Ask capabilities. No tool can write shared items, briefs, runs or traces. */
import fs from 'node:fs';
import {resolve, join, dirname, basename, extname} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {Type} from 'typebox';
import {assertAskAccess, assertAskExecutionAccess, appendAskEvent} from './ask-store.mjs';
import {readCollectorFile, writeCollectorFile} from './collector-files.mjs';

const fail = (code, message, status = 400) => Object.assign(new Error(message), {code, status});
const parse = (text, fallback) => {try {return JSON.parse(text);} catch {return fallback;}};
const object = properties => Type.Object(properties, {additionalProperties: false});
const text = () => Type.String();
const optional = schema => Type.Optional(schema);
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? '/' + name : ''}`;

function references(db, brief) {
  const ids = new Set();
  const sections = parse(brief.sections_json, []);
  for (const section of Array.isArray(sections) ? sections : [])
    for (const entry of Array.isArray(section?.items) ? section.items : [])
      for (const id of Array.isArray(entry?.itemIds) ? entry.itemIds : []) if (typeof id === 'string') ids.add(id);
  return db.prepare('SELECT * FROM items WHERE run_id=? ORDER BY created_at,id').all(brief.run_id).filter(row => ids.has(row.id));
}

// No lossy sanitizing: different database IDs must never share a private folder.
function folderId(id) {
  const hash = createHash('sha256').update(String(id)).digest('hex').slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}
function directory(path, create) {
  const absolute = resolve(path);
  let cursor = resolve('/');
  for (const part of absolute.split('/').filter(Boolean)) {
    cursor = join(cursor, part);
    let stat;
    try {stat = fs.lstatSync(cursor);} catch (error) {
      if (!create || error.code !== 'ENOENT') throw error;
      fs.mkdirSync(cursor, {mode: 0o700}); stat = fs.lstatSync(cursor);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(cursor) !== cursor) throw fail('ask_file_denied', '工作目录必须是规范目录，不能包含符号链接');
  }
  return absolute;
}
function workspaceFor(conversationId, {workspaceRoot = process.env.ASK_WORK_ROOT || 'data/ask-workspaces', create = true} = {}) {
  const root = directory(workspaceRoot, create);
  const work = directory(join(root, folderId(conversationId), 'work'), create);
  return {work, closed: false};
}
function checkWorkspace(workspace) {
  if (workspace.closed) throw fail('ask_file_denied', '工作区已关闭');
  directory(workspace.work, false);
}

/** FD-anchored small scan: neither directory nor file symlinks are followed. */
function modelPath(path) {
  if (typeof path !== 'string' || path.split('/')[0] === '.artifacts') throw fail('ask_file_denied', '不能访问内部附件目录');
  return path;
}
function scan(workspace) {
  checkWorkspace(workspace);
  const files = []; let count = 0, bytes = 0;
  const rootStat = fs.lstatSync(workspace.work);
  const rootFd = fs.openSync(workspace.work, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    if (!same(rootStat, fs.fstatSync(rootFd))) throw fail('ask_file_denied', '工作目录被替换');
    const visit = (fd, prefix) => {
      for (const name of fs.readdirSync(at(fd)).sort()) {
        if (!prefix && name === '.artifacts') continue;
        if (++count > 300) throw fail('ask_file_denied', '工作目录超过 300 项');
        const stat = fs.lstatSync(at(fd, name)), path = prefix ? prefix + '/' + name : name;
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          const child = fs.openSync(at(fd, name), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
          try {if (!same(stat, fs.fstatSync(child))) throw fail('ask_file_denied', '目录被替换'); visit(child, path);} finally {fs.closeSync(child);}
        } else if (stat.isFile()) {
          bytes += stat.size;
          if (bytes > 20 * 1024 * 1024) throw fail('ask_file_denied', '工作目录超过 20MB');
          files.push({path, bytes: stat.size});
        }
      }
    };
    visit(rootFd, ''); checkWorkspace(workspace);
    if (!same(rootStat, fs.lstatSync(workspace.work))) throw fail('ask_file_denied', '工作目录被替换');
    return files;
  } finally {fs.closeSync(rootFd);}
}
function readFull(workspace, path) {
  let offset = 0, content = '', result;
  do {result = readCollectorFile(workspace, path, {offset, limit: 40000}); content += result.content; offset = result.nextOffset;} while (result.truncated);
  return {content, bytes: result.bytes};
}
function itemContent(row) {
  // The path comes exclusively from the scoped DB row, never a model parameter.
  const target = resolve(row.content_path);
  directory(dirname(target), false);
  return readFull({work: dirname(target), closed: false}, basename(target));
}

// No credential reads or heuristic text replacement: Ask never executes connectors.
const redact = value => typeof value === 'string' ? value : JSON.stringify(value);
function resultText(result) {return redact(result);}
function briefView(brief, rows) {
  const ids = new Set(rows.map(row => row.id));
  const rawSections = parse(brief.sections_json, []);
  const sections = (Array.isArray(rawSections) ? rawSections : []).map(section => ({...section, items: (Array.isArray(section?.items) ? section.items : []).map(entry => ({...entry, itemIds: (Array.isArray(entry?.itemIds) ? entry.itemIds : []).filter(id => ids.has(id))})).filter(entry => entry.itemIds.length)}));
  return {id: brief.id, title: brief.title, summary: brief.summary, body: parse(brief.body_json, null), sections,
    items: rows.map(({id, connector_id, title, url, published_at}) => ({id, skillId: connector_id, title, url, publishedAt: published_at}))};
}
function mimeFor(path) {return ({'.txt':'text/plain; charset=utf-8','.md':'text/markdown; charset=utf-8','.csv':'text/csv; charset=utf-8','.json':'application/json','.html':'text/html; charset=utf-8'})[extname(path).toLowerCase()] || 'text/plain; charset=utf-8';}
function artifactView(row) {return {id: row.id, name: row.name, mime: row.mime, bytes: row.bytes};}

/** Downloads deliberately do not require an active execution, but always live access. */
export function readAskArtifact(db, {userId, conversationId, artifactId, workspaceRoot} = {}) {
  assertAskAccess(db, userId, conversationId);
  const row = db.prepare('SELECT * FROM ask_artifacts WHERE id=? AND conversation_id=?').get(artifactId, conversationId);
  if (!row) throw fail('not_found', '文件不存在', 404);
  const workspace = workspaceFor(conversationId, {workspaceRoot, create: false});
  const data = readFull(workspace, row.path);
  const content = Buffer.from(redact(data.content), 'utf8');
  assertAskAccess(db, userId, conversationId);
  return {artifact: {...artifactView(row), bytes: content.length}, content};
}
export const safeReadAskArtifact = readAskArtifact;

export async function buildAskTools({db, userId, conversationId, executionId, signal, onActivity, checkActive, assertActive,
  workerToken, workspaceRoot} = {}) {
  const access = assertAskExecutionAccess(db, userId, conversationId, executionId);
  const briefId = access.brief?.id ?? null, runId = access.brief?.run_id ?? null;
  const initialRows = access.brief ? references(db, access.brief) : [], itemIds = new Set(initialRows.map(row => row.id));
  let disposed = false;
  let boundToken = workerToken;
  const guardNow = () => {
    if (disposed || signal?.aborted) throw fail('ask_cancelled', '执行已取消或关闭', 409);
    const current = assertAskExecutionAccess(db, userId, conversationId, executionId);
    if ((current.brief?.id ?? null) !== briefId || (current.brief?.run_id ?? null) !== runId) throw fail('ask_scope_changed', '日报范围已改变', 409);
    const execution = db.prepare('SELECT * FROM ask_executions WHERE id=? AND conversation_id=?').get(executionId, conversationId);
    const lease = Date.parse(execution?.lease_until);
    if (!execution || execution.status !== 'running' || execution.cancel_requested_at || typeof execution.worker_token !== 'string' || !execution.worker_token || !Number.isFinite(lease) || lease <= Date.now() || (boundToken !== undefined && execution.worker_token !== boundToken)) throw fail('ask_inactive', '执行已取消、结束或所有权已改变', 409);
    boundToken ??= execution.worker_token; // Freeze replay ownership even if caller uses only checkActive.
    return current;
  };
  const guard = async () => {
    guardNow();
    if ((checkActive && await checkActive()) === false || (assertActive && await assertActive()) === false) throw fail('ask_inactive', '执行所有权已改变', 409);
    return guardNow(); // Parent checks can yield; recheck immediately after returning.
  };
  // Acquire SQLite's writer lock before the last authorization check and any
  // filesystem mutation. No await is allowed while this critical section runs.
  const writePrivate = fn => {
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT ask_private_write' : 'BEGIN IMMEDIATE');
    try {
      // A nested transaction may be deferred: force its write lock before reads.
      if (nested) db.prepare('UPDATE ask_executions SET id=id WHERE id=?').run(executionId);
      guardNow();
      const result = fn();
      guardNow();
      db.exec(nested ? 'RELEASE ask_private_write' : 'COMMIT');
      return result;
    } catch (error) {
      db.exec(nested ? 'ROLLBACK TO ask_private_write; RELEASE ask_private_write' : 'ROLLBACK');
      throw error;
    }
  };
  await guard();
  const workspace = workspaceFor(conversationId, {workspaceRoot});
  const liveRows = brief => brief ? references(db, brief).filter(row => itemIds.has(row.id)) : [];
  const tool = (name, description, parameters, execute) => ({name, label: description, description, parameters,
    execute: async (_id, params = {}) => {
      try {
        const current = await guard(); checkWorkspace(workspace);
        if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).some(key => !Object.hasOwn(parameters.properties, key))) throw fail('ask_invalid_params', '工具参数包含未许可字段');
        if (['read_file', 'write_file', 'present_file'].includes(name)) modelPath(params.path);
        const data = await execute(params, current.brief);
        await guard();
        const output = resultText(data);
        if (onActivity) await onActivity({toolName: name, status: data?.ok === false ? 'failed' : 'succeeded', args: parse(redact(params), {}), result: output.slice(0, 12000)});
        await guard();
        return {content: [{type: 'text', text: output}], isError: data?.ok === false, details: {}};
      } catch (error) {
        // Filesystem errors may contain host paths; do not echo those paths.
        const message = redact(/^(?:E[A-Z0-9_]+|ERR_)/.test(error.code || '') ? '文件或工具不可用；请核对相对路径及权限' : error.message || '工具执行失败');
        return {content: [{type: 'text', text: JSON.stringify({code: error.code || 'ask_tool_failed', message})}], isError: true, details: {code: error.code || 'ask_tool_failed'}};
      }
    }});
  const tools = [
    tool('get_brief', '读取当前日报正文与同次运行中实际引用的条目列表', object({}), async (_p, brief) => brief ? briefView(brief, liveRows(brief)) : {available:false,code:'source_brief_required',message:'此消息未附带日报资料'}),
    tool('read_item', '读取当前日报实际引用的原始条目；不接受文件路径', object({itemId: text()}), async (p, brief) => {
      const row = liveRows(brief).find(row => row.id === p.itemId);
      if (!row) throw fail('ask_item_denied', '条目不在当前日报引用范围');
      const data = itemContent(row);
      return {id: row.id, skillId: row.connector_id, title: row.title, url: row.url, content: data.content.slice(0, 40000), truncated: data.content.length > 40000};
    }),
    tool('web_search', '网络搜索尚未配置；不会替换为其他来源', object({query: optional(text())}), async () => ({available: false, code: 'search_not_configured'})),
    tool('read_file', '读取当前私人会话工作区 UTF-8 文件；相对路径、字节分页。不要存储密码或凭据', object({path: text(), offset: optional(Type.Integer()), limit: optional(Type.Integer())}), async p => {
      // UTF-8 byte paging never splits a code point.
      const data = readFull(workspace, p.path);
      const clean = Buffer.from(redact(data.content));
      const offset = p.offset ?? 0, limit = p.limit ?? 40000;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 40000) throw fail('ask_file_denied', 'offset/limit 无效');
      let start = Math.min(offset, clean.length), end;
      while (start < clean.length && (clean[start] & 0xc0) === 0x80) start++;
      end = Math.min(start + limit, clean.length);
      while (end > start && end < clean.length && (clean[end] & 0xc0) === 0x80) end--;
      return {path: p.path, content: clean.subarray(start, end).toString('utf8'), bytes: clean.length, offset: start, nextOffset: end, truncated: end < clean.length};
    }),
    tool('write_file', '写入当前私人会话文件，可保存分析与模型文本；不写共享新闻证据。不跟随符号链接。不要存储密码或凭据', object({path: text(), content: text(), overwrite: optional(Type.Boolean())}), async p => writePrivate(() => writeCollectorFile(workspace, p.path, redact(p.content), {overwrite: p.overwrite}))),
    tool('list_files', '列出当前私人会话小型工作区文件，不跟随符号链接', object({}), async () => ({files: scan(workspace)})),
    tool('present_file', '注册当前私人会话的文本文件为下载附件，不发布或改变日报', object({path: text(), name: optional(text())}), async p => {
      const data = readFull(workspace, p.path), clean = redact(data.content);
      // Download never trusts model-supplied MIME.
      const requestedName = p.name ?? basename(p.path);
      if (typeof requestedName !== 'string' || !requestedName || requestedName.length > 240 || /[\\/\p{Cc}\p{Cf}]/u.test(requestedName)) throw fail('ask_file_denied', '附件名称无效');
      const name = redact(requestedName);
      await guard();
      return writePrivate(() => {
        const id = randomUUID(), snapshotPath = `.artifacts/${id}.txt`;
        // Registration freezes the bytes, not a mutable model-selected source path.
        writeCollectorFile(workspace, snapshotPath, clean);
        const row = {id, conversation_id: conversationId, execution_id: executionId, path: snapshotPath, name, mime: mimeFor(p.path), bytes: Buffer.byteLength(clean), created_at: new Date().toISOString()};
        db.prepare('INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)').run(row.id, conversationId, executionId, row.path, row.name, row.mime, row.bytes, row.created_at);
        const artifact = artifactView(row);
        appendAskEvent(db, conversationId, executionId, 'artifact.created', {artifact});
        return {artifact};
      });
    }),
  ];
  return {tools, redact: value => redact(value), context: Object.freeze({briefId, runId, itemIds: Object.freeze([...itemIds]), workDirectory: '/work'}),
    dispose: async () => {disposed = true; workspace.closed = true;}};
}
