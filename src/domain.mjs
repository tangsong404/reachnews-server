import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { id, now } from "./db.mjs";
import { isTier, DEFAULT_TIER, channelLimit } from "./plans.mjs";
import { validateCollectorSkillIds } from "./collector-skills.mjs";

export const RUN_STATES = Object.freeze(["queued", "collecting", "writing", "published", "failed", "missed", "cancelled"]);
export function hashToken(token) { return createHash("sha256").update(token).digest("hex"); }
export function createToken() { return `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", ""); }
/**
 * 创建用户。
 *
 * 系统不使用长期 Token：手机端与后台都用用户名 + 密码登录换取会话凭证。
 * token_hash 是遗留列且有 UNIQUE NOT NULL 约束，这里写入一个不可用的占位哈希，
 * 不签发任何可用于鉴权的凭证。
 */
/**
 * 建号。
 *
 * `tier` 默认 `admin`，这不是笔误：本函数是底层原语，被 bootstrap、后台代建、
 * 以及既有测试用来准备账号。用户的明确要求是「admin 保持不变」——
 * 让这些既有入口继续拿到不受限的账号才是保持不变。注册路径会显式传入
 * 邀请码绑定的档位（free / pro），绝不会落到这个默认值上。
 */
export function createUser(db, { name, password, email = null, tier = "admin", avatarPath = null } = {}) {
  const token = createToken();
  const userId = id("usr"), t = now();
  const passwordHash = password ? hashPassword(password) : null;
  // Omitted tier retains the bootstrap default; an explicitly invalid legacy
  // value must never turn a paid/member account into an administrator.
  const normalizedTier = isTier(tier) ? tier : DEFAULT_TIER;
  db.prepare("INSERT INTO users(id,name,token_hash,password_hash,email,tier,avatar_path,created_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(userId, name, hashToken(token), passwordHash, email ? String(email).trim().toLowerCase() : null, normalizedTier, avatarPath, t);
  return { id: userId, name, email: email || null, tier: normalizedTier };
}

/**
 * 按邮箱或昵称找账号。
 *
 * 两者都唯一；邮箱比较用小写，避免 Foo@x 与 foo@x 被当成两个账号。
 * 找到的账号可能没有密码（历史数据），由调用方判断。
 */
export function findAccountByIdentifier(db, identifier) {
  const value = String(identifier || "").trim();
  if (!value) return null;
  // Deleted identities release their nickname/email. Filter BEFORE selecting a
  // candidate so an older deleted row cannot mask the current live account.
  const byEmail = db.prepare("SELECT * FROM users WHERE email=? AND deleted_at IS NULL LIMIT 1").get(value.toLowerCase());
  if (byEmail) return byEmail;
  return db.prepare("SELECT * FROM users WHERE name=? AND deleted_at IS NULL ORDER BY created_at LIMIT 1").get(value) || null;
}

/** 读取用户的档位；缺失或非法时按 free 处理，不放大权限。 */
export function userTier(db, userId) {
  const row = db.prepare("SELECT tier FROM users WHERE id=?").get(userId);
  return row && isTier(row.tier) ? row.tier : DEFAULT_TIER;
}

/**
 * 修改档位。
 *
 * 只改 users.tier；配额收敛由调用方在同一事务里跟进（见 reconcileChannelQuota），
 * 这样「改档位」与「停用超额频道」要么一起成功，要么都不发生。
 */
export function setUserTier(db, userId, tier) {
  if (!isTier(tier)) throw new Error(`未知档位：${tier}`);
  const result = db.prepare("UPDATE users SET tier=? WHERE id=?").run(tier, userId);
  if (result.changes === 0) throw new Error("用户不存在");
  return true;
}

/**
 * 把启用中的自有频道数收敛到当前档位允许的上限。
 *
 * 排序依据是「最近一次产出日报的时间」升序，从未产出过的视为最旧——
 * 用户最能接受的是停掉那些从来没跑出东西、或很久没动静的频道。
 * 只停用不删除：数据全部保留，随时可以手动重新启用。
 *
 * 返回被停用的频道 `[{ id, name, lastBriefAt }]`。
 */
export function reconcileChannelQuota(db, userId, { triggeredBy = "quota" } = {}) {
  const tier = userTier(db, userId);
  const limit = channelLimit(tier);
  if (limit === null) return [];

  // 只统计「自己拥有、未删除、启用中」的频道——配额管的就是这些。
  const rows = db.prepare(`
    SELECT c.id, c.name,
      (SELECT max(b.created_at) FROM briefs b WHERE b.channel_id = c.id) AS last_brief_at
    FROM channels c
    WHERE c.user_id = ? AND c.deleted_at IS NULL AND c.enabled = 1
    ORDER BY c.created_at
  `).all(userId);

  if (rows.length <= limit) return [];

  // 从未产出过的排最前（null 视为最旧），同档位再按创建时间。
  const ordered = [...rows].sort((a, b) => {
    if (!a.last_brief_at && !b.last_brief_at) return 0;
    if (!a.last_brief_at) return -1;
    if (!b.last_brief_at) return 1;
    return String(a.last_brief_at).localeCompare(String(b.last_brief_at));
  });

  const toDisable = ordered.slice(0, ordered.length - limit);
  const stamp = now();
  const disabled = [];
  for (const row of toDisable) {
    db.prepare("UPDATE channels SET enabled=0, updated_at=? WHERE id=?").run(stamp, row.id);
    disabled.push({ id: row.id, name: row.name, lastBriefAt: row.last_brief_at || null });
    event(db, null, "channel.quota_disabled", { channelId: row.id, channelName: row.name, tier, limit, triggeredBy });
  }
  return disabled;
}

/** 用户自己拥有、未删除的频道数——配额计算口径的唯一实现。 */
export function ownedChannelCount(db, userId) {
  return db.prepare("SELECT count(*) AS c FROM channels WHERE user_id=? AND deleted_at IS NULL").get(userId).c;
}

/** 启用中的自有频道数（收敛的目标口径）。 */
export function enabledOwnedChannelCount(db, userId) {
  return db.prepare("SELECT count(*) AS c FROM channels WHERE user_id=? AND deleted_at IS NULL AND enabled=1").get(userId).c;
}

/* ---------------------------------------------------------------- 后台登录 */

export const BCRYPT_ROUNDS = 12;
/**
 * 密码长度下限。
 *
 * 只在这里定义一次：hashPassword、注册校验、改密码校验都引用它。
 * 之前这个数字在 hashPassword 里硬编码、注册模块又写了一份，
 * 改一处漏一处的风险是实打实的。
 */
export const PASSWORD_MIN_LENGTH = 8;

/** 生成 bcrypt 哈希（$2a$ 标准格式），永不返回明文。 */
export function hashPassword(password) {
  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) throw new Error(`密码至少 ${PASSWORD_MIN_LENGTH} 位`);
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

/** 为用户设置或重置密码；只在库中写入哈希。 */
export function setPassword(db, userId, password) {
  const hash = hashPassword(password);
  const result = db.prepare("UPDATE users SET password_hash=? WHERE id=? AND deleted_at IS NULL").run(hash, userId);
  if (result.changes === 0) throw new Error("用户不存在");
  return true;
}

/** 昵称长度上限，与注册校验共用同一个数字。 */
export const NICKNAME_MAX_LENGTH = 40;

/**
 * 改昵称。
 *
 * 昵称是登录标识之一，所以必须唯一且不能是空白。
 * 校验顺序与注册一致（先判空、再判长度、最后判冲突），
 * 让客户端对同一套错误码写一次文案就够。
 */
export function updateNickname(db, userId, rawName) {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name) return { ok: false, status: 400, code: "nickname_required", message: "昵称不能为空" };
  if (name.length > NICKNAME_MAX_LENGTH) {
    return { ok: false, status: 400, code: "nickname_too_long", message: `昵称最多 ${NICKNAME_MAX_LENGTH} 个字符` };
  }
  const current = db.prepare("SELECT id, name FROM users WHERE id=?").get(userId);
  if (!current) return { ok: false, status: 404, code: "not_found", message: "用户不存在" };
  if (current.name === name) return { ok: true, name };  // 改成一样的值不算错误

  // 只和未删除的账号比：已删号的名字是自由的，与注册时的口径保持一致。
  const taken = db.prepare("SELECT id FROM users WHERE name=? AND id != ? AND deleted_at IS NULL").get(name, userId);
  if (taken) return { ok: false, status: 409, code: "nickname_taken", message: "该昵称已被使用" };

  db.prepare("UPDATE users SET name=? WHERE id=?").run(name, userId);
  event(db, null, "user.nickname.update", { userId, from: current.name, to: name });
  return { ok: true, name };
}

/**
 * 改密码。
 *
 * 必须提供当前密码（防拿了手机的人直接改）。
 * 成功后**只踢掉其他设备**的会话，保留当前这次请求所用的 token——
 * 否则用户改完密码会被自己弹回登录页，观感很差。
 */
export function changePassword(db, userId, { currentPassword, newPassword, newPasswordConfirm } = {}, { keepTokenHash = null } = {}) {
  const newValue = typeof newPassword === "string" ? newPassword : "";
  const confirm = typeof newPasswordConfirm === "string" ? newPasswordConfirm : "";

  if (!newValue) return { ok: false, status: 400, code: "password_required", message: "新密码不能为空" };
  if (newValue.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, status: 400, code: "password_too_short", message: `密码至少 ${PASSWORD_MIN_LENGTH} 位` };
  }
  if (!confirm) return { ok: false, status: 400, code: "password_confirm_required", message: "请再次输入新密码" };
  if (newValue !== confirm) return { ok: false, status: 400, code: "password_mismatch", message: "两次输入的密码不一致" };

  const row = db.prepare("SELECT id, password_hash FROM users WHERE id=? AND deleted_at IS NULL").get(userId);
  if (!row) return { ok: false, status: 404, code: "not_found", message: "用户不存在" };
  if (!row.password_hash) return { ok: false, status: 400, code: "password_not_set", message: "该账号尚未设置密码" };

  const currentValue = typeof currentPassword === "string" ? currentPassword : "";
  if (!currentValue || !bcrypt.compareSync(currentValue, row.password_hash)) {
    // 与 token 失效同为 401，不额外暴露"密码错"与"账号异常"的区别。
    return { ok: false, status: 401, code: "unauthorized", message: "当前密码不正确" };
  }
  if (newValue === currentValue) {
    return { ok: false, status: 400, code: "password_same_as_current", message: "新密码不能与当前密码相同" };
  }

  const hash = bcrypt.hashSync(newValue, BCRYPT_ROUNDS);
  db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hash, userId);

  // 只保留当前 token，其他会话一律清掉。
  const removed = keepTokenHash
    ? db.prepare("DELETE FROM admin_sessions WHERE user_id=? AND token_hash != ?").run(userId, keepTokenHash).changes
    : db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(userId).changes;

  event(db, null, "user.password.change", { userId, revokedSessions: removed });
  return { ok: true, revokedOtherSessions: removed };
}

/**
 * 删除头像。
 *
 * 幂等：本来就没有头像时也返回成功，客户端不必区分。
 * 返回旧的磁盘路径，让调用方负责删文件（本层不碰文件系统）。
 */
export function clearAvatar(db, userId) {
  const row = db.prepare("SELECT avatar_path FROM users WHERE id=?").get(userId);
  if (!row) return { ok: false, status: 404, code: "not_found", message: "用户不存在" };
  const previous = row.avatar_path || null;
  if (previous) {
    db.prepare("UPDATE users SET avatar_path=NULL WHERE id=?").run(userId);
    event(db, null, "user.avatar.clear", { userId });
  }
  return { ok: true, previousPath: previous };
}

/** 按用户名 + 密码校验；未设置密码的账号一律拒绝。 */
/**
 * 校验账号密码。
 *
 * 标识既可以是邮箱也可以是昵称（用户确认 Q9）：注册时两者都唯一，
 * 所以不存在「一个标识匹配到两个账号」的歧义。
 */
export function verifyCredentials(db, identifier, password) {
  if (typeof identifier !== "string" || !identifier.trim()) return null;
  if (typeof password !== "string" || !password) return null;
  const row = findAccountByIdentifier(db, identifier);
  if (!row || !row.password_hash) return null;
  // 已软删除的账号不能登录。返回 null 与「密码错误」同形，不泄露账号被删。
  if (row.deleted_at) return null;
  if (!bcrypt.compareSync(password, row.password_hash)) return null;
  db.prepare("UPDATE users SET last_login_at=? WHERE id=?").run(now(), row.id);
  const tier = isTier(row.tier) ? row.tier : DEFAULT_TIER;
  return { id: row.id, name: row.name, email: row.email || null, tier };
}

/** 是否有任何可登录后台的账号，用于首次部署引导。 */
export function hasAdminAccount(db) {
  return db.prepare("SELECT count(*) AS c FROM users WHERE password_hash IS NOT NULL").get().c > 0;
}
/**
 * 转移频道归属，只改 owner 和更新时间；不改变公开、启用、采集选择或历史。
 * 顶层先取写锁，嵌套时沿用调用方事务，防止校验与写入之间归属/配额变化。
 * actorId 省略时是受信任后台原语；传入时必须仍是未删除的管理员。
 */
export function transferChannelOwnership(db, channelId, targetUserId, { actorId } = {}) {
  return runWriteTransaction(db, () => {
    if (actorId !== undefined) {
      const actor = db.prepare("SELECT tier, deleted_at FROM users WHERE id=?").get(actorId);
      if (!actor || actor.deleted_at || actor.tier !== "admin") {
        throw Object.assign(new Error("需要管理员权限"), { code: "admin_required", status: 403 });
      }
    }
    const channel = db.prepare("SELECT user_id, deleted_at FROM channels WHERE id=?").get(channelId);
    if (!channel || channel.deleted_at) {
      throw Object.assign(new Error(channel ? "频道已删除" : "频道不存在"), { code: "channel_not_found", status: 404 });
    }
    const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c;
    if (active > 0) {
      throw Object.assign(new Error(`该频道有 ${active} 个运行未结束，请等待完成或先取消`), { code: "channel_has_active_runs", status: 409 });
    }
    const target = db.prepare("SELECT tier, deleted_at FROM users WHERE id=?").get(targetUserId);
    if (!target || target.deleted_at) {
      throw Object.assign(new Error("目标用户不存在或已删除"), { code: "target_user_not_found", status: 404 });
    }
    const changed = channel.user_id !== targetUserId;
    if (changed) {
      const limit = channelLimit(target.tier);
      if (limit !== null && ownedChannelCount(db, targetUserId) >= limit) {
        throw Object.assign(new Error(`目标用户最多拥有 ${limit} 个频道，当前配额已用尽`), { code: "channel_quota_exceeded", status: 409 });
      }
      db.prepare("UPDATE channels SET user_id=?, updated_at=? WHERE id=?").run(targetUserId, now(), channelId);
    }
    // 新 owner 不应订阅自己；不创建旧 owner 的订阅，已有的则原样保留。
    db.prepare("DELETE FROM channel_subscriptions WHERE channel_id=? AND user_id=?").run(channelId, targetUserId);
    return { changed, previousOwnerId: channel.user_id, ownerId: targetUserId };
  });
}

/**
 * 软删除频道：只标记 deleted_at，运行/日报/素材全部保留以维持审计链。
 * 存在未结束运行的频道不允许删除。ownerId 省略时保留后台原语语义；
 * 用户调用必须传 ownerId，在同一写锁下核对最新归属，不能凭旧读结果删除。
 */
export function softDeleteChannel(db, channelId, { ownerId } = {}) {
  return runWriteTransaction(db, () => {
    const row = db.prepare("SELECT id, user_id, deleted_at FROM channels WHERE id=?").get(channelId);
    if (!row) throw Object.assign(new Error("频道不存在"), { code: "channel_not_found", status: 404 });
    if (row.deleted_at) throw Object.assign(new Error("频道已删除"), { code: "channel_not_found", status: 404 });
    if (ownerId !== undefined && row.user_id !== ownerId) {
      throw Object.assign(new Error("订阅频道只读，不能删除"), { code: "subscriber_read_only", status: 403 });
    }
    const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c;
    if (active > 0) throw new Error(`该频道有 ${active} 个运行未结束，请等待完成或先取消`);
    const stamp = now();
    db.prepare("UPDATE channels SET deleted_at=?, enabled=0, updated_at=? WHERE id=?").run(stamp, stamp, channelId);
    return { channelId };
  });
}

/**
 * 软删除用户。
 *
 * 删的是「能不能登录 + 是否还在列表里」，数据一概不动：
 * 名下的频道、日报、素材、运行记录、订阅关系全部保留，便于事后追溯。
 * 这样即使误删，重新启用也只需把 deleted_at 置空。
 *
 * 两道保护（用户确认）：
 * - 不能删自己，避免把当前操作者锁在门外；
 * - 不能删掉最后一个未删除的管理员，避免系统再没有管理员。
 */
export function softDeleteUser(db, userId, { actorId = null } = {}) {
  const row = db.prepare("SELECT id, name, tier, deleted_at FROM users WHERE id=?").get(userId);
  if (!row) return { found: false, changed: false, reason: "not_found" };
  if (row.deleted_at) return { found: true, changed: false, reason: "already_deleted" };

  if (actorId && actorId === userId) {
    return { found: true, changed: false, reason: "cannot_delete_self" };
  }

  // 只有当目标是管理员、且删除后一个不剩时才拦。
  if (row.tier === "admin") {
    const remaining = db.prepare("SELECT count(*) AS c FROM users WHERE tier='admin' AND deleted_at IS NULL AND id != ?").get(userId).c;
    if (remaining === 0) return { found: true, changed: false, reason: "last_admin" };
  }

  const stamp = now();
  db.prepare("UPDATE users SET deleted_at=? WHERE id=?").run(stamp, userId);
  // 删号后立刻踢掉所有会话，避免已登录的客户端继续用旧凭证。
  const revoked = db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(userId).changes;
  event(db, null, "user.deleted", { userId, name: row.name, revokedSessions: revoked });
  return { found: true, changed: true, revokedSessions: revoked };
}

/** 恢复被软删除的用户。数据一直都在，只需把 deleted_at 置空。 */
export function restoreUser(db, userId) {
  const row = db.prepare("SELECT id, deleted_at FROM users WHERE id=?").get(userId);
  if (!row) return { found: false, changed: false };
  if (!row.deleted_at) return { found: true, changed: false };
  db.prepare("UPDATE users SET deleted_at=NULL WHERE id=?").run(userId);
  event(db, null, "user.restored", { userId });
  return { found: true, changed: true };
}

/**
 * 频道类型：用户自建频道与从文档派生的跟踪。
 *
 * 「预设」不再是类型：订阅是「用户 × 频道」上的关系，公开由 `published` 表达。
 */
export const CHANNEL_KINDS = Object.freeze(["channel", "follow"]);
export const CHANNEL_KIND_LABEL = Object.freeze({ channel: "用户频道", follow: "用户跟踪" });

/* ------------------------------------------------------------------ 订阅 */

/** 订阅颜色的长度上限：服务端不维护色值枚举，只挡住明显异常的输入。 */
export const SUBSCRIPTION_COLOR_MAX = 32;

/** 规范化订阅颜色；非法返回 undefined（调用方决定是忽略还是报错）。 */
export function normalizeSubscriptionColor(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length > SUBSCRIPTION_COLOR_MAX) return null;
  return trimmed;
}

/** 某用户对某频道的订阅记录，不存在返回 undefined。 */
export function findSubscription(db, userId, channelId) {
  return db.prepare("SELECT * FROM channel_subscriptions WHERE user_id=? AND channel_id=?").get(userId, channelId);
}

/**
 * 订阅一个已公开频道。
 *
 * 幂等：重复订阅返回现有记录，不造第二条——客户端重试不该产生重复卡片。
 * 私有频道与自己的频道不能订阅（自己创建的就是自己的，不需要订阅关系）。
 */
export function subscribeChannel(db, userId, channelId, color = "") {
  const channel = db.prepare("SELECT id, user_id, published, deleted_at FROM channels WHERE id=?").get(channelId);
  if (!channel || channel.deleted_at) throw Object.assign(new Error("频道不存在"), { code: "not_found" });
  if (channel.user_id === userId) throw Object.assign(new Error("这是你自己的频道，不需要订阅"), { code: "own_channel" });
  if (!channel.published) throw Object.assign(new Error("这个频道还没有公开"), { code: "not_published" });

  const existing = findSubscription(db, userId, channelId);
  if (existing) return { subscription: existing, created: false };

  const subscriptionId = id("sub"), t = now();
  db.prepare("INSERT INTO channel_subscriptions(id,user_id,channel_id,color,created_at) VALUES(?,?,?,?,?)")
    .run(subscriptionId, userId, channelId, color || "", t);
  return { subscription: db.prepare("SELECT * FROM channel_subscriptions WHERE id=?").get(subscriptionId), created: true };
}

/** 取消订阅；不存在返回 false。频道与已发布日报不受影响。 */
export function unsubscribeChannel(db, userId, channelId) {
  return db.prepare("DELETE FROM channel_subscriptions WHERE user_id=? AND channel_id=?").run(userId, channelId).changes > 0;
}

/** 只改颜色：订阅者唯一可写字段。 */
export function updateSubscriptionColor(db, userId, channelId, color) {
  const result = db.prepare("UPDATE channel_subscriptions SET color=? WHERE user_id=? AND channel_id=?").run(color, userId, channelId);
  return result.changes > 0;
}

/** 某频道当前订阅人数。 */
export function subscriptionCount(db, channelId) {
  return db.prepare("SELECT count(*) AS c FROM channel_subscriptions WHERE channel_id=?").get(channelId).c;
}

/**
 * fork 一个订阅频道，得到完全属于自己的频道。
 *
 * 复制提示词、口吻、时间表与连接器；原频道不变。fork 视为「接管」，
 * 因此同时取消原订阅，避免同一份内容在本人的列表里出现两次。
 */
export function forkChannel(db, userId, channelId, overrides = {}) {
  if((Object.hasOwn(overrides,'connectorIds')||Object.hasOwn(overrides,'connectors')))throw Object.assign(new Error('请改用 collectorSkillIds'),{code:'collector_migration_required',status:400});
  const source = db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(channelId);
  if (!source) throw Object.assign(new Error("频道不存在"), { code: "not_found" });
  const own = source.user_id === userId;
  if (!own && !source.published) throw Object.assign(new Error("这个频道还没有公开"), { code: "not_published" });

  db.exec("BEGIN IMMEDIATE");
  try {
    const newId = createChannel(db, userId, {
      name: overrides.name || source.name,
      prompt: overrides.prompt ?? source.prompt,
      tone: overrides.tone ?? source.tone,
      schedule: overrides.schedule ?? JSON.parse(source.schedule_json || "{}"),
      collectorSkillIds: overrides.collectorSkillIds ?? JSON.parse(source.collector_skill_ids_json || "[]"),
      kind: "channel",
    });
    if (!own) unsubscribeChannel(db, userId, channelId);
    db.exec("COMMIT");
    return newId;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
    throw error;
  }
}

export function createChannel(db, userId, input) {
  const channelId = id("chn"), t = now();
  if ((Object.hasOwn(input, "connectorIds")||Object.hasOwn(input, "connectors"))) throw Object.assign(new Error("内置连接器已下线，请改用 collectorSkillIds"), {code:"collector_migration_required",status:400});
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw Object.assign(new Error('enabled 必须是布尔值'),{code:'invalid_input',status:400});
  const requested=input.collectorSkillIds || [];
  const enabled=input.enabled ?? requested.length>0;
  const ids = validateCollectorSkillIds(db, requested, { required: enabled });
  // New channels never write legacy references; paused drafts may await a user-supplied Skill.
  db.prepare("INSERT INTO channels(id,user_id,name,prompt,tone,schedule_json,collector_skill_ids_json,enabled,kind,published,collection_paused_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(channelId, userId, input.name, input.prompt || "", input.tone || "", JSON.stringify(input.schedule || {}), JSON.stringify(ids), enabled ? 1 : 0, input.kind || "channel", input.published === true ? 1 : 0, ids.length ? null : "collector_skill_required", t, t);
  return channelId;
}
export function createFollowFromBrief(db, userId, briefId, input = {}) {
  if((Object.hasOwn(input,'connectorIds')||Object.hasOwn(input,'connectors')))throw Object.assign(new Error('请改用 collectorSkillIds'),{code:'collector_migration_required',status:400});
  const source = db.prepare("SELECT b.*, c.prompt, c.tone, c.schedule_json, c.collector_skill_ids_json FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND c.user_id=?").get(briefId, userId);
  if (!source) throw new Error("source brief not found");
  return createChannel(db, userId, { name: input.name || `Follow: ${source.title}`, prompt: input.prompt || source.prompt, tone: input.tone ?? source.tone, schedule: input.schedule || JSON.parse(source.schedule_json || "{}"), collectorSkillIds: input.collectorSkillIds || JSON.parse(source.collector_skill_ids_json || "[]"), kind: "follow" });
}
/** Shared typed source validation for all channel mutation surfaces. */
export function updateChannelCollection(db, channelId, input) {
  const row=db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(channelId);
  if(!row)throw Object.assign(new Error('频道不存在'),{code:'not_found',status:404});
  if((Object.hasOwn(input,'connectorIds')||Object.hasOwn(input,'connectors')))throw Object.assign(new Error('内置连接器已下线，请使用 collectorSkillIds'),{code:'collector_migration_required',status:400});
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw Object.assign(new Error('enabled 必须是布尔值'),{code:'invalid_input',status:400});
  const ids=input.collectorSkillIds??JSON.parse(row.collector_skill_ids_json||'[]');
  if(input.collectorSkillIds!==undefined||input.enabled===true)validateCollectorSkillIds(db,ids,{required:input.enabled??Boolean(row.enabled)});
  const sets=[],args=[];
  if(input.collectorSkillIds!==undefined){sets.push('collector_skill_ids_json=?','collection_paused_reason=?');args.push(JSON.stringify([...new Set(ids)]),ids.length?null:'collector_skill_required');}
  if(input.enabled!==undefined){sets.push('enabled=?');args.push(input.enabled?1:0);}
  if(sets.length){sets.push('updated_at=?');args.push(now(),channelId);db.prepare(`UPDATE channels SET ${sets.join(',')} WHERE id=?`).run(...args);}
  return row;
}
export function createRetryRun(db, runId, trigger = "retry") {
  const source = db.prepare("SELECT channel_id,state,resume_count FROM runs WHERE id=?").get(runId); if (!source) throw new Error("run not found");
  const channel=db.prepare("SELECT collector_skill_ids_json FROM channels WHERE id=?").get(source.channel_id);
  validateCollectorSkillIds(db,JSON.parse(channel?.collector_skill_ids_json||"[]"));
  if (!["failed", "missed"].includes(source.state)) throw new Error("only failed or missed runs can be retried");
  const retryId = createRun(db, source.channel_id, trigger); db.prepare("UPDATE runs SET resume_count=resume_count+1 WHERE id=?").run(runId); return retryId;
}
export function createRun(db, channelId, trigger = "manual") {
  const runId = id("run"), t = now();
  db.prepare("INSERT INTO runs(id,channel_id,state,trigger,created_at) VALUES(?,?,?,?,?)").run(runId, channelId, "queued", trigger, t);
  event(db, runId, "run.queued", { trigger });
  return runId;
}
export function event(db, runId, type, payload = {}) { db.prepare("INSERT INTO events(run_id,type,payload_json,created_at) VALUES(?,?,?,?)").run(runId, type, JSON.stringify(payload), now()); }
// SAVEPOINT composes with callers' transactions; top-level writes acquire the lock
// before reading cancellation, so another connection cannot slip a request between them.
function runWriteTransaction(db, fn) {
  const nested = db.isTransaction;
  db.exec(nested ? "SAVEPOINT run_write" : "BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec(nested ? "RELEASE run_write" : "COMMIT");
    return result;
  } catch (error) {
    db.exec(nested ? "ROLLBACK TO run_write; RELEASE run_write" : "ROLLBACK");
    throw error;
  }
}
export function assertRunNotCancelled(db, runId) {
  const row = db.prepare("SELECT state,cancel_requested_at FROM runs WHERE id=?").get(runId);
  if (row?.cancel_requested_at || row?.state === "cancelled") {
    throw Object.assign(new Error("运行已请求取消"), { code: "run_cancelled", status: 409, runId });
  }
  return row;
}
/** Only live runs accept a request. Cancellation completion belongs to the worker. */
export function requestRunCancellation(db, runId, { userId, reason = "用户取消运行", admin = false } = {}) {
  return runWriteTransaction(db, () => {
    const row = db.prepare("SELECT r.*,c.user_id FROM runs r JOIN channels c ON c.id=r.channel_id WHERE r.id=?").get(runId);
    if (!row || (userId && !admin && row.user_id !== userId)) {
      throw Object.assign(new Error("运行不存在"), { code: "run_not_found", status: 404 });
    }
    if (row.state === "cancelled") return { status: "cancelled", runId, state: row.state };
    if (!["queued", "collecting", "writing"].includes(row.state)) return { status: "already_finished", runId, state: row.state };
    if (!row.cancel_requested_at) {
      const t = now();
      db.prepare("UPDATE runs SET cancel_requested_at=?,cancel_requested_by=?,cancel_reason=? WHERE id=? AND cancel_requested_at IS NULL AND state IN ('queued','collecting','writing')").run(t, userId ?? null, String(reason), runId);
      event(db, runId, "run.cancel_requested", { userId: userId ?? null, reason: String(reason) });
    }
    if (row.state === "queued") {
      transitionRun(db, runId, "cancelled", String(reason));
      return { status: "cancelled", runId, state: "cancelled" };
    }
    return { status: "requested", runId, state: row.state };
  });
}
export function addItem(db, { runId, connectorId, title, url, content, publishedAt = null, metadata = {}, root = process.env.ITEM_ROOT || "data/items" }) {
  return runWriteTransaction(db, () => {
    assertRunNotCancelled(db, runId);
    const itemId = id("itm"), path = join(root, runId, connectorId, `${itemId}.txt`);
    mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content ?? "", "utf8");
    db.prepare("INSERT INTO items(id,run_id,connector_id,title,url,published_at,content_path,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(itemId, runId, connectorId, title || url, url, publishedAt, path, JSON.stringify(metadata), now());
    event(db, runId, "item.saved", { itemId, connectorId }); return itemId;
  });
}
/**
 * 发布一期日报。
 *
 * `sections` 是按连接器分组的原始条目集合，始终完整保存——它服务管理员核对与旧客户端。
 * `body` 是给人读的精写成稿，由模型决定取舍；缺失时存 NULL，客户端按 sections 降级。
 * 两者互不依赖：正文可以少，原始条目不能少。
 */
export function publishBrief(db, { runId, channelId, title, summary = null, sections, body = null, memorySummary = "" }) {
  return runWriteTransaction(db, () => {
    assertRunNotCancelled(db, runId);
    const current = db.prepare("SELECT state,channel_id FROM runs WHERE id=?").get(runId);
    if (!current || current.channel_id !== channelId) throw new Error("run not found");
    // Check state and request under the same writer lock as every publication row.
    if (!db.prepare("SELECT 1 FROM channels WHERE id=? AND deleted_at IS NULL").get(channelId)) throw new Error("channel deleted");
    if (current.state !== "writing") throw new Error(`cannot publish run in ${current.state}`);
    const briefId = id("brf"), t = now();
    const sectionsJson = JSON.stringify(sections), bodyJson = body == null ? null : JSON.stringify(body);
    const summaryText = summary == null || String(summary).trim() === "" ? null : String(summary).trim();
    assertRunNotCancelled(db, runId);
    db.prepare("INSERT INTO briefs(id,run_id,channel_id,title,summary,sections_json,body_json,memory_summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(briefId, runId, channelId, title, summaryText, sectionsJson, bodyJson, memorySummary, t);
    const changed = db.prepare("UPDATE runs SET state='published',finished_at=? WHERE id=? AND state='writing' AND cancel_requested_at IS NULL").run(t, runId);
    if (!changed.changes) throw Object.assign(new Error("运行不可发布"), { code: "run_not_publishable", status: 409 });
    db.prepare("INSERT INTO sessions(id,brief_id,summary,created_at) VALUES(?,?,?,?)").run(id("ses"), briefId, memorySummary, t);
    event(db, runId, "brief.published", { briefId });
    return briefId;
  });
}
export function applyPendingChange(db, changeId) {
  const change = db.prepare("SELECT * FROM pending_changes WHERE id=? AND status='approved'").get(changeId);
  if (!change) throw new Error("approved pending change not found");
  const patch = JSON.parse(change.patch_json || "{}");
  if(patch.enabled!==undefined&&typeof patch.enabled!=='boolean')throw Object.assign(new Error('enabled 必须是布尔值'),{code:'invalid_input',status:400});
  if ((Object.hasOwn(patch,"connectorIds")||Object.hasOwn(patch,"connectors"))) throw Object.assign(new Error("旧连接器配置已失效，请重新提交连接器配置"),{code:"collector_migration_required",status:400});
  const channel = db.prepare("SELECT * FROM channels WHERE id=?").get(change.channel_id);
  if (Object.hasOwn(patch,"collectorSkillIds") || patch.enabled === true) validateCollectorSkillIds(db,patch.collectorSkillIds ?? JSON.parse(channel.collector_skill_ids_json || "[]"),{required:patch.enabled ?? Boolean(channel.enabled)});
  const allowed = new Set(["name", "prompt", "tone", "enabled", "schedule", "collectorSkillIds"]);
  const sets = [], args = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key)) continue;
    const column = key === "collectorSkillIds" ? "collector_skill_ids_json" : key === "schedule" ? "schedule_json" : key;
    sets.push(`${column}=?`); args.push(key === "collectorSkillIds" || key === "schedule" ? JSON.stringify(value) : key === "enabled" ? (value ? 1 : 0) : value);
  }
  if (sets.length) { sets.push("updated_at=?"); args.push(now(), change.channel_id); db.prepare(`UPDATE channels SET ${sets.join(",")} WHERE id=?`).run(...args); }
  db.prepare("UPDATE pending_changes SET status='applied' WHERE id=?").run(changeId);
  return changeId;
}
export function transitionRun(db, runId, state, reason = null) {
  if (!RUN_STATES.includes(state)) throw new Error(`invalid run state: ${state}`);
  return runWriteTransaction(db, () => {
    const row = db.prepare("SELECT state FROM runs WHERE id=?").get(runId); if (!row) throw new Error("run not found");
    if (state !== "cancelled") assertRunNotCancelled(db, runId);
    const allowed = { queued: ["collecting", "cancelled", "missed"], collecting: ["writing", "failed", "missed", "cancelled"], writing: ["published", "failed", "cancelled"], failed: ["collecting", "writing", "cancelled"], missed: ["collecting", "cancelled"], published: [], cancelled: [] };
    if (row.state === "cancelled" && state === "cancelled") return;
    if (!allowed[row.state].includes(state)) throw new Error(`invalid transition: ${row.state} -> ${state}`);
    const t = now();
    const changed = db.prepare("UPDATE runs SET state=?, missed_reason=COALESCE(?,missed_reason), started_at=CASE WHEN ?='collecting' AND started_at IS NULL THEN ? ELSE started_at END, finished_at=CASE WHEN ? IN ('failed','missed','cancelled','published') THEN ? ELSE finished_at END WHERE id=? AND state=?").run(state, reason, state, t, state, t, runId, row.state);
    if (changed.changes) event(db, runId, `run.${state}`, reason ? { reason } : {});
  });
}
/** 运行的整体时限：超过这个时长仍在进行中的运行视为已经死掉。 */
export const RUN_OVERALL_TIMEOUT_MS = 40 * 60 * 1000;
/** 额外容忍窗口：让正常执行中的运行有机会自己收尾，避免边界上被误杀。 */
export const RUN_STALE_GRACE_MS = 5 * 60 * 1000;

/**
 * 收尾超时运行。
 *
 * 进程中断或外部故障会让运行永久停在 queued/collecting/writing，它一直占着「活跃运行」，
 * 该频道之后每次触发都会因 busy 被拒。这里把确实超过时限的那些改成 failed 并记原因；
 * 已持久化取消请求的失联运行则收尾成 cancelled，避免取消被误报为失败。
 * 释放频道。只按原整体时限和宽限窗口判断，不碰未超时的运行。
 *
 * 返回被收尾的运行 id 列表。
 */
export function settleStaleRuns(db, { now_ = Date.now(), timeoutMs = RUN_OVERALL_TIMEOUT_MS, graceMs = RUN_STALE_GRACE_MS } = {}) {
  const cutoff = now_ - timeoutMs - graceMs;
  const rows = db.prepare(
    "SELECT id, state, created_at, started_at FROM runs WHERE state IN ('queued','collecting','writing')"
  ).all();

  const settled = [];
  for (const row of rows) {
    // 以「开始时间」为准；还没开始的排队运行用创建时间。
    const since = Date.parse(row.started_at || row.created_at);
    if (!Number.isFinite(since) || since > cutoff) continue;
    const minutes = Math.round((now_ - since) / 60000);
    try {
      const changed = runWriteTransaction(db, () => {
        // Another service may still own a healthy worker. Recheck its original
        // timeout + grace boundary under the write lock, never settle on startup
        // merely because a cancellation request exists.
        const current = db.prepare("SELECT state,created_at,started_at,cancel_requested_at,cancel_reason FROM runs WHERE id=?").get(row.id);
        if (!current || !["queued", "collecting", "writing"].includes(current.state)) return false;
        const currentSince = Date.parse(current.started_at || current.created_at);
        if (!Number.isFinite(currentSince) || currentSince > cutoff) return false;
        if (current.cancel_requested_at) {
          const t = now();
          db.prepare("UPDATE agent_traces SET status='aborted',finished_at=COALESCE(finished_at,?) WHERE run_id=? AND status='running'").run(t, row.id);
          db.prepare("UPDATE agent_steps SET status='aborted',finished_at=COALESCE(finished_at,?) WHERE run_id=? AND status='running'").run(t, row.id);
          transitionRun(db, row.id, "cancelled", current.cancel_reason || "stale-cancellation-recovery");
        } else {
          transitionRun(db, row.id, "failed", `stale-${current.state}-timeout-${minutes}min`);
        }
        return true;
      });
      if (changed) settled.push(row.id);
    } catch {
      // 并发下状态可能已被别处推进，跳过即可，不让收尾本身失败。
    }
  }
  return settled;
}

/**
 * 「这个用户能看到哪些频道」的统一条件。
 *
 * 可见 = 自己创建的 + （频道仍公开 且 已订阅）。
 * 订阅是关系而不是类型，所以这里必须看 channel_subscriptions，而不是看 kind。
 * 订阅分支额外要求 published=1：管理员取消公开后，订阅者立即看不到，
 * 但订阅记录本身保留——重新公开时关系自动恢复。
 *
 * 所有频道级读取路径都复用这一条，避免某个端点忘了过滤、把别人的私有频道漏出去。
 */
/**
 * 未删除日报的过滤条件。
 *
 * 日报可以被管理员软删除（`deleted_at` 非空）。删除只改变可见性：
 * 正文、素材引用与运行记录全部保留，便于事后追溯与审计。
 * 所有「读日报」的查询都应当带上这一段，避免已删除的日报从列表里消失
 * 却仍然出现在详情、Ask 或手机端接口里。
 */
export const VISIBLE_BRIEFS_SQL = `b.deleted_at IS NULL`;

/**
 * 软删除一条日报。
 *
 * 幂等：重复删除不报错，只返回是否真的改变过。
 */
export function softDeleteBrief(db, briefId) {
  const row = db.prepare("SELECT id, deleted_at FROM briefs WHERE id=?").get(briefId);
  if (!row) return { found: false, changed: false };
  if (row.deleted_at) return { found: true, changed: false };
  db.prepare("UPDATE briefs SET deleted_at=? WHERE id=?").run(now(), briefId);
  event(db, null, "brief.deleted", { briefId });
  return { found: true, changed: true };
}

export const VISIBLE_CHANNELS_SQL = `
  c.deleted_at IS NULL
  AND (c.user_id = ? OR (c.published = 1 AND EXISTS (
    SELECT 1 FROM channel_subscriptions s WHERE s.channel_id = c.id AND s.user_id = ?
  )))
`;

/**
 * 判断某条日报是否属于该用户、且其频道未被软删除。
 * 频道可能是自己创建的，也可能只是订阅来的——两种都算可见。
 */
export function liveBrief(db, briefId, userId) {
  return db.prepare(`
    SELECT b.* FROM briefs b
    JOIN channels c ON c.id = b.channel_id
    WHERE b.id = ? AND ${VISIBLE_BRIEFS_SQL} AND ${VISIBLE_CHANNELS_SQL}
  `).get(briefId, userId, userId);
}

/** 同上，针对运行。运行只属于创建者：订阅者不能重试或续跑别人的运行。 */
export function liveRun(db, runId, userId) {
  return db.prepare(`
    SELECT r.* FROM runs r
    JOIN channels c ON c.id = r.channel_id
    WHERE r.id = ? AND c.user_id = ? AND c.deleted_at IS NULL
  `).get(runId, userId);
}

/** 频道级可见性：自己创建的或已订阅的。 */
export function liveChannel(db, channelId, userId) {
  return db.prepare(`
    SELECT c.* FROM channels c WHERE c.id = ? AND ${VISIBLE_CHANNELS_SQL}
  `).get(channelId, userId, userId);
}

/**
 * 游标分页。
 *
 * offset 必须是非负整数：负值会被 slice 当作「从尾部倒序」，实测会真的吐出末尾数据，
 * 而不是像预期那样返回空页。这里统一 clamp 到 0，nextCursor 也用 clamp 后的值。
 */
export function cursorPage(rows, cursor, limit = 20) {
  const parsed = Number.parseInt(cursor ?? "0", 10);
  const offset = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  const requested = Number(limit);
  const size = Math.min(Math.max(Number.isFinite(requested) && requested > 0 ? requested : 20, 1), 100);
  const nextOffset = offset + size;
  return { items: rows.slice(offset, nextOffset), nextCursor: nextOffset < rows.length ? String(nextOffset) : null };
}
