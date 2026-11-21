import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { id, now } from "./db.mjs";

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
export function createUser(db, { name, password } = {}) {
  const token = createToken();
  const userId = id("usr"), t = now();
  const passwordHash = password ? hashPassword(password) : null;
  db.prepare("INSERT INTO users(id,name,token_hash,password_hash,created_at) VALUES(?,?,?,?,?)").run(userId, name, hashToken(token), passwordHash, t);
  return { id: userId, name };
}

/* ---------------------------------------------------------------- 后台登录 */

export const BCRYPT_ROUNDS = 12;

/** 生成 bcrypt 哈希（$2a$ 标准格式），永不返回明文。 */
export function hashPassword(password) {
  if (typeof password !== "string" || password.length < 8) throw new Error("密码至少 8 位");
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

/** 为用户设置或重置密码；只在库中写入哈希。 */
export function setPassword(db, userId, password) {
  const hash = hashPassword(password);
  const result = db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hash, userId);
  if (result.changes === 0) throw new Error("用户不存在");
  return true;
}

/** 按用户名 + 密码校验；未设置密码的账号一律拒绝。 */
export function verifyCredentials(db, name, password) {
  if (typeof name !== "string" || !name.trim()) return null;
  if (typeof password !== "string" || !password) return null;
  const row = db.prepare("SELECT id,name,password_hash FROM users WHERE name=? ORDER BY created_at LIMIT 1").get(name.trim());
  if (!row || !row.password_hash) return null;
  if (!bcrypt.compareSync(password, row.password_hash)) return null;
  db.prepare("UPDATE users SET last_login_at=? WHERE id=?").run(now(), row.id);
  return { id: row.id, name: row.name };
}

/** 是否有任何可登录后台的账号，用于首次部署引导。 */
export function hasAdminAccount(db) {
  return db.prepare("SELECT count(*) AS c FROM users WHERE password_hash IS NOT NULL").get().c > 0;
}
/**
 * 软删除频道：只标记 deleted_at，运行/日报/素材全部保留以维持审计链。
 * 存在未结束运行的频道不允许删除。
 */
export function softDeleteChannel(db, channelId) {
  const row = db.prepare("SELECT id, deleted_at FROM channels WHERE id=?").get(channelId);
  if (!row) throw new Error("频道不存在");
  if (row.deleted_at) throw new Error("频道已删除");
  const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(channelId).c;
  if (active > 0) throw new Error(`该频道有 ${active} 个运行未结束，请等待完成或先取消`);
  db.prepare("UPDATE channels SET deleted_at=?, enabled=0, updated_at=? WHERE id=?").run(now(), now(), channelId);
  return { channelId };
}

/** 频道类型：用户自建频道、从日报派生的跟踪、以及可复用的预设模板。 */
export const CHANNEL_KINDS = Object.freeze(["channel", "follow", "preset"]);
export const CHANNEL_KIND_LABEL = Object.freeze({ channel: "用户频道", follow: "用户跟踪", preset: "预设" });

/** 从某个预设复制出一个新的用户频道；预设本身不变。 */
export function instantiatePreset(db, presetId, userId, overrides = {}) {
  const preset = db.prepare("SELECT * FROM channels WHERE id=? AND kind='preset' AND deleted_at IS NULL").get(presetId);
  if (!preset) throw new Error("预设不存在");
  if (!userId) throw new Error("实例化预设需要归属用户");
  const newId = createChannel(db, userId, {
    name: overrides.name || preset.name,
    prompt: overrides.prompt ?? preset.prompt,
    tone: overrides.tone ?? preset.tone,
    schedule: overrides.schedule ?? JSON.parse(preset.schedule_json || "{}"),
    connectorIds: overrides.connectorIds ?? JSON.parse(preset.connector_ids_json || "[]"),
    kind: "channel",
  });
  return newId;
}

export function createChannel(db, userId, input) {
  const channelId = id("chn"), t = now();
  db.prepare("INSERT INTO channels(id,user_id,name,prompt,tone,schedule_json,connector_ids_json,enabled,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(channelId, userId, input.name, input.prompt || "", input.tone || "", JSON.stringify(input.schedule || {}), JSON.stringify(input.connectorIds || []), input.enabled === false ? 0 : 1, input.kind || "channel", t, t);
  return channelId;
}
export function createFollowFromBrief(db, userId, briefId, input = {}) {
  const source = db.prepare("SELECT b.*, c.prompt, c.tone, c.schedule_json, c.connector_ids_json FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND c.user_id=?").get(briefId, userId);
  if (!source) throw new Error("source brief not found");
  return createChannel(db, userId, { name: input.name || `Follow: ${source.title}`, prompt: input.prompt || source.prompt, tone: input.tone ?? source.tone, schedule: input.schedule || JSON.parse(source.schedule_json || "{}"), connectorIds: input.connectorIds || JSON.parse(source.connector_ids_json || "[]"), kind: "follow" });
}
export function createRetryRun(db, runId, trigger = "retry") {
  const source = db.prepare("SELECT channel_id,state,resume_count FROM runs WHERE id=?").get(runId); if (!source) throw new Error("run not found");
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
export function addItem(db, { runId, connectorId, title, url, content, publishedAt = null, metadata = {}, root = process.env.ITEM_ROOT || "data/items" }) {
  const itemId = id("itm"), path = join(root, runId, connectorId, `${itemId}.txt`);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content ?? "", "utf8");
  db.prepare("INSERT INTO items(id,run_id,connector_id,title,url,published_at,content_path,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(itemId, runId, connectorId, title || url, url, publishedAt, path, JSON.stringify(metadata), now());
  event(db, runId, "item.saved", { itemId, connectorId }); return itemId;
}
export function publishBrief(db, { runId, channelId, title, sections, memorySummary = "" }) {
  const current = db.prepare("SELECT state,channel_id FROM runs WHERE id=?").get(runId); if (!current || current.channel_id !== channelId) throw new Error("run not found");
  // 频道被删除后不应再产出日报，否则会出现找不到频道的孤儿内容。
  if (!db.prepare("SELECT 1 FROM channels WHERE id=? AND deleted_at IS NULL").get(channelId)) throw new Error("channel deleted"); if (current.state !== "writing") throw new Error(`cannot publish run in ${current.state}`);
  const briefId = id("brf"), t = now();
  db.exec("BEGIN IMMEDIATE");
  try { db.prepare("INSERT INTO briefs(id,run_id,channel_id,title,sections_json,memory_summary,created_at) VALUES(?,?,?,?,?,?,?)").run(briefId, runId, channelId, title, JSON.stringify(sections), memorySummary, t); db.prepare("UPDATE runs SET state='published',finished_at=? WHERE id=? AND state='writing'").run(t, runId); db.prepare("INSERT INTO sessions(id,brief_id,summary,created_at) VALUES(?,?,?,?)").run(id("ses"), briefId, memorySummary, t); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  event(db, runId, "brief.published", { briefId }); return briefId;
}
export function applyPendingChange(db, changeId) {
  const change = db.prepare("SELECT * FROM pending_changes WHERE id=? AND status='approved'").get(changeId);
  if (!change) throw new Error("approved pending change not found");
  const patch = JSON.parse(change.patch_json || "{}");
  const allowed = new Set(["name", "prompt", "tone", "enabled", "schedule", "connectorIds"]);
  const sets = [], args = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key)) continue;
    const column = key === "connectorIds" ? "connector_ids_json" : key === "schedule" ? "schedule_json" : key;
    sets.push(`${column}=?`); args.push(key === "connectorIds" || key === "schedule" ? JSON.stringify(value) : key === "enabled" ? (value ? 1 : 0) : value);
  }
  if (sets.length) { sets.push("updated_at=?"); args.push(now(), change.channel_id); db.prepare(`UPDATE channels SET ${sets.join(",")} WHERE id=?`).run(...args); }
  db.prepare("UPDATE pending_changes SET status='applied' WHERE id=?").run(changeId);
  return changeId;
}
export function transitionRun(db, runId, state, reason = null) {
  if (!RUN_STATES.includes(state)) throw new Error(`invalid run state: ${state}`);
  const row = db.prepare("SELECT state FROM runs WHERE id=?").get(runId); if (!row) throw new Error("run not found");
  const allowed = { queued: ["collecting", "cancelled", "missed"], collecting: ["writing", "failed", "missed", "cancelled"], writing: ["published", "failed", "cancelled"], failed: ["collecting", "writing", "cancelled"], missed: ["collecting", "cancelled"], published: [], cancelled: [] };
  if (!allowed[row.state].includes(state)) throw new Error(`invalid transition: ${row.state} -> ${state}`);
  const t = now(); db.prepare("UPDATE runs SET state=?, missed_reason=COALESCE(?,missed_reason), started_at=CASE WHEN ?='collecting' AND started_at IS NULL THEN ? ELSE started_at END, finished_at=CASE WHEN ? IN ('failed','missed','cancelled','published') THEN ? ELSE finished_at END WHERE id=? AND state=?").run(state, reason, state, t, state, t, runId, row.state); event(db, runId, `run.${state}`, reason ? { reason } : {});
}
/**
 * 判断某条日报是否属于该用户、且其频道未被软删除。
 * 日报级端点统一用它，避免已删除频道的历史数据继续可读。
 */
export function liveBrief(db, briefId, userId) {
  return db.prepare(`
    SELECT b.* FROM briefs b
    JOIN channels c ON c.id = b.channel_id
    WHERE b.id = ? AND c.user_id = ? AND c.deleted_at IS NULL
  `).get(briefId, userId);
}

/** 同上，针对运行。 */
export function liveRun(db, runId, userId) {
  return db.prepare(`
    SELECT r.* FROM runs r
    JOIN channels c ON c.id = r.channel_id
    WHERE r.id = ? AND c.user_id = ? AND c.deleted_at IS NULL
  `).get(runId, userId);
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
