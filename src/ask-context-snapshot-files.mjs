/** Internal-only snapshot I/O. Never expose these paths or helpers as model tools.
 * All callers hold the SQLite writer lock. Failed writes are private orphans;
 * deliberately no recursive deletion or reuse of partially written directories. */
import fs from 'node:fs';
import {resolve, join, relative, isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';

const C = fs.constants, directoryFlags = C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW;
const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? '/' + name : ''}`;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const stable = (a, b) => same(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const denied = () => Object.assign(new Error('Snapshot filesystem verification failed'), {status: 409, code: 'snapshot_files_invalid'});
export const hashSnapshotBytes = bytes => createHash('sha256').update(bytes).digest('hex');
export function askWorkspacePath(conversationId) {
  const h = hashSnapshotBytes(String(conversationId)).slice(0, 32);
  const folder = `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
  return join(resolve(process.env.ASK_WORK_ROOT || 'data/ask-workspaces'), folder, 'work');
}
export function askSnapshotPath(id) {
  if (!/^asnap_[0-9a-f-]{36}$/.test(id)) throw denied();
  const root = resolve(process.env.ASK_CONTEXT_SNAPSHOT_ROOT || 'data/ask-context-snapshots');
  const workRoot = resolve(process.env.ASK_WORK_ROOT || 'data/ask-workspaces');
  // Snapshots must never be underneath a model-readable workspace, or vice versa.
  for (const [a,b] of [[root,workRoot],[workRoot,root]]) {
    const rel = relative(a,b);
    if (!rel || (!rel.startsWith('..' + '/') && rel !== '..' && !isAbsolute(rel))) throw denied();
  }
  return join(root, id, 'files');
}

/** Walk every component using an anchored FD, without following directory links. */
function openDirectory(path, create = false, exclusive = false) {
  const absolute = resolve(path), parts = absolute.split('/').filter(Boolean);
  let fd = fs.openSync('/', directoryFlags);
  try {
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i], target = at(fd, name), last = i === parts.length - 1;
      if (create) {
        try { fs.mkdirSync(target, {mode: 0o700}); }
        catch (error) { if (error.code !== 'EEXIST' || (exclusive && last)) throw error; }
      }
      const stat = fs.lstatSync(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw denied();
      const next = fs.openSync(target, directoryFlags);
      if (!same(stat, fs.fstatSync(next))) { fs.closeSync(next); throw denied(); }
      fs.closeSync(fd); fd = next;
    }
    if (fs.realpathSync(absolute) !== absolute || !same(fs.lstatSync(absolute), fs.fstatSync(fd))) throw denied();
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}
function verifyRoot(path, fd) {
  if (fs.realpathSync(path) !== resolve(path) || !same(fs.lstatSync(path), fs.fstatSync(fd))) throw denied();
}
function validPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 4096 && !path.includes('\\') && !path.includes('\0') && path.split('/').every(p => p && p !== '.' && p !== '..');
}

/** Returns frozen bytes plus a complete manifest, including internal .artifacts. */
export function readSnapshotTree(path, {allowMissing = false} = {}) {
  let root;
  try { root = openDirectory(path); }
  catch (error) { if (allowMissing && error.code === 'ENOENT') return {manifest: [], files: new Map()}; throw error; }
  let entries = 0, bytes = 0;
  const manifest = [], files = new Map();
  try {
    const visit = (fd, prefix) => {
      const before = fs.fstatSync(fd), names = fs.readdirSync(at(fd)).sort();
      for (const name of names) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (!validPath(path) || ++entries > 300) throw denied();
        const stat = fs.lstatSync(at(fd, name));
        if (stat.isSymbolicLink()) throw denied();
        if (stat.isDirectory()) {
          const child = fs.openSync(at(fd, name), directoryFlags);
          try {
            if (!same(stat, fs.fstatSync(child))) throw denied();
            manifest.push({path, type: 'directory'}); visit(child, path);
            if (!same(stat, fs.lstatSync(at(fd, name)))) throw denied();
          } finally { fs.closeSync(child); }
        } else if (stat.isFile()) {
          if (stat.size > 2 * 1024 * 1024 || (bytes += stat.size) > 20 * 1024 * 1024 || stat.nlink !== 1) throw denied();
          const file = fs.openSync(at(fd, name), C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
          try {
            const start = fs.fstatSync(file);
            if (!start.isFile() || !stable(stat, start)) throw denied();
            // Bounded read even if an external writer races by growing the file.
            const data = Buffer.alloc(stat.size), extra = Buffer.alloc(1);
            let offset = 0;
            while (offset < data.length) {
              const n = fs.readSync(file, data, offset, data.length - offset, offset);
              if (!n) throw denied();
              offset += n;
            }
            if (fs.readSync(file, extra, 0, 1, offset) || !stable(start, fs.fstatSync(file)) || !stable(stat, fs.lstatSync(at(fd, name)))) throw denied();
            files.set(path, data); manifest.push({path, type: 'file', bytes: data.length, sha256: hashSnapshotBytes(data)});
          } finally { fs.closeSync(file); }
        } else throw denied();
      }
      if (!stable(before, fs.fstatSync(fd))) throw denied();
    };
    visit(root, ''); verifyRoot(path, root);
    return {manifest, files};
  } finally { fs.closeSync(root); }
}

/** Create-only FD-anchored write. A failed or pre-existing target is never reused. */
export function writeSnapshotTree(path, tree, {immutable = false} = {}) {
  const root = openDirectory(path, true, true), dirs = new Map([['', root]]);
  try {
    for (const entry of tree.manifest) {
      if (!validPath(entry.path)) throw denied();
      const parts = entry.path.split('/'), name = parts.pop(), parent = dirs.get(parts.join('/'));
      if (parent === undefined) throw denied();
      if (entry.type === 'directory') {
        fs.mkdirSync(at(parent, name), {mode: 0o700});
        dirs.set(entry.path, fs.openSync(at(parent, name), directoryFlags));
      } else if (entry.type === 'file') {
        const data = tree.files.get(entry.path);
        if (!Buffer.isBuffer(data) || data.length !== entry.bytes || hashSnapshotBytes(data) !== entry.sha256) throw denied();
        const fd = fs.openSync(at(parent, name), C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
        try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); if (immutable) fs.fchmodSync(fd, 0o400); }
        finally { fs.closeSync(fd); }
      } else throw denied();
    }
    verifyRoot(path, root);
    for (const [name,fd] of dirs) {
      if (!name) continue;
      const parts=name.split('/'),leaf=parts.pop(),parent=dirs.get(parts.join('/'));
      const stat=fs.lstatSync(at(parent,leaf));
      if (!stat.isDirectory() || stat.isSymbolicLink() || !same(stat,fs.fstatSync(fd))) throw denied();
    }
    if (immutable) for (const fd of [...dirs.values()].reverse()) fs.fchmodSync(fd, 0o500);
  } finally { for (const fd of [...dirs.values()].reverse()) fs.closeSync(fd); }
}
export function verifySnapshotTree(path, manifest) {
  const tree = readSnapshotTree(path);
  if (JSON.stringify(tree.manifest) !== JSON.stringify(manifest)) throw denied();
  return tree;
}
