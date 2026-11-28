/**
 * 邀请码。
 *
 * 规则（用户确认）：严格一次性、永久有效、每个码绑定一个档位，且不能生成 admin 码。
 *
 * 码值只在生成时完整显示一次，之后库里虽存完整值（注册时要精确匹配），
 * 但任何列表/日志/审计只暴露前缀。这样即使后台截图或被日志聚合器抓走，
 * 也不会把可用的码带出去。
 */
import { randomBytes } from "node:crypto";
import { now, id } from "./db.mjs";
import { INVITE_TIERS, isTier, plan } from "./plans.mjs";

/** 码用 base32 风格字符，避免 0/O、1/I 这类人工抄录易错的歧义。 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 16;
export const PREFIX_LENGTH = 6;

/** 生成一个不可猜测的码值（默认 16 字符，约 80 bit 熵）。 */
export function generateCode(length = CODE_LENGTH) {
  const bytes = randomBytes(length);
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += ALPHABET[bytes[index] % ALPHABET.length];
  }
  return out;
}

/** 展示用前缀：够区分，又不足以被拿去注册。 */
export function codePrefix(code) {
  return String(code || "").slice(0, PREFIX_LENGTH);
}

export function ensureInviteTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS invites (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    tier TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unused',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at TEXT NOT NULL,
    used_by TEXT,
    used_at TEXT,
    revoked_at TEXT
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_invites_status ON invites(status, created_at DESC)");
  db.prepare("UPDATE invites SET tier='pro' WHERE tier='ultra'").run();
}

/**
 * 生成一个邀请码。
 *
 * tier 只能是 free / pro；admin 必须被拒绝，否则等于发一张后台门票。
 */
export function createInvite(db, { tier, note = "", createdBy = null } = {}) {
  ensureInviteTable(db);
  if (!INVITE_TIERS.includes(tier)) {
    throw Object.assign(new Error(`邀请码只能绑定 ${INVITE_TIERS.join(" 或 ")}，不能是 ${tier ?? "(空)"}`), { code: "invalid_tier" });
  }
  // 极低概率的碰撞：重试几次即可，不做无限循环。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateCode();
    const existing = db.prepare("SELECT id FROM invites WHERE code=?").get(code);
    if (existing) continue;
    const inviteId = id("inv");
    db.prepare("INSERT INTO invites(id,code,tier,status,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(inviteId, code, tier, "unused", String(note || ""), createdBy, now());
    return { id: inviteId, code, tier, status: "unused", note: String(note || ""), createdAt: now() };
  }
  throw new Error("生成邀请码失败：多次碰撞，请重试");
}

/** 按码值精确查找。查不到返回 null。 */
export function findInvite(db, code) {
  ensureInviteTable(db);
  const value = String(code || "").trim();
  if (!value) return null;
  return db.prepare("SELECT * FROM invites WHERE code=?").get(value) || null;
}

/**
 * 校验邀请码能否使用。
 *
 * 返回 `{ ok: true, invite }` 或 `{ ok: false, code, message }`。
 * 错误码刻意区分「不存在」「已使用」「已作废」，便于客户端提示与排错。
 */
export function checkInvite(db, code) {
  const invite = findInvite(db, code);
  if (!invite) return { ok: false, code: "invite_not_found", message: "邀请码不存在" };
  if (invite.status === "used") return { ok: false, code: "invite_used", message: "该邀请码已被使用" };
  if (invite.status === "revoked") return { ok: false, code: "invite_revoked", message: "该邀请码已作废" };
  if (invite.status !== "unused") return { ok: false, code: "invite_unavailable", message: "该邀请码当前不可用" };
  if (!isTier(invite.tier)) return { ok: false, code: "invite_invalid_tier", message: "该邀请码绑定的档位无效" };
  return { ok: true, invite };
}

/**
 * 核销邀请码。
 *
 * 用条件更新保证原子性：只有仍是 unused 的那一行会被改，
 * 并发注册同一个码时只有一个能成功（changes === 1），另一个拿到 null。
 * 调用方必须把它与建号放在同一个事务里，失败时一起回滚。
 */
export function consumeInvite(db, code, userId) {
  ensureInviteTable(db);
  const result = db.prepare("UPDATE invites SET status='used', used_by=?, used_at=? WHERE code=? AND status='unused'")
    .run(userId, now(), String(code || "").trim());
  if (result.changes !== 1) return null;
  return db.prepare("SELECT * FROM invites WHERE code=?").get(String(code || "").trim());
}

/** 作废一个未使用的码；已使用/已作废的码不重复处理。 */
export function revokeInvite(db, inviteId) {
  ensureInviteTable(db);
  const row = db.prepare("SELECT * FROM invites WHERE id=?").get(inviteId);
  if (!row) return { found: false, changed: false, reason: "not_found" };
  if (row.status === "used") return { found: true, changed: false, reason: "already_used" };
  if (row.status === "revoked") return { found: true, changed: false, reason: "already_revoked" };
  db.prepare("UPDATE invites SET status='revoked', revoked_at=? WHERE id=? AND status='unused'").run(now(), inviteId);
  return { found: true, changed: true };
}

/** 列表用：只带前缀，绝不返回完整码值。 */
export function listInvites(db, { limit = 200 } = {}) {
  ensureInviteTable(db);
  const rows = db.prepare(`SELECT i.*, u.name AS used_by_name, c.name AS created_by_name
    FROM invites i
    LEFT JOIN users u ON u.id = i.used_by
    LEFT JOIN users c ON c.id = i.created_by
    ORDER BY i.created_at DESC LIMIT ?`).all(limit);
  return rows.map(row => ({
    id: row.id,
    prefix: codePrefix(row.code),
    tier: row.tier,
    tierLabel: plan(row.tier).label,
    status: row.status,
    note: row.note || "",
    createdBy: row.created_by_name || null,
    createdAt: row.created_at,
    usedBy: row.used_by_name || null,
    usedAt: row.used_at || null,
    revokedAt: row.revoked_at || null,
  }));
}

export function inviteStats(db) {
  ensureInviteTable(db);
  const rows = db.prepare("SELECT status, count(*) AS c FROM invites GROUP BY status").all();
  const out = { unused: 0, used: 0, revoked: 0, total: 0 };
  for (const row of rows) {
    if (Object.hasOwn(out, row.status)) out[row.status] = row.c;
    out.total += row.c;
  }
  return out;
}
