/**
 * 头像：落盘与读取。
 *
 * 用户确认 Q10：只做上传 + 读取两个端点，存本地文件；注册页不出现。
 *
 * 安全要点：
 * - 只接受真实图片的魔数，不看扩展名也不信 Content-Type——那是客户端能随便写的。
 * - 单文件大小上限，且读入时按上限截断，避免超大文件把内存吃满。
 * - 文件名由服务端生成（用户 id + 随机串），绝不使用客户端提供的名字，
 *   否则 `../../etc/passwd` 这类路径穿越会直接写到任意位置。
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2MB，够一张头像，也不至于塞爆磁盘

/** 允许的图片类型与对应扩展名。魔数优先于声明。 */
const SIGNATURES = [
  { mime: "image/png", ext: "png", test: b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/jpeg", ext: "jpg", test: b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/gif", ext: "gif", test: b => b.length > 6 && b.subarray(0, 6).toString("ascii") === "GIF89a" || b.subarray(0, 6).toString("ascii") === "GIF87a" },
  { mime: "image/webp", ext: "webp", test: b => b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP" },
];

/** 按魔数判定图片类型；不是图片返回 null。 */
export function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  for (const signature of SIGNATURES) {
    try { if (signature.test(buffer)) return { mime: signature.mime, ext: signature.ext }; } catch { /* 长度不足，跳过 */ }
  }
  return null;
}

export function avatarRoot(env = process.env) {
  return env.AVATAR_ROOT || "data/avatars";
}

/**
 * 保存头像。
 *
 * 返回 `{ ok: true, path }` 或 `{ ok: false, code, message }`。
 * 落盘前先验证类型与大小：不合格的文件一个字节都不写。
 */
export function saveAvatar(userId, buffer, { root = avatarRoot(), randomToken } = {}) {
  if (!userId) return { ok: false, code: "invalid_user", message: "缺少用户标识" };
  if (!buffer || !buffer.length) return { ok: false, code: "avatar_empty", message: "上传内容为空" };
  if (buffer.length > MAX_AVATAR_BYTES) {
    return { ok: false, code: "avatar_too_large", message: `头像不能超过 ${Math.round(MAX_AVATAR_BYTES / 1024 / 1024)}MB` };
  }
  const type = detectImageType(buffer);
  if (!type) return { ok: false, code: "avatar_unsupported_type", message: "只接受 PNG / JPEG / GIF / WebP 图片" };

  const token = randomToken || Math.random().toString(36).slice(2, 10);
  // 只保留安全字符：userId 来自数据库，但这里仍然自己清洗一遍，不赌上游。
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, "");
  const filename = `${safeUser}-${token}.${type.ext}`;
  const target = join(root, filename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, buffer);
  return { ok: true, path: target, mime: type.mime };
}

/** 读取头像字节；不存在返回 null。 */
export function readAvatar(path) {
  if (!path) return null;
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** 删除旧头像文件（换头像时清理，避免磁盘上堆垃圾）。失败不致命。 */
export function removeAvatar(path) {
  if (!path) return;
  try { if (existsSync(path)) unlinkSync(path); } catch { /* 忽略：删不掉不影响新头像 */ }
}

/** 由磁盘路径推断响应 Content-Type；认不出来时退回 octet-stream。 */
export function contentTypeFor(path) {
  const ext = String(path || "").split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    default: return "application/octet-stream";
  }
}
