import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openDatabase } from "../src/db.mjs";
import {
  createUser, createChannel, createRun, transitionRun, addItem, publishBrief,
  verifyCredentials, userTier, setUserTier, reconcileChannelQuota,
  ownedChannelCount, enabledOwnedChannelCount, findAccountByIdentifier,
  softDeleteUser, restoreUser,
} from "../src/domain.mjs";
import { seedCollectorSkills, TEST_COLLECTORS } from "./helpers/collector-fixture.mjs";
import {
  TIERS, INVITE_TIERS, isTier, plan, channelLimit, canUseAsk, canUseBriefImages,
  capabilities, withinChannelQuota, quotaError, tierOptions,
} from "../src/plans.mjs";
import {
  createInvite, checkInvite, consumeInvite, revokeInvite, listInvites, inviteStats,
  generateCode, codePrefix, ensureInviteTable,
} from "../src/invites.mjs";
import { registerAccount, validateRegistration, normalizeEmail } from "../src/register.mjs";
import { detectImageType, saveAvatar, readAvatar, MAX_AVATAR_BYTES } from "../src/avatars.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-member-"));
  const db = openDatabase(join(root, "member.sqlite"));
  seedCollectorSkills(db);
  ensureInviteTable(db);
  return { root, db };
}

/** 测试用会话工厂：只要有个 token 形状即可，注册流程不关心实现。 */
const fakeSession = () => ({ token: "session-token", expiresAt: new Date(Date.now() + 3600_000).toISOString() });

function pngBytes(size = 64) {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([header, Buffer.alloc(Math.max(0, size - header.length), 0)]);
}

/* ============================================================ 档位定义 */

test("只有三档，没有 pro", () => {
  assert.deepEqual([...TIERS], ["admin", "free", "ultra"]);
  assert.equal(isTier("pro"), false, "pro 不是合法档位");
  assert.equal(isTier("admin"), true);
  assert.equal(isTier("free"), true);
  assert.equal(isTier("ultra"), true);
  assert.equal(isTier(""), false);
  assert.equal(isTier(null), false);
});

test("配额：free 1、ultra 10、admin 不限", () => {
  assert.equal(channelLimit("free"), 1);
  assert.equal(channelLimit("ultra"), 10);
  assert.equal(channelLimit("admin"), null);
  // 脏数据按 free 处理，绝不放大权限
  assert.equal(channelLimit("pro"), 1);
  assert.equal(channelLimit(undefined), 1);
});

test("能力：Ask 三档都有，配图只有 ultra 与 admin", () => {
  for (const tier of TIERS) assert.equal(canUseAsk(tier), true, `${tier} 应当能用 Ask`);
  assert.equal(canUseBriefImages("free"), false, "free 没有日报配图");
  assert.equal(canUseBriefImages("ultra"), true);
  assert.equal(canUseBriefImages("admin"), true);
});

test("capabilities 是客户端唯一需要的判断依据", () => {
  const free = capabilities("free");
  assert.deepEqual(free, { tier: "free", ask: true, briefImages: false, channelLimit: 1 });
  const ultra = capabilities("ultra");
  assert.equal(ultra.briefImages, true);
  assert.equal(ultra.channelLimit, 10);
  // 非法档位不放大权限
  assert.equal(capabilities("nope").tier, "free");
});

test("配额判定与错误描述", () => {
  assert.equal(withinChannelQuota("free", 0), true);
  assert.equal(withinChannelQuota("free", 1), false);
  assert.equal(withinChannelQuota("ultra", 9), true);
  assert.equal(withinChannelQuota("ultra", 10), false);
  assert.equal(withinChannelQuota("admin", 999), true);

  assert.equal(quotaError("free", 0), null);
  const err = quotaError("free", 1);
  assert.equal(err.code, "channel_quota_exceeded");
  assert.equal(err.limit, 1);
  assert.match(err.message, /最多拥有 1 个频道/);
  assert.equal(quotaError("admin", 999), null);
});

test("邀请码只能绑定 free 或 ultra", () => {
  assert.deepEqual([...INVITE_TIERS], ["free", "ultra"]);
  const options = tierOptions({ includeAdmin: false });
  assert.deepEqual(options.map(o => o.id), ["free", "ultra"]);
  assert.ok(tierOptions().some(o => o.id === "admin"));
});

/* ============================================================== 邀请码 */

test("邀请码生成：不可猜测、可精确定位、只暴露前缀", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });
  assert.equal(invite.code.length, 16);
  assert.match(invite.code, /^[A-HJ-NP-Z2-9]+$/, "只用无歧义字符");
  assert.equal(invite.status, "unused");
  assert.equal(codePrefix(invite.code), invite.code.slice(0, 6));

  const found = checkInvite(db, invite.code);
  assert.equal(found.ok, true);
  assert.equal(found.invite.tier, "free");
});

test("不能生成 admin 码", () => {
  const { db } = fixture();
  assert.throws(() => createInvite(db, { tier: "admin" }), /只能绑定 free 或 ultra/);
  assert.throws(() => createInvite(db, { tier: "pro" }), /只能绑定 free 或 ultra/);
  assert.throws(() => createInvite(db, { tier: "" }), /只能绑定 free 或 ultra/);
  assert.equal(inviteStats(db).total, 0, "失败的调用不应留下记录");
});

test("邀请码严格一次性：第二次核销拿不到", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "ultra" });
  const user = createUser(db, { name: "u1", password: "password-123" });
  const first = consumeInvite(db, invite.code, user.id);
  assert.ok(first, "第一次核销成功");
  assert.equal(first.status, "used");
  const second = consumeInvite(db, invite.code, user.id);
  assert.equal(second, null, "第二次必须失败");
});

test("作废未使用的码；已使用的码不可作废", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });
  const revoked = revokeInvite(db, invite.id);
  assert.deepEqual({ found: revoked.found, changed: revoked.changed }, { found: true, changed: true });
  const check = checkInvite(db, invite.code);
  assert.equal(check.ok, false);
  assert.equal(check.code, "invite_revoked");

  const used = createInvite(db, { tier: "free" });
  const user = createUser(db, { name: "u2", password: "password-123" });
  consumeInvite(db, used.code, user.id);
  const reject = revokeInvite(db, used.id);
  assert.equal(reject.changed, false);
  assert.equal(reject.reason, "already_used");
});

test("邀请码校验区分不存在/已使用/已作废", () => {
  const { db } = fixture();
  assert.equal(checkInvite(db, "NOPE").code, "invite_not_found");

  const used = createInvite(db, { tier: "free" });
  const user = createUser(db, { name: "u3", password: "password-123" });
  consumeInvite(db, used.code, user.id);
  assert.equal(checkInvite(db, used.code).code, "invite_used");

  const revoked = createInvite(db, { tier: "free" });
  revokeInvite(db, revoked.id);
  assert.equal(checkInvite(db, revoked.code).code, "invite_revoked");
});

test("列表只给前缀，统计分状态", () => {
  const { db } = fixture();
  const a = createInvite(db, { tier: "free", note: "给老王" });
  const b = createInvite(db, { tier: "ultra" });
  revokeInvite(db, b.id);
  const rows = listInvites(db);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.code, undefined, "列表不得出现完整码值");
    assert.equal(row.prefix.length, 6);
  }
  assert.ok(rows.some(r => r.prefix === codePrefix(a.code)));
  const stats = inviteStats(db);
  assert.equal(stats.total, 2);
  assert.equal(stats.unused, 1);
  assert.equal(stats.revoked, 1);
});

/* ================================================================ 注册 */

test("注册成功：拿会话、拿到码绑定的档位、核销邀请码", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "ultra" });
  const outcome = registerAccount(db, {
    nickname: "老王",
    email: "Wang@Example.com",
    password: "password-123",
    passwordConfirm: "password-123",
    inviteCode: invite.code,
  }, { createSession: fakeSession });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.account.tier, "ultra", "档位来自邀请码");
  assert.equal(outcome.account.email, "wang@example.com", "邮箱统一小写");
  assert.ok(outcome.session.token);

  const row = db.prepare("SELECT * FROM invites WHERE code=?").get(invite.code);
  assert.equal(row.status, "used");
  assert.equal(row.used_by, outcome.account.id);
  assert.ok(row.used_at);
});

test("注册后能用邮箱或昵称登录", () => {
  const { db } = fixture();
  createInvite(db, { tier: "free" });
  const invite = createInvite(db, { tier: "free" });
  registerAccount(db, {
    nickname: "alice", email: "alice@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code,
  }, { createSession: fakeSession });

  assert.ok(verifyCredentials(db, "alice@example.com", "password-123"), "邮箱能登录");
  assert.ok(verifyCredentials(db, "alice", "password-123"), "昵称能登录");
  assert.equal(verifyCredentials(db, "alice@example.com", "wrong"), null);
  assert.equal(verifyCredentials(db, "nobody@example.com", "password-123"), null);
});

test("密码两次不一致被拒，且不消耗邀请码", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });
  const bad = registerAccount(db, {
    nickname: "bob", email: "bob@example.com",
    password: "password-123", passwordConfirm: "password-456", inviteCode: invite.code,
  }, { createSession: fakeSession });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "password_mismatch");
  assert.equal(checkInvite(db, invite.code).ok, true, "邀请码必须仍可用");
  assert.equal(db.prepare("SELECT count(*) c FROM users WHERE name=?").get("bob").c, 0);
});

test("邮箱非法、密码过短、昵称超长都被拒", () => {
  const { db } = fixture();
  assert.equal(validateRegistration(db, { nickname: "x", email: "not-an-email", password: "password-123", passwordConfirm: "password-123" }).code, "email_invalid");
  assert.equal(validateRegistration(db, { nickname: "x", email: "x@y.co", password: "short", passwordConfirm: "short" }).code, "password_too_short");
  assert.equal(validateRegistration(db, { nickname: "a".repeat(41), email: "x@y.co", password: "password-123", passwordConfirm: "password-123" }).code, "nickname_too_long");
  assert.equal(validateRegistration(db, { nickname: "", email: "x@y.co", password: "password-123", passwordConfirm: "password-123" }).code, "nickname_required");
});

test("昵称或邮箱重复返回 409，且不消耗邀请码", () => {
  const { db } = fixture();
  const first = createInvite(db, { tier: "free" });
  registerAccount(db, { nickname: "carol", email: "carol@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: first.code }, { createSession: fakeSession });

  const second = createInvite(db, { tier: "free" });
  const dupName = registerAccount(db, { nickname: "carol", email: "other@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: second.code }, { createSession: fakeSession });
  assert.equal(dupName.status, 409);
  assert.equal(dupName.code, "nickname_taken");

  const dupEmail = registerAccount(db, { nickname: "someone", email: "carol@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: second.code }, { createSession: fakeSession });
  assert.equal(dupEmail.status, 409);
  assert.equal(dupEmail.code, "email_taken");
  assert.equal(checkInvite(db, second.code).ok, true, "冲突不应消耗邀请码");
});

test("无效或已用邀请码：不建号、不发会话", () => {
  const { db } = fixture();
  const ghost = registerAccount(db, {
    nickname: "ghost", email: "ghost@example.com",
    password: "password-123", passwordConfirm: "password-123", inviteCode: "NOTREAL",
  }, { createSession: fakeSession });
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "invite_not_found");
  assert.equal(db.prepare("SELECT count(*) c FROM users WHERE name=?").get("ghost").c, 0);

  const invite = createInvite(db, { tier: "free" });
  registerAccount(db, { nickname: "dave", email: "dave@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code }, { createSession: fakeSession });
  const reuse = registerAccount(db, { nickname: "dave2", email: "dave2@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code }, { createSession: fakeSession });
  assert.equal(reuse.code, "invite_used");
  assert.equal(db.prepare("SELECT count(*) c FROM users WHERE name=?").get("dave2").c, 0);
});

test("注册不验证邮箱：没有验证状态、不发邮件", () => {
  const { db } = fixture();
  const invite = createInvite(db, { tier: "free" });
  const outcome = registerAccount(db, { nickname: "erin", email: "erin@example.com", password: "password-123", passwordConfirm: "password-123", inviteCode: invite.code }, { createSession: fakeSession });
  assert.equal(outcome.ok, true);
  const columns = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  assert.equal(columns.some(c => /verif/i.test(c)), false, "不应引入任何邮箱验证字段");
});

/* ================================================================= 配额 */

test("配额只算自己拥有的频道，订阅不计入", () => {
  const { db } = fixture();
  const owner = createUser(db, { name: "owner" });
  const viewer = createUser(db, { name: "viewer" });
  setUserTier(db, viewer.id, "free");

  // owner 建一个公开频道，viewer 订阅它
  const publicChannel = createChannel(db, owner.id, { name: "公开频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id], published: true });
  db.prepare("INSERT INTO channel_subscriptions(id,user_id,channel_id,color,created_at) VALUES(?,?,?,'',?)").run("sub1", viewer.id, publicChannel, new Date().toISOString());

  assert.equal(ownedChannelCount(db, viewer.id), 0, "订阅不算自有");
  assert.equal(quotaError("free", ownedChannelCount(db, viewer.id)), null, "free 仍可建自己的频道");

  createChannel(db, viewer.id, { name: "我的", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  assert.equal(ownedChannelCount(db, viewer.id), 1);
  assert.notEqual(quotaError("free", ownedChannelCount(db, viewer.id)), null, "第 2 个就不行了");
});

test("软删除的频道不占配额", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "del" });
  setUserTier(db, user.id, "free");
  const channelId = createChannel(db, user.id, { name: "c", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  assert.equal(ownedChannelCount(db, user.id), 1);
  db.prepare("UPDATE channels SET deleted_at=? WHERE id=?").run(new Date().toISOString(), channelId);
  assert.equal(ownedChannelCount(db, user.id), 0, "删除后释放配额");
});

test("降级收敛：停用最久未产出的，只停用不删除", () => {
  const { root, db } = fixture();
  const user = createUser(db, { name: "shrink" });
  setUserTier(db, user.id, "ultra");

  // 造 4 个启用频道，产出时间各不相同；一个从未产出
  const make = (name, briefDaysAgo) => {
    const channelId = createChannel(db, user.id, { name, prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
    if (briefDaysAgo === null) return channelId;
    const runId = createRun(db, channelId);
    transitionRun(db, runId, "collecting");
    const itemId = addItem(db, { runId, connectorId: TEST_COLLECTORS[0].id, title: "i", url: "https://e.test/x", content: "r", root: join(root, "items") });
    transitionRun(db, runId, "writing");
    const briefId = publishBrief(db, { runId, channelId, title: name, sections: [{ title: "g", connectorId: TEST_COLLECTORS[0].id, items: [{ title: "i", summary: "s", itemIds: [itemId] }] }], memorySummary: "m" });
    const stamp = new Date(Date.now() - briefDaysAgo * 86_400_000).toISOString();
    db.prepare("UPDATE briefs SET created_at=? WHERE id=?").run(stamp, briefId);
    return channelId;
  };

  const never = make("从未产出", null);
  const oldest = make("最旧", 10);
  const middle = make("中间", 5);
  const newest = make("最新", 1);

  setUserTier(db, user.id, "free");
  const disabled = reconcileChannelQuota(db, user.id, { triggeredBy: "test" });

  assert.equal(disabled.length, 3, "4 个降到 1 个，停用 3 个");
  const disabledIds = disabled.map(d => d.id);
  assert.ok(disabledIds.includes(never), "从未产出的最优先停用");
  assert.ok(disabledIds.includes(oldest), "其次是最久未产出的");
  assert.ok(disabledIds.includes(middle));
  assert.equal(disabledIds.includes(newest), false, "最近产出的保留");

  assert.equal(enabledOwnedChannelCount(db, user.id), 1);
  // 只停用，不删除
  assert.equal(db.prepare("SELECT count(*) c FROM channels WHERE user_id=? AND deleted_at IS NULL").get(user.id).c, 4);
  assert.equal(db.prepare("SELECT count(*) c FROM briefs WHERE channel_id=?").get(oldest).c, 1, "历史日报保留");
});

test("升档不触发收敛", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "up" });
  setUserTier(db, user.id, "free");
  createChannel(db, user.id, { name: "c", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  setUserTier(db, user.id, "ultra");
  const disabled = reconcileChannelQuota(db, user.id);
  assert.deepEqual(disabled, []);
});

test("admin 不受配额约束，收敛也不动它", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "boss" }); // 默认 admin
  for (let i = 0; i < 15; i += 1) {
    createChannel(db, user.id, { name: `c${i}`, prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  }
  assert.equal(quotaError(userTier(db, user.id), ownedChannelCount(db, user.id)), null);
  assert.deepEqual(reconcileChannelQuota(db, user.id), []);
  assert.equal(enabledOwnedChannelCount(db, user.id), 15);
});

/* ================================================================ 头像 */

test("头像按魔数识别类型，只收图片", () => {
  assert.equal(detectImageType(pngBytes())?.mime, "image/png");
  assert.equal(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))?.mime, "image/jpeg");
  assert.equal(detectImageType(Buffer.from("this is just text")), null);
  assert.equal(detectImageType(Buffer.alloc(0)), null);
});

test("头像保存：超限与非图片一律拒绝且不落盘", () => {
  const root = mkdtempSync(join(tmpdir(), "avatars-"));
  const tooBig = Buffer.concat([pngBytes(128), Buffer.alloc(MAX_AVATAR_BYTES)]);
  const big = saveAvatar("usr_1", tooBig, { root });
  assert.equal(big.ok, false);
  assert.equal(big.code, "avatar_too_large");

  const notImage = saveAvatar("usr_1", Buffer.from("plain text, not an image"), { root });
  assert.equal(notImage.ok, false);
  assert.equal(notImage.code, "avatar_unsupported_type");

  const saved = saveAvatar("usr_1", pngBytes(), { root, randomToken: "abc12345" });
  assert.equal(saved.ok, true);
  assert.ok(readAvatar(saved.path));
  assert.deepEqual([...readAvatar(saved.path).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test("头像文件名不使用客户端输入，避免路径穿越", () => {
  const root = mkdtempSync(join(tmpdir(), "avatars-"));
  const saved = saveAvatar("../../etc/passwd", pngBytes(), { root, randomToken: "t1" });
  assert.equal(saved.ok, true);
  assert.ok(saved.path.startsWith(root), "必须落在头像目录内");
  assert.equal(saved.path.includes(".."), false, "路径不得含穿越片段");
});

/* ======================================================== 账号与档位 */

test("账号可按邮箱或昵称定位", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "frank", email: "frank@example.com" });
  assert.equal(findAccountByIdentifier(db, "frank").id, user.id);
  assert.equal(findAccountByIdentifier(db, "FRANK@EXAMPLE.COM").id, user.id, "邮箱大小写不敏感");
  assert.equal(findAccountByIdentifier(db, "nobody"), null);
});

test("改档位即时生效，非法档位被拒", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "gina" });
  setUserTier(db, user.id, "free");
  assert.equal(userTier(db, user.id), "free");
  setUserTier(db, user.id, "ultra");
  assert.equal(userTier(db, user.id), "ultra");
  assert.throws(() => setUserTier(db, user.id, "pro"), /未知档位/);
  assert.throws(() => setUserTier(db, "missing", "free"), /用户不存在/);
});

test("邮箱规范化：去空白、转小写", () => {
  assert.equal(normalizeEmail("  Foo@Bar.COM "), "foo@bar.com");
  assert.equal(normalizeEmail(""), "");
  assert.equal(normalizeEmail(undefined), "");
});

/* ============================================================ 删除用户 */

test("软删除用户：不能登录、会话失效、数据全留", () => {
  const { root, db } = fixture();
  // 非管理员：否则会撞上「不能删最后一个管理员」的保护，测不到删除本身。
  const user = createUser(db, { name: "被删用户", password: "password-123", email: "del@example.com", tier: "free" });
  const channelId = createChannel(db, user.id, { name: "他的频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: TEST_COLLECTORS[0].id, title: "素材", url: "https://e.test/x", content: "raw", root: join(root, "items") });
  transitionRun(db, runId, "writing");
  const briefId = publishBrief(db, { runId, channelId, title: "他的日报", sections: [{ title: "组", connectorId: TEST_COLLECTORS[0].id, items: [{ title: "素材", summary: "s", itemIds: [itemId] }] }], memorySummary: "m" });

  // 造一个会话，删号后必须失效
  db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .run("sess-1", user.id, "hash-1", "mobile", new Date(Date.now() + 86_400_000).toISOString(), new Date().toISOString());

  assert.ok(verifyCredentials(db, "被删用户", "password-123"), "删除前能登录");

  const outcome = softDeleteUser(db, user.id);
  assert.equal(outcome.changed, true);
  assert.equal(outcome.revokedSessions, 1, "会话应被清掉");

  assert.equal(verifyCredentials(db, "被删用户", "password-123"), null, "删除后不能登录（昵称）");
  assert.equal(verifyCredentials(db, "del@example.com", "password-123"), null, "删除后不能登录（邮箱）");
  assert.equal(db.prepare("SELECT count(*) c FROM admin_sessions WHERE user_id=?").get(user.id).c, 0);

  // 数据全留
  assert.ok(db.prepare("SELECT id FROM users WHERE id=?").get(user.id), "用户行保留");
  assert.ok(db.prepare("SELECT id FROM channels WHERE id=?").get(channelId), "频道保留");
  assert.ok(db.prepare("SELECT id FROM briefs WHERE id=?").get(briefId), "日报保留");
  assert.ok(db.prepare("SELECT id FROM items WHERE id=?").get(itemId), "素材保留");
});

test("不能删自己，不能删最后一个管理员", () => {
  const { db } = fixture();
  const boss = createUser(db, { name: "boss" }); // 默认 admin
  const other = createUser(db, { name: "other" }); // 也是 admin

  // 删自己
  const self = softDeleteUser(db, boss.id, { actorId: boss.id });
  assert.equal(self.changed, false);
  assert.equal(self.reason, "cannot_delete_self");
  assert.equal(db.prepare("SELECT deleted_at FROM users WHERE id=?").get(boss.id).deleted_at, null);

  // 删掉 other 后，boss 成为最后一个管理员；再用别人的身份删 boss 应被拦
  assert.equal(softDeleteUser(db, other.id).changed, true);
  const lastOne = softDeleteUser(db, boss.id, { actorId: "someone-else" });
  assert.equal(lastOne.changed, false);
  assert.equal(lastOne.reason, "last_admin");
  assert.equal(db.prepare("SELECT deleted_at FROM users WHERE id=?").get(boss.id).deleted_at, null);
});

test("非管理员不受最后一人限制；恢复后能重新登录", () => {
  const { db } = fixture();
  const boss = createUser(db, { name: "boss" }); // admin
  const member = createUser(db, { name: "member", password: "password-123", tier: "free" });

  assert.equal(softDeleteUser(db, member.id, { actorId: boss.id }).changed, true);
  assert.equal(verifyCredentials(db, "member", "password-123"), null);

  const restored = restoreUser(db, member.id);
  assert.equal(restored.changed, true);
  assert.ok(verifyCredentials(db, "member", "password-123"), "恢复后能登录");
});

test("重复删除幂等，不存在的用户有明确原因", () => {
  const { db } = fixture();
  const user = createUser(db, { name: "twice", tier: "free" });
  assert.equal(softDeleteUser(db, user.id).changed, true);
  const again = softDeleteUser(db, user.id);
  assert.equal(again.changed, false);
  assert.equal(again.reason, "already_deleted");
  const ghost = softDeleteUser(db, "no-such-user");
  assert.equal(ghost.found, false);
});
