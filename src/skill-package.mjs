/**
 * 技能 zip 包导入。
 *
 * 包格式对齐官方 `package_skill.py` 的约定：zip 里顶层是**技能目录**，
 * 目录下至少含 `SKILL.md`，可带 `references/`、`assets/`、`scripts/` 等附属文件。
 * 一个 zip 可以含多个技能目录（一次导入多个）。
 *
 * 安全边界是这里的重点：zip 是外部输入，条目名可以任意构造。
 * 任何路径穿越、绝对路径、符号链接、超限包都整体拒绝——**不落盘任何文件**。
 */

import { inflateRawSync } from "node:zlib";

/** 单包解压后的总大小上限（10 MB）。正文型技能的附属文件通常远小于此。 */
export const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
/** 单文件上限（2 MB）：单个附件过大没有意义，且不利于存入数据库。 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** 文件数上限。 */
export const MAX_FILES = 200;
/** 只接受这些文本类扩展名作为附属文件。 */
export const TEXT_EXTENSIONS = Object.freeze([
  ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv", ".tsv",
  ".js", ".mjs", ".cjs", ".ts", ".py", ".sh", ".go", ".html", ".css", ".xml", ".toml", ".ini",
]);
/** Go 的模块/工作区文件按精确文件名接受，不放宽所有 .mod/.sum 文件。 */
const TEXT_BASENAMES = new Set(["go.mod", "go.sum", "go.work", "go.work.sum"]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** 打包时应忽略的目录/文件（与官方 package_skill.py 一致）。 */
const EXCLUDE_DIRS = new Set(["__pycache__", "node_modules"]);
const EXCLUDE_GLOBS = [/\.pyc$/];
const EXCLUDE_FILES = new Set([".DS_Store"]);
const ROOT_EXCLUDE_DIRS = new Set(["evals"]);

/**
 * 读 zip 的中央目录，返回条目表。
 *
 * 自己解析而不是引入 zip 库，是因为只需要「列条目 + 取内容」这一小部分，
 * 而安全校验必须逐条看原始条目名与属性——通用库往往已把危险路径规范化掉了。
 */
export function readZipEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new Error("不是有效的 zip：文件过小");

  // 找 End of Central Directory（EOCD）
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 65558; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error("不是有效的 zip：找不到中央目录结尾");

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset >= buf.length) throw new Error("不是有效的 zip：中央目录偏移越界");
  if (entryCount > MAX_FILES * 4) throw new Error(`zip 条目过多（${entryCount}），上限 ${MAX_FILES * 4}`);

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > buf.length) throw new Error("zip 中央目录损坏");
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 中央目录条目签名不正确");

    const madeBy = buf.readUInt16LE(p + 4);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttr = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");

    // Unix 模式下 externalAttr 高 16 位是 st_mode；0o120000 表示符号链接。
    const hostOs = madeBy >> 8;
    const unixMode = (externalAttr >>> 16) & 0xffff;
    const isSymlink = hostOs === 3 && (unixMode & 0o170000) === 0o120000;

    entries.push({
      name,
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
      isSymlink,
      special: hostOs===3 && ![0,0o100000,0o040000,0o120000].includes(unixMode & 0o170000),
      isDirectory: name.endsWith("/"),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * 校验条目名是否安全。
 * 拒绝：绝对路径、盘符、`..` 段、反斜杠（Windows 风格）、控制字符、空名。
 */
export function isSafeEntryName(name) {
  if (!name || typeof name !== "string") return false;
  if (name.includes("\\")) return false;
  if (name.startsWith("/")) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  if (/[\u0000-\u001f]/.test(name)) return false;
  const parts = name.split("/");
  if (parts.some((part,i) => part === ".." || part === "." || (!part && i!==parts.length-1))) return false;
  return true;
}

/** 取出单个条目的内容（只支持 stored 与 deflate，其余方法拒绝）。 */
function readEntryData(buf, entry) {
  const p = entry.localOffset;
  if (p + 30 > buf.length) throw new Error("zip 本地文件头越界");
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error("zip 本地文件头签名不正确");
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  if(start+entry.compressedSize>buf.length)throw new Error("zip 数据越界");
  const raw = buf.slice(start, start + entry.compressedSize);
  if (entry.method === 0) { if(raw.length!==entry.uncompressedSize)throw new Error("zip 实际大小与声明不符");return raw; }
  if (entry.method === 8) {
    try {
      const decoded=inflateRawSync(raw,{maxOutputLength:MAX_FILE_BYTES});
      if(decoded.length!==entry.uncompressedSize)throw new Error("zip 实际大小与声明不符");
      return decoded;
    } catch (error) {
      throw new Error(`条目 ${entry.name} 解压失败：${error.message}`);
    }
  }
  throw new Error(`条目 ${entry.name} 使用了不支持的压缩方式（method=${entry.method}）`);
}

/** 路径是否应被忽略（与官方打包排除规则一致）。 */
export function shouldExclude(relativePath) {
  const parts = relativePath.split("/");
  if (parts.some(part => EXCLUDE_DIRS.has(part))) return true;
  // parts[0] 是技能目录名，parts[1] 是技能内的一级子目录
  if (parts.length > 2 && ROOT_EXCLUDE_DIRS.has(parts[1])) return true;
  const base = parts[parts.length - 1];
  if (EXCLUDE_FILES.has(base)) return true;
  return EXCLUDE_GLOBS.some(re => re.test(base));
}

function isTextFile(path) {
  const lower = path.toLowerCase();
  return TEXT_BASENAMES.has(path.split("/").at(-1)) || TEXT_EXTENSIONS.some(ext => lower.endsWith(ext));
}

/** 文本必须可无损解码；二进制即使伪装成源码扩展名也不能存为源码。 */
function readEntryText(buf, entry) {
  const data = readEntryData(buf, entry);
  if (data.includes(0)) throw new Error(`条目 ${entry.name} 含 NUL，不接受为文本`);
  try {
    return UTF8_DECODER.decode(data);
  } catch {
    throw new Error(`条目 ${entry.name} 不是有效的 UTF-8 文本`);
  }
}

/**
 * 从 zip 中提取技能。
 *
 * 返回 `{ skills: [{ name, description, body, frontmatter, files: [{path, content, size}] }], rejected: [{ dir, error }] }`
 * 或抛出错误（整个包不可用时）。
 *
 * 单个技能目录校验失败只影响它自己，记录进 rejected；安全性问题则整体拒绝。
 */
export function extractSkillsFromZip(buffer, { parseAndValidate }) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const entries = readZipEntries(buf);

  // ---- 整体安全校验：任何一条不安全就整体拒绝，不落盘 ----
  let totalBytes = 0;
  const uniquePaths=new Set();
  const fileEntries = [];
  for (const entry of entries) {
    if (!isSafeEntryName(entry.name)) {
      throw new Error(`zip 含不安全路径，整包拒绝：${JSON.stringify(entry.name)}`);
    }
    if(uniquePaths.has(entry.name))throw new Error("zip 含重复路径");
    uniquePaths.add(entry.name);
    if(entry.special)throw new Error("zip 不接受特殊设备文件");
    if (entry.isSymlink) {
      throw new Error(`zip 含符号链接，整包拒绝：${JSON.stringify(entry.name)}`);
    }
    if (entry.isDirectory) continue;
    if (entry.uncompressedSize > MAX_FILE_BYTES) {
      throw new Error(`条目 ${entry.name} 超过单文件上限（${MAX_FILE_BYTES} 字节）`);
    }
    totalBytes += entry.uncompressedSize;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(`解压后总大小超过上限（${MAX_TOTAL_BYTES} 字节）`);
    }
    // Decode and validate every file, including ignored attachments, before accepting any Skill.
    readEntryData(buf,entry);
    fileEntries.push(entry);
  }
  if (fileEntries.length > MAX_FILES) {
    throw new Error(`文件数超过上限：${fileEntries.length} > ${MAX_FILES}`);
  }

  // ---- 按顶层目录分组 ----
  const byDir = new Map();
  for (const entry of fileEntries) {
    const parts = entry.name.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    let dir;
    let relative;
    if (parts.length === 1) {
      // 顶层直接是 SKILL.md：视为「单技能平铺包」，目录名取技能名
      if (parts[0] !== "SKILL.md") {
        throw new Error(`zip 顶层只允许技能目录或 SKILL.md，遇到：${parts[0]}`);
      }
      dir = "";
      relative = "SKILL.md";
    } else {
      dir = parts[0];
      relative = parts.slice(1).join("/");
    }
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push({ entry, relative });
  }

  if (!byDir.size) throw new Error("zip 里没有可导入的文件");

  const skills = [];
  const rejected = [];

  for (const [dir, files] of byDir) {
    const skillMd = files.find(file => file.relative === "SKILL.md");
    if (!skillMd) {
      rejected.push({ dir: dir || "(根目录)", error: "缺少 SKILL.md" });
      continue;
    }
    let markdown;
    try {
      markdown = readEntryText(buf, skillMd.entry);
    } catch (error) {
      rejected.push({ dir: dir || "(根目录)", error: error.message });
      continue;
    }

    const validated = parseAndValidate(markdown);
    if (!validated.ok) {
      rejected.push({ dir: dir || "(根目录)", error: validated.error });
      continue;
    }

    // 收集附属文件（排除 SKILL.md 本身与应忽略的路径）
    const attachments = [];
    for (const file of files) {
      if (file.relative === "SKILL.md") continue;
      if (shouldExclude(`${dir}/${file.relative}`)) continue;
      if (!isTextFile(file.relative)) {
        attachments.push({ path: file.relative, error: "不是受支持的文本类型，已跳过" });
        continue;
      }
      try {
        const content = readEntryText(buf, file.entry);
        attachments.push({ path: file.relative, content, size: file.entry.uncompressedSize });
      } catch (error) {
        attachments.push({ path: file.relative, error: error.message });
      }
    }

    if(skills.some(s=>s.name===validated.skill.name))throw new Error("zip 含重复技能名称");
    skills.push({
      name: validated.skill.name,
      description: validated.skill.description,
      body: validated.skill.body,
      frontmatter: validated.skill.frontmatter,
      dir: dir || "(根目录)",
      files: attachments.filter(file => !file.error),
      skipped: attachments.filter(file => file.error).map(file => `${file.path}：${file.error}`),
    });
  }

  if (!skills.length && !rejected.length) throw new Error("zip 里没有可导入的技能");
  return { skills, rejected };
}
