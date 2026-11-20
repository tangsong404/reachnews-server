import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { openDatabase, parseJson, now } from "./db.mjs";
import { createChannel, createFollowFromBrief, createRetryRun, createRun, hashToken, cursorPage, applyPendingChange, createUser, verifyCredentials, setPassword, hasAdminAccount } from "./domain.mjs";
import { makeRunEngine } from "./run-engine.mjs";
import { loginPage } from "./admin/layout.mjs";
import {
  buildContext,
  overviewPage, channelsPage, channelDetailPage,
  briefsPage, briefDetailPage,
  runsPage, runDetailPage,
  connectorsPage, providersPage, usersPage, presetsPage,
  pendingPage, auditPage, settingsPage,
} from "./admin/pages.mjs";

const db = openDatabase();
const port = Number(process.env.PORT || (process.argv.includes("--admin") ? 5101 : 5100));
const setting = (key, fallback) => { const row = db.prepare("SELECT value FROM admin_settings WHERE key=?").get(key); return row?.value === undefined ? fallback : Number(row.value) || fallback; };
const runEngine = makeRunEngine(db, { maxTotal: setting("maxTotal", 8), maxCollectors: setting("maxCollectors", 4) });

const json = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers }); res.end(JSON.stringify(body)); };
const error = (res, status, code, message) => json(res, status, { error: { code, message } });
const html = (res, status, markup, headers = {}) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", ...headers }); res.end(markup); };
async function body(req) { let value = ""; for await (const chunk of req) value += chunk; if (!value) return {}; try { return JSON.parse(value); } catch { throw new Error("invalid JSON"); } }
async function formBody(req) { let value = ""; for await (const chunk of req) value += chunk; return Object.fromEntries(new URLSearchParams(value)); }

function listRows(sql, args = []) { return db.prepare(sql).all(...args); }
function pageFrom(req, rows) { const u = new URL(req.url, "http://localhost"); return cursorPage(rows, u.searchParams.get("cursor"), u.searchParams.get("limit")); }

function channel(row) {
  if (!row) return null;
  const schedule = parseJson(row.schedule_json, {}); const connectorIds = parseJson(row.connector_ids_json, []);
  const last = db.prepare("SELECT created_at FROM briefs WHERE channel_id=? ORDER BY created_at DESC LIMIT 1").get(row.id);
  return { id: row.id, name: row.name, prompt: row.prompt, tone: row.tone, schedule, enabled: Boolean(row.enabled), connectorIds, lastBriefAt: last?.created_at || null, kind: row.kind, createdAt: row.created_at, updatedAt: row.updated_at };
}
function connector(row) { return row ? { id: row.id, name: row.name, kind: row.kind, config: parseJson(row.config_json, {}), enabled: Boolean(row.enabled), createdAt: row.created_at } : null; }
function brief(row) { return row ? { id: row.id, channelId: row.channel_id, title: row.title, sections: parseJson(row.sections_json, []), memorySummary: row.memory_summary, createdAt: row.created_at } : null; }
function runDto(row) { return row ? { id: row.id, state: row.state, trigger: row.trigger, startedAt: row.started_at, finishedAt: row.finished_at, missedReason: row.missed_reason, createdAt: row.created_at } : null; }
function audit(userId, action, entityType, entityId, payload = {}) { db.prepare("INSERT INTO audit_log(user_id,action,entity_type,entity_id,payload_json,created_at) VALUES(?,?,?,?,?,?)").run(userId, action, entityType, entityId, JSON.stringify(payload), now()); }
function safeProvider(row) { if (!row) return null; const cfg = parseJson(row.config_json, {}); return { id: row.id, name: row.name, kind: row.kind, enabled: Boolean(row.enabled), configured: Object.keys(cfg).length > 0, baseUrl: typeof cfg.baseUrl === "string" ? cfg.baseUrl : undefined, createdAt: row.created_at }; }

/* ------------------------------------------------------------ admin session */

function tokenFromCookie(req) {
  const cookie = req.headers.cookie || "";
  const raw = cookie.split(";").map(v => v.trim()).find(v => v.startsWith("reach_admin_session="));
  return raw ? raw.slice("reach_admin_session=".length) : null;
}
function bearerUser(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  if (!match) return null;
  return db.prepare("SELECT id,name FROM users WHERE token_hash=?").get(hashToken(match[1]));
}
function sessionUser(req) {
  const token = tokenFromCookie(req); if (!token) return null;
  const row = db.prepare("SELECT u.id,u.name FROM admin_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?").get(hashToken(token), now());
  return row ? { id: row.id, name: row.name, session: true } : null;
}
// 后台只认会话 Cookie；Bearer 仅用于 /admin/api/* 的脚本访问与手机端 API。
function adminAuth(req) { return sessionUser(req); }
const COOKIE_NAME = "reach_admin_session";
function sessionCookie(token, maxAge = 60 * 60 * 24 * 7) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}
function createAdminSession(userId) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .run(crypto.randomUUID(), userId, hashToken(token), new Date(Date.now() + 7 * 86400000).toISOString(), now());
  return token;
}
function clearAdminSession(req) {
  const token = tokenFromCookie(req);
  if (token) db.prepare("DELETE FROM admin_sessions WHERE token_hash=?").run(hashToken(token));
}
function redirect(res, location, headers = {}, status = 303) { res.writeHead(status, { location, ...headers }); res.end(); }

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

  const input = await formBody(req);

  if (path === "/admin/channels") {
    if (!input.name || !input.prompt || !input.userId) return backWith(res, "/admin/channels", "error", "名称、提示词和归属用户都是必填项");
    const id = createChannel(db, input.userId, { name: input.name, prompt: input.prompt, tone: input.tone || "" });
    audit(user.id, "channel.create", "channel", id);
    return backWith(res, "/admin/channels", "ok", "频道已创建");
  }

  const channelEdit = path.match(/^\/admin\/channels\/([^/]+)\/edit$/);
  if (channelEdit) {
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelEdit[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    if (db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(row.id).c) {
      return backWith(res, `/admin/channels/${row.id}`, "error", "运行进行中，频道暂不可编辑");
    }
    const schedule = {};
    for (const day of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]) {
      const value = (input[`sched_${day}`] || "").trim();
      if (!value) continue;
      schedule[day] = value.split(",").map(v => v.trim()).filter(v => /^\d{2}:\d{2}$/.test(v));
    }
    const ids = input.connectorIds ? [].concat(input.connectorIds) : [];
    db.prepare("UPDATE channels SET name=?, tone=?, prompt=?, enabled=?, schedule_json=?, connector_ids_json=?, updated_at=? WHERE id=?")
      .run(input.name || row.name, input.tone || "", input.prompt || row.prompt, input.enabled === "0" ? 0 : 1, JSON.stringify(schedule), JSON.stringify(ids), now(), row.id);
    audit(user.id, "channel.update", "channel", row.id);
    return backWith(res, `/admin/channels/${row.id}`, "ok", "配置已保存");
  }

  const channelRun = path.match(/^\/admin\/channels\/([^/]+)\/run$/);
  if (channelRun) {
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelRun[1]);
    if (!row) return backWith(res, "/admin/channels", "error", "频道不存在");
    const started = runEngine.start(row.id, "manual");
    audit(user.id, "run.manual", "channel", row.id, started);
    return backWith(res, `/admin/channels/${row.id}`, "ok", "已触发一期运行，稍后刷新查看状态");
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

  const regenerate = path.match(/^\/admin\/briefs\/([^/]+)\/regenerate$/);
  if (regenerate) {
    const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(regenerate[1]);
    if (!row) return backWith(res, "/admin/briefs", "error", "日报不存在");
    const runId = createRun(db, row.channel_id, "regenerate");
    runEngine.drain(1);
    audit(user.id, "brief.regenerate", "brief", row.id, { runId });
    return backWith(res, `/admin/channels/${row.channel_id}`, "ok", "已触发重新生成，将产出新的一期");
  }

  if (path === "/admin/connectors") {
    if (!input.name) return backWith(res, "/admin/connectors", "error", "名称必填");
    const id = crypto.randomUUID();
    const config = input.url ? { url: input.url } : {};
    db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(id, input.name, input.kind || "rss", JSON.stringify(config), now());
    audit(user.id, "connector.create", "connector", id);
    return backWith(res, "/admin/connectors", "ok", "连接器已添加");
  }

  if (path === "/admin/providers") {
    if (!input.name) return backWith(res, "/admin/providers", "error", "名称必填");
    const id = crypto.randomUUID();
    const config = input.baseUrl ? { baseUrl: input.baseUrl } : {};
    db.prepare("INSERT INTO model_providers(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(id, input.name, input.kind || "openai-compatible", JSON.stringify(config), now());
    audit(user.id, "provider.create", "provider", id);
    return backWith(res, "/admin/providers", "ok", "Provider 已登记");
  }

  if (path === "/admin/users") {
    const name = (input.name || "").trim();
    const password = input.password || "";
    if (!name) return backWith(res, "/admin/users", "error", "用户名必填");
    if (password.length < 8) return backWith(res, "/admin/users", "error", "密码至少 8 位");
    if (db.prepare("SELECT 1 FROM users WHERE name=?").get(name)) return backWith(res, "/admin/users", "error", "用户名已存在");
    const created = createUser(db, { name, password });
    // 手机端 Token 只在这里显示一次；后台登录用密码，不依赖该 Token。
    audit(user.id, "user.create", "user", created.id);
    const page = usersPage(buildContext(db, { user }), {
      ok: `账号 ${created.name} 已创建`,
      created: { name: created.name, token: created.token },
    });
    return html(res, 201, page);
  }

  if (path === "/admin/users/password") {
    const name = (input.name || "").trim();
    const password = input.password || "";
    if (password.length < 8) return backWith(res, "/admin/users", "error", "密码至少 8 位");
    const target = db.prepare("SELECT id FROM users WHERE name=? ORDER BY created_at LIMIT 1").get(name);
    if (!target) return backWith(res, "/admin/users", "error", "用户不存在");
    setPassword(db, target.id, password);
    // 重置密码后失效该用户全部旧会话。
    db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(target.id);
    audit(user.id, "user.password.reset", "user", target.id);
    return backWith(res, "/admin/users", "ok", "密码已重置，旧会话已失效");
  }

  if (path === "/admin/presets") {
    if (!input.name || !input.prompt) return backWith(res, "/admin/presets", "error", "名称和提示词必填");
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO presets(id,name,prompt,tone,schedule_json,connector_ids_json,created_at) VALUES(?,?,?,?,?,?,?)").run(id, input.name, input.prompt, input.tone || "", "{}", "[]", now());
    audit(user.id, "preset.create", "preset", id);
    return backWith(res, "/admin/presets", "ok", "预设已保存");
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

  if (path === "/admin/settings") {
    for (const [key, max] of [["maxTotal", 64], ["maxCollectors", 32]]) {
      const value = Math.max(1, Math.min(max, Number(input[key]) || 1));
      db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(key, String(value), now());
    }
    audit(user.id, "settings.update", "settings", "runtime");
    return backWith(res, "/admin/settings", "ok", "配置已保存，服务重启后生效");
  }

  return error(res, 404, "not_found", "Admin form endpoint not found");
}

async function adminGet(req, res, path, query) {
  if (path === "/admin/login") return html(res, 200, loginPage(query.searchParams.get("error") || "", { needsBootstrap: !hasAdminAccount(db) }));
  if (path === "/admin/logout") return redirect(res, "/admin/login");

  const user = requireAdmin(req, res);
  if (!user) return;

  const ctx = buildContext(db, { user });
  const { ok, bad } = flashFromQuery(query);
  const wrap = markup => html(res, 200, markup);

  if (path === "/" || path === "/admin" || path === "/admin/") return wrap(overviewPage(ctx));
  if (path === "/admin/channels") return wrap(channelsPage(ctx, { ok, bad }));
  if (path === "/admin/briefs") return wrap(briefsPage(ctx, { ok, bad }));
  if (path === "/admin/runs") return wrap(runsPage(ctx, { query: Object.fromEntries(query.searchParams) }));
  if (path === "/admin/connectors") return wrap(connectorsPage(ctx, { ok, bad }));
  if (path === "/admin/providers") return wrap(providersPage(ctx, { ok, bad }));
  if (path === "/admin/users") return wrap(usersPage(ctx, { ok, bad }));
  if (path === "/admin/presets") return wrap(presetsPage(ctx, { ok, bad }));
  if (path === "/admin/pending") return wrap(pendingPage(ctx, { ok, bad }));
  if (path === "/admin/audit") return wrap(auditPage(ctx));
  if (path === "/admin/settings") return wrap(settingsPage(ctx, { ok, bad }));

  const channelMatch = path.match(/^\/admin\/channels\/([^/]+)$/);
  if (channelMatch) {
    const row = db.prepare("SELECT * FROM channels WHERE id=?").get(channelMatch[1]);
    if (!row) return html(res, 404, loginPage("频道不存在").replace("登录管理后台", "找不到这个频道"));
    return wrap(channelDetailPage(ctx, { channel: row, ok, bad }));
  }

  const briefMatch = path.match(/^\/admin\/briefs\/([^/]+)$/);
  if (briefMatch) {
    const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefMatch[1]);
    if (!row) return html(res, 404, loginPage("日报不存在"));
    return wrap(briefDetailPage(ctx, { brief: row, ok, bad }));
  }

  const runMatch = path.match(/^\/admin\/runs\/([^/]+)$/);
  if (runMatch) {
    const row = db.prepare("SELECT * FROM runs WHERE id=?").get(runMatch[1]);
    if (!row) return html(res, 404, loginPage("运行不存在"));
    return wrap(runDetailPage(ctx, { run: row, ok, bad }));
  }

  return html(res, 404, loginPage("页面不存在"));
}

/* ------------------------------------------------------------------- router */

async function route(req, res) {
  const u = new URL(req.url, "http://localhost");
  const path = u.pathname;
  const method = req.method;

  if (method === "GET" && path === "/health") return json(res, 200, { ok: true, service: "reach-news", time: new Date().toISOString() });

  if (path === "/admin/login" && method === "POST") {
    const input = await formBody(req);
    const user = verifyCredentials(db, input.username || "", input.password || "");
    // 失败响应不区分「用户不存在」与「密码错误」，避免账号枚举。
    if (!user) return html(res, 401, loginPage("用户名或密码不正确"));
    const session = createAdminSession(user.id);
    audit(user.id, "admin.login", "user", user.id);
    return redirect(res, "/admin", { "set-cookie": sessionCookie(session) });
  }

  if (path.startsWith("/admin/api/")) {
    const admin = adminAuth(req);
    if (!admin) return error(res, 401, "unauthorized", "Admin session required");
    try {
      if (method === "GET" && path === "/admin/api/users") return json(res, 200, pageFrom(req, listRows("SELECT id,name,created_at AS createdAt FROM users ORDER BY created_at DESC")));
      if (method === "GET" && path === "/admin/api/channels") return json(res, 200, pageFrom(req, listRows("SELECT * FROM channels ORDER BY created_at DESC").map(channel)));
      if (method === "POST" && path === "/admin/api/channels") { const input = await body(req); if (!input.userId || !input.name || !input.prompt) return error(res, 400, "invalid_input", "userId, name and prompt are required"); const owner = db.prepare("SELECT id FROM users WHERE id=?").get(input.userId); if (!owner) return error(res, 404, "not_found", "User not found"); const id = createChannel(db, input.userId, input); audit(admin.id, "channel.create", "channel", id, input); return json(res, 201, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(id))); }
      if (method === "POST" && path === "/admin/api/users") {
        const input = await body(req);
        const name = (input.name || "").trim();
        const password = input.password || "";
        if (!name || password.length < 8) return error(res, 400, "invalid_input", "name and an 8+ character password are required");
        if (db.prepare("SELECT 1 FROM users WHERE name=?").get(name)) return error(res, 409, "conflict", "username already exists");
        const created = createUser(db, { name, password });
        audit(admin.id, "user.create", "user", created.id);
        return json(res, 201, { id: created.id, name: created.name, token: created.token, note: "token 仅用于手机 API，后台登录用密码" });
      }
      if (method === "GET" && path === "/admin/api/connectors") return json(res, 200, pageFrom(req, listRows("SELECT * FROM connectors ORDER BY created_at DESC").map(connector)));
      if (method === "POST" && path === "/admin/api/connectors") { const input = await body(req); if (!input.name || !input.kind) return error(res, 400, "invalid_input", "name and kind are required"); const connectorId = crypto.randomUUID(); db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(connectorId, input.name, input.kind, JSON.stringify(input.config || {}), now()); audit(admin.id, "connector.create", "connector", connectorId); return json(res, 201, connector(db.prepare("SELECT * FROM connectors WHERE id=?").get(connectorId))); }
      if (method === "GET" && path === "/admin/api/presets") return json(res, 200, pageFrom(req, listRows("SELECT * FROM presets ORDER BY created_at DESC").map(x => ({ id: x.id, name: x.name, prompt: x.prompt, tone: x.tone, schedule: parseJson(x.schedule_json, {}), connectorIds: parseJson(x.connector_ids_json, []) }))));
      if (method === "POST" && path === "/admin/api/presets") { const input = await body(req); if (!input.name || !input.prompt) return error(res, 400, "invalid_input", "name and prompt are required"); const presetId = crypto.randomUUID(); db.prepare("INSERT INTO presets(id,name,prompt,tone,schedule_json,connector_ids_json,created_at) VALUES(?,?,?,?,?,?,?)").run(presetId, input.name, input.prompt, input.tone || "", JSON.stringify(input.schedule || {}), JSON.stringify(input.connectorIds || []), now()); audit(admin.id, "preset.create", "preset", presetId); return json(res, 201, { id: presetId }); }
      if (method === "GET" && path === "/admin/api/providers") return json(res, 200, pageFrom(req, listRows("SELECT * FROM model_providers ORDER BY created_at DESC").map(safeProvider)));
      if (method === "POST" && path === "/admin/api/providers") { const input = await body(req); if (!input.name || !input.kind) return error(res, 400, "invalid_input", "name and kind are required"); const providerId = crypto.randomUUID(); db.prepare("INSERT INTO model_providers(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(providerId, input.name, input.kind, JSON.stringify(input.config || {}), now()); audit(admin.id, "provider.create", "provider", providerId); return json(res, 201, safeProvider(db.prepare("SELECT * FROM model_providers WHERE id=?").get(providerId))); }
      if (method === "GET" && path === "/admin/api/runs") return json(res, 200, pageFrom(req, listRows("SELECT r.*,c.name AS channelName FROM runs r JOIN channels c ON c.id=r.channel_id ORDER BY r.created_at DESC").map(row => ({ ...runDto(row), channelName: row.channelName }))));
      if (method === "GET" && path === "/admin/api/briefs") return json(res, 200, pageFrom(req, listRows("SELECT b.*,c.name AS channelName FROM briefs b JOIN channels c ON c.id=b.channel_id ORDER BY b.created_at DESC").map(row => ({ ...brief(row), channelName: row.channelName }))));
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
    } catch (e) { return error(res, 500, "internal_error", e.message); }
  }

  if (path.startsWith("/api/v1/")) {
    const user = bearerUser(req);
    if (!user) return error(res, 401, "unauthorized", "Bearer token required");
    try {
      if (method === "GET" && path === "/api/v1/channels") return json(res, 200, pageFrom(req, listRows("SELECT * FROM channels WHERE user_id=? ORDER BY created_at DESC", [user.id]).map(channel)));
      const cm = path.match(/^\/api\/v1\/channels\/([^/]+)$/);
      if (method === "GET" && cm) { const row = db.prepare("SELECT * FROM channels WHERE id=? AND user_id=?").get(cm[1], user.id); return row ? json(res, 200, channel(row)) : error(res, 404, "not_found", "Channel not found"); }
      if (method === "PATCH" && cm) { const input = await body(req); const row = db.prepare("SELECT * FROM channels WHERE id=? AND user_id=?").get(cm[1], user.id); if (!row) return error(res, 404, "not_found", "Channel not found"); if (db.prepare("SELECT count(*) AS c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(cm[1]).c) return error(res, 409, "busy", "Channel is not idle"); const fields = ["name", "prompt", "tone", "enabled"]; const sets = [], args = []; for (const key of fields) if (input[key] !== undefined) { sets.push(`${key}=?`); args.push(key === "enabled" ? (input[key] ? 1 : 0) : input[key]); } if (input.schedule) { sets.push("schedule_json=?"); args.push(JSON.stringify(input.schedule)); } if (input.connectorIds) { sets.push("connector_ids_json=?"); args.push(JSON.stringify(input.connectorIds)); } if (sets.length) { sets.push("updated_at=?"); args.push(now(), cm[1]); db.prepare(`UPDATE channels SET ${sets.join(",")} WHERE id=?`).run(...args); audit(user.id, "channel.update", "channel", cm[1], input); } return json(res, 200, channel(db.prepare("SELECT * FROM channels WHERE id=?").get(cm[1]))); }
      const briefs = path.match(/^\/api\/v1\/channels\/([^/]+)\/briefs$/); if (method === "GET" && briefs) { const owner = db.prepare("SELECT id FROM channels WHERE id=? AND user_id=?").get(briefs[1], user.id); if (!owner) return error(res, 404, "not_found", "Channel not found"); return json(res, 200, pageFrom(req, listRows("SELECT * FROM briefs WHERE channel_id=? ORDER BY created_at DESC", [briefs[1]]).map(brief))); }
      const run = path.match(/^\/api\/v1\/channels\/([^/]+)\/run$/);
      if (method === "POST" && run) { const c = db.prepare("SELECT id FROM channels WHERE id=? AND user_id=?").get(run[1], user.id); if (!c) return error(res, 404, "not_found", "Channel not found"); const result = runEngine.start(c.id, "manual"); audit(user.id, "run.manual", "channel", c.id, result); return json(res, 202, result); }
      const runs = path.match(/^\/api\/v1\/channels\/([^/]+)\/runs$/); if (method === "GET" && runs) { const owner = db.prepare("SELECT id FROM channels WHERE id=? AND user_id=?").get(runs[1], user.id); if (!owner) return error(res, 404, "not_found", "Channel not found"); return json(res, 200, pageFrom(req, listRows("SELECT * FROM runs WHERE channel_id=? ORDER BY created_at DESC", [runs[1]]).map(runDto))); }
      const runStatus = path.match(/^\/api\/v1\/runs\/([^/]+)$/); if (method === "GET" && runStatus) { const row = db.prepare("SELECT r.* FROM runs r JOIN channels c ON c.id=r.channel_id WHERE r.id=? AND c.user_id=?").get(runStatus[1], user.id); return row ? json(res, 200, runDto(row)) : error(res, 404, "not_found", "Run not found"); }
      const item = path.match(/^\/api\/v1\/briefs\/([^/]+)\/items\/([^/]+)$/); if (method === "GET" && item) { const row = db.prepare("SELECT i.* FROM items i JOIN briefs b ON b.run_id=i.run_id JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND i.id=? AND c.user_id=?").get(item[1], item[2], user.id); if (!row) return error(res, 404, "not_found", "Item not found"); return json(res, 200, { id: row.id, title: row.title, url: row.url, publishedAt: row.published_at, metadata: parseJson(row.metadata_json, {}), content: await readFile(row.content_path, "utf8") }); }
      const briefMatch = path.match(/^\/api\/v1\/briefs\/([^/]+)$/); if (method === "GET" && briefMatch) { const row = db.prepare("SELECT b.* FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND c.user_id=?").get(briefMatch[1], user.id); return row ? json(res, 200, brief(row)) : error(res, 404, "not_found", "Brief not found"); }
      const asks = path.match(/^\/api\/v1\/briefs\/([^/]+)\/ask$/); if (asks && (method === "GET" || method === "POST")) { const owner = db.prepare("SELECT s.id FROM sessions s JOIN briefs b ON b.id=s.brief_id JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND c.user_id=?").get(asks[1], user.id); if (!owner) return error(res, 404, "not_found", "Brief not found"); if (method === "POST") { const input = await body(req); if (!input.message) return error(res, 400, "invalid_input", "message is required"); db.prepare("INSERT INTO asks(id,session_id,role,message,created_at) VALUES(?,?,'user',?,?)").run(crypto.randomUUID(), owner.id, input.message, now()); const context = db.prepare("SELECT b.title,b.memory_summary FROM briefs b JOIN sessions s ON s.brief_id=b.id WHERE s.id=?").get(owner.id); const answer = `已基于「${context?.title || "本期 Brief"}」的归档摘要记录问题：${input.message}。当前可用摘要：${context?.memory_summary || "暂无摘要"}`; db.prepare("INSERT INTO asks(id,session_id,role,message,created_at) VALUES(?,?,'assistant',?,?)").run(crypto.randomUUID(), owner.id, answer, now()); return json(res, 201, { message: input.message, answer }); } return json(res, 200, pageFrom(req, listRows("SELECT id,role,message,created_at FROM asks WHERE session_id=? ORDER BY created_at", [owner.id]))); }
      if (method === "POST" && path === "/api/v1/follows") { const input = await body(req); if (input.sourceBriefId) { const id = createFollowFromBrief(db, user.id, input.sourceBriefId, input); audit(user.id, "follow.create", "channel", id, { sourceBriefId: input.sourceBriefId }); return json(res, 201, { id, kind: "follow" }); } if (!input.prompt) return error(res, 400, "invalid_input", "prompt is required"); const id = createChannel(db, user.id, { ...input, name: input.name || "Follow", kind: "follow" }); audit(user.id, "follow.create", "channel", id); return json(res, 201, { id, kind: "follow" }); }
      const retry = path.match(/^\/api\/v1\/runs\/([^/]+)\/retry$/); if (method === "POST" && retry) { const owner = db.prepare("SELECT r.id FROM runs r JOIN channels c ON c.id=r.channel_id WHERE r.id=? AND c.user_id=?").get(retry[1], user.id); if (!owner) return error(res, 404, "not_found", "Run not found"); const newRunId = createRetryRun(db, retry[1]); const result = runEngine.drain(1); return json(res, 202, { runId: newRunId, state: "queued", queued: result }); }
      const resume = path.match(/^\/api\/v1\/runs\/([^/]+)\/resume$/); if (method === "POST" && resume) { const owner = db.prepare("SELECT r.id FROM runs r JOIN channels c ON c.id=r.channel_id WHERE r.id=? AND c.user_id=?").get(resume[1], user.id); if (!owner) return error(res, 404, "not_found", "Run not found"); return json(res, 202, runEngine.resume(resume[1])); }
      const regenerate = path.match(/^\/api\/v1\/briefs\/([^/]+)\/regenerate$/); if (method === "POST" && regenerate) { const source = db.prepare("SELECT b.channel_id FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE b.id=? AND c.user_id=?").get(regenerate[1], user.id); if (!source) return error(res, 404, "not_found", "Brief not found"); const runId = createRun(db, source.channel_id, "regenerate"); runEngine.drain(1); return json(res, 202, { sourceBriefId: regenerate[1], runId, state: "queued" }); }
      if (method === "GET" && path === "/api/v1/cursor") { const since = u.searchParams.get("since") || "1970-01-01T00:00:00.000Z"; return json(res, 200, { briefs: listRows("SELECT b.id,b.channel_id,b.title,b.created_at FROM briefs b JOIN channels c ON c.id=b.channel_id WHERE c.user_id=? AND b.created_at>? ORDER BY b.created_at", [user.id, since]), channels: listRows("SELECT id,name,enabled,updated_at FROM channels WHERE user_id=? AND updated_at>? ORDER BY updated_at", [user.id, since]) }); }
      return error(res, 404, "not_found", "Endpoint not found");
    } catch (e) { return error(res, 400, "bad_request", e.message); }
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

createServer((req, res) => route(req, res).catch(e => error(res, 500, "internal_error", e.message)))
  .listen(port, () => console.log(JSON.stringify({ service: "reach-news", port })));
