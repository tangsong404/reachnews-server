/**
 * 邮箱验证码的签发、校验与限频。
 *
 * 设计要点：
 * - **只存哈希**：库里没有明文码，即使数据库被拿走也无法直接使用。
 * - **用途隔离**：注册码不能拿去重置密码，反之亦然。
 * - **一次性**：校验成功即标记已消费。
 * - **限频**：60 秒间隔 + 每小时 5 次，保护 SMTP 额度与 hCaptcha 配额。
 *
 * 限频状态直接从 email_verifications 表推导，不另存计数器——
 * 少一张表就少一处可能与事实不一致的地方。
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { now, id } from "./db.mjs";

export const CODE_LENGTH = 6;
export const CODE_TTL_MS = 10 * 60 * 1000;          // 10 分钟
export const RESEND_INTERVAL_MS = 60 * 1000;         // 60 秒
export const HOURLY_LIMIT = 5;                       // 每邮箱每小时 5 次
export const MAX_ATTEMPTS = 5;                       // 最多错 5 次
// 三种用途各自独立：注册码不能改密码，改密码码不能注册。
export const PURPOSES = Object.freeze(["register", "reset-password", "change-password"]);

/** 验证码只存哈希；邮箱也归一化后再哈希，避免大小写造成两条记录。 */
function hashCode(email, purpose, code) {
  return createHash("sha256").update(`${normalizeEmail(email)}|${purpose}|${String(code).trim()}`).digest("hex");
}

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

export function ensureVerificationTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS email_verifications (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    consumed_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    request_ip TEXT
  )`);
  db.exec("CREATE INDEX IF NOT EXISTS idx_email_verifications_lookup ON email_verifications(email, purpose, created_at DESC)");
}

/** 6 位数字，用密码学安全随机数。 */
export function generateCode() {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
}

/**
 * 检查是否可以给这个邮箱发新码。
 *
 * 返回 `{ ok: true }` 或 `{ ok: false, code, message, retryAfterSeconds }`。
 */
export function checkSendRate(db, email, { nowMs = Date.now() } = {}) {
  ensureVerificationTable(db);
  const target = normalizeEmail(email);
  if (!target) return { ok: false, code: "email_required", message: "邮箱不能为空" };

  const recent = db.prepare("SELECT created_at FROM email_verifications WHERE email=? ORDER BY created_at DESC LIMIT 1").get(target);
  if (recent) {
    const elapsed = nowMs - Date.parse(recent.created_at);
    if (elapsed < RESEND_INTERVAL_MS) {
      const wait = Math.ceil((RESEND_INTERVAL_MS - elapsed) / 1000);
      return { ok: false, code: "code_too_frequent", message: `请等待 ${wait} 秒后再获取验证码`, retryAfterSeconds: wait };
    }
  }

  const hourAgo = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const count = db.prepare("SELECT count(*) AS c FROM email_verifications WHERE email=? AND created_at>?").get(target, hourAgo).c;
  if (count >= HOURLY_LIMIT) {
    return { ok: false, code: "code_hourly_limit", message: `同一邮箱每小时最多获取 ${HOURLY_LIMIT} 次验证码，请稍后再试`, retryAfterSeconds: 3600 };
  }
  return { ok: true };
}

/**
 * 签发一个验证码并落库（存哈希）。
 *
 * 调用方负责真正把码发出去；发送失败时应当删除这条记录，
 * 否则用户会因为"发失败但占了限额"而白等一分钟。见 discardCode。
 */
export function issueCode(db, { email, purpose = "register", requestIp = null } = {}) {
  ensureVerificationTable(db);
  if (!PURPOSES.includes(purpose)) throw new Error(`未知的验证码用途：${purpose}`);
  const target = normalizeEmail(email);
  const code = generateCode();
  const createdAt = now();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  const recordId = id("evf");
  db.prepare("INSERT INTO email_verifications(id,email,purpose,code_hash,attempts,expires_at,created_at,request_ip) VALUES(?,?,?,?,0,?,?,?)")
    .run(recordId, target, purpose, hashCode(target, purpose, code), expiresAt, createdAt, requestIp);
  return { id: recordId, email: target, purpose, code, expiresAt, createdAt };
}

/** 发送失败时撤销刚才那条记录，把限额还回去。 */
export function discardCode(db, recordId) {
  ensureVerificationTable(db);
  db.prepare("DELETE FROM email_verifications WHERE id=?").run(recordId);
}

/**
 * 校验验证码。
 *
 * 只在「同邮箱 + 同用途 + 未消费 + 未过期」里找最新的那条。
 * 错误会累加 attempts，达到上限即作废（把 expires_at 提前），
 * 这样即使之后输入正确也不会通过。
 *
 * 返回 `{ ok: true, recordId }` 或 `{ ok: false, code, message }`。
 */
export function verifyCode(db, { email, purpose = "register", code, nowMs = Date.now() } = {}) {
  ensureVerificationTable(db);
  if (!PURPOSES.includes(purpose)) return { ok: false, code: "invalid_purpose", message: "用途无效" };
  const target = normalizeEmail(email);
  const value = String(code || "").trim();
  if (!target) return { ok: false, code: "email_required", message: "邮箱不能为空" };
  if (!value) return { ok: false, code: "code_required", message: "请填写验证码" };

  const record = db.prepare(`SELECT * FROM email_verifications
    WHERE email=? AND purpose=? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`).get(target, purpose);
  if (!record) return { ok: false, code: "code_not_found", message: "请先获取验证码" };

  if (Date.parse(record.expires_at) <= nowMs) {
    return { ok: false, code: "code_expired", message: "验证码已过期，请重新获取" };
  }
  if (record.attempts >= MAX_ATTEMPTS) {
    return { ok: false, code: "code_too_many_attempts", message: "验证码错误次数过多，请重新获取" };
  }

  const expected = Buffer.from(record.code_hash, "hex");
  const actual = Buffer.from(hashCode(target, purpose, value), "hex");
  const matched = expected.length === actual.length && timingSafeEqual(expected, actual);

  if (!matched) {
    const attempts = record.attempts + 1;
    // 达到上限时顺手把过期时间提前到"现在"，让后续正确输入也过不去。
    const expiresAt = attempts >= MAX_ATTEMPTS ? new Date(nowMs).toISOString() : record.expires_at;
    db.prepare("UPDATE email_verifications SET attempts=?, expires_at=? WHERE id=?").run(attempts, expiresAt, record.id);
    const left = MAX_ATTEMPTS - attempts;
    return {
      ok: false,
      code: left > 0 ? "code_mismatch" : "code_too_many_attempts",
      message: left > 0 ? `验证码不正确，还可尝试 ${left} 次` : "验证码错误次数过多，请重新获取",
    };
  }

  return { ok: true, recordId: record.id, email: target, purpose };
}

/** 标记验证码已消费（一次性）。 */
export function consumeVerification(db, recordId) {
  ensureVerificationTable(db);
  const result = db.prepare("UPDATE email_verifications SET consumed_at=? WHERE id=? AND consumed_at IS NULL").run(now(), recordId);
  return result.changes === 1;
}

/** 测试与运维用：清掉某邮箱的历史验证码。 */
export function clearCodes(db, email, purpose = null) {
  ensureVerificationTable(db);
  const target = normalizeEmail(email);
  if (purpose) db.prepare("DELETE FROM email_verifications WHERE email=? AND purpose=?").run(target, purpose);
  else db.prepare("DELETE FROM email_verifications WHERE email=?").run(target);
}
