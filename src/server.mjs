import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { openDatabase, parseJson, now } from "./db.mjs";
import { transferChannelOwnership, requestRunCancellation, updateChannelCollection, createChannel, createFollowFromBrief, createRetryRun, createRun, hashToken, cursorPage, applyPendingChange, createUser, verifyCredentials, setPassword, hasAdminAccount, softDeleteChannel, softDeleteBrief, liveBrief, liveRun, liveChannel, subscribeChannel, unsubscribeChannel, updateSubscriptionColor, normalizeSubscriptionColor, forkChannel, subscriptionCount, findSubscription, settleStaleRuns, VISIBLE_CHANNELS_SQL, VISIBLE_BRIEFS_SQL, SUBSCRIPTION_COLOR_MAX, userTier, setUserTier, reconcileChannelQuota, ownedChannelCount, softDeleteUser, restoreUser, updateNickname, changePassword, clearAvatar, findAccountByIdentifier, hashPassword, PASSWORD_MIN_LENGTH } from "./domain.mjs";
import { makeRunEngine } from "./run-engine.mjs";
import { loginPage, notFoundPage } from "./admin/layout.mjs";
import { environmentPage } from "./admin/environment-page.mjs";
import { briefConnectors } from "./brief-connectors.mjs";
import { saveModelConfig, clearModelConfig } from "./model-config.mjs";
import { makeAskRuntime } from "./ask-runtime.mjs";
import { makeAskHttp } from "./ask-http.mjs";
import { saveEnvironmentVariable, deleteEnvironmentVariable, setEnvironmentGrants } from "./environment-variables.mjs";
import { retireBuiltinCollectors, pauseUnavailableCollectorChannels, validateCollectorSkillIds, listCollectorSkills, collectorSkillStatus, collectorPackage, collectorPermission, approveCollectorSkill, revokeCollectorSkill, saveCollectorCredential, clearCollectorCredential, collectorCredentialDisplay, replaceSkillFiles } from "./collector-skills.mjs";
import { capabilities, canUseAsk, channelLimit, quotaError, tierOptions, isTier, plan, DEFAULT_TIER } from "./plans.mjs";
import { createInvite, checkInvite, revokeInvite, listInvites, inviteStats, ensureInviteTable } from "./invites.mjs";
import { registerAccount } from "./register.mjs";
import { saveAvatar, readAvatar, removeAvatar, contentTypeFor, avatarRoot, MAX_AVATAR_BYTES } from "./avatars.mjs";
import { saveMailConfig, readMailConfig, mailConfigured, mailConfigForDisplay, sendMail, sendTestMail, sendVerificationMail } from "./mail.mjs";
import { saveCaptchaConfig, captchaConfigured, captchaConfigForDisplay, verifyCaptcha } from "./captcha.mjs";
import { checkSendRate, issueCode, discardCode, verifyCode, consumeVerification, ensureVerificationTable, clearCodes, normalizeEmail } from "./verification.mjs";

import { AGENT_ROLES, setAgentPrompt } from "./agent-config.mjs";
import { parseAndValidateSkill, saveSkill, getSkill, setSkillEnabled, setSkillAgents, deleteSkill } from "./skills.mjs";
import { extractSkillsFromZip } from "./skill-package.mjs";
import { saveCollectorIcon, clearCollectorIcon, readCollectorIcon, MAX_COLLECTOR_ICON_BYTES } from "./collector-icons.mjs";
import { removeSkillDir } from "./skill-exec.mjs";
import { stageSkillDirectories } from "./skill-import.mjs";
import { traceById } from "./trace.mjs";
import {
  buildContext,
  overviewPage, channelsPage, channelDetailPage,
  briefsPage, briefDetailPage,
  runsPage, runDetailPage,
  providersPage, usersPage, invitesPage,
  pendingPage, auditPage, settingsPage, agentTracePage,
  agentsPage, skillsPage,
} from "./admin/pages.mjs";

const db = openDatabase();
// Idempotently retire builtin execution, preserving history.
retireBuiltinCollectors(db);
pauseUnavailableCollectorChannels(db);
// 邀请码表：启动时建好，避免首次访问邀请码页时才发现缺表。
ensureInviteTable(db);
// 启动时就把「加密密钥缺失」喊出来。
// 之前这个检查只在管理员点保存时才触发，表现为一句「保存失败：未配置 REACH_CREDENTIAL_KEY」——
// 用户得先填完一整张表单才发现整个功能没配好。启动日志里明说，部署时就能发现。
if (!process.env.REACH_CREDENTIAL_KEY) {
  console.warn(JSON.stringify({
    service: "reach-news",
    warning: "REACH_CREDENTIAL_KEY 未配置：连接器凭据、SMTP 密码、hCaptcha secret 都无法加密保存（相关表单元论填什么都会失败）",
    hint: "在 /etc/reach-news/env 里加一行 REACH_CREDENTIAL_KEY=<64 位 hex>，然后重启服务",
  }));
}
// 启动时收尾上次进程遗留的超时运行：它们会永久占用频道，让后续触发一直 busy。
const staleSettled = settleStaleRuns(db);
if (staleSettled.length) console.log(JSON.stringify({ service: "reach-news", settledStaleRuns: staleSettled.length }));
const port = Number(process.env.PORT || (process.argv.includes("--admin") ? 5101 : 5100));
/** 读取数字型设置。 */
const setting = (key, fallback) => { const row = db.prepare("SELECT value FROM admin_settings WHERE key=?").get(key); return row?.value === undefined ? fallback : Number(row.value) || fallback; };
/** 读取字符串型设置（时区等）。 */
const settingRaw = (key, fallback) => { const row = db.prepare("SELECT value FROM admin_settings WHERE key=?").get(key); return row?.value === undefined || row.value === "" ? fallback : row.value; };
const DEFAULT_TIME_ZONE = "Asia/Shanghai";
/** 校验 IANA 时区名；非法时返回 null。 */
function validTimeZone(name) {
  if (typeof name !== "string" || !name.trim()) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: name }); return name.trim(); } catch { return null; }
}
const runEngine = makeRunEngine(db, { maxTotal: setting("maxTotal", 8), maxCollectors: setting("maxCollectors", 4) });
const askRuntime = makeAskRuntime(db);
const askHttp = makeAskHttp(db, askRuntime);
askRuntime.start();

const json = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers }); res.end(JSON.stringify(body)); };
const error = (res, status, code, message) => json(res, status, { error: { code, message } });
const html = (res, status, markup, headers = {}) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", ...headers }); res.end(markup); };
/**
 * 解析 JSON 请求体。
 * 解析失败时抛出带 code 的错误，让调用方回 400 而不是被兜成 500——客户端需要知道是自己发错了。
 */
class InvalidBodyError extends Error {
  constructor(message = "invalid JSON body") { super(message); this.name = "InvalidBodyError"; this.code = "invalid_input"; }
}
async function body(req) {
  let value = "";
  for await (const chunk of req) value += chunk;
  if (!value) return {};
  try { return JSON.parse(value); } catch { throw new InvalidBodyError(); }
}
/**
 * 解析表单请求体。
 * 同名多值字段（如每天多个 sched_mon）聚合成数组，其余保持字符串。
 */
async function formBody(req) {
  let value = "";
  for await (const chunk of req) value += chunk;
  const params = new URLSearchParams(value);
  const out = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length > 1 ? all : all[0];
  }
  return out;
}

/**
 * 从 multipart/form-data 请求里取出一个文件字段。
 *
 * 只支持单个文件的简单表单（技能 zip 上传只用到这种）。
 * 返回 `{ filename, buffer }`，没找到该字段时返回 null。
 */
async function multipartFile(req, fieldName, {maxBytes=12*1024*1024}={}) {
  const contentType = req.headers["content-type"] || "";
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!contentType.toLowerCase().startsWith("multipart/form-data") || !boundaryMatch) {
    throw new Error("请求不是 multipart/form-data");
  }
  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const chunks = [];let received=0;
  for await (const chunk of req) {received+=chunk.length;if(received>maxBytes)throw Object.assign(new Error('上传内容超过大小限制'),{status:413,code:'upload_too_large'});chunks.push(Buffer.from(chunk));}
  const body = Buffer.concat(chunks);

  let index = body.indexOf(boundary);
  if (index === -1) throw new Error("找不到表单边界");
  while (index !== -1) {
    const start = index + boundary.length;
    // 每个 part 以 CRLF 开始；结束边界后面跟着 --
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break; // "--" 结束
    const headerEnd = body.indexOf("\r\n\r\n", start);
    if (headerEnd === -1) break;
    const headers = body.slice(start + 2, headerEnd).toString("utf8");
    const nextBoundary = body.indexOf(boundary, headerEnd + 4);
    const contentEnd = nextBoundary === -1 ? body.length : nextBoundary - 2; // 去掉尾部 CRLF
    const nameMatch = /name="([^"]+)"/i.exec(headers);
    const filenameMatch = /filename="([^"]*)"/i.exec(headers);
    if (nameMatch && nameMatch[1] === fieldName && filenameMatch) {
      return { filename: filenameMatch[1], buffer: body.slice(headerEnd + 4, contentEnd) };
    }
    index = nextBoundary === -1 ? -1 : nextBoundary;
  }
  return null;
}

const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** 从表单读取采集时间：每天多个 HH:MM，过滤空值，合成 { mon: ["08:00"], ... }。 */
/**
 * 从管理页表单读采集时间。
 * 形状不符或时刻越界时整体返回 null，让调用方报错——静默丢弃会让用户以为存上了。
 */
function readSchedule(input) {
  const schedule = {};
  for (const day of DAY_KEYS) {
    const raw = input[`sched_${day}`];
    const items = [].concat(raw ?? []).map(v => String(v).trim()).filter(Boolean);
    if (!items.length) continue;
    const valid = items.filter(t => {
      const m = /^(\d{2}):(\d{2})$/.exec(t);
      if (!m) return false;
      return Number(m[1]) >= 0 && Number(m[1]) <= 23 && Number(m[2]) >= 0 && Number(m[2]) <= 59;
    });
    if (valid.length !== items.length) return null;  // 有非法或越界值就整体拒绝
    schedule[day] = [...new Set(valid)].sort();
  }
  return schedule;
}

function collectorProblem(ids, required=true) {
  try { validateCollectorSkillIds(db,ids,{required});return null; }
  catch(e) {return {code:e.code||"invalid_collector_skill",message:e.message};}
}
function oldConnectorInput(input) {
  return (Object.hasOwn(input,"connectorIds")||Object.hasOwn(input,"connectors")) ? {code:"collector_migration_required",message:"内置连接器已下线，请使用 collectorSkillIds"}:null;
}

/** 校验时间表结构：{ mon: ["08:00"], ... }，非法返回 null。 */
function validateSchedule(schedule) {
  if (schedule === undefined || schedule === null) return {};
  if (typeof schedule !== "object" || Array.isArray(schedule)) return null;
  const days = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
  const out = {};
  for (const [day, times] of Object.entries(schedule)) {
    if (!days.has(day)) return null;
    if (!Array.isArray(times)) return null;
    // 必须同时校验形状与范围：25:99 这类值能通过形状匹配但永远命中不了调度，
    // 等于把频道静默设为永不触发。
    const valid = times.map(t => String(t).trim()).filter(t => {
      const m = /^(\d{2}):(\d{2})$/.exec(t);
      if (!m) return false;
      const hh = Number(m[1]), mm = Number(m[2]);
      return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
    });
    if (valid.length !== times.length) return null;  // 有非法或越界值就整体拒绝
    const list = valid;
    if (list.length) out[day] = [...new Set(list)].sort();
  }
  return out;
}

/** 连接器多选：下拉多选提交多个同名字段。 */
function readCollectorIds(input) {
  return [].concat(input.collectorSkillIds ?? []).map(v => String(v).trim()).filter(Boolean);
}

function listRows(sql, args = []) { return db.prepare(sql).all(...args); }
function pageFrom(req, rows) { const u = new URL(req.url, "http://localhost"); return cursorPage(rows, u.searchParams.get("cursor"), u.searchParams.get("limit")); }

/**
 * 频道 DTO。
 *
 * 除 connectorIds（兼容旧调用）外，额外返回 connectors 的完整标识，
 * 否则客户端只能显示一屏 UUID。
 *
 * 传了 viewerId 时补上订阅关系：客户端要能区分「我创建的和「我订阅的」，
 * 并把订阅者自选的颜色渲染出来。
 */
function channelCreator(row) {
  if (!row?.published) return null;
  const creator = db.prepare("SELECT id,name,avatar_path FROM users WHERE id=? AND deleted_at IS NULL").get(row.user_id);
  return creator ? { id: creator.id, name: creator.name, avatarUrl: creator.avatar_path ? avatarUrlFor(creator.id) : null } : null;
}
function channel(row, viewerId = null) {
  if (!row) return null;
  const schedule = parseJson(row.schedule_json, {}); const connectorIds = parseJson(row.connector_ids_json, []);
  const last = db.prepare("SELECT created_at FROM briefs WHERE channel_id=? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1").get(row.id);
  const connectors = connectorIds.map(id => {
    const c = db.prepare("SELECT id,name,kind,removed FROM connectors WHERE id=?").get(id);
    // 已从代码移除的连接器仍给原名，客户端可据此提示「已失效」而不是显示裸 UUID。
    return c ? { id: c.id, name: c.name, kind: c.kind, removed: Boolean(c.removed) } : { id, name: null, kind: null, removed: true };
  });
  const skillIds=parseJson(row.collector_skill_ids_json,[]);
  const skills=skillIds.map(id=>collectorSkillStatus(db,id));
  const dto = { collectorSkillIds:skillIds,collectorSkills:skills,collectionStatus:{available:skills.length>0&&skills.every(s=>s.available),pausedReason:row.collection_paused_reason||null},id: row.id, name: row.name, prompt: row.prompt, tone: row.tone, schedule, enabled: Boolean(row.enabled), published: Boolean(row.published), connectorIds, connectors, lastBriefAt: last?.created_at || null, kind: row.kind, createdAt: row.created_at, updatedAt: row.updated_at };
  // Public attribution is deliberately smaller than the authenticated profile.
  // Private channels and deleted creators never disclose an identity here.
  dto.creator = channelCreator(row);
  if (viewerId) {
    const mine = row.user_id === viewerId;
    const subscription = mine ? null : db.prepare("SELECT id, color, created_at FROM channel_subscriptions WHERE user_id=? AND channel_id=?").get(viewerId, row.id);
    dto.owner = mine ? "creator" : "subscriber";
    dto.subscribed = Boolean(subscription);
    dto.subscriptionColor = subscription?.color ?? null;
    dto.subscriptionId = subscription?.id ?? null;
  }
  return dto;
}
function connector(row) { return row ? { id: row.id, name: row.name, kind: row.kind, config: parseJson(row.config_json, {}), enabled: Boolean(row.enabled), createdAt: row.created_at } : null; }
/**
 * 日报 DTO。
 *
 * `body` 是给人读的精写成稿（段落 + 行内链接），历史期数与模型未产出正文时为 null；
 * `sections` 保持原有形状与原意（按连接器分组的全量条目），旧客户端读它不受影响。
 */
function brief(row) {
  if (!row) return null;
  return {
    id: row.id,
    channelId: row.channel_id,
    title: row.title,
    summary: row.summary ?? null,
    body: parseJson(row.body_json, null),
    sections: parseJson(row.sections_json, []),
    connectors: briefConnectors(db, row),
    memorySummary: row.memory_summary,
    createdAt: row.created_at,
  };
}
function runDto(row) { return row ? { id: row.id, state: row.state, trigger: row.trigger, startedAt: row.started_at, finishedAt: row.finished_at, missedReason: row.missed_reason, createdAt: row.created_at } : null; }
function audit(userId, action, entityType, entityId, payload = {}) { db.prepare("INSERT INTO audit_log(user_id,action,entity_type,entity_id,payload_json,created_at) VALUES(?,?,?,?,?,?)").run(userId, action, entityType, entityId, JSON.stringify(payload), now()); }
function safeProvider(row) { if (!row) return null; const cfg = parseJson(row.config_json, {}); return { id: row.id, name: row.name, kind: row.kind, enabled: Boolean(row.enabled), configured: Object.keys(cfg).length > 0, baseUrl: typeof cfg.baseUrl === "string" ? cfg.baseUrl : undefined, createdAt: row.created_at }; }

/* ------------------------------------------------------------ admin session */

function tokenFromCookie(req) {
  const cookie = req.headers.cookie || "";
  const raw = cookie.split(";").map(v => v.trim()).find(v => v.startsWith("reach_admin_session="));
  return raw ? raw.slice("reach_admin_session=".length) : null;
}
const SESSION_TTL_MS = 7 * 86400000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

/**
 * 凭据加密密钥。
 *
 * 连接器凭据、出口代理、SMTP 密码、hCaptcha secret 共用同一个密钥；
 * 集中在一个函数里读取，避免各处分别去读环境变量而漏掉某一处。
 */
function credentialSecret() {
  return process.env.REACH_CREDENTIAL_KEY || "";
}

/** 头像的对外 URL；客户端可以直接把它当 <img src>。 */
function avatarUrlFor(userId) {
  return `/api/v1/users/${encodeURIComponent(userId)}/avatar`;
}

/**
 * 对外可见的用户信息。
 *
 * 只输出展示与本机能力判断需要的字段：绝不包含 password_hash / token_hash。
 * 邮箱只给本人看——管理员看他人时走后台用户页，那是另一条已鉴权的路径。
 */
function publicProfile(db, user) {
  const row = db.prepare("SELECT id,name,email,tier,avatar_path,created_at FROM users WHERE id=?").get(user.id);
  if (!row) return null;
  const tier = isTier(row.tier) ? row.tier : DEFAULT_TIER;
  return {
    id: row.id,
    name: row.name,
    email: row.email || null,
    tier,
    avatarUrl: row.avatar_path ? avatarUrlFor(row.id) : null,
    createdAt: row.created_at,
    channelCount: ownedChannelCount(db, row.id),
    capabilities: capabilities(tier),
  };
}

/**
 * 校验 Bearer 会话凭证。
 * 只接受 scope=mobile 的会话——后台 Cookie 会话不能用来调手机端 API。
 */
function bearerUser(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  if (!match) return null;
  const row = db.prepare(
    "SELECT u.id,u.name,u.email,u.tier,u.avatar_path FROM admin_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.scope='mobile' AND s.expires_at>? AND u.deleted_at IS NULL"
  ).get(hashToken(match[1]), now());
  if (!row) return null;
  // 档位跟随账号实时值：管理员改档后无需用户重新登录。
  return { id: row.id, name: row.name, email: row.email || null, tier: isTier(row.tier) ? row.tier : DEFAULT_TIER, avatarPath: row.avatar_path || null, scope: "mobile" };
}

/** 后台会话：只认 scope=admin 的 Cookie。 */
function sessionUser(req) {
  const token = tokenFromCookie(req); if (!token) return null;
  const row = db.prepare(
    "SELECT u.id,u.name,u.email,u.tier FROM admin_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.scope='admin' AND s.expires_at>? AND u.deleted_at IS NULL AND u.tier='admin'"
  ).get(hashToken(token), now());
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email || null, tier: isTier(row.tier) ? row.tier : DEFAULT_TIER, session: true };
}

// 后台只认会话 Cookie；Bearer 会话凭证只用于手机端 API。
function adminAuth(req) { return sessionUser(req); }

const COOKIE_NAME = "reach_admin_session";
function sessionCookie(token, maxAge = 60 * 60 * 24 * 7) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

/** 创建一个会话凭证；明文只返回给调用方，库里存哈希。 */
function createSession(userId, scope, ttlMs = SESSION_TTL_MS) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .run(crypto.randomUUID(), userId, hashToken(token), scope, expiresAt, now());
  return { token, expiresAt };
}

function createAdminSession(userId) {
  return createSession(userId, "admin").token;
}

function clearAdminSession(req) {
  const token = tokenFromCookie(req);
  if (token) db.prepare("DELETE FROM admin_sessions WHERE token_hash=? AND scope='admin'").run(hashToken(token));
}

/** 注销手机端会话：按 Bearer 里的凭证删。 */
function clearMobileSession(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  if (!match) return false;
  return db.prepare("DELETE FROM admin_sessions WHERE token_hash=? AND scope='mobile'").run(hashToken(match[1])).changes > 0;
}

/** 记录一次登录尝试，用于限流。 */
function recordLoginAttempt(username, ip, succeeded) {
  db.prepare("INSERT INTO login_attempts(username,ip,succeeded,created_at) VALUES(?,?,?,?)").run(username, ip ?? null, succeeded ? 1 : 0, now());
}

/**
 * 该用户名在窗口期内是否已失败太多次。
 * 返回 { throttled, retryAfterSeconds }：后者是窗口剩余秒数，供 Retry-After 与客户端退避使用。
 */
function loginThrottleState(username) {
  const nowMs = Date.now();
  const since = new Date(nowMs - LOGIN_WINDOW_MS).toISOString();
  const rows = db.prepare(
    "SELECT created_at FROM login_attempts WHERE username=? AND succeeded=0 AND created_at>? ORDER BY created_at"
  ).all(username, since);
  if (rows.length < LOGIN_MAX_FAILURES) return { throttled: false, retryAfterSeconds: 0 };
  // 最早那次失败出了 5 分钟窗口后计数才会降到阈值以下。
  const earliest = Date.parse(rows[0].created_at);
  const remainingMs = Math.max(0, earliest + LOGIN_WINDOW_MS - nowMs);
  return { throttled: true, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
}
function redirect(res, location, headers = {}, status = 303) { res.writeHead(status, { location, ...headers }); res.end(); }

/**
 * 弹窗表单提交失败时把已填内容存成一次性草稿，重定向后由页面回填。
 * 这样弹窗能重新打开并保留输入，不必把整页塞进 POST 响应。
 */
function saveFormDraft(userId, modalId, values) {
  const draftId = crypto.randomUUID();
  // 密码类字段不入库，只保留非敏感项用于回填。
  const safe = Object.fromEntries(Object.entries(values).filter(([k]) => !/password|token|secret/i.test(k)));
  db.prepare("INSERT INTO form_drafts(id,user_id,modal_id,values_json,created_at) VALUES(?,?,?,?,?)")
    .run(draftId, userId, modalId, JSON.stringify(safe), now());
  return draftId;
}

/** 取出并删除草稿（一次性），返回 { modalId, values } 或 null。 */
function takeFormDraft(draftId) {
  if (!draftId) return null;
  const row = db.prepare("SELECT * FROM form_drafts WHERE id=?").get(draftId);
  if (!row) return null;
  db.prepare("DELETE FROM form_drafts WHERE id=?").run(draftId);
  return { modalId: row.modal_id, values: parseJson(row.values_json, {}) };
}

/** 重定向回某页，并带上「重新打开这个弹窗 + 回填草稿」的参数。 */
function backWithDraft(res, target, kind, message, userId, modalId, values) {
  const draftId = saveFormDraft(userId, modalId, values);
  const sep = target.includes("?") ? "&" : "?";
  redirect(res, `${target}${sep}${kind}=${encodeURIComponent(message)}&draft=${encodeURIComponent(draftId)}&reopen=${encodeURIComponent(modalId)}`);
}

const loginUrl = (msg = "") => `/admin/login${msg ? `?error=${encodeURIComponent(msg)}` : ""}`;

/* ------------------------------------------------------------- admin routing */

function requireAdmin(req, res) {
  const user = adminAuth(req);
  if (!user) { redirect(res, loginUrl(), {}, 302); return null; }
  return user;
}

function flashFromQuery(u) {
  return { ok: u.searchParams.get("ok") || "", bad: u.searchParams.get("error") || "" };
}

function backWith(res, target, kind, message) {
  const sep = target.includes("?") ? "&" : "?";
  redirect(res, `${target}${sep}${kind}=${encodeURIComponent(message)}`);
}

async function adminPost(req, res, path, query) {
  const user = requireAdmin(req, res);
  if (!user) return;

  if (path === "/admin/logout") {
    clearAdminSession(req);
    res.writeHead(303, { location: "/admin/login", "set-cookie": sessionCookie("", 0) });
    return res.end();
  }

  const iconUpload=path.match(/^\/admin\/skills\/([^/]+)\/icon$/);
  if(iconUpload){
    try{
      const file=await multipartFile(req,'icon',{maxBytes:MAX_COLLECTOR_ICON_BYTES+8192});
      if(!file)throw new Error('请选择 icon 字段的 SVG 文件');
      if(!/\.svg$/i.test(file.filename))throw new Error('图标文件必须为 .svg');
      const outcome=saveCollectorIcon(db,iconUpload[1],file.buffer,{userId:user.id});
      audit(user.id,'skill.icon.save','skill',iconUpload[1]);
      return backWith(res,`/admin/skills?view=${encodeURIComponent(iconUpload[1])}`,'ok','SVG 图标已保存，不影响脚本审批');
    }catch(e){return backWith(res,`/admin/skills?view=${encodeURIComponent(iconUpload[1])}`,'error',e.message);}
  }
  // zip 上传是 multipart：必须在 formBody 消费请求体之前单独处理。
  if (path === "/admin/skills/import") {
    const connectorImport=query.searchParams.get("role")==="collector";
    const importPage=connectorImport?"/admin/connectors":"/admin/skills";
    let uploaded;
    try {
      uploaded = await multipartFile(req, "zip");
    } catch (error) {
      return backWith(res, importPage, "error", `读取上传失败：${error.message}`);
    }
    if (!uploaded) return backWith(res, importPage, "error", "没有收到 zip 文件");
    try {
      const { skills, rejected } = extractSkillsFromZip(uploaded.buffer, { parseAndValidate: parseAndValidateSkill });
      let imported=0;
      const staged=stageSkillDirectories(skills);
      let transaction=false;
      try {
      db.exec("BEGIN IMMEDIATE");transaction=true;
      for(const skill of skills){
        const skillId = saveSkill(db, {
          name: skill.name, description: skill.description, body: skill.body,
          frontmatter: skill.frontmatter, agents: query.searchParams.get("role")==="collector"?["collector"]:[], enabled: false, source: "zip",
        });
        replaceSkillFiles(db,skillId,skill.files);
        imported += 1;
      }
      pauseUnavailableCollectorChannels(db);
      staged.publish();
      db.exec("COMMIT");
      }catch(e){if(transaction)db.exec("ROLLBACK");staged.rollback();throw e;}
      // Published directories are complete replacements, preserving non-collector
      // execution without leaving old scripts. Collector uses approved snapshots.
      staged.finish();
      audit(user.id, "skill.import", "skill", null, { imported, rejected: rejected.length });
      if (!imported) {
        const why = rejected.map(item => `${item.dir}：${item.error}`).join("；");
        return backWith(res, importPage, "error", `没有导入任何技能。${why}`);
      }
      const tail = rejected.length ? `；跳过 ${rejected.length} 个（${rejected.map(item => `${item.dir}：${item.error}`).join("；")}）` : "";
      return backWith(res, importPage, "ok", connectorImport?`已导入 ${imported} 个连接器（默认停用，请启用并审查批准脚本版本后绑定频道）${tail}`:`已导入 ${imported} 个技能（默认停用，请指定生效 agent 后启用）${tail}`);
    } catch (error) {
      return backWith(res, importPage, "error", `导入被拒绝：${error.message}`);
    }
  }

  // Secret management requires administrator sessions and session-bound CSRF tokens;
  // Origin/Fetch Metadata checks additionally reject obvious cross-site requests.
  if (path === "/admin/environment" || path.startsWith("/admin/environment/")) {
    res.setHeader("cache-control", "no-store");
    if (user.tier !== "admin") return error(res, 403, "forbidden", "需要管理员权限");
    if (req.headers["sec-fetch-site"] === "cross-site") return error(res, 403, "forbidden", "拒绝跨站凭据操作");
    if (req.headers.origin) {
      try { if (new URL(req.headers.origin).host !== req.headers.host) return error(res, 403, "forbidden", "拒绝跨站凭据操作"); }
      catch { return error(res, 403, "forbidden", "无效来源"); }
    }
    const input = await formBody(req);
    const expectedCsrf = hashToken(`${tokenFromCookie(req)}:environment-csrf`);
    if (typeof input.csrf !== "string" || input.csrf !== expectedCsrf) return error(res, 403, "forbidden", "表单验证失败，请刷新页面后重试");
    const match = path.match(/^\/admin\/environment\/([A-Z][A-Z0-9_]{1,79})\/(save|delete|grants)$/);
    if (path !== "/admin/environment" && !match) return error(res, 404, "not_found", "环境变量操作不存在");
    try {
      const key = match ? match[1] : input.key;
      const action = match ? match[2] : "save";
      if (action === "delete") deleteEnvironmentVariable(db, key);
      else if (action === "grants") {
        const selections = input.skillIds === undefined ? [] : [].concat(input.skillIds);
        const expectedVersions = Object.create(null);
        const ids = selections.map(selection => {
          if (typeof selection !== "string" || !/^([^:]+):([a-f0-9]{64})$/.test(selection)) throw Object.assign(new Error("授权版本无效，请刷新页面"), { code: "skill_version_changed" });
          const [id, hash] = selection.split(":"); expectedVersions[id] = hash; return id;
        });
        setEnvironmentGrants(db, key, ids, { userId: user.id, expectedVersions });
      }
      else saveEnvironmentVariable(db, { key, value: input.value, userId: user.id, secret: credentialSecret() });
      // Never record values, ciphertext, or unfiltered request bodies.
      audit(user.id, `environment.${action}`, "environment_variable", key);
      return backWith(res, "/admin/environment", "ok", action === "delete" ? "变量及其授权已删除" : action === "grants" ? "连接器授权已更新" : "变量已加密保存；请确认连接器授权");
    } catch (e) {
      // Only explicit domain/validation messages may be reflected, never submitted values.
      const message = e.code || e.message?.startsWith("未配置 REACH_CREDENTIAL_KEY") ? e.message : "环境变量操作失败，请检查配置";
      return backWith(res, "/admin/environment", "error", message);
    }
  }

  const input = await formBody(req);
  const iconDelete=path.match(/^\/admin\/skills\/([^/]+)\/icon\/delete$/);
  if(iconDelete){clearCollectorIcon(db,iconDelete[1]);audit(user.id,'skill.icon.clear','skill',iconDelete[1]);return backWith(res,`/admin/skills?view=${encodeURIComponent(iconDelete[1])}`,'ok','图标已移除');}

  if (path === "/admin/channels") {
    const chDraft = { name: input.name || "", prompt: input.prompt || "", tone: input.tone || "", kind: input.kind || "channel", userId: input.userId || "", collectorSkillIds: readCollectorIds(input) };
    if (!input.name || !input.prompt || !input.userId) return backWithDraft(res, "/admin/channels", "error", "名称、提示词和归属用户都是必填项", user.id, "modal-channel-new", chDraft);
    const selectedIds=readCollectorIds(input);
    const connectorProblem=oldConnectorInput(input)||collectorProblem(selectedIds,input.enabled!=="0");
    if (connectorProblem) return backWithDraft(res, "/admin/channels", "error", connectorProblem.message, user.id, "modal-channel-new", chDraft);
    const schedule = readSchedule(input);
    if (schedule === null) return backWithDraft(res, "/admin/channels", "error", "采集时间格式不正确，应为 00:00–23:59 的 HH:MM", user.id, "modal-channel-new", chDraft);
    const created = createChannel(db, input.userId, {
      name: input.name,
      prompt: input.prompt,
      tone: input.tone || "",
      kind: ["channel", "follow"].includes(input.kind) ? input.kind : "channel",
      published: input.published === "1",
      schedule,
      collectorSkillIds:selectedIds,
      enabled:input.enabled!=="0",
    });
    audit(user.id, "channel.create", "channel", created, { kind: input.kind || "channel" });
    return backWith(res, "/admin/channels", "ok", "频道已创建");
  }

  // 公开状态只由管理员切换：普通用户没有公开入口，本期也不开放。
  const channelPublish = path.match(/^\/admin\/channels\/([^/]+)\/publish$/);
  if (channelPublish) {
    const row = db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(channelPublish[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    // 请求体已在 adminPost 开头统一解析；这里不能再次读取，否则拿到的是空对象。
    const publish = input.published === "1";
    db.prepare("UPDATE channels SET published=?, updated_at=? WHERE id=?").run(publish ? 1 : 0, now(), row.id);
    audit(user.id, publish ? "channel.publish" : "channel.unpublish", "channel", row.id, { subscribers: subscriptionCount(db, row.id) });
    return backWith(res, `/admin/channels/${row.id}`, "ok", publish ? "已公开，其他用户可以订阅" : "已取消公开，现有订阅者不再可见");
  }

  const channelEdit = path.match(/^\/admin\/channels\/([^/]+)\/edit$/);
  if (channelEdit) {
    const row = db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(channelEdit[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    const editModal = `modal-ch-${row.id}`;
    const editDraft = { name: input.name || "", prompt: input.prompt || "", tone: input.tone || "", userId: input.userId ?? row.user_id, collectorSkillIds: readCollectorIds(input) };
    if (db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(row.id).c) {
      return backWithDraft(res, `/admin/channels/${row.id}`, "error", "运行进行中，频道暂不可编辑", user.id, editModal, editDraft);
    }
    const schedule = readSchedule(input);
    if (schedule === null) return backWithDraft(res, `/admin/channels/${row.id}`, "error", "采集时间格式不正确，应为 00:00–23:59 的 HH:MM", user.id, editModal, editDraft);
    // 旧页面或频道里残留的失效引用在这里被剔除；只要还剩一个可用来源就照常保存。
    const ids=readCollectorIds(input);
    const connectorProblem=oldConnectorInput(input)||collectorProblem(ids,input.enabled!=="0");
    if (connectorProblem) return backWithDraft(res, `/admin/channels/${row.id}`, "error", connectorProblem.message, user.id, editModal, editDraft);
    const kind = ["channel", "follow"].includes(input.kind) ? input.kind : row.kind;
    // published 未出现在表单里（如旧页面）时保持原值，避免编辑器把它悄悄关掉。
    const published = input.published === undefined ? row.published : (input.published === "1" ? 1 : 0);
    try {
      db.exec("BEGIN IMMEDIATE");
      const currentOwner = db.prepare("SELECT user_id FROM channels WHERE id=? AND deleted_at IS NULL").get(row.id)?.user_id;
      const ownership = transferChannelOwnership(db, row.id, input.userId === undefined ? currentOwner : input.userId, { actorId: user.id });
      db.prepare("UPDATE channels SET name=?, tone=?, prompt=?, enabled=?, kind=?, published=?, schedule_json=?, collector_skill_ids_json=?, collection_paused_reason=?, updated_at=? WHERE id=? AND deleted_at IS NULL")
        .run(input.name || row.name, input.tone || "", input.prompt || row.prompt, input.enabled === "0" ? 0 : 1, kind, published, JSON.stringify(schedule), JSON.stringify(ids), ids.length?null:"collector_skill_required", now(), row.id);
      audit(user.id, "channel.update", "channel", row.id, { previousOwnerId: ownership.previousOwnerId, ownerId: ownership.ownerId, ownershipChanged: ownership.changed });
      db.exec("COMMIT");
      return backWith(res, `/admin/channels/${row.id}`, "ok", ownership.changed ? "配置与归属用户已保存；原归属者不再拥有编辑或删除权限" : "配置已保存");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch {}
      return backWithDraft(res, `/admin/channels/${row.id}`, "error", e.code ? e.message : "保存失败，请刷新核对频道状态", user.id, editModal, editDraft);
    }
  }

  const channelRun = path.match(/^\/admin\/channels\/([^/]+)\/run$/);
  if (channelRun) {
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelRun[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    const started = runEngine.start(row.id, "manual");
    if (started.rejected === "busy") return backWith(res, `/admin/channels/${row.id}`, "error", `该频道已有 ${started.active} 个运行未结束`);
    audit(user.id, "run.manual", "channel", row.id, started);
    return backWith(res, `/admin/channels/${row.id}`, "ok", "已触发一期运行，稍后刷新查看状态");
  }

  const channelDelete = path.match(/^\/admin\/channels\/([^/]+)\/delete$/);
  if (channelDelete) {
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelDelete[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    const briefs = db.prepare("SELECT count(*) c FROM briefs WHERE channel_id=? AND deleted_at IS NULL").get(row.id).c;
    const runs = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=?").get(row.id).c;
    try {
      softDeleteChannel(db, row.id);
      audit(user.id, "channel.delete", "channel", row.id, { briefs, runs });
      return backWith(res, "/admin/channels", "ok", `已删除频道「${row.name}」；其 ${runs} 次运行与 ${briefs} 篇日报仍保留可追溯`);
    } catch (e) {
      return backWith(res, `/admin/channels/${row.id}`, "error", e.message);
    }
  }

  const cancel = path.match(/^\/admin\/runs\/([^/]+)\/cancel$/);
  if (cancel) {
    res.setHeader("cache-control", "no-store");
    if (user.tier !== "admin") return error(res, 403, "forbidden", "需要管理员权限");
    if (req.headers["sec-fetch-site"] === "cross-site") return error(res, 403, "forbidden", "拒绝跨站操作");
    if (typeof input.csrf !== "string" || input.csrf !== hashToken(`${tokenFromCookie(req)}:run-cancel-csrf`)) return error(res, 403, "forbidden", "表单验证失败，请刷新后重试");
    const target = input.returnTo === "list" ? "/admin/runs" : `/admin/runs/${encodeURIComponent(cancel[1])}`;
    try {
      const outcome = requestRunCancellation(db, cancel[1], { userId: user.id, admin: true, reason: "管理员终止运行" });
      runEngine.cancel(cancel[1]);
      if (outcome.status === "already_finished") return backWith(res, target, "error", "该运行已结束，不能终止");
      audit(user.id, "run.cancel", "run", cancel[1], { status: outcome.status });
      return backWith(res, target, "ok", outcome.status === "cancelled" ? "运行已终止，已有素材和历史保留" : "已请求终止，正在停止模型与脚本；已有素材和历史保留");
    } catch (e) { return backWith(res, target, "error", e.code === "run_not_found" ? "运行不存在" : "终止请求失败，请刷新核对状态"); }
  }

  const resume = path.match(/^\/admin\/runs\/([^/]+)\/resume$/);
  if (resume) {
    try { runEngine.resume(resume[1]); audit(user.id, "run.resume", "run", resume[1]); return backWith(res, `/admin/runs/${resume[1]}`, "ok", "已开始续跑写作"); }
    catch (e) { return backWith(res, `/admin/runs/${resume[1]}`, "error", e.message); }
  }

  const retry = path.match(/^\/admin\/runs\/([^/]+)\/retry$/);
  if (retry) {
    try { const newId = createRetryRun(db, retry[1]); runEngine.drain(1); audit(user.id, "run.retry", "run", newId); return backWith(res, `/admin/runs/${newId}`, "ok", "已创建重跑"); }
    catch (e) { return backWith(res, `/admin/runs/${retry[1]}`, "error", e.message); }
  }

  // 删除日报：软删除，正文、素材与运行记录都保留，只把它移出列表。
  // 用 POST 而不是 GET——GET 删除会被浏览器预取或误点触发。
  const briefDelete = path.match(/^\/admin\/briefs\/([^/]+)\/delete$/);
  if (briefDelete) {
    const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefDelete[1]);
    if (!row) return backWith(res, "/admin/briefs", "error", "日报不存在");
    const outcome = softDeleteBrief(db, row.id);
    if (!outcome.changed) return backWith(res, "/admin/briefs", "ok", "该日报已经删除过");
    audit(user.id, "brief.delete", "brief", row.id, { channelId: row.channel_id, title: row.title });
    return backWith(res, "/admin/briefs", "ok", `已删除日报「${row.title}」；正文与素材仍保留，可在运行记录里追溯`);
  }

  const regenerate = path.match(/^\/admin\/briefs\/([^/]+)\/regenerate$/);
  if (regenerate) {
    const row = db.prepare("SELECT * FROM briefs WHERE id=? AND deleted_at IS NULL").get(regenerate[1]);
    if (!row) return backWith(res, "/admin/briefs", "error", "日报不存在");
    validateCollectorSkillIds(db,parseJson(db.prepare("SELECT collector_skill_ids_json FROM channels WHERE id=?").get(row.channel_id)?.collector_skill_ids_json,[]));
    const runId = createRun(db, row.channel_id, "regenerate");
    runEngine.drain(1);
    audit(user.id, "brief.regenerate", "brief", row.id, { runId });
    return backWith(res, `/admin/channels/${row.channel_id}`, "ok", "已触发重新生成，将产出新的一期");
  }

  if(path.startsWith("/admin/connectors/"))return backWith(res,"/admin/skills","error","内置连接器已下线，请配置连接器");

  if (path === "/admin/model") {
    try {
      const outcome = saveModelConfig(db, {
        baseUrl: input.baseUrl, model: input.model, protocol: input.protocol, apiKey: input.apiKey,
      }, { userId: user.id, secret: credentialSecret() });
      if (!outcome.changed) return backWith(res, "/admin/providers", "ok", "模型配置没有变化，未写入");
      audit(user.id, "model.config.save", "model", null, { source: "admin", model: outcome.model, host: new URL(outcome.baseUrl).host, hasKey: outcome.hasKey });
      return backWith(res, "/admin/providers", "ok", "模型配置已保存；下一次运行起生效");
    } catch (error) {
      return backWith(res, "/admin/providers", "error", error.message);
    }
  }

  if (path === "/admin/model/clear") {
    try {
      const outcome = clearModelConfig(db);
      if (!outcome.changed) return backWith(res, "/admin/providers", "ok", "后台本来就没有模型配置");
      audit(user.id, "model.config.clear", "model", null, { source: "admin" });
      return backWith(res, "/admin/providers", "ok", "已清除后台模型配置，回退到系统环境变量");
    } catch (error) {
      return backWith(res, "/admin/providers", "error", error.message);
    }
  }

  if (path === "/admin/providers") {
    if (!input.name) return backWithDraft(res, "/admin/providers", "error", "名称必填", user.id, "modal-provider", { name: "", baseUrl: input.baseUrl || "", kind: input.kind || "" });
    const id = crypto.randomUUID();
    const config = input.baseUrl ? { baseUrl: input.baseUrl } : {};
    db.prepare("INSERT INTO model_providers(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(id, input.name, input.kind || "openai-compatible", JSON.stringify(config), now());
    audit(user.id, "provider.create", "provider", id);
    return backWith(res, "/admin/providers", "ok", "Provider 已登记");
  }

  if (path === "/admin/users") {
    const name = (input.name || "").trim();
    const password = input.password || "";
    const draftValues = { name, modalId: "modal-user" };
    if (!name) return backWithDraft(res, "/admin/users", "error", "用户名必填", user.id, "modal-user", draftValues);
    if (password.length < PASSWORD_MIN_LENGTH) return backWithDraft(res, "/admin/users", "error", `密码至少 ${PASSWORD_MIN_LENGTH} 位`, user.id, "modal-user", draftValues);
    if (db.prepare("SELECT 1 FROM users WHERE name=?").get(name)) return backWithDraft(res, "/admin/users", "error", "用户名已存在", user.id, "modal-user", draftValues);
    // 后台代建的账号默认 free：admin 不该靠「点一下创建」就发出去。
    const createdTier = isTier(input.tier) ? input.tier : DEFAULT_TIER;
    const created = createUser(db, { name, password, email: input.email || null, tier: createdTier });
    // 手机端 Token 只在这里显示一次；后台登录用密码，不依赖该 Token。
    audit(user.id, "user.create", "user", created.id);
    const page = usersPage(buildContext(db, { user }), {
      ok: `账号 ${created.name} 已创建`,
      created: { name: created.name },
    });
    return html(res, 201, page);
  }

  if (path === "/admin/users/password") {
    const name = (input.name || "").trim();
    const password = input.password || "";
    if (password.length < PASSWORD_MIN_LENGTH) return backWithDraft(res, "/admin/users", "error", `密码至少 ${PASSWORD_MIN_LENGTH} 位`, user.id, "modal-reset-password", { name });
    // Deleted names can be reused: never reset the earlier deleted identity.
    const target = db.prepare("SELECT id FROM users WHERE name=? AND deleted_at IS NULL ORDER BY created_at LIMIT 1").get(name);
    if (!target) return backWithDraft(res, "/admin/users", "error", "用户不存在", user.id, "modal-reset-password", { name });
    setPassword(db, target.id, password);
    // 重置密码后失效该用户全部旧会话。
    db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(target.id);
    audit(user.id, "user.password.reset", "user", target.id);
    return backWith(res, "/admin/users", "ok", "密码已重置，旧会话已失效");
  }

  const pending = path.match(/^\/admin\/pending\/([^/]+)\/(approve|reject)$/);
  if (pending) {
    const row = db.prepare("SELECT * FROM pending_changes WHERE id=?").get(pending[1]);
    if (!row) return backWith(res, "/admin/pending", "error", "待确认变更不存在");
    const approved = pending[2] === "approve";
    db.prepare("UPDATE pending_changes SET status=? WHERE id=?").run(approved ? "approved" : "rejected", pending[1]);
    if (approved) applyPendingChange(db, pending[1]);
    audit(user.id, `pending.${pending[2]}`, "pending_change", pending[1]);
    return backWith(res, "/admin/pending", "ok", approved ? "已批准并应用" : "已拒绝");
  }

  /* --------------------------------------------------- agent 提示词配置 */

  const agentPrompt = path.match(/^\/admin\/agents\/([a-z]+)(\/reset)?$/);
  if (agentPrompt) {
    const role = agentPrompt[1];
    if (!AGENT_ROLES.includes(role)) return backWith(res, "/admin/agents", "error", "未知的 agent 角色");
    // reset 等同于保存空字符串
    const prompt = agentPrompt[2] ? "" : String(input.prompt || "");
    setAgentPrompt(db, role, prompt, now);
    audit(user.id, agentPrompt[2] ? "agent.prompt.reset" : "agent.prompt.save", "agent_prompt", role);
    return backWith(res, "/admin/agents", "ok", agentPrompt[2] ? "已恢复默认提示词" : "提示词已保存，对之后的新运行生效");
  }

  /* --------------------------------------------------------------- 技能 */

  // 技能只能通过上传 zip 创建；这里不提供手写 SKILL.md 的入口。

  // 生效 agent 是绑定关系，不是技能内容——允许在只读详情里单独调整。
  const permissionRoute=path.match(/^\/admin\/skills\/([^/]+)\/(approve|revoke|credentials)$/);
  if(permissionRoute){
    const skillId=permissionRoute[1],action=permissionRoute[2];
    try{
      if(!getSkill(db,skillId))throw new Error("技能不存在");
      if(action==="approve")approveCollectorSkill(db,skillId,{version:input.version,scripts:[].concat(input.scripts||[]),keys:String(input.keys||"").split(/[\s,]+/).filter(Boolean),userId:user.id});
      else if(action==="revoke")revokeCollectorSkill(db,skillId);
      else if(input.clear==="1")clearCollectorCredential(db,skillId,String(input.key||""));
      else saveCollectorCredential(db,skillId,String(input.key||""),String(input.value||""),{secret:credentialSecret(),userId:user.id});
      pauseUnavailableCollectorChannels(db);
      audit(user.id,`skill.${action}`,"skill",skillId,{key:action==="credentials"?input.key:undefined});
      return backWith(res,`/admin/skills?view=${encodeURIComponent(skillId)}`,"ok","采集权限配置已保存；频道不会自动启用");
    }catch(e){return backWith(res,`/admin/skills?view=${encodeURIComponent(skillId)}`,"error",e.message);}
  }

  const skillAgents = path.match(/^\/admin\/skills\/([^/]+)\/agents$/);
  if (skillAgents) {
    const skill = getSkill(db, skillAgents[1]);
    if (!skill) return backWith(res, "/admin/skills", "error", "技能不存在");
    const agents = [].concat(input.agents || []);
    setSkillAgents(db, skill.id, agents);
    audit(user.id, "skill.agents", "skill", skill.id, { agents });
    const label = { channel: "主", collector: "采集", writer: "写作" };
    const names = agents.map(a => label[a] || a).join("、") || "（无）";
    return backWith(res, `/admin/skills?view=${encodeURIComponent(skill.id)}`, "ok", `已更新生效范围：${names}`);
  }

  const skillToggle = path.match(/^\/admin\/skills\/([^/]+)\/toggle$/);
  if (skillToggle) {
    const skill = getSkill(db, skillToggle[1]);
    if (!skill) return backWith(res, "/admin/skills", "error", "技能不存在");
    setSkillEnabled(db, skill.id, !skill.enabled);
    audit(user.id, skill.enabled ? "skill.disable" : "skill.enable", "skill", skill.id);
    return backWith(res, skill.agents.includes("collector")?"/admin/connectors":"/admin/skills", "ok", skill.enabled ? `已停用「${skill.name}」` : `已启用「${skill.name}」`);
  }

  const skillDelete = path.match(/^\/admin\/skills\/([^/]+)\/delete$/);
  if (skillDelete) {
    const skill = getSkill(db, skillDelete[1]);
    if (!skill) return backWith(res, "/admin/skills", "error", "技能不存在");
    deleteSkill(db, skill.id);
    const collector = Boolean(getSkill(db, skill.id, { includeDeleted: true })?.deletedAt);
    if (!collector) removeSkillDir(skill.name);
    audit(user.id, "skill.delete", "skill", skill.id, { name: skill.name, softDeleted: collector });
    return backWith(res, collector?"/admin/connectors":"/admin/skills", "ok", collector ? `已删除连接器「${skill.name}」，停止采集并保留历史图标和日报引用` : `已删除技能「${skill.name}」及其附属文件`);
  }

  // 生成邀请码：新码在这次响应里完整显示；未使用的码随后也能在列表里查看完整码值。
  if (path === "/admin/invites") {
    const tier = String(input.tier || "").trim();
    try {
      const invite = createInvite(db, { tier, note: input.note || "", createdBy: user.id });
      // 审计只记前缀与档位，不记完整码值——审计日志会被聚合、备份、导出。
      audit(user.id, "invite.create", "invite", invite.id, { tier: invite.tier, prefix: invite.code.slice(0, 6) });
      const page = invitesPage(buildContext(db, { user }), {
        ok: `已生成 ${plan(tier).label} 邀请码`,
        freshCode: invite.code,
        tiers: tierOptions({ includeAdmin: false }),
      });
      return html(res, 200, page);
    } catch (createError) {
      return backWith(res, "/admin/invites", "error", `生成失败：${createError.message}`);
    }
  }

  const inviteRevoke = path.match(/^\/admin\/invites\/([^/]+)\/revoke$/);
  if (inviteRevoke) {
    const outcome = revokeInvite(db, inviteRevoke[1]);
    if (!outcome.found) return backWith(res, "/admin/invites", "error", "邀请码不存在");
    if (!outcome.changed) {
      const reason = outcome.reason === "already_used" ? "已使用的邀请码不能作废" : "该邀请码已经作废";
      return backWith(res, "/admin/invites", "error", reason);
    }
    audit(user.id, "invite.revoke", "invite", inviteRevoke[1]);
    return backWith(res, "/admin/invites", "ok", "邀请码已作废");
  }

  // 删除用户：软删除。数据一概不动，只让它消失且无法登录。
  const userDelete = path.match(/^\/admin\/users\/([^/]+)\/delete$/);
  if (userDelete) {
    const outcome = softDeleteUser(db, userDelete[1], { actorId: user.id });
    if (!outcome.found) return backWith(res, "/admin/users", "error", "用户不存在");
    if (!outcome.changed) {
      const reasons = {
        already_deleted: "该用户已被删除",
        cannot_delete_self: "不能删除当前登录的账号",
        last_admin: "不能删除最后一个管理员，否则将无人能管理系统",
      };
      return backWith(res, "/admin/users", "error", reasons[outcome.reason] || "无法删除该用户");
    }
    audit(user.id, "user.delete", "user", userDelete[1], { revokedSessions: outcome.revokedSessions });
    return backWith(res, "/admin/users", "ok", `用户已删除；其频道、日报与素材全部保留，可随时恢复`);
  }

  // 恢复被删除的用户。
  const userRestore = path.match(/^\/admin\/users\/([^/]+)\/restore$/);
  if (userRestore) {
    const outcome = restoreUser(db, userRestore[1]);
    if (!outcome.found) return backWith(res, "/admin/users", "error", "用户不存在");
    if (!outcome.changed) return backWith(res, "/admin/users", "error", "该用户未被删除");
    audit(user.id, "user.restore", "user", userRestore[1]);
    return backWith(res, "/admin/users", "ok", "用户已恢复，可以重新登录");
  }

  // 修改用户档位：立即生效，并同步把启用中的频道数收敛到新上限。
  const userTierRoute = path.match(/^\/admin\/users\/([^/]+)\/tier$/);
  if (userTierRoute) {
    const target = db.prepare("SELECT id,name,tier FROM users WHERE id=?").get(userTierRoute[1]);
    if (!target) return backWith(res, "/admin/users", "error", "用户不存在");
    const tier = String(input.tier || "").trim();
    if (!isTier(tier)) return backWith(res, "/admin/users", "error", `未知档位：${tier || "（空）"}`);
    // 档位没变时诚实反馈，不写审计、不跑收敛：之前这里无论如何都报“已把 X 改为 Y”。
    const currentTier = target.tier || "free";
    if (currentTier === tier) return backWith(res, "/admin/users", "ok", `${target.name} 已是 ${plan(tier).label}，没有改动`);
    db.exec("BEGIN IMMEDIATE");
    let disabled = [];
    try {
      setUserTier(db, target.id, tier);
      // 降档后若启用中的频道超额，停用最久未产出的那几个（不删除）。
      disabled = reconcileChannelQuota(db, target.id, { triggeredBy: "tier-change" });
      db.exec("COMMIT");
    } catch (tierError) {
      try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
      return backWith(res, "/admin/users", "error", `修改失败：${tierError.message}`);
    }
    audit(user.id, "user.tier.update", "user", target.id, { tier, autoDisabledChannels: disabled.length });
    const note = disabled.length
      ? `已把 ${target.name} 改为 ${plan(tier).label}；超出配额的 ${disabled.length} 个频道已自动停用（保留数据，可手动重新启用）`
      : `已把 ${target.name} 改为 ${plan(tier).label}`;
    return backWith(res, "/admin/users", "ok", note);
  }

  // 保存 SMTP 配置。密码走加密存储，留空表示不修改。
  if (path === "/admin/mail") {
    try {
      saveMailConfig(db, input, { userId: user.id, secret: credentialSecret() });
      audit(user.id, "mail.config.save", "setting", "smtp", { host: String(input.host || "").trim() });
      return backWith(res, "/admin/settings", "ok", "SMTP 配置已保存");
    } catch (configError) {
      return backWith(res, "/admin/settings", "error", `保存失败：${configError.message}`);
    }
  }

  // 发送测试邮件：真实建连发信，结果如实反馈。
  if (path === "/admin/mail/test") {
    const to = String(input.testTo || "").trim();
    if (!to) return backWith(res, "/admin/settings", "error", "请填写测试收件人");
    try {
      const result = await sendTestMail(db, { to }, { secret: credentialSecret() });
      audit(user.id, "mail.test.send", "setting", "smtp", { to });
      return backWith(res, "/admin/settings", "ok", `测试邮件已发出（${result.elapsedMs}ms 内完成），请查收 ${to}`);
    } catch (sendError) {
      return backWith(res, "/admin/settings", "error", `发送失败：${sendError.message}`);
    }
  }

  // 保存 hCaptcha 配置。secret 加密存储，留空表示不修改。
  if (path === "/admin/captcha") {
    try {
      const result = saveCaptchaConfig(db, input, { userId: user.id, secret: credentialSecret() });
      if (!result.changed) return backWith(res, "/admin/settings", "ok", "没有改动");
      audit(user.id, "captcha.config.save", "setting", "hcaptcha", { configured: captchaConfigured(db) });
      return backWith(res, "/admin/settings", "ok", "人机验证配置已保存");
    } catch (configError) {
      return backWith(res, "/admin/settings", "error", `保存失败：${configError.message}`);
    }
  }

  if (path === "/admin/settings") {
    // 邀请码开关：'0' 表示关闭（开放注册），其余一律视为开启。
    // 用与 requireInvite 相同的 "1"/"0" 表示法，避免不同人各写一套布尔编码。
    if (input.requireInvite !== undefined) {
      const value = String(input.requireInvite) === "0" ? "0" : "1";
      db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
        .run("requireInvite", value, now());
      audit(user.id, "settings.requireInvite", "setting", "requireInvite", { value });
    }
    for (const [key, max] of [["maxTotal", 64], ["maxCollectors", 32]]) {
      const value = Math.max(1, Math.min(max, Number(input[key]) || 1));
      db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(key, String(value), now());
    }
    // 时区是字符串配置：先校验 IANA 名，非法就拒绝并保留上一个有效值。
    if (input.timeZone !== undefined) {
      const zone = validTimeZone(input.timeZone);
      if (!zone) return backWith(res, "/admin/settings", "error", `时区「${input.timeZone}」无效，请填 IANA 名称，如 Asia/Shanghai`);
      db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run("timeZone", zone, now());
    }
    audit(user.id, "settings.update", "settings", "runtime", { timeZone: input.timeZone });
    return backWith(res, "/admin/settings", "ok", "配置已保存；时区下一轮调度即生效，并发上限需重启服务");
  }

  return error(res, 404, "not_found", "Admin form endpoint not found");
}

async function adminGet(req, res, path, query) {
  if (path === "/admin/login") return html(res, 200, loginPage(query.searchParams.get("error") || "", { needsBootstrap: !hasAdminAccount(db) }));
  if (path === "/admin/logout") return redirect(res, "/admin/login");

  const user = requireAdmin(req, res);
  if (!user) return;

  const ctx = buildContext(db, { user });
  ctx.runCsrf = hashToken(`${tokenFromCookie(req)}:run-cancel-csrf`);
  const { ok, bad } = flashFromQuery(query);
  const wrap = markup => html(res, 200, markup);

  if (path === "/admin/environment") {
    if (user.tier !== "admin") return error(res, 403, "forbidden", "需要管理员权限");
    res.setHeader("cache-control", "no-store");
    ctx.environmentCsrf = hashToken(`${tokenFromCookie(req)}:environment-csrf`);
    return wrap(environmentPage(ctx, { ok, bad }));
  }
  if (path === "/" || path === "/admin" || path === "/admin/") return wrap(overviewPage(ctx));
  if (path === "/admin/channels") {
    const draft = takeFormDraft(query.searchParams.get("draft"));
    ctx.reopen = query.searchParams.get("reopen") || draft?.modalId || null;
    return wrap(channelsPage(ctx, { ok, bad, draft, query: Object.fromEntries(query.searchParams) }));
  }
  if (path === "/admin/briefs") return wrap(briefsPage(ctx, { ok, bad, query: Object.fromEntries(query.searchParams) }));
  if (path === "/admin/runs") { res.setHeader("cache-control", "no-store"); return wrap(runsPage(ctx, { query: Object.fromEntries(query.searchParams), ok, bad })); }
  if(path==="/admin/connectors"){
    const viewId=query.searchParams.get('view');const detail=viewId?getSkill(db,viewId):null;
    return wrap(skillsPage(ctx,{ok,bad,detail:detail?.agents.includes('collector')?detail:null,connectorsOnly:true}));
  }
  if (path === "/admin/providers") {
    const draft = takeFormDraft(query.searchParams.get("draft"));
    ctx.reopen = query.searchParams.get("reopen") || draft?.modalId || null;
    return wrap(providersPage(ctx, { ok, bad, draft }));
  }
  if (path === "/admin/users") {
    const draft = takeFormDraft(query.searchParams.get("draft"));
    ctx.reopen = query.searchParams.get("reopen") || draft?.modalId || null;
    return wrap(usersPage(ctx, { ok, bad, draft, tiers: tierOptions(), query: Object.fromEntries(query.searchParams) }));
  }
  // 预设已并入频道（kind=preset），旧入口重定向到频道页。
  if (path === "/admin/presets") return redirect(res, "/admin/channels", {}, 302);
  if (path === "/admin/pending") return wrap(pendingPage(ctx, { ok, bad }));
  if (path === "/admin/audit") return wrap(auditPage(ctx, { query: Object.fromEntries(query.searchParams) }));
  if (path === "/admin/invites") {
    return wrap(invitesPage(ctx, { ok, bad, tiers: tierOptions({ includeAdmin: false }) }));
  }
  if (path === "/admin/settings") return wrap(settingsPage(ctx, {
    ok, bad,
    mail: mailConfigForDisplay(db, { secret: credentialSecret() }),
    captcha: captchaConfigForDisplay(db, { secret: credentialSecret() }),
    requireInvite: settingRaw("requireInvite", "1") !== "0",
  }));
  if (path === "/admin/agents") return wrap(agentsPage(ctx, { ok, bad }));
  if (path === "/admin/skills") {
    const viewId = query.searchParams.get("view");
    const detail = viewId ? getSkill(db, viewId) : null;
    return wrap(skillsPage(ctx, { ok, bad, detail, connectorsOnly: Boolean(detail?.agents.includes('collector')) }));
  }

  const channelMatch = path.match(/^\/admin\/channels\/([^/]+)$/);
  if (channelMatch) {
    // /admin/channels/new 不是一个频道：新建只在列表页以弹窗承载，
    // 直接访问这个地址时回到列表并自动打开新建弹窗。
    if (channelMatch[1] === "new") return redirect(res, "/admin/channels?reopen=modal-channel-new", {}, 302);
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelMatch[1]);
    if (!row) return html(res, 404, notFoundPage(ctx, { title: "找不到这个频道", message: "该频道不存在或已被删除，请从频道列表进入。" }));
    // 编辑失败后回到详情页时，编辑器弹窗要重开并回填，因此把草稿直接交给 channelDetailPage。
    ctx.reopen = query.searchParams.get("reopen") || null;
    return wrap(channelDetailPage(ctx, { channel: row, ok, bad, draft: takeFormDraft(query.searchParams.get("draft")) }));
  }

  const briefMatch = path.match(/^\/admin\/briefs\/([^/]+)$/);
  if (briefMatch) {
    const row = db.prepare("SELECT * FROM briefs WHERE id=? AND deleted_at IS NULL").get(briefMatch[1]);
    if (!row) return html(res, 404, notFoundPage(ctx, { title: "找不到这期日报", message: "该日报不存在或已被删除，请从日报列表进入。" }));
    return wrap(briefDetailPage(ctx, { brief: row, ok, bad }));
  }

  const runMatch = path.match(/^\/admin\/runs\/([^/]+)$/);
  if (runMatch) {
    const row = db.prepare("SELECT * FROM runs WHERE id=?").get(runMatch[1]);
    if (!row) return html(res, 404, notFoundPage(ctx, { title: "找不到这次运行", message: "该运行不存在，请从运行记录进入。" }));
    res.setHeader("cache-control", "no-store");
    return wrap(runDetailPage(ctx, { run: row, ok, bad }));
  }

  const agentMatch = path.match(/^\/admin\/runs\/([^/]+)\/agents\/([^/]+)$/);
  if (agentMatch) {
    const runRow = db.prepare("SELECT * FROM runs WHERE id=?").get(agentMatch[1]);
    if (!runRow) return html(res, 404, notFoundPage(ctx, { title: "找不到这次运行", message: "该运行不存在，请从运行记录进入。" }));
    const { trace, roots } = traceById(db, agentMatch[2]);
    if (!trace || trace.runId !== runRow.id) return html(res, 404, notFoundPage(ctx, { title: "找不到这个 agent", message: "该 agent 轨迹不存在或不属于这次运行。" }));
    const channelRow = db.prepare("SELECT * FROM channels WHERE id=?").get(runRow.channel_id);
    return wrap(agentTracePage(ctx, { trace, run: runRow, channel: channelRow, roots }));
  }

  // 未知后台路径走壳内 404：已登录用户不应看到登录表单，更不应被登出。
  return html(res, 404, notFoundPage(ctx));
}

/* ------------------------------------------------------------------- router */

async function route(req, res) {
  const u = new URL(req.url, "http://localhost");
  const path = u.pathname;
  const method = req.method;

  if (method === "GET" && path === "/health") return json(res, 200, { ok: true, service: "reach-news", time: new Date().toISOString() });
  // Public display-only SVG assets, safe for native Image loaders without Bearer headers.
  const iconAsset=path.match(/^\/api\/v1\/collector-skills\/([^/]+)\/icon\.svg$/);
  if(iconAsset&&['GET','HEAD'].includes(method)){
    const icon=readCollectorIcon(db,iconAsset[1]);
    if(!icon)return error(res,404,'collector_icon_not_found','连接器未配置图标');
    const etag='"'+icon.version+'"';
    const headers={'content-type':'image/svg+xml; charset=utf-8','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; style-src 'none'; script-src 'none'; sandbox",'cache-control':'public, max-age=0, must-revalidate','etag':etag};
    if(req.headers['if-none-match']===etag){res.writeHead(304,headers);return res.end();}
    res.writeHead(200,{...headers,'content-length':Buffer.byteLength(icon.svg)});return res.end(method==='HEAD'?undefined:icon.svg);
  }

  if (path === "/admin/login" && method === "POST") {
    const input = await formBody(req);
    const username = (input.username || "").trim();
    const ip = req.socket?.remoteAddress ?? null;
    const throttle = loginThrottleState(username);
    if (throttle.throttled) {
      recordLoginAttempt(username, ip, false);
      return html(res, 429, loginPage(`尝试次数过多，请 ${throttle.retryAfterSeconds} 秒后再试`), { "retry-after": String(throttle.retryAfterSeconds) });
    }
    const user = verifyCredentials(db, username, input.password || "");
    // 失败响应不区分「用户不存在」与「密码错误」，避免账号枚举。
    if (!user || user.tier !== "admin") {
      recordLoginAttempt(username, ip, false);
      return html(res, 401, loginPage("用户名或密码不正确"));
    }
    recordLoginAttempt(username, ip, true);
    const session = createAdminSession(user.id);
    audit(user.id, "admin.login", "user", user.id);
    return redirect(res, "/admin", { "set-cookie": sessionCookie(session) });
  }

  if (path.startsWith("/admin/api/")) {
    const admin = adminAuth(req);
    if (!admin) return error(res, 401, "unauthorized", "Admin session required");
    try {
      if (method === "GET" && path === "/admin/api/users") return json(res, 200, pageFrom(req, listRows("SELECT id,name,created_at AS createdAt FROM users ORDER BY created_at DESC")));
      if (method === "GET" && path === "/admin/api/channels") return json(res, 200, pageFrom(req, listRows("SELECT * FROM channels WHERE deleted_at IS NULL ORDER BY created_at DESC").map(row => ({ ...channel(row, admin.id), subscribers: subscriptionCount(db, row.id) }))));
      // 管理员可切换公开状态；订阅者数量不影响调度。
      const adminChannelApi = path.match(/^\/admin\/api\/channels\/([^/]+)$/);
      if (adminChannelApi && method === "PATCH") {
        const input = await body(req);
        const row = db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(adminChannelApi[1]);
        if (!row) return error(res, 404, "not_found", "Channel not found");
        const migration=oldConnectorInput(input);if(migration)return error(res,400,migration.code,migration.message);
        const nextSchedule=input.schedule!==undefined?validateSchedule(input.schedule):undefined;
        if(nextSchedule===null)return error(res,400,'invalid_input','采集时间格式不正确');
        if(input.published!==undefined&&typeof input.published!=='boolean')return error(res,400,'invalid_input','published must be a boolean');
        if(input.collectorSkillIds!==undefined||input.enabled!==undefined)updateChannelCollection(db,row.id,input);
        if(nextSchedule!==undefined)db.prepare('UPDATE channels SET schedule_json=?,updated_at=? WHERE id=?').run(JSON.stringify(nextSchedule),now(),row.id);
        if (input.published !== undefined) {
          db.prepare("UPDATE channels SET published=?, updated_at=? WHERE id=?").run(input.published ? 1 : 0, now(), row.id);
          audit(admin.id, input.published ? "channel.publish" : "channel.unpublish", "channel", row.id);
        }
        return json(res, 200, { ...channel(db.prepare("SELECT * FROM channels WHERE id=?").get(row.id), admin.id), subscribers: subscriptionCount(db, row.id) });
      }
      if (method === "POST" && path === "/admin/api/channels") { const input = await body(req); if (!input.userId || !input.name || !input.prompt) return error(res, 400, "invalid_input", "userId, name and prompt are required"); const owner = db.prepare("SELECT id FROM users WHERE id=?").get(input.userId); if (!owner) return error(res, 404, "not_found", "User not found"); const connectorProblem = (oldConnectorInput(input)||collectorProblem(input.collectorSkillIds??[],input.enabled!==false)); if (connectorProblem) return error(res, 400, connectorProblem.code, connectorProblem.message); const id = createChannel(db, input.userId, input); audit(admin.id, "channel.create", "channel", id, input); return json(res, 201, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(id))); }
      if (method === "POST" && path === "/admin/api/users") {
        const input = await body(req);
        const name = (input.name || "").trim();
        const password = input.password || "";
        if (!name || password.length < PASSWORD_MIN_LENGTH) return error(res, 400, "invalid_input", `name and a ${PASSWORD_MIN_LENGTH}+ character password are required`);
        if (db.prepare("SELECT 1 FROM users WHERE name=?").get(name)) return error(res, 409, "conflict", "username already exists");
        const created = createUser(db, { name, password, tier: DEFAULT_TIER });
        audit(admin.id, "user.create", "user", created.id);
        return json(res, 201, { id: created.id, name: created.name, note: "手机端用同一账号密码登录 /api/v1/login 换取会话凭证" });
      }
      if(method==="GET"&&path==="/admin/api/collector-skills")return json(res,200,pageFrom(req,listCollectorSkills(db,{includeUnavailable:true})));
      if(method==="GET"&&path==="/admin/api/connectors")return json(res,200,pageFrom(req,[]));
      if(path.startsWith("/admin/api/connectors"))return error(res,410,"collectors_removed","内置连接器已下线，请使用连接器");
      // 预设已下线：订阅是关系而不是频道类型。公开状态用 PATCH /admin/api/channels/:id 的 published 字段。
      if (path === "/admin/api/presets") return error(res, 404, "presets_removed", "预设已移除；请用频道列表的 published 字段管理公开状态");
      if (method === "GET" && path === "/admin/api/providers") return json(res, 200, pageFrom(req, listRows("SELECT * FROM model_providers ORDER BY created_at DESC").map(safeProvider)));
      if (method === "POST" && path === "/admin/api/providers") { const input = await body(req); if (!input.name || !input.kind) return error(res, 400, "invalid_input", "name and kind are required"); const providerId = crypto.randomUUID(); db.prepare("INSERT INTO model_providers(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(providerId, input.name, input.kind, JSON.stringify(input.config || {}), now()); audit(admin.id, "provider.create", "provider", providerId); return json(res, 201, safeProvider(db.prepare("SELECT * FROM model_providers WHERE id=?").get(providerId))); }
      if (method === "GET" && path === "/admin/api/runs") return json(res, 200, pageFrom(req, listRows("SELECT r.*,c.name AS channelName FROM runs r JOIN channels c ON c.id=r.channel_id ORDER BY r.created_at DESC").map(row => ({ ...runDto(row), channelName: row.channelName }))));
      // 管理员 API 同样保留已删频道的日报，并带上删除标记，便于核对历史。
      if (method === "GET" && path === "/admin/api/briefs") return json(res, 200, pageFrom(req, listRows("SELECT b.*,c.name AS channelName,c.deleted_at AS channelDeletedAt FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.deleted_at IS NULL ORDER BY b.created_at DESC").map(row => ({ ...brief(row), channelName: row.channelName, channelDeleted: Boolean(row.channelDeletedAt) }))));
      if (method === "GET" && path === "/admin/api/settings") return json(res, 200, { maxTotal: setting("maxTotal", 8), maxCollectors: setting("maxCollectors", 4) });
      if (method === "GET" && path === "/admin/api/audit") return json(res, 200, pageFrom(req, listRows("SELECT id,action,entity_type AS entityType,entity_id AS entityId,payload_json AS payload,created_at AS createdAt FROM audit_log ORDER BY id DESC")));
      if (method === "GET" && path === "/admin/api/pending-changes") return json(res, 200, pageFrom(req, listRows("SELECT * FROM pending_changes ORDER BY created_at DESC")));
      const pending = path.match(/^\/admin\/api\/pending-changes\/([^/]+)\/(approve|reject)$/);
      if (method === "POST" && pending) {
        const change = db.prepare("SELECT * FROM pending_changes WHERE id=?").get(pending[1]);
        if (!change) return error(res, 404, "not_found", "Pending change not found");
        const approved = pending[2] === "approve";
        db.prepare("UPDATE pending_changes SET status=? WHERE id=?").run(approved ? "approved" : "rejected", pending[1]);
        if (approved) applyPendingChange(db, pending[1]);
        audit(admin.id, `pending.${pending[2]}`, "pending_change", pending[1]);
        return json(res, 200, { id: pending[1], status: approved ? "applied" : "rejected" });
      }
      return error(res, 404, "not_found", "Admin endpoint not found");
    } catch (e) {
      // 与 /api/v1/* 一致：请求体无法解析是客户端错误。
      if (e instanceof InvalidBodyError) return error(res, 400, "invalid_input", e.message);
      return error(res,e.status||500,e.code||"internal_error",e.message);
    }
  }

  if (path.startsWith("/api/v1/")) {
    // 登录接口本身不需要凭证。
    // 人机验证配置：公开端点，告诉客户端「要不要渲染 hCaptcha、用哪个 site key」。
    //
    // site key 本来就是公开信息（它会出现在每个网页的 HTML 里），
    // 真正需要保密的是 secret——那个只留在服务端做 siteverify，永不下发。
    // enabled 由服务端判定（site key 与 secret 都齐才算配置好），
    // 这样客户端不必自己猜「填了 key 但没填 secret」这种半配置状态。
    if (method === "GET" && path === "/api/v1/auth/captcha") {
      const secret = credentialSecret();
      const configured = captchaConfigured(db, { secret });
      const config = captchaConfigForDisplay(db, { secret });
      return json(res, 200, {
        enabled: configured,
        siteKey: configured ? config.siteKey : null,
      });
    }

    // 请求邮箱验证码：注册与找回密码共用。公开端点。
    // 无论邮箱是否已注册，响应保持一致，避免被用来探测账号存在性。
    if (method === "POST" && path === "/api/v1/auth/email-code") {
      const input = await body(req);
      const purpose = String(input.purpose || "register");
      const email = normalizeEmail(input.email);
      if (!["register", "reset-password", "change-password"].includes(purpose)) {
        return error(res, 400, "invalid_purpose", "purpose 只能是 register、reset-password 或 change-password");
      }
      if (!email) return error(res, 400, "email_required", "邮箱不能为空");

      // 这里**不要求**图形验证码（用户明确要求）。
      // 防刷改由两道机制承担：同邮箱 60 秒间隔 + 每小时 5 次；
      // 注册流程本身仍要求 captchaToken，所以注册并没有变松。

      const generic = { message: "如果该邮箱可以接收验证码，我们已经发送" };

      // 找回密码只对已存在的账号发信；但对外措辞与成功一致，不泄露注册状态。
      // 变量提到外层：审计要用它，而注册用途下它本就不该有值（账号还不存在）。
      let account = null;
      if (purpose === "reset-password" || purpose === "change-password") {
        account = findAccountByIdentifier(db, email);
        // Email ownership must never be inferred from an email-shaped nickname.
        if (!account || account.deleted_at || normalizeEmail(account.email) !== email) return json(res, 200, generic);
      }

      if (!mailConfigured(db)) {
        return error(res, 503, "mail_not_configured", "邮件服务尚未配置，暂时无法发送验证码；请联系管理员");
      }

      const rate = checkSendRate(db, email);
      if (!rate.ok) {
        return json(res, 429, { error: { code: rate.code, message: rate.message }, retryAfterSeconds: rate.retryAfterSeconds }, { "retry-after": String(rate.retryAfterSeconds) });
      }

      const issued = issueCode(db, { email, purpose, requestIp: req.socket?.remoteAddress ?? null });
      try {
        await sendVerificationMail(db, { to: email, code: issued.code, purpose }, { secret: credentialSecret() });
      } catch (sendError) {
        // 发信失败要把刚占用的这条记录撤掉，否则用户白等 60 秒。
        discardCode(db, issued.id);
        return error(res, 502, "mail_send_failed", `验证码发送失败：${sendError.message}`);
      }
      audit(account?.id ?? null, "auth.email_code", "email", email, { purpose });
      return json(res, 200, generic);
    }

    // 找回密码：验证码校验通过后直接设新密码。公开端点。
    if (method === "POST" && path === "/api/v1/auth/reset-password") {
      const input = await body(req);
      const email = normalizeEmail(input.email);
      const code = String(input.code || "").trim();
      const newPassword = typeof input.newPassword === "string" ? input.newPassword : "";
      const confirm = typeof input.newPasswordConfirm === "string" ? input.newPasswordConfirm : "";

      if (!mailConfigured(db)) {
        return error(res, 503, "mail_not_configured", "邮件服务尚未配置，暂时无法通过邮箱重置密码");
      }
      if (!email) return error(res, 400, "email_required", "邮箱不能为空");
      if (!newPassword) return error(res, 400, "password_required", "新密码不能为空");
      if (newPassword.length < PASSWORD_MIN_LENGTH) return error(res, 400, "password_too_short", `密码至少 ${PASSWORD_MIN_LENGTH} 位`);
      if (!confirm) return error(res, 400, "password_confirm_required", "请再次输入新密码");
      if (newPassword !== confirm) return error(res, 400, "password_mismatch", "两次输入的密码不一致");

      const account = findAccountByIdentifier(db, email);
      // 邮箱不存在时也走验证码校验，用统一错误码，避免区分"账号不存在"。
      if (!account || account.deleted_at || normalizeEmail(account.email) !== email) return error(res, 400, "code_mismatch", "验证码不正确，请重新获取");

      const checked = verifyCode(db, { email, purpose: "reset-password", code });
      if (!checked.ok) return error(res, 400, checked.code, checked.message);

      consumeVerification(db, checked.recordId);
      const hash = hashPassword(newPassword);
      db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hash, account.id);
      // 旧密码已作废，所有会话必须失效。
      const revoked = db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(account.id).changes;
      audit(account.id, "user.password.reset", "user", account.id, { revokedSessions: revoked });
      return json(res, 200, { ok: true });
    }

    // 注册：公开端点，不需要 Bearer。成功直接返回会话凭证，客户端无需再登录一次。
    if (method === "POST" && path === "/api/v1/register") {
      const input = await body(req);

      // 图形验证码：配了就必须过，没配则降级跳过（用户确认 Q7）。
      const captcha = await verifyCaptcha(db, input.captchaToken, {
        secret: credentialSecret(),
        remoteIp: req.socket?.remoteAddress ?? null,
      });
      if (!captcha.ok) return error(res, 400, captcha.code, captcha.message);

      const outcome = registerAccount(db, input, {
        createSession: userId => createSession(userId, "mobile"),
        // SMTP 配好之后注册就要求邮箱验证码；没配则保持原来的行为。
        mailConfigured: mailConfigured(db),
        // 邀请码是否必需由管理页开关决定，默认仍是必需（保持既有语义）。
        requireInvite: settingRaw("requireInvite", "1") !== "0",
      });
      if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);
      const { account, session } = outcome;
      audit(account.id, "user.register", "user", account.id, { tier: account.tier });
      return json(res, 201, {
        token: session.token,
        expiresAt: session.expiresAt,
        user: {
          id: account.id,
          name: account.name,
          email: account.email,
          tier: account.tier,
          avatarUrl: null,
        },
        capabilities: capabilities(account.tier),
      });
    }

    if (method === "POST" && path === "/api/v1/login") {
      const input = await body(req);
      const username = typeof input.username === "string" ? input.username.trim() : "";
      const password = typeof input.password === "string" ? input.password : "";
      const ip = req.socket?.remoteAddress ?? null;
      if (!username || !password) return error(res, 400, "invalid_input", "username and password are required");

      const throttle = loginThrottleState(username);
      if (throttle.throttled) {
        recordLoginAttempt(username, ip, false);
        return json(res, 429,
          { error: { code: "too_many_attempts", message: "Too many failed login attempts; try again later" }, retryAfterSeconds: throttle.retryAfterSeconds },
          { "retry-after": String(throttle.retryAfterSeconds) });
      }

      const account = verifyCredentials(db, username, password);
      if (!account) {
        recordLoginAttempt(username, ip, false);
        // 统一返回，不区分「用户不存在」与「密码错误」，避免账号枚举。
        return error(res, 401, "unauthorized", "Invalid username or password");
      }
      recordLoginAttempt(username, ip, true);
      const session = createSession(account.id, "mobile");
      audit(account.id, "mobile.login", "user", account.id);
      return json(res, 200, {
        token: session.token,
        expiresAt: session.expiresAt,
        user: {
          id: account.id,
          name: account.name,
          email: account.email || null,
          tier: account.tier,
          avatarUrl: (() => {
            const path = db.prepare("SELECT avatar_path FROM users WHERE id=?").get(account.id)?.avatar_path;
            return path ? avatarUrlFor(account.id) : null;
          })(),
        },
        capabilities: capabilities(account.tier),
      });
    }

    if (method === "POST" && path === "/api/v1/logout") {
      const removed = clearMobileSession(req);
      return removed ? json(res, 200, { ok: true }) : error(res, 401, "unauthorized", "Bearer session required");
    }

    // 头像读取：公开可访问，客户端可直接把它当 <img src> 用。
    // 未设置时返回 404——缺头像是正常状态，不是错误页。
    const avatarRead = path.match(/^\/api\/v1\/users\/([^/]+)\/avatar$/);
    if (method === "GET" && avatarRead) {
      const target = db.prepare("SELECT avatar_path FROM users WHERE id=?").get(avatarRead[1]);
      const bytes = target ? readAvatar(target.avatar_path) : null;
      if (!bytes) return error(res, 404, "avatar_not_found", "该用户没有头像");
      res.writeHead(200, {
        "content-type": contentTypeFor(target.avatar_path),
        "content-length": String(bytes.length),
        "cache-control": "public, max-age=300",
      });
      return res.end(bytes);
    }

    const user = bearerUser(req);
    if (!user) return error(res, 401, "unauthorized", "Bearer session required; POST /api/v1/login to get one");
    try {
      // 默认：自己创建的 + 已订阅的。discover=1：全部已公开频道（含自己创建的），供客户端展示可订阅列表。
      if (method === "GET" && path === "/api/v1/channels") {
        const discover = u.searchParams.get("discover");
        const rows = discover === "1" || discover === "true"
          ? listRows("SELECT * FROM channels WHERE deleted_at IS NULL AND published=1 ORDER BY created_at DESC")
          : listRows(
            `SELECT c.* FROM channels c WHERE ${VISIBLE_CHANNELS_SQL} ORDER BY c.created_at DESC`,
            [user.id, user.id]
          );
        return json(res, 200, pageFrom(req, rows.map(row => channel(row, user.id))));
      }

      // 用户自建频道：没有预设也能用。kind 固定 channel——不允许自建 preset。
      if (method === "POST" && path === "/api/v1/channels") {
        const input = await body(req);
        const name = typeof input.name === "string" ? input.name.trim() : "";
        const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
        if (!name || !prompt) return error(res, 400, "invalid_input", "name and prompt are required");

        // 档位配额：只算自己拥有的频道，订阅别人的不计入。
        const owned = ownedChannelCount(db, user.id);
        const quota = quotaError(user.tier, owned);
        if (quota) return error(res, 403, quota.code, quota.message);

        // 频道必须至少挂一个可用连接器（ADR 0018）；先判 id 合法性再判数量。
        const connectorProblem = (oldConnectorInput(input)||collectorProblem(input.collectorSkillIds??[],input.enabled!==false));
        if (connectorProblem) return error(res, 400, connectorProblem.code, connectorProblem.message);
        const schedule = validateSchedule(input.schedule);
        if (schedule === null) return error(res, 400, "invalid_input", "schedule must be { day: [\"HH:MM\", ...] } with day in mon..sun");

        const channelId = createChannel(db, user.id, {
          name,
          prompt,
          tone: typeof input.tone === "string" ? input.tone : "",
          schedule,
          collectorSkillIds: input.collectorSkillIds,
          enabled: input.enabled !== false,
          kind: "channel",
        });
        audit(user.id, "channel.create", "channel", channelId);
        return json(res, 201, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(channelId), user.id));
      }

      // 本人信息：含 tier、邮箱、头像 URL 与能力位；绝不含任何哈希。
      if (method === "GET" && path === "/api/v1/me") {
        return json(res, 200, publicProfile(db, user));
      }

      // 改昵称：只处理 name。成功返回与 GET /me 完全一致的对象。
      if (method === "PATCH" && path === "/api/v1/me") {
        const input = await body(req);
        const outcome = updateNickname(db, user.id, input.name);
        if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);
        audit(user.id, "user.nickname.update", "user", user.id, { name: outcome.name });
        return json(res, 200, publicProfile(db, { id: user.id }));
      }

      // 改密码：除了当前密码，还必须先过一次**邮箱验证码**（用户明确要求）。
      //
      // 只在拿到当前密码就能改密的话，任何拿到已登录设备的人都能改掉密码、
      // 进而把真正的机主锁在外面。多一道邮箱验证把「持有设备」和「持有账号」分开。
      if (method === "POST" && path === "/api/v1/me/password") {
        const input = await body(req);
        const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");

        const email = normalizeEmail(user.email || "");
        if (!email) return error(res, 400, "email_required", "该账号没有绑定邮箱，无法通过邮箱验证修改密码");

        const code = String(input.emailCode ?? input.email_code ?? "").trim();
        if (!code) return error(res, 400, "email_code_required", "请先获取邮箱验证码");
        const checked = verifyCode(db, { email, purpose: "change-password", code });
        if (!checked.ok) return error(res, 400, checked.code, checked.message);

        const outcome = changePassword(db, user.id, input, {
          keepTokenHash: bearer ? hashToken(bearer[1]) : null,
        });
        // 当前密码错时不要消费验证码：用户改对后还能用同一个码继续，不必重发。
        if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);

        consumeVerification(db, checked.recordId);
        audit(user.id, "user.password.change", "user", user.id, { revokedOtherSessions: outcome.revokedOtherSessions });
        return json(res, 200, { ok: true });
      }

      // 删头像：幂等，本来没有也算成功。
      if (method === "DELETE" && path === "/api/v1/me/avatar") {
        const outcome = clearAvatar(db, user.id);
        if (!outcome.ok) return error(res, outcome.status, outcome.code, outcome.message);
        if (outcome.previousPath) removeAvatar(outcome.previousPath);
        audit(user.id, "user.avatar.clear", "user", user.id);
        return json(res, 200, { avatarUrl: null });
      }

      // 头像上传：仅本人，multipart，限类型与大小。
      if (method === "POST" && path === "/api/v1/me/avatar") {
        let file;
        try {
          file = await multipartFile(req, "avatar");
        } catch (parseError) {
          return error(res, 400, "invalid_input", `无法解析上传内容：${parseError.message}`);
        }
        if (!file) return error(res, 400, "invalid_input", "avatar 字段缺失或有误");
        const saved = saveAvatar(user.id, file.buffer, {
          root: avatarRoot(),
          randomToken: crypto.randomUUID().slice(0, 8),
        });
        if (!saved.ok) return error(res, 400, saved.code, saved.message);
        // 换头像时清掉旧文件，避免磁盘越积越多。
        const previous = db.prepare("SELECT avatar_path FROM users WHERE id=?").get(user.id)?.avatar_path;
        if (previous && previous !== saved.path) removeAvatar(previous);
        db.prepare("UPDATE users SET avatar_path=? WHERE id=?").run(saved.path, user.id);
        audit(user.id, "user.avatar.update", "user", user.id);
        return json(res, 200, { avatarUrl: avatarUrlFor(user.id) });
      }

      // 只读配置：客户端要显示「时间按哪个时区解释」。
      if (method === "GET" && path === "/api/v1/settings") {
        const raw = settingRaw("timeZone", DEFAULT_TIME_ZONE);
        return json(res, 200, { timeZone: validTimeZone(raw) ? raw : DEFAULT_TIME_ZONE });
      }

      // 跨频道全量日报：一次取回，避免客户端按频道 fan-out。
      // ORDER BY 必须带 id 兜底——同一毫秒内 created_at 会打平，只按时间排序会重复/漏项。
      if (method === "GET" && path === "/api/v1/briefs") {
        const rows = listRows(
          `SELECT b.*, c.name AS channel_name, c.kind AS channel_kind
             FROM briefs b JOIN channels c ON c.id = b.channel_id
            WHERE ${VISIBLE_CHANNELS_SQL} AND ${VISIBLE_BRIEFS_SQL}
            ORDER BY b.created_at DESC, b.id DESC`,
          [user.id, user.id]
        );
        const page = pageFrom(req, rows);
        return json(res, 200, {
          ...page,
          items: page.items.map(row => ({ ...brief(row), channelName: row.channel_name, channelKind: row.channel_kind })),
        });
      }

      // 连接器枚举：只暴露 id/name/kind。绝不返回 config——里面可能含 headers 等凭证。
      if(method==="GET"&&path==="/api/v1/collector-skills")return json(res,200,pageFrom(req,listCollectorSkills(db)));
      if(method==="GET"&&path==="/api/v1/connectors")return json(res,200,pageFrom(req,[]));

      // 预设接口已下线：订阅是关系而不是类型，用 /channels/:id/subscribe 与 /channels/:id/fork。
      if (method === "GET" && path === "/api/v1/presets") {
        return error(res, 404, "presets_removed", "预设已移除；请用 GET /api/v1/channels?discover=1 发现可订阅频道，用 POST /api/v1/channels/:id/subscribe 订阅");
      }
      if (method === "POST" && /^\/api\/v1\/presets\/[^/]+\/instantiate$/.test(path)) {
        return error(res, 404, "presets_removed", "实例化已移除；订阅频道用 POST /api/v1/channels/:id/subscribe，fork 用 POST /api/v1/channels/:id/fork");
      }

      const subMatch = path.match(/^\/api\/v1\/channels\/([^/]+)\/subscribe$/);
      if (subMatch && method === "POST") {
        const input = await body(req);
        const color = normalizeSubscriptionColor(input.color ?? "");
        if (color === null) return error(res, 400, "invalid_input", `color must be at most ${SUBSCRIPTION_COLOR_MAX} characters`);
        try {
          const { subscription, created } = subscribeChannel(db, user.id, subMatch[1], color || "");
          audit(user.id, created ? "channel.subscribe" : "channel.subscribe.repeat", "channel", subMatch[1], { color: subscription.color });
          return json(res, created ? 201 : 200, { id: subscription.id, channelId: subscription.channel_id, color: subscription.color, createdAt: subscription.created_at, subscribed: true });
        } catch (e) {
          // 客户端要按 code 区分「不存在」「是别人的私有频道」与「自己的频道」三种原因。
          const status = e.code === "not_found" ? 404 : e.code === "not_published" ? 403 : 409;
          return error(res, status, e.code || "invalid_request", e.message);
        }
      }
      if (subMatch && method === "DELETE") {
        const removed = unsubscribeChannel(db, user.id, subMatch[1]);
        if (!removed) return error(res, 404, "not_found", "Subscription not found");
        audit(user.id, "channel.unsubscribe", "channel", subMatch[1]);
        return json(res, 200, { channelId: subMatch[1], subscribed: false });
      }
      if (subMatch && method === "PATCH") {
        const input = await body(req);
        const color = normalizeSubscriptionColor(input.color);
        if (color === undefined || color === null) return error(res, 400, "invalid_input", `color must be a string of at most ${SUBSCRIPTION_COLOR_MAX} characters`);
        // 只有颜色可写：其余字段一律忽略，避免订阅者以为自己改了频道配置。
        if (!updateSubscriptionColor(db, user.id, subMatch[1], color)) return error(res, 404, "not_found", "Subscription not found");
        audit(user.id, "channel.subscription.color", "channel", subMatch[1], { color });
        return json(res, 200, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(subMatch[1]), user.id));
      }

      const forkMatch = path.match(/^\/api\/v1\/channels\/([^/]+)\/fork$/);
      if (method === "POST" && forkMatch) {
        const input = await body(req);
        const migration=oldConnectorInput(input);if(migration)return error(res,400,migration.code,migration.message);
        try {
          const newId = forkChannel(db, user.id, forkMatch[1], {
            name: typeof input.name === "string" && input.name.trim() ? input.name.trim() : undefined,
          });
          audit(user.id, "channel.fork", "channel", newId, { sourceChannelId: forkMatch[1] });
          return json(res, 201, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(newId), user.id));
        } catch (e) {
          const status = e.status || (e.code === "not_found" ? 404 : 403);
          return error(res, status, e.code || "invalid_request", e.message);
        }
      }
      const cm = path.match(/^\/api\/v1\/channels\/([^/]+)$/);
      if (method === "GET" && cm) { const row = liveChannel(db, cm[1], user.id); return row ? json(res, 200, channel(row, user.id)) : error(res, 404, "not_found", "Channel not found"); }
      // 删除自己的频道：软删除，历史数据保留。
      if (method === "DELETE" && cm) {
        const row = db.prepare("SELECT id, name FROM channels WHERE id=? AND user_id=? AND deleted_at IS NULL").get(cm[1], user.id);
        if (!row) return error(res, 404, "not_found", "Channel not found");
        const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(row.id).c;
        if (active) return error(res, 409, "busy", `Channel has ${active} active run(s); wait or cancel first`);
        try {
          softDeleteChannel(db, row.id, { ownerId: user.id });
          audit(user.id, "channel.delete", "channel", row.id, { via: "mobile" });
          return json(res, 200, { id: row.id, deleted: true });
        } catch (e) {
          return error(res, e.status || 409, e.code || "busy", e.message);
        }
      }

      if (method === "PATCH" && cm) { const input = await body(req); const row = db.prepare("SELECT * FROM channels WHERE id=? AND deleted_at IS NULL").get(cm[1]); if (!row) return error(res, 404, "not_found", "Channel not found"); if (row.user_id !== user.id) return error(res, 403, "subscriber_read_only", "订阅者不能修改频道；请先 fork 成自己的频道"); if (db.prepare("SELECT count(*) AS c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(cm[1]).c) return error(res, 409, "busy", "Channel is not idle"); const fields = ["name", "prompt", "tone", "enabled"]; const sets = [], args = []; for (const key of fields) if (input[key] !== undefined) { sets.push(`${key}=?`); args.push(key === "enabled" ? (input[key] ? 1 : 0) : input[key]); } if (input.schedule !== undefined) {
    // 与 POST 共用同一套校验：形状、日期键、时刻范围都要过，否则越界值会从 PATCH 绕过。
    const schedule = validateSchedule(input.schedule);
    if (schedule === null) return error(res, 400, "invalid_input", "schedule must be { day: [\"HH:MM\", ...] } with day in mon..sun and time in 00:00-23:59");
    sets.push("schedule_json=?"); args.push(JSON.stringify(schedule));
  }
  const sourceProblem=oldConnectorInput(input);
  if(sourceProblem)return error(res,400,sourceProblem.code,sourceProblem.message);
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')return error(res,400,'invalid_input','enabled 必须是布尔值');
  if(input.collectorSkillIds!==undefined||input.enabled===true){
    const ids=input.collectorSkillIds??parseJson(row.collector_skill_ids_json,[]);
    const issue=collectorProblem(ids,input.enabled??Boolean(row.enabled));
    if(issue)return error(res,400,issue.code,issue.message);
    if(input.collectorSkillIds!==undefined){sets.push("collector_skill_ids_json=?","collection_paused_reason=?");args.push(JSON.stringify([...new Set(ids)]),ids.length?null:'collector_skill_required');}
  } if (sets.length) { sets.push("updated_at=?"); args.push(now(), cm[1], user.id); const changed=db.prepare(`UPDATE channels SET ${sets.join(",")} WHERE id=? AND user_id=? AND deleted_at IS NULL`).run(...args); if(!changed.changes)return error(res,403,'subscriber_read_only','频道归属已变化，当前账号不能修改；请刷新'); audit(user.id, "channel.update", "channel", cm[1], input); } return json(res, 200, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(cm[1]), user.id)); }
      // 订阅者与创建者读同一份日报：可见性按频道关系判断，不按 user_id。
      const briefs = path.match(/^\/api\/v1\/channels\/([^/]+)\/briefs$/);
      if (method === "GET" && briefs) {
        if (!liveChannel(db, briefs[1], user.id)) return error(res, 404, "not_found", "Channel not found");
        return json(res, 200, pageFrom(req, listRows("SELECT * FROM briefs WHERE channel_id=? AND deleted_at IS NULL ORDER BY created_at DESC", [briefs[1]]).map(brief)));
      }
      const run = path.match(/^\/api\/v1\/channels\/([^/]+)\/run$/);
      if (method === "POST" && run) {
        const c = db.prepare("SELECT id, user_id FROM channels WHERE id=? AND deleted_at IS NULL").get(run[1]);
        if (!c) return error(res, 404, "not_found", "Channel not found");
        // 订阅者只读：公开频道由服务端按创建者的时间表统一调度，订阅者不能手动追加运行。
        if (c.user_id !== user.id) return error(res, 403, "subscriber_read_only", "订阅者不能触发运行；服务端会按频道时间表统一产出");
        // 去重由 runEngine.start 的写事务保证，这里只按结果分支。
        const result = runEngine.start(c.id, "manual");
        if (result.rejected === "busy") return error(res, 409, "busy", `Channel already has ${result.active} active run(s)`);
        audit(user.id, "run.manual", "channel", c.id, result);
        return json(res, 202, result);
      }
      const runs = path.match(/^\/api\/v1\/channels\/([^/]+)\/runs$/); if (method === "GET" && runs) { if (!liveChannel(db, runs[1], user.id)) return error(res, 404, "not_found", "Channel not found"); return json(res, 200, pageFrom(req, listRows("SELECT * FROM runs WHERE channel_id=? ORDER BY created_at DESC", [runs[1]]).map(runDto))); }
      const runStatus = path.match(/^\/api\/v1\/runs\/([^/]+)$/); if (method === "GET" && runStatus) { const row = liveRun(db, runStatus[1], user.id); return row ? json(res, 200, runDto(row)) : error(res, 404, "not_found", "Run not found"); }
      const item = path.match(/^\/api\/v1\/briefs\/([^/]+)\/items\/([^/]+)$/); if (method === "GET" && item) { const row = db.prepare(`SELECT i.* FROM items i JOIN briefs b ON b.run_id=i.run_id JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND i.id=? AND ${VISIBLE_CHANNELS_SQL}`).get(item[1], item[2], user.id, user.id); if (!row) return error(res, 404, "not_found", "Item not found"); return json(res, 200, { id: row.id, title: row.title, url: row.url, publishedAt: row.published_at, metadata: parseJson(row.metadata_json, {}), content: await readFile(row.content_path, "utf8") }); }
      const briefMatch = path.match(/^\/api\/v1\/briefs\/([^/]+)$/); if (method === "GET" && briefMatch) { const row = liveBrief(db, briefMatch[1], user.id); return row ? json(res, 200, brief(row)) : error(res, 404, "not_found", "Brief not found"); }
      // Ask resolves a private user×brief conversation; legacy shared history is never returned.
      if ((path.includes('/ask') || path.startsWith('/api/v1/ask/')) && await askHttp(req,res,u,user)) return;
      if (method === "POST" && path === "/api/v1/follows") {
        const input = await body(req);

        const legacyProblem=oldConnectorInput(input);if(legacyProblem)return error(res,400,legacyProblem.code,legacyProblem.message);
        // 显式传了 collectorSkillIds 就先校验：既是「可用」也是「至少一个」（ADR 0018）。
        if (input.collectorSkillIds !== undefined) {
          const connectorProblem = collectorProblem(input.collectorSkillIds);
          if (connectorProblem) return error(res, 400, connectorProblem.code, connectorProblem.message);
        }

        if (input.sourceBriefId) {
          const source = liveBrief(db, input.sourceBriefId, user.id);
          if (!source) return error(res, 404, "not_found", "Source brief not found");
          // 从日报派生会继承父频道的连接器；父频道若没有可用来源（历史遗留），派生同样不成立。
          const inherited = db.prepare("SELECT collector_skill_ids_json FROM channels WHERE id=?").get(source.channel_id);
          if (input.collectorSkillIds === undefined) {
            let inheritedIds = [];
            try { inheritedIds = JSON.parse(inherited?.collector_skill_ids_json || "[]"); } catch { inheritedIds = []; }
            const connectorProblem = collectorProblem(inheritedIds);
            if (connectorProblem) return error(res, 400, connectorProblem.code, connectorProblem.message);
          }
          const id = createFollowFromBrief(db, user.id, input.sourceBriefId, input);
          audit(user.id, "follow.create", "channel", id, { sourceBriefId: input.sourceBriefId });
          return json(res, 201, { id, kind: "follow" });
        }
        if (!input.prompt) return error(res, 400, "invalid_input", "prompt is required");
        // 手动新建的跟踪同样要选来源，否则它永远产不出东西。
        const connectorProblem = (oldConnectorInput(input)||collectorProblem(input.collectorSkillIds??[],input.enabled!==false));
        if (connectorProblem) return error(res, 400, connectorProblem.code, connectorProblem.message);
        const id = createChannel(db, user.id, { ...input, name: input.name || "Follow", kind: "follow" });
        audit(user.id, "follow.create", "channel", id);
        return json(res, 201, { id, kind: "follow" });
      }
      const retry = path.match(/^\/api\/v1\/runs\/([^/]+)\/retry$/);
      if (method === "POST" && retry) {
        const owner = liveRun(db, retry[1], user.id);
        if (!owner) return error(res, 404, "not_found", "Run not found");
        const newRunId = createRetryRun(db, retry[1]);
        await runEngine.drain(1);
        // 不返回 drain 的内部结果：它是 Promise，未 await 会被序列化成 {}。
        return json(res, 202, { runId: newRunId, state: "queued" });
      }
      const resume = path.match(/^\/api\/v1\/runs\/([^/]+)\/resume$/);
      if (method === "POST" && resume) {
        const owner = liveRun(db, resume[1], user.id);
        if (!owner) return error(res, 404, "not_found", "Run not found");
        return json(res, 202, runEngine.resume(resume[1]));
      }
      const regenerate = path.match(/^\/api\/v1\/briefs\/([^/]+)\/regenerate$/);
      if (method === "POST" && regenerate) {
        const source = liveBrief(db, regenerate[1], user.id);
        if (!source) return error(res, 404, "not_found", "Brief not found");
        validateCollectorSkillIds(db,parseJson(db.prepare("SELECT collector_skill_ids_json FROM channels WHERE id=?").get(source.channel_id)?.collector_skill_ids_json,[]));
        const runId = createRun(db, source.channel_id, "regenerate");
        await runEngine.drain(1);
        return json(res, 202, { sourceBriefId: regenerate[1], runId, state: "queued" });
      }
      if (method === "GET" && path === "/api/v1/cursor") {
        const since = u.searchParams.get("since") || "1970-01-01T00:00:00.000Z";
        // 两个子查询都必须排除已删除频道，否则客户端会拿到找不到频道的孤儿数据。
        const briefs = listRows(
          `SELECT b.id,b.channel_id,b.run_id,b.sections_json,b.title,b.created_at FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE ${VISIBLE_CHANNELS_SQL} AND ${VISIBLE_BRIEFS_SQL} AND b.created_at>? ORDER BY b.created_at, b.id`,
          [user.id, user.id, since]
        ).map(row => ({ id: row.id, channelId: row.channel_id, title: row.title, connectors: briefConnectors(db, row), createdAt: row.created_at }));
        const channels = listRows(
          `SELECT c.id,c.user_id,c.name,c.enabled,c.published,c.updated_at FROM channels c WHERE ${VISIBLE_CHANNELS_SQL} AND c.updated_at>? ORDER BY c.updated_at`,
          [user.id, user.id, since]
        ).map(row => ({ id: row.id, name: row.name, enabled: Boolean(row.enabled), published: Boolean(row.published), creator: channelCreator(row), updatedAt: row.updated_at }));
        return json(res, 200, { briefs, channels });
      }
      return error(res, 404, "not_found", "Endpoint not found");
    } catch (e) {
      // 请求体无法解析是客户端错误，统一用 invalid_input，便于客户端按 code 分支。
      if (e instanceof InvalidBodyError) return error(res, 400, "invalid_input", e.message);
      return error(res, 400, "bad_request", e.message);
    }
  }

  if (path === "/admin" || path === "/admin/" || path.startsWith("/admin/")) {
    if (method === "POST") return adminPost(req, res, path, u);
    if (method === "GET") return adminGet(req, res, path, u);
    return error(res, 405, "method_not_allowed", "Method not allowed");
  }

  if (method === "GET" && (path === "/" || path.startsWith("/admin"))) {
    const user = adminAuth(req);
    if (!user) return redirect(res, loginUrl(), {}, 302);
    return html(res, 200, overviewPage(buildContext(db, { user })));
  }

  return error(res, 404, "not_found", "Endpoint not found");
}

createServer((req, res) => route(req, res).catch(e => {
  // 请求体无法解析属于客户端错误，不能兜成 500。
  if (e instanceof InvalidBodyError) return error(res, 400, "invalid_input", e.message);
  return error(res,e.status||500,e.code||"internal_error",e.message);
}))
  .listen(port, function () { console.log(JSON.stringify({ service: "reach-news", port, listeningPort: this.address().port })); });
