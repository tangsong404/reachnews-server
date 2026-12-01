/** Restricted UTF-8 file access within one live collector work directory.
 * Paths are canonical relative paths only, NOT /work/... host/sandbox aliases.
 * Read offsets/limits count bytes; slices never split a UTF-8 code point.
 * This is scratch-file access, not provenance: callers must redact both directions
 * and must not treat model-written files as successful script captures/evidence.
 */
import fs from 'node:fs';
import {isAbsolute, join, resolve, relative} from 'node:path';
import {randomUUID} from 'node:crypto';

export const COLLECTOR_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const COLLECTOR_FILE_READ_LIMIT = 40000;
const MAX_WORK_BYTES = 20 * 1024 * 1024;
const MAX_WORK_ITEMS = 300;
const {O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_DIRECTORY} = fs.constants;
const denied = message => Object.assign(new Error(message), {code: 'collector_file_denied'});
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? '/' + name : ''}`;
const utf8 = bytes => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);

function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > 4096 || isAbsolute(path) || /[\\:\p{Cc}\p{Cf}]/u.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
    throw denied('path 必须是采集工作目录内的规范相对路径，不接受 /work/、绝对路径、.. 或控制字符');
  }
  return path.split('/');
}
function optionalStat(path) {
  try { return fs.lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function session(workspace, path) {
  const parts = safePath(path);
  if (!workspace || workspace.closed || typeof workspace.work !== 'string' || !isAbsolute(workspace.work) || resolve(workspace.work) !== workspace.work) throw denied('采集工作区已关闭或无效');
  const root = workspace.work;
  if (fs.realpathSync(root) !== root || !fs.lstatSync(root).isDirectory()) throw denied('采集工作目录不是原规范目录');
  const handles = [];
  const openDir = (target, absolute) => {
    const fd = fs.openSync(target, O_RDONLY | O_NOFOLLOW | O_DIRECTORY);
    handles.push({fd, absolute, stat: fs.fstatSync(fd)});
    return fd;
  };
  try {
    const rootFd = openDir(root, root);
    const check = () => {
      if (workspace.closed || workspace.work !== root || fs.realpathSync(root) !== root) throw denied('采集工作区已关闭或被替换');
      for (const handle of handles) {
        const stat = fs.lstatSync(handle.absolute);
        if (!stat.isDirectory() || stat.isSymbolicLink() || !same(stat, handle.stat) || fs.realpathSync(handle.absolute) !== handle.absolute) throw denied('采集目录路径被替换');
      }
    };
    return {root, rootFd, parts, handles, openDir, check, close: () => { for (const {fd} of handles.reverse()) fs.closeSync(fd); }};
  } catch (error) { for (const {fd} of handles.reverse()) fs.closeSync(fd); throw error; }
}
function parent(session, create = false, created = []) {
  let fd = session.rootFd, absolute = session.root;
  for (const part of session.parts.slice(0, -1)) {
    absolute = join(absolute, part);
    let stat = optionalStat(at(fd, part));
    if (!stat && !create) return {missing: session.parts.slice(0, -1).length - created.length};
    if (!stat) {
      session.check();
      fs.mkdirSync(at(fd, part), {mode: 0o700});
      stat = fs.lstatSync(at(fd, part));
      created.push({absolute, parentFd: fd, part, stat});
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw denied('文件父路径必须是目录，不能是符号链接');
    fd = session.openDir(at(fd, part), absolute);
  }
  return {fd, absolute, name: session.parts.at(-1)};
}
function usage(fd) {
  let bytes = 0, items = 0;
  const visit = directory => {
    for (const name of fs.readdirSync(at(directory))) {
      const stat = fs.lstatSync(at(directory, name));
      items++;
      if (stat.isDirectory()) {
        const child = fs.openSync(at(directory, name), O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
        try { visit(child); } finally { fs.closeSync(child); }
      } else bytes += stat.size; // Count symlinks, but never traverse them.
      if (items > MAX_WORK_ITEMS || bytes > MAX_WORK_BYTES) throw denied('采集工作目录超过 20MB 或 300 项上限');
    }
  };
  visit(fd);
  return {bytes, items};
}
function regular(stat) {
  if (!stat?.isFile() || stat.isSymbolicLink()) throw denied('目标必须是普通文件，不能是符号链接或目录');
  if (stat.size > COLLECTOR_FILE_MAX_BYTES) throw denied('文件超过 2MB 上限');
}

export function readCollectorFile(workspace, path, {offset = 0, limit = COLLECTOR_FILE_READ_LIMIT} = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > COLLECTOR_FILE_READ_LIMIT) throw denied('offset 必须为非负整数，limit 必须为 1..40000 整数（UTF-8 字节）');
  const scope = session(workspace, path);
  let fd;
  try {
    const target = parent(scope);
    if (target.missing) throw denied('文件不存在');
    scope.check();
    regular(fs.lstatSync(at(target.fd, target.name)));
    fd = fs.openSync(at(target.fd, target.name), O_RDONLY | O_NOFOLLOW);
    regular(fs.fstatSync(fd));
    const buffer = Buffer.alloc(COLLECTOR_FILE_MAX_BYTES + 1);
    let bytes = 0, count;
    while (bytes < buffer.length && (count = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null))) bytes += count;
    if (bytes > COLLECTOR_FILE_MAX_BYTES) throw denied('文件超过 2MB 上限');
    regular(fs.fstatSync(fd));
    const data = buffer.subarray(0, bytes);
    utf8(data); // Reject binary/invalid UTF-8, rather than silently replacing it.
    let start = Math.min(offset, bytes);
    while (start < bytes && (data[start] & 0xc0) === 0x80) start++;
    let end = Math.min(start + limit, bytes);
    while (end > start && end < bytes && (data[end] & 0xc0) === 0x80) end--;
    scope.check();
    return {path, bytes, content: utf8(data.subarray(start, end)), offset: start, limit, returnedBytes: end - start, truncated: end < bytes, nextOffset: end};
  } finally { if (fd !== undefined) fs.closeSync(fd); scope.close(); }
}

export function writeCollectorFile(workspace, path, content, {overwrite = false} = {}) {
  if (typeof content !== 'string' || typeof overwrite !== 'boolean') throw denied('content 必须是 UTF-8 字符串，overwrite 必须是布尔值');
  if (Buffer.byteLength(content, 'utf8') > COLLECTOR_FILE_MAX_BYTES) throw denied('文件超过 2MB 上限');
  const data = Buffer.from(content, 'utf8');
  if (utf8(data) !== content) throw denied('content 含无效的 Unicode 字符');
  const scope = session(workspace, path), created = [];
  let temporary, tempStat, target, fd;
  try {
    // Count missing directories without creating any. Entries include directories,
    // as in the existing Shell watchdog. Staging is also reserved, so atomic
    // overwrite may conservatively fail near quota instead of exceeding it.
    let cursor = scope.rootFd, missing = 0, absent = false;
    for (const part of scope.parts.slice(0, -1)) {
      if (absent) { missing++; continue; }
      const stat = optionalStat(at(cursor, part));
      if (!stat) { absent = true; missing++; continue; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw denied('文件父路径必须是目录，不能是符号链接');
      cursor = scope.openDir(at(cursor, part), join(scope.handles.at(-1).absolute, part));
    }
    const initial = absent ? null : optionalStat(at(cursor, scope.parts.at(-1)));
    if (initial) { regular(initial); if (!overwrite) throw denied('文件已存在；覆盖须明确指定 overwrite=true'); }
    const total = usage(scope.rootFd);
    if (total.items + missing + 1 > MAX_WORK_ITEMS || total.bytes + data.length > MAX_WORK_BYTES) throw denied('写入会超过采集目录 20MB 或 300 项上限（包含原子暂存）');
    target = parent(scope, true, created);
    scope.check();
    temporary = `.collector-write-${randomUUID()}.tmp`;
    fd = fs.openSync(at(target.fd, temporary), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    tempStat = fs.fstatSync(fd);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    scope.check();
    const current = optionalStat(at(target.fd, target.name));
    if (initial ? !current || !same(initial, current) : current) throw denied('目标在写入期间发生变化');
    if (current) regular(current);
    // Before move/delete, verify both intended absolute paths, containment and
    // identities. FD-anchored operations never follow swapped parent symlinks.
    const sourceAbsolute = join(target.absolute, temporary), destinationAbsolute = join(target.absolute, target.name);
    for (const absolute of [sourceAbsolute, destinationAbsolute]) {
      const inside = relative(scope.root, absolute);
      if (!isAbsolute(absolute) || resolve(absolute) !== absolute || !inside || inside === '..' || inside.startsWith('../') || isAbsolute(inside)) throw denied('拒绝移动工作目录外路径');
    }
    if (!same(fs.lstatSync(at(target.fd, temporary)), tempStat)) throw denied('暂存文件被替换');
    if (initial) fs.renameSync(at(target.fd, temporary), at(target.fd, target.name));
    else fs.linkSync(at(target.fd, temporary), at(target.fd, target.name)); // Atomic no-clobber publication.
    return {path, bytes: data.length, overwritten: Boolean(initial)};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try {
      if (temporary && tempStat) {
        scope.check();
        const absolute = join(target.absolute, temporary);
        if (resolve(absolute) !== absolute || relative(scope.root, absolute).startsWith('..')) throw denied('拒绝清理工作目录外路径');
        const stat = optionalStat(at(target.fd, temporary));
        if (stat && same(stat, tempStat)) fs.unlinkSync(at(target.fd, temporary));
      }
      // Only remove directories we created, still at the verified absolute path,
      // and only when empty. Never recursively delete caller/script data.
      if (created.length) scope.check();
      for (const entry of created.reverse()) {
        if (resolve(entry.absolute) !== entry.absolute || relative(scope.root, entry.absolute).startsWith('..')) throw denied('拒绝清理工作目录外路径');
        const stat = optionalStat(at(entry.parentFd, entry.part));
        if (stat && same(stat, entry.stat)) {
          try { fs.rmdirSync(at(entry.parentFd, entry.part)); } catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
        }
      }
    } finally { scope.close(); }
  }
}
