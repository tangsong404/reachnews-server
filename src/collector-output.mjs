/** Host-written, real script stdout captures. No model-provided file content. */
import { writeFileSync, realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export function validateCollectorCapture(workspace, outputFile) {
  if (typeof outputFile !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.json$/.test(outputFile)) throw new Error('outputFile 须为采集目录内新的 JSON 文件名，不含目录');
  if (workspace.closed || !lstatSync(workspace.work).isDirectory() || realpathSync(workspace.work) !== workspace.work) throw new Error('采集工作区不可用');
}

export function saveCollectorCapture(workspace, outputFile, text) {
  // One basename avoids directory/symlink traversal. Exclusive creation prevents
  // overwriting a package-created symlink or another evidence file.
  validateCollectorCapture(workspace, outputFile);
  JSON.parse(text); // Only complete JSON evidence is captured; truncation is a failure.
  writeFileSync(join(workspace.work, outputFile), text, { flag: 'wx', mode: 0o600 });
  return outputFile;
}

/** Normalize only explicit evidence contracts, never synthesize content from search titles. */
export function collectorOutputItems(parsed, format = 'items') {
  if (format === 'items') {
    if (parsed?.ok === false) throw new Error('脚本返回业务失败，不能作为空素材成功提交');
    return Array.isArray(parsed) ? parsed : parsed?.items;
  }
  if (format !== 'rednote-note') throw new Error('不支持的素材格式');
  if (parsed?.ok !== true || !parsed.note || typeof parsed.note !== 'object') throw new Error('仅接受 note 命令成功返回的正文，不接受 status/search/comment 结果');
  const note = parsed.note;
  if (typeof note.desc !== 'string' || !note.desc.trim()) throw new Error('笔记正文为空，不能用搜索摘要冒充正文');
  if (typeof note.title !== 'string' || !note.title.trim()) throw new Error('笔记标题为空');
  const url = new URL(note.url);
  if (url.protocol !== 'https:' || url.hostname !== 'www.xiaohongshu.com' || url.username || url.password || !/^\/explore\/[A-Za-z0-9_-]+$/.test(url.pathname)) throw new Error('笔记来源链接不合法');
  const rawTime = note.time;
  let publishedAt = null;
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    const milliseconds = rawTime < 1e12 ? rawTime * 1000 : rawTime;
    if (milliseconds > 0 && milliseconds <= 8640000000000000) publishedAt = new Date(milliseconds).toISOString();
  } else if (typeof rawTime === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rawTime) && Number.isFinite(Date.parse(rawTime))) publishedAt = new Date(rawTime).toISOString();
  return [{ title: note.title, url: url.href, content: note.desc, publishedAt }];
}
