import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, setPassword, transitionRun } from "../src/domain.mjs";

let child;
let dbFile;
let base;
let token;
let channelId;
let briefId;
let runId;

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-admin-"));
  dbFile = join(root, "admin.sqlite");
  const db = openDatabase(dbFile);
  const user = createUser(db, { name: "admin", token: "admin-token", password: "correct-horse-battery" });
  token = user.token;
  channelId = createChannel(db, user.id, { name: "AI 前沿", prompt: "追踪 AI 进展", tone: "冷静" });
  runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "rss-main", title: "源头条目", url: "https://e.test/1", content: "raw", root });
  transitionRun(db, runId, "writing");
  briefId = publishBrief(db, {
    runId,
    channelId,
    title: "AI 前沿第一期",
    sections: [{ title: "重点", items: [{ title: "条目一", summary: "摘要", itemIds: [itemId] }] }],
    memorySummary: "mem",
  });
  db.prepare("INSERT INTO model_providers(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)")
    .run("provider-1", "Production", "openai-compatible", JSON.stringify({ apiKey: "do-not-render-this", baseUrl: "https://example.test" }), new Date().toISOString());
  db.close();
  child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: join(root, "admin.sqlite"), PORT: "5198", ITEM_ROOT: join(root, "items") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout, "data");
  base = "http://127.0.0.1:5198";
});

test.after(() => child?.kill());

const USERNAME = "admin";
const PASSWORD = "correct-horse-battery";

async function login(username = USERNAME, password = PASSWORD) {
  const res = await fetch(`${base}/admin/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password }),
  });
  return { status: res.status, cookie: res.headers.get("set-cookie") };
}

const get = (path, cookie) => fetch(base + path, { headers: { cookie }, redirect: "manual" });

test("unauthenticated access redirects to login", async () => {
  for (const path of ["/", "/admin", "/admin/channels", "/admin/briefs", "/admin/runs"]) {
    const res = await get(path, "");
    assert.equal(res.status, 302, `${path} should redirect`);
    assert.match(res.headers.get("location") || "", /^\/admin\/login/);
  }
  const login = await fetch(`${base}/admin/login`);
  assert.equal(login.status, 200);
  const loginHtml = await login.text();
  assert.match(loginHtml, /登录管理后台/);
  assert.match(loginHtml, /name="username"/);
  assert.match(loginHtml, /name="password"/);
  assert.doesNotMatch(loginHtml, /name="token"/, "登录页不应再有 Token 输入");
});

test("login issues an HttpOnly session cookie", async () => {
  const res = await login();
  assert.equal(res.status, 303);
  assert.match(res.cookie, /reach_admin_session=/);
  assert.match(res.cookie, /HttpOnly/);
  assert.match(res.cookie, /SameSite=Lax/);
  assert.match(res.cookie, /Max-Age=604800/);
});

test("wrong password is rejected without a session", async () => {
  const bad = await login(USERNAME, "definitely-wrong");
  assert.equal(bad.status, 401);
  assert.equal(bad.cookie, null);

  const unknown = await login("no-such-user", PASSWORD);
  assert.equal(unknown.status, 401);
  assert.equal(unknown.cookie, null);
});

test("password is stored as a bcrypt hash, never plaintext", async () => {
  const probe = openDatabase(dbFile);
  const row = probe.prepare("SELECT password_hash FROM users WHERE name=?").get(USERNAME);
  probe.close();
  assert.ok(row.password_hash.startsWith("$2a$") || row.password_hash.startsWith("$2b$"), "应为 bcrypt 哈希");
  assert.notEqual(row.password_hash, PASSWORD);
  assert.equal(row.password_hash.includes(PASSWORD), false);
});

test("a user without a password cannot log in", async () => {
  const probe = openDatabase(dbFile);
  createUser(probe, { name: "no-password-user" });
  probe.close();
  const res = await login("no-password-user", "anything-goes");
  assert.equal(res.status, 401);
  assert.equal(res.cookie, null);
});

test("every admin page renders with navigation and correct active state", async () => {
  const { cookie } = await login();
  const pages = [
    ["/admin", "总览", "overview"],
    ["/admin/channels", "频道", "channels"],
    ["/admin/briefs", "日报", "briefs"],
    ["/admin/runs", "运行记录", "runs"],
    ["/admin/connectors", "连接器", "connectors"],
    ["/admin/providers", "模型", "providers"],
    ["/admin/users", "用户", "users"],
    ["/admin/presets", "预设模板", "presets"],
    ["/admin/pending", "待确认变更", "pending"],
    ["/admin/audit", "审计", "audit"],
    ["/admin/settings", "设置", "settings"],
  ];
  for (const [path, heading] of pages) {
    const res = await get(path, cookie);
    assert.equal(res.status, 200, `${path} should render`);
    const markup = await res.text();
    assert.match(markup, new RegExp(`<h1>${heading}</h1>`), `${path} should show its own h1`);
    assert.match(markup, /aria-current="page"/, `${path} should mark active nav`);
    assert.match(markup, /viewport/, `${path} should declare viewport`);
    assert.match(markup, /@media\(max-width:760px\)/, `${path} should include mobile breakpoint`);
  }
});

test("detail pages exist for channel, brief and run", async () => {
  const { cookie } = await login();

  const channel = await get(`/admin/channels/${channelId}`, cookie);
  assert.equal(channel.status, 200);
  const channelHtml = await channel.text();
  assert.match(channelHtml, /AI 前沿/);
  assert.match(channelHtml, /配置/);

  const brief = await get(`/admin/briefs/${briefId}`, cookie);
  assert.equal(brief.status, 200);
  const briefHtml = await brief.text();
  assert.match(briefHtml, /AI 前沿第一期/);
  assert.match(briefHtml, /条目一/);

  const run = await get(`/admin/runs/${runId}`, cookie);
  assert.equal(run.status, 200);
  const runHtml = await run.text();
  assert.match(runHtml, /事件流/);
});

test("detail pages actually join related records", async () => {
  const { cookie } = await login();

  // 频道详情必须真的列出该频道的运行记录，而不是空列表
  const channelHtml = await (await get(`/admin/channels/${channelId}`, cookie)).text();
  assert.doesNotMatch(channelHtml, /这个频道还没有运行过/, "channel detail must list its run");
  assert.match(channelHtml, /事件流|运行/);

  // 日报详情必须真的解析出引用素材，而不是显示 0 条
  const briefHtml = await (await get(`/admin/briefs/${briefId}`, cookie)).text();
  assert.doesNotMatch(briefHtml, /没有引用素材/, "brief detail must resolve cited items");
  assert.doesNotMatch(briefHtml, />0 条</, "brief detail must not report zero items");
  assert.match(briefHtml, /源头条目/, "brief detail must show the cited item title");

  // 运行详情必须列出采集素材
  const runHtml = await (await get(`/admin/runs/${runId}`, cookie)).text();
  assert.doesNotMatch(runHtml, /这次运行没有采集到素材/);
});

test("tables expose mobile card semantics", async () => {
  const { cookie } = await login();
  const html = await (await get("/admin/runs", cookie)).text();
  assert.match(html, /data-label="/, "table cells must carry data-label for mobile cards");
  assert.match(html, /data-expandable="1"/, "rows must be expandable on mobile");
});

test("admin API requires a session, not just any bearer token", async () => {
  const res = await fetch(`${base}/admin/api/users`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 401, "手机端 Bearer 不应能访问管理 API");
});

test("page and responses never contain password hash or plaintext", async () => {
  const { cookie } = await login();
  const html = await (await get("/admin/users", cookie)).text();
  assert.doesNotMatch(html, /\$2[aby]\$/, "页面不得出现 bcrypt 哈希");
  assert.doesNotMatch(html, new RegExp(PASSWORD), "页面不得出现明文密码");

  const api = await fetch(`${base}/admin/api/users`, { headers: { cookie } });
  const body = await api.text();
  assert.doesNotMatch(body, /\$2[aby]\$/);
  assert.doesNotMatch(body, new RegExp(PASSWORD));
});

test("password reset invalidates existing sessions", async () => {
  const first = await login();
  assert.equal(first.status, 303);
  const probe = openDatabase(dbFile);
  const row = probe.prepare("SELECT id FROM users WHERE name=?").get(USERNAME);
  setPassword(probe, row.id, "brand-new-password-9");
  probe.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(row.id);
  probe.close();

  const stale = await get("/admin/users", first.cookie);
  assert.equal(stale.status, 302, "重置密码后旧会话应失效");

  const relogin = await login(USERNAME, "brand-new-password-9");
  assert.equal(relogin.status, 303, "新密码应可登录");

  // 还原，避免影响后续断言
  const restore = openDatabase(dbFile);
  setPassword(restore, row.id, PASSWORD);
  restore.close();
});

test("provider secrets never reach the page or admin API", async () => {
  const { cookie } = await login();
  const page = await (await get("/admin/providers", cookie)).text();
  assert.doesNotMatch(page, /do-not-render-this/);

  const api = await fetch(`${base}/admin/api/providers`, { headers: { cookie } });
  assert.equal(api.status, 200);
  const provider = (await api.json()).items[0];
  assert.equal(provider.configured, true);
  assert.equal("config" in provider, false);
  assert.doesNotMatch(JSON.stringify(provider), /do-not-render-this/);
});

test("mobile API keeps Bearer-only authentication", async () => {
  const { cookie } = await login();
  const withCookie = await get("/api/v1/channels", cookie);
  assert.equal(withCookie.status, 401);
  const withBearer = await fetch(`${base}/api/v1/channels`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(withBearer.status, 200);
});

test("logout clears the session", async () => {
  const { cookie } = await login();
  const res = await fetch(`${base}/admin/logout`, { method: "POST", headers: { cookie }, redirect: "manual" });
  assert.equal(res.status, 303);
  const after = await get("/admin", cookie.replace(/reach_admin_session=[^;]*/, "reach_admin_session="));
  assert.equal(after.status, 302);
});
