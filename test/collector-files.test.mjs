import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, relative} from 'node:path';
import {readCollectorFile, writeCollectorFile, COLLECTOR_FILE_MAX_BYTES} from '../src/collector-files.mjs';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'collector-files-test-')));
  const work = join(root, 'work'); fs.mkdirSync(work);
  t.after(() => {
    // Verify the intended absolute test root before recursive cleanup.
    assert.equal(resolve(root), root);
    assert.match(root.split('/').at(-1), /^collector-files-test-[A-Za-z0-9]+$/);
    assert.ok(!relative(root, work).startsWith('..'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  return {root, work, closed: false};
}

test('creates nested private directories, reads UTF-8 and explicitly overwrites only regular files', t => {
  const ws = fixture(t);
  assert.deepEqual(writeCollectorFile(ws, 'nested/deep/note.txt', '你好 world'), {path: 'nested/deep/note.txt', bytes: 12, overwritten: false});
  const result = readCollectorFile(ws, 'nested/deep/note.txt');
  assert.equal(result.path, 'nested/deep/note.txt'); assert.equal(result.bytes, 12);
  assert.equal(result.content, '你好 world'); assert.equal(result.returnedBytes, 12);
  assert.equal(result.truncated, false); assert.equal(result.nextOffset, 12);
  assert.equal(fs.statSync(join(ws.work, 'nested')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(join(ws.work, 'nested/deep/note.txt')).mode & 0o777, 0o600);
  assert.throws(() => writeCollectorFile(ws, 'nested/deep/note.txt', 'no'), /已存在/);
  assert.deepEqual(writeCollectorFile(ws, 'nested/deep/note.txt', 'replaced', {overwrite: true}), {path: 'nested/deep/note.txt', bytes: 8, overwritten: true});
  assert.equal(readCollectorFile(ws, 'nested/deep/note.txt').content, 'replaced');
  assert.throws(() => writeCollectorFile(ws, 'nested', 'no', {overwrite: true}), /普通文件/);
  assert.deepEqual(fs.readdirSync(join(ws.work, 'nested/deep')), ['note.txt']);
});

test('byte offsets and capped slices never return partial UTF-8 or replacement characters', t => {
  const ws = fixture(t); writeCollectorFile(ws, 'utf8.txt', 'a你🙂z');
  assert.equal(readCollectorFile(ws, 'utf8.txt', {limit: 3}).content, 'a');
  assert.deepEqual(readCollectorFile(ws, 'utf8.txt', {offset: 1, limit: 3}), {path: 'utf8.txt', bytes: 9, content: '你', offset: 1, limit: 3, returnedBytes: 3, truncated: true, nextOffset: 4});
  assert.equal(readCollectorFile(ws, 'utf8.txt', {offset: 2, limit: 4}).content, '🙂');
  assert.equal(readCollectorFile(ws, 'utf8.txt', {offset: 99}).content, '');
  writeCollectorFile(ws, 'long.txt', 'a'.repeat(40001));
  assert.equal(readCollectorFile(ws, 'long.txt').content.length, 40000);
  assert.equal(readCollectorFile(ws, 'long.txt').truncated, true);
  for (const options of [{offset: -1}, {offset: 0.5}, {offset: Infinity}, {offset: '0'}, {limit: 0}, {limit: 40001}, {limit: 1.5}, {limit: NaN}]) assert.throws(() => readCollectorFile(ws, 'utf8.txt', options), /整数/);
  fs.writeFileSync(join(ws.work, 'invalid.txt'), Buffer.from([0xc0, 0xaf]));
  assert.throws(() => readCollectorFile(ws, 'invalid.txt'), /encoded data/);
  assert.throws(() => writeCollectorFile(ws, 'invalid-write.txt', '\ud800'), /Unicode/);
  assert.throws(() => writeCollectorFile(ws, 'binary.txt', Buffer.from('x')), /字符串/);
});

test('rejects traversal, absolute paths, /work aliases and control characters before file access', t => {
  const ws = fixture(t);
  for (const path of ['', '..', '../outside', 'sub/../escape', '/tmp/escape', '/work/foo', 'a//b', './x', 'a/./b', 'x/', 'a\\b', 'C:\\x', 'nul\0x', 'line\nx', 'tab\tx', 'del\x7fx', 'c1\u0085x', 'bidi\u202ex']) {
    assert.throws(() => readCollectorFile(ws, path));
    assert.throws(() => writeCollectorFile(ws, path, 'no'));
  }
  assert.deepEqual(fs.readdirSync(ws.work), []);
});

test('rejects symlink leaves and all symlink ancestors, including aliases inside work', t => {
  const ws = fixture(t); fs.mkdirSync(join(ws.work, 'real')); fs.writeFileSync(join(ws.work, 'real', 'file.txt'), 'original');
  fs.writeFileSync(join(ws.root, 'outside.txt'), 'outside');
  fs.symlinkSync(join(ws.work, 'real'), join(ws.work, 'parent-link'));
  fs.symlinkSync(join(ws.root, 'outside.txt'), join(ws.work, 'leaf-link'));
  fs.symlinkSync(join(ws.root, 'missing.txt'), join(ws.work, 'dangling'));
  for (const path of ['parent-link/file.txt', 'parent-link/new.txt', 'leaf-link', 'dangling']) {
    assert.throws(() => readCollectorFile(ws, path));
    assert.throws(() => writeCollectorFile(ws, path, 'no', {overwrite: true}));
  }
  assert.equal(fs.readFileSync(join(ws.root, 'outside.txt'), 'utf8'), 'outside');
  assert.equal(fs.readFileSync(join(ws.work, 'real/file.txt'), 'utf8'), 'original');
  assert.ok(!fs.existsSync(join(ws.root, 'missing.txt')));
});

test('requires live canonical workspace and rejects closed, relative and symlink roots', t => {
  const ws = fixture(t); writeCollectorFile(ws, 'file', 'original');
  const alias = join(ws.root, 'alias'); fs.symlinkSync(ws.work, alias);
  for (const bad of [{...ws, closed: true}, {...ws, work: alias}, {...ws, work: ws.work + '/.'}, {...ws, work: 'relative'}, null]) {
    assert.throws(() => readCollectorFile(bad, 'file'));
    assert.throws(() => writeCollectorFile(bad, 'file', 'no', {overwrite: true}));
  }
  assert.equal(readCollectorFile(ws, 'file').content, 'original');
});

test('enforces UTF-8 byte size for both existing files and writes', t => {
  const ws = fixture(t);
  assert.throws(() => writeCollectorFile(ws, 'large', '你'.repeat(Math.ceil(COLLECTOR_FILE_MAX_BYTES / 3))), /2MB/);
  assert.deepEqual(fs.readdirSync(ws.work), []);
  writeCollectorFile(ws, 'exact', 'a'.repeat(COLLECTOR_FILE_MAX_BYTES));
  assert.equal(readCollectorFile(ws, 'exact').bytes, COLLECTOR_FILE_MAX_BYTES);
  fs.writeFileSync(join(ws.work, 'large'), 'a'.repeat(COLLECTOR_FILE_MAX_BYTES + 1));
  assert.throws(() => readCollectorFile(ws, 'large'), /2MB/);
  assert.throws(() => writeCollectorFile(ws, 'large', 'small', {overwrite: true}), /2MB/);
});

test('counts every directory/file toward 300 items and reserves atomic staging quota', t => {
  const ws = fixture(t);
  for (let i = 0; i < 299; i++) fs.writeFileSync(join(ws.work, `entry-${i}`), '');
  writeCollectorFile(ws, 'last', 'original');
  assert.equal(fs.readdirSync(ws.work).length, 300);
  assert.throws(() => writeCollectorFile(ws, 'extra', 'no'), /300/);
  assert.throws(() => writeCollectorFile(ws, 'last', 'no', {overwrite: true}), /300/);
  assert.throws(() => writeCollectorFile(ws, 'new/deep/file', 'no'), /300/);
  assert.ok(!fs.existsSync(join(ws.work, 'new')));
  assert.equal(readCollectorFile(ws, 'last').content, 'original');
});

test('rejects aggregate bytes exceeding 20MB without changing prior content', t => {
  const ws = fixture(t);
  for (let i = 0; i < 10; i++) fs.writeFileSync(join(ws.work, `large-${i}`), 'a'.repeat(COLLECTOR_FILE_MAX_BYTES));
  assert.throws(() => writeCollectorFile(ws, 'extra', 'x'), /20MB/);
  assert.throws(() => writeCollectorFile(ws, 'large-0', 'small', {overwrite: true}), /20MB/);
  assert.equal(fs.statSync(join(ws.work, 'large-0')).size, COLLECTOR_FILE_MAX_BYTES);
  assert.ok(!fs.existsSync(join(ws.work, 'extra')));
});

test('staging write, fsync, rename and no-clobber publication failures preserve original data and clean temporary files', t => {
  const ws = fixture(t); writeCollectorFile(ws, 'original', 'original');
  for (const method of ['writeFileSync', 'fsyncSync', 'renameSync']) {
    const original = fs[method];
    fs[method] = () => { throw new Error(`injected ${method} failure`); };
    try { assert.throws(() => writeCollectorFile(ws, 'original', 'replacement', {overwrite: true}), /injected/); }
    finally { fs[method] = original; }
    assert.equal(readCollectorFile(ws, 'original').content, 'original');
    assert.deepEqual(fs.readdirSync(ws.work), ['original']);
  }
  const link = fs.linkSync;
  fs.linkSync = () => { throw new Error('injected link failure'); };
  try { assert.throws(() => writeCollectorFile(ws, 'new/deep/file', 'new'), /injected/); }
  finally { fs.linkSync = link; }
  assert.deepEqual(fs.readdirSync(ws.work), ['original']);
});
