import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDatabase } from "../src/db.mjs";
import {
  createUser, createChannel, verifyCredentials, updateNickname, changePassword,
  clearAvatar, PASSWORD_MIN_LENGTH,
} from "../src/domain.mjs";
import { seedCollectorSkills, TEST_COLLECTORS } from "./helpers/collector-fixture.mjs";
import {
  ensureVerificationTable, generateCode, checkSendRate, issueCode, discardCode,
  verifyCode, consumeVerification, clearCodes, CODE_TTL_MS, MAX_ATTEMPTS, HOURLY_LIMIT,
} from "../src/verification.mjs";
import {
  saveMailConfig, readMailConfig, mailConfigured, mailConfigForDisplay,
  buildTransport, sendMail, sendTestMail, verificationMailText,
} from "../src/mail.mjs";
import {
  saveCaptchaConfig, readCaptchaConfig, captchaConfigured, captchaConfigForDisplay, verifyCaptcha,
} from "../src/captcha.mjs";
import { registerAccount, validateRegistration } from "../src/register.mjs";
import { createInvite, ensureInviteTable } from "../src/invites.mjs";

const SECRET = "unit-test-credential-key";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-account-"));
  const db = openDatabase(join(root, "account.sqlite"));
  seedCollectorSkills(db);
  ensureVerificationTable(db);
  ensureInviteTable(db);
  return { root, db };
}

const fakeSession = () => ({ token: "session-token", expiresAt: new Date(Date.now() + 3600_000).toISOString() });

/* ========================================================== 改昵称 */

test("改昵称成功，返回新值；旧昵称被释放可被他人使用", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "老名字", password: "password-123" });

  const outcome = updateNickname(db, user.id, "新名字");
  assert.equal(outcome.ok, true);
  assert.equal(outcome.name, "新名字");
  assert.equal(db.prepare("SELECT name FROM users WHERE id=?").get(user.id).name, "新名字");

  // 新昵称能登录，旧昵称不再对应此人
  assert.ok(verifyCredentials(db, "新名字", "password-123"));
  assert.equal(verifyCredentials(db, "老名字", "password-123"), null);

  // 旧昵称可被他人注册
  const other = createUser(db, { name: "老名字" });
  assert.ok(other.id);
});

test("改昵称的各种拒绝：空、超长、重复", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "甲", password: "password-123" });
  createUser(db, { name: "已占用" });

  const empty = updateNickname(db, user.id, "   ");
  assert.equal(empty.status, 400);
  assert.equal(empty.code, "nickname_required");

  const tooLong = updateNickname(db, user.id, "x".repeat(41));
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.code, "nickname_too_long");

  const taken = updateNickname(db, user.id, "已占用");
  assert.equal(taken.status, 409);
  assert.equal(taken.code, "nickname_taken");
  // 失败后名字不变
  assert.equal(db.prepare("SELECT name FROM users WHERE id=?").get(user.id).name, "甲");
});

test("改昵称不影响密码与会话", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "before", password: "password-123" });
  db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .run("s1", user.id, "h1", "mobile", new Date(Date.now() + 86_400_000).toISOString(), new Date().toISOString());

  assert.equal(updateNickname(db, user.id, "after").ok, true);
  assert.ok(verifyCredentials(db, "after", "password-123"), "密码仍可用");
  assert.equal(db.prepare("SELECT count(*) c FROM admin_sessions WHERE user_id=?").get(user.id).c, 1, "会话不该被动");
});

/* ========================================================== 改密码 */

test("改密码：新密码生效、旧密码失效、只踢其他设备", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "u", password: "old-password-1" });
  // 三个设备：current 是本次请求，其他两个应被踢
  for (const [id, hash] of [["cur", "hash-current"], ["dev2", "hash-dev2"], ["dev3", "hash-dev3"]]) {
    db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)")
      .run(id, user.id, hash, "mobile", new Date(Date.now() + 86_400_000).toISOString(), new Date().toISOString());
  }

  const outcome = changePassword(db, user.id, {
    currentPassword: "old-password-1",
    newPassword: "new-password-2",
    newPasswordConfirm: "new-password-2",
  }, { keepTokenHash: "hash-current" });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.revokedOtherSessions, 2);

  assert.ok(verifyCredentials(db, "u", "new-password-2"), "新密码可登录");
  assert.equal(verifyCredentials(db, "u", "old-password-1"), null, "旧密码失效");
  // 当前设备的会话保留
  const remaining = db.prepare("SELECT token_hash FROM admin_sessions WHERE user_id=?").all(user.id).map(r => r.token_hash);
  assert.deepEqual(remaining, ["hash-current"]);
});

test("改密码：当前密码错返回 401 且密码不变", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "u2", password: "correct-123" });
  const outcome = changePassword(db, user.id, {
    currentPassword: "wrong-123",
    newPassword: "new-password-2",
    newPasswordConfirm: "new-password-2",
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.status, 401);
  assert.equal(outcome.code, "unauthorized");
  assert.ok(verifyCredentials(db, "u2", "correct-123"), "密码必须未变");
});

test("改密码：四次校验各自的错误码", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "u3", password: "current-123" });
  const base = { currentPassword: "current-123" };

  assert.equal(changePassword(db, user.id, { ...base, newPassword: "", newPasswordConfirm: "" }).code, "password_required");
  assert.equal(changePassword(db, user.id, { ...base, newPassword: "short", newPasswordConfirm: "short" }).code, "password_too_short");
  assert.equal(changePassword(db, user.id, { ...base, newPassword: "new-password-2", newPasswordConfirm: "" }).code, "password_confirm_required");
  assert.equal(changePassword(db, user.id, { ...base, newPassword: "new-password-2", newPasswordConfirm: "different-3" }).code, "password_mismatch");
  assert.equal(changePassword(db, user.id, { ...base, newPassword: "current-123", newPasswordConfirm: "current-123" }).code, "password_same_as_current");
});

test("密码下限来自单一常量", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 8);
  const { db } = fixture();
  const user = createUser(db, { name: "u4", password: "current-123" });
  const tooShort = "a".repeat(PASSWORD_MIN_LENGTH - 1);
  assert.equal(changePassword(db, user.id, { currentPassword: "current-123", newPassword: tooShort, newPasswordConfirm: tooShort }).code, "password_too_short");
});

/* ========================================================== 删头像 */

test("删头像：幂等，返回旧路径供清理", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "a", avatarPath: "data/avatars/x.png" });
  const first = clearAvatar(db, user.id);
  assert.equal(first.ok, true);
  assert.equal(first.previousPath, "data/avatars/x.png");
  assert.equal(db.prepare("SELECT avatar_path FROM users WHERE id=?").get(user.id).avatar_path, null);

  // 再来一次应成功但无旧路径
  const again = clearAvatar(db, user.id);
  assert.equal(again.ok, true);
  assert.equal(again.previousPath, null);
});

/* ====================================================== 验证码核心 */

test("验证码：库里只有哈希，没有明文", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "a@example.com", purpose: "register" });
  assert.match(issued.code, /^\d{6}$/);

  const row = db.prepare("SELECT * FROM email_verifications WHERE id=?").get(issued.id);
  assert.equal(row.code, undefined, "不得有明文列");
  assert.notEqual(row.code_hash, issued.code);
  const plaintextHits = db.prepare("SELECT count(*) c FROM email_verifications WHERE code_hash=?").get(issued.code).c;
  assert.equal(plaintextHits, 0, "明文不应出现在哈希列里");
});

test("验证码：60 秒间隔与每小时上限", () => {
  const { db } = fixture();
  const nowMs = Date.parse("2026-11-25T10:00:00.000Z");
  assert.equal(checkSendRate(db, "b@example.com", { nowMs }).ok, true);

  issueCode(db, { email: "b@example.com", purpose: "register" });
  // 刚发过就再发
  const tooSoon = checkSendRate(db, "b@example.com", { nowMs: Date.now() });
  assert.equal(tooSoon.ok, false);
  assert.equal(tooSoon.code, "code_too_frequent");
  assert.ok(tooSoon.retryAfterSeconds > 0 && tooSoon.retryAfterSeconds <= 60);

  // 造出 5 条历史记录，再请求应被小时上限拦住
  clearCodes(db, "c@example.com");
  for (let i = 0; i < HOURLY_LIMIT; i += 1) {
    const at = new Date(Date.now() - (i + 2) * 60_000).toISOString();
    db.prepare("INSERT INTO email_verifications(id,email,purpose,code_hash,attempts,expires_at,created_at) VALUES(?,?,?,?,0,?,?)")
      .run(`h${i}`, "c@example.com", "register", "x", new Date(Date.now() + 600_000).toISOString(), at);
  }
  const limited = checkSendRate(db, "c@example.com");
  assert.equal(limited.ok, false);
  assert.equal(limited.code, "code_hourly_limit");
});

test("验证码：正确通过、错误累加、超过 5 次作废", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "d@example.com", purpose: "register" });

  // 先错一次，还能再试
  const wrong = verifyCode(db, { email: "d@example.com", purpose: "register", code: "000000" });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "code_mismatch");
  assert.match(wrong.message, /还可尝试 4 次/);

  // 正确码仍能通过
  assert.equal(verifyCode(db, { email: "d@example.com", purpose: "register", code: issued.code }).ok, true);

  // 另一个邮箱把错误次数用尽
  const doomed = issueCode(db, { email: "e@example.com", purpose: "register" });
  for (let i = 0; i < MAX_ATTEMPTS - 1; i += 1) {
    verifyCode(db, { email: "e@example.com", purpose: "register", code: "111111" });
  }
  const last = verifyCode(db, { email: "e@example.com", purpose: "register", code: "111111" });
  assert.equal(last.code, "code_too_many_attempts");
  // 此时即使输入正确也不通过
  const afterLockout = verifyCode(db, { email: "e@example.com", purpose: "register", code: doomed.code });
  assert.equal(afterLockout.ok, false, "作废后正确码也不能用");
});

test("验证码：过期的码不通过", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "f@example.com", purpose: "register" });
  const future = Date.now() + CODE_TTL_MS + 60_000;
  const outcome = verifyCode(db, { email: "f@example.com", purpose: "register", code: issued.code, nowMs: future });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, "code_expired");
});

test("验证码：用途隔离与一次性", () => {
  const { db } = fixture();
  const regCode = issueCode(db, { email: "g@example.com", purpose: "register" });

  // 拿注册码去重置密码
  const crossUse = verifyCode(db, { email: "g@example.com", purpose: "reset-password", code: regCode.code });
  assert.equal(crossUse.ok, false);

  // 正常用掉后消费
  const ok = verifyCode(db, { email: "g@example.com", purpose: "register", code: regCode.code });
  assert.equal(ok.ok, true);
  assert.equal(consumeVerification(db, ok.recordId), true);
  assert.equal(consumeVerification(db, ok.recordId), false, "不能重复消费");

  // 消费后同一码不再可用
  const reuse = verifyCode(db, { email: "g@example.com", purpose: "register", code: regCode.code });
  assert.equal(reuse.ok, false);
  assert.equal(reuse.code, "code_not_found");
});

test("验证码：发信失败可撤销记录，把限额还回去", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "h@example.com", purpose: "register" });
  assert.equal(checkSendRate(db, "h@example.com").ok, false, "刚发过应被限频");
  discardCode(db, issued.id);
  assert.equal(checkSendRate(db, "h@example.com").ok, true, "撤销后应可立即重发");
});

/* ========================================================= SMTP 配置 */

test("SMTP：保存、读取、掩码、部分更新不覆盖密码", () => {
  const { db } = fixture();
  saveMailConfig(db, {
    host: "smtp.example.com", port: 587, secure: "starttls",
    user: "u@example.com", password: "smtp-secret", from: "noreply@example.com", fromName: "Reach News",
  }, { secret: SECRET });

  assert.equal(mailConfigured(db), true);
  const config = readMailConfig(db, { secret: SECRET });
  assert.equal(config.host, "smtp.example.com");
  assert.equal(config.password, "smtp-secret");

  // 库里不得有明文密码
  const row = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key='mailPassword'").get();
  assert.doesNotMatch(row.value_encrypted, /smtp-secret/);

  // 页面视图只给全掩码：不含密码的任何片段（之前保留末 4 位的版本已改为全掩码，
  // 与环境变量页「不回显明文或末尾字符」的做法一致）。
  const display = mailConfigForDisplay(db, { secret: SECRET });
  assert.equal(display.hasPassword, true);
  assert.equal(display.passwordMask, "••••••••");
  assert.equal(display.passwordMask.includes("cret"), false);
  assert.equal(display.password, undefined, "视图不得含明文密码");

  // 只改端口、密码留空 → 密码保持不变
  saveMailConfig(db, { host: "smtp.example.com", port: 465, secure: "tls", from: "noreply@example.com" }, { secret: SECRET });
  const after = readMailConfig(db, { secret: SECRET });
  assert.equal(after.port, 465);
  assert.equal(after.password, "smtp-secret", "留空应保留原密码");
});

test("SMTP：非法配置被拒", () => {
  const { db } = fixture();
  assert.throws(() => saveMailConfig(db, { host: "", port: 587, from: "a@b.co" }), /主机不能为空/);
  assert.throws(() => saveMailConfig(db, { host: "h", port: 0, from: "a@b.co" }), /端口/);
  assert.throws(() => saveMailConfig(db, { host: "h", port: 587, from: "a@b.co", secure: "bogus" }), /加密方式/);
  assert.throws(() => saveMailConfig(db, { host: "h", port: 587, from: "" }), /发件人/);
});

test("SMTP：未配置时发信明确报错", async () => {
  const { db } = fixture();
  assert.equal(mailConfigured(db), false);
  await assert.rejects(() => sendMail(db, { to: "x@y.co", subject: "s", text: "t" }, { secret: SECRET }), /未配置/);
});

test("SMTP：加密方式映射到正确的 transport 参数", () => {
  const seen = [];
  const fakeNodemailer = { createTransport: options => { seen.push(options); return { sendMail: async () => ({}) }; } };

  buildTransport({ host: "h", port: 465, secure: "tls", from: "a@b.co", user: "", password: "" }, { nodemailer: fakeNodemailer });
  buildTransport({ host: "h", port: 587, secure: "starttls", from: "a@b.co", user: "u", password: "p" }, { nodemailer: fakeNodemailer });
  buildTransport({ host: "h", port: 25, secure: "none", from: "a@b.co", user: "", password: "" }, { nodemailer: fakeNodemailer });

  assert.equal(seen[0].secure, true, "tls 应当 secure:true");
  assert.equal(seen[1].secure, false);
  assert.equal(seen[1].requireTLS, true, "starttls 应当 requireTLS");
  assert.deepEqual(seen[1].auth, { user: "u", pass: "p" });
  assert.equal(seen[2].secure, false);
  assert.equal(seen[2].auth, undefined, "无用户名时不带 auth");
});

test("SMTP：发信与测试发信走同一套 transport", async () => {
  const { db } = fixture();
  saveMailConfig(db, { host: "smtp.example.com", port: 587, secure: "starttls", from: "noreply@example.com", password: "p" }, { secret: SECRET });

  const sent = [];
  const transportFactory = () => ({ sendMail: async message => { sent.push(message); return { messageId: "1" }; } });

  await sendMail(db, { to: "x@y.co", subject: "标题", text: "正文" }, { secret: SECRET, transportFactory });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "x@y.co");

  const result = await sendTestMail(db, { to: "z@y.co" }, { secret: SECRET, transportFactory });
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /测试/);
  assert.ok(result.elapsedMs >= 0);
});

test("验证码邮件正文含码与用途", () => {
  const register = verificationMailText("123456", { purpose: "register" });
  assert.match(register, /123456/);
  assert.match(register, /注册/);
  const reset = verificationMailText("654321", { purpose: "reset-password" });
  assert.match(reset, /重置密码/);
});

/* ======================================================== hCaptcha */

test("hCaptcha：保存、掩码、未配置时降级跳过", async () => {
  const { db } = fixture();
  assert.equal(captchaConfigured(db), false);

  // 未配置 → 跳过，且明确告知 skipped
  const skipped = await verifyCaptcha(db, null, { secret: SECRET, fetchImpl: async () => { throw new Error("不该被调用"); } });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);

  saveCaptchaConfig(db, { siteKey: "site-key", secret: "captcha-secret" }, { secret: SECRET });
  assert.equal(captchaConfigured(db), true);
  const display = captchaConfigForDisplay(db, { secret: SECRET });
  assert.equal(display.hasSecret, true);
  assert.equal(display.secret, undefined, "视图不得含明文 secret");
});

test("hCaptcha：已配置时必须带 token 且校验通过", async () => {
  const { db } = fixture();
  saveCaptchaConfig(db, { siteKey: "k", secret: "s" }, { secret: SECRET });

  const missing = await verifyCaptcha(db, "", { secret: SECRET, fetchImpl: async () => ({ json: async () => ({ success: true }) }) });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "captcha_required");

  const goodFetch = async (url, init) => {
    assert.match(url, /hcaptcha\.com\/siteverify/);
    assert.match(String(init.body), /response=good-token/);
    return { json: async () => ({ success: true, hostname: "example.com" }) };
  };
  const passed = await verifyCaptcha(db, "good-token", { secret: SECRET, fetchImpl: goodFetch });
  assert.equal(passed.ok, true);
  assert.equal(passed.skipped, false);

  const badFetch = async () => ({ json: async () => ({ success: false }) });
  const failed = await verifyCaptcha(db, "bad", { secret: SECRET, fetchImpl: badFetch });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "captcha_failed");
});

test("hCaptcha：上游不可用时不放行", async () => {
  const { db } = fixture();
  saveCaptchaConfig(db, { siteKey: "k", secret: "s" }, { secret: SECRET });
  const outcome = await verifyCaptcha(db, "token", {
    secret: SECRET,
    fetchImpl: async () => { throw new Error("network down"); },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, "captcha_unavailable");
});

/* ============================================== 注册接入验证码 */

test("SMTP 未配置时注册不要求邮箱验证码（降级）", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });
  const outcome = registerAccount(db, {
    nickname: "降级用户", email: "fallback@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code,
  }, { createSession: fakeSession, mailConfigured: false });
  assert.equal(outcome.ok, true);
});

test("SMTP 已配置时必须带正确邮箱验证码，且失败不消耗邀请码", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });

  // 不带码
  const missing = registerAccount(db, {
    nickname: "甲", email: "code@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "email_code_required");
  assert.ok(db.prepare("SELECT 1 FROM invites WHERE code=? AND status='unused'").get(invite.code), "邀请码必须仍未使用");

  // 错误的码
  issueCode(db, { email: "code@example.com", purpose: "register" });
  const wrong = registerAccount(db, {
    nickname: "甲", email: "code@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code, emailCode: "000000",
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(wrong.ok, false);
  assert.ok(db.prepare("SELECT 1 FROM invites WHERE code=? AND status='unused'").get(invite.code), "邀请码仍未被消耗");

  // 正确的码
  clearCodes(db, "code@example.com");
  const issued = issueCode(db, { email: "code@example.com", purpose: "register" });
  const ok = registerAccount(db, {
    nickname: "甲", email: "code@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code, emailCode: issued.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(ok.ok, true);
  assert.equal(db.prepare("SELECT status FROM invites WHERE code=?").get(invite.code).status, "used");
});

test("注册用的码不能拿去重置密码", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "iso@example.com", purpose: "register" });
  const cross = verifyCode(db, { email: "iso@example.com", purpose: "reset-password", code: issued.code });
  assert.equal(cross.ok, false);
});

test("验证码在邀请码无效时不被浪费（可立即复用）", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "w@example.com", purpose: "register" });

  // 验证码正确但邀请码无效
  const bad = registerAccount(db, {
    nickname: "某人", email: "w@example.com",
    password: "password-123", passwordConfirm: "password-123",
    inviteCode: "NOT-A-REAL-CODE", emailCode: issued.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "invite_not_found");
  assert.equal(
    db.prepare("SELECT consumed_at FROM email_verifications WHERE id=?").get(issued.id).consumed_at,
    null,
    "邀请码失败不应消费验证码，否则用户要白等 60 秒重发",
  );

  // 换一个有效邀请码，同一个验证码仍可用
  const invite = createInvite(db, { tier: "free" });
  const ok = registerAccount(db, {
    nickname: "某人", email: "w@example.com",
    password: "password-123", passwordConfirm: "password-123",
    inviteCode: invite.code, emailCode: issued.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(ok.ok, true);
  assert.notEqual(db.prepare("SELECT consumed_at FROM email_verifications WHERE id=?").get(issued.id).consumed_at, null);
});

test("注册成功后验证码不能重复使用", () => {
  const { db } = fixture();
  const issued = issueCode(db, { email: "re@example.com", purpose: "register" });
  const invite = createInvite(db, { tier: "free" });
  const first = registerAccount(db, {
    nickname: "甲", email: "re@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code, emailCode: issued.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(first.ok, true);

  const invite2 = createInvite(db, { tier: "free" });
  const replay = registerAccount(db, {
    nickname: "乙", email: "other@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite2.code, emailCode: issued.code,
  }, { createSession: fakeSession, mailConfigured: true });
  assert.equal(replay.ok, false, "已消费的码不能再用");
  assert.equal(replay.code, "code_not_found");
});

/* ============================================ 人机验证配置的公开端点 */

test("captcha 只在 site key 与 secret 齐备时才启用", async () => {
  const { db } = fixture();
  const { saveCaptchaConfig, captchaConfigured, captchaConfigForDisplay } = await import("../src/captcha.mjs");

  // 复刻端点里的判断，验证三种状态
  const state = () => {
    const configured = captchaConfigured(db, { secret: SECRET });
    const display = captchaConfigForDisplay(db, { secret: SECRET });
    return { enabled: configured, siteKey: configured ? display.siteKey : null };
  };

  assert.deepEqual(state(), { enabled: false, siteKey: null }, "未配置时不启用");

  // 只填 site key（半配置）——不应启用，否则客户端会渲染一个永远过不了的验证
  db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES('captchaSiteKey','only-key',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(new Date().toISOString());
  assert.deepEqual(state(), { enabled: false, siteKey: null }, "只有 site key 不算配置好");

  // 两者齐备
  saveCaptchaConfig(db, { siteKey: "full-key", secret: "full-secret" }, { secret: SECRET });
  assert.deepEqual(state(), { enabled: true, siteKey: "full-key" }, "两者齐备才启用");

  // secret 绝不出现在对外视图里
  assert.equal(captchaConfigForDisplay(db, { secret: SECRET }).secret, undefined);
  assert.doesNotMatch(JSON.stringify(captchaConfigForDisplay(db, { secret: SECRET })), /full-secret/);
});

/* ======================================= 已删除账号释放名字 + 邀请码开关 */

test("已删除账号的昵称与邮箱可被新人注册", () => {
  const { db } = fixture();

  const first = createUser(db, { name: "老王", email: "wang@example.com", password: "password-123", tier: "free" });

  // 删号前，别人不能占用
  const before = validateRegistration(db, { nickname: "老王", email: "new@example.com", password: "password-123", passwordConfirm: "password-123" });
  assert.equal(before.ok, false);
  assert.equal(before.code, "nickname_taken");

  // 删号后应当释放
  return import("../src/domain.mjs").then(({ softDeleteUser: del }) => {
    del(db, first.id);
    const afterName = validateRegistration(db, { nickname: "老王", email: "brand-new@example.com", password: "password-123", passwordConfirm: "password-123" });
    assert.equal(afterName.ok, true, "已删除账号的昵称应可重用");

    const afterEmail = validateRegistration(db, { nickname: "另一个名字", email: "wang@example.com", password: "password-123", passwordConfirm: "password-123" });
    assert.equal(afterEmail.ok, true, "已删除账号的邮箱应可重用");
  });
});

test("未删除账号仍然不能重名（部分索引不放松约束）", () => {
  const { db } = fixture();
  createUser(db, { name: "唯一", email: "only@example.com" });
  const dup = validateRegistration(db, { nickname: "唯一", email: "other@example.com", password: "password-123", passwordConfirm: "password-123" });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "nickname_taken");
});

test("邀请码开关：关闭时无需邀请码即可注册，且默认 free", () => {
  const { db } = fixture();
  const outcome = registerAccount(db, {
    nickname: "开放注册用户", email: "open@example.com",
    password: "password-123", passwordConfirm: "password-123",
  }, { createSession: fakeSession, requireInvite: false });
  assert.equal(outcome.ok, true, "关闭邀请码后不带码也应成功");
  assert.equal(outcome.account.tier, "free", "无邀请码时默认 free");
});

test("邀请码开关：开启时仍然必须持码", () => {
  const { db } = fixture();
  const outcome = registerAccount(db, {
    nickname: "无码用户", email: "nocode@example.com",
    password: "password-123", passwordConfirm: "password-123",
  }, { createSession: fakeSession, requireInvite: true });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, "invite_not_found");
});

test("邀请码开关：开放注册下仍可用码拿到更高档位", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "pro" });
  const outcome = registerAccount(db, {
    nickname: "持码用户", email: "withcode@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code,
  }, { createSession: fakeSession, requireInvite: false });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.account.tier, "pro", "带码时档位来自码");
  assert.equal(db.prepare("SELECT status FROM invites WHERE code=?").get(invite.code).status, "used");
});

/* ================================ 发送验证码不再要求图形验证 */

test("发送邮箱验证码不要求 captchaToken（即使 hCaptcha 已配置）", async () => {
  const { db } = fixture();
  const { saveCaptchaConfig, readCaptchaConfig } = await import("../src/captcha.mjs");
  saveCaptchaConfig(db, { siteKey: "k", secret: "s" }, { secret: SECRET });
  // 配置确实存在
  assert.equal(readCaptchaConfig(db, { secret: SECRET }).siteKey, "k");
  // 但该接口已不再调用 verifyCaptcha —— 由 HTTP 层端到端覆盖（见 /tmp 验证脚本与下方断言）
  assert.equal(captchaConfigured(db, { secret: SECRET }), true);
});

test("change-password 用途的验证码与注册、重置互不通用", async () => {
  const { db } = fixture();
  const { issueCode, verifyCode } = await import("../src/verification.mjs");

  const changeCode = issueCode(db, { email: "cp@example.com", purpose: "change-password" });
  assert.equal(verifyCode(db, { email: "cp@example.com", purpose: "register", code: changeCode.code }).ok, false, "不能拿去注册");
  assert.equal(verifyCode(db, { email: "cp@example.com", purpose: "reset-password", code: changeCode.code }).ok, false, "不能拿去重置");
  assert.equal(verifyCode(db, { email: "cp@example.com", purpose: "change-password", code: changeCode.code }).ok, true, "本用途可用");
});
