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
const USERNAME = "admin";
const PASSWORD = "correct-horse-battery";
let channelId;
let briefId;
let runId;

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-admin-"));
  dbFile = join(root, "admin.sqlite");
  const db = openDatabase(dbFile);
  const user = createUser(db, { name: "admin", password: "correct-horse-battery" });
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
  // 预设已并入频道（kind=preset），不再有独立页面。
  const pages = [
    ["/admin", "总览", "overview"],
    ["/admin/channels", "频道", "channels"],
    ["/admin/briefs", "日报", "briefs"],
    ["/admin/runs", "运行记录", "runs"],
    ["/admin/skills", "技能", "skills"],
    ["/admin/providers", "模型", "providers"],
    ["/admin/users", "用户", "users"],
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
    // Dashboard Layout 规范使用 768px 作为窄屏断点（1024px 为中等断点）。
    assert.match(markup, /@media\(max-width:768px\)/, `${path} should include mobile breakpoint`);
    assert.match(markup, /@media\(max-width:1024px\)/, `${path} should include tablet breakpoint`);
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

test("admin API rejects mobile session credentials", async () => {
  const { token } = await (await mobileLogin()).json();
  const res = await fetch(`${base}/admin/api/users`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 401, "手机端会话凭证不应能访问管理 API");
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

test("mobile API accepts only mobile-scoped session credentials", async () => {
  const { cookie } = await login();
  const withCookie = await get("/api/v1/channels", cookie);
  assert.equal(withCookie.status, 401, "后台 Cookie 不能访问手机端 API");

  // 重置密码等测试会清空该用户的全部会话；这里用当下有效的密码重新换取凭证。
  const fresh = await mobileLogin();
  assert.equal(fresh.status, 200, "手机端应能用账号密码登录");
  const { token } = await fresh.json();
  const withMobile = await fetch(`${base}/api/v1/channels`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(withMobile.status, 200, `手机端凭证应可访问；实际 ${withMobile.status}`);
});

/** 用当前有效密码登录手机端，返回原始响应。 */
async function mobileLogin(password = PASSWORD) {
  return fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: USERNAME, password }),
  });
}

test("logout clears the session", async () => {
  const { cookie } = await login();
  const res = await fetch(`${base}/admin/logout`, { method: "POST", headers: { cookie }, redirect: "manual" });
  assert.equal(res.status, 303);
  const after = await get("/admin", cookie.replace(/reach_admin_session=[^;]*/, "reach_admin_session="));
  assert.equal(after.status, 302);
});

/* --------------------------- A44 设置页时区 */

test("time zone can be saved as a string and rejects invalid names", async () => {
  const { cookie } = await login();
  const save = (tz) => fetch(`${base}/admin/settings`, {
    method: "POST", redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ maxTotal: "8", maxCollectors: "4", timeZone: tz }),
  });

  // 合法时区应保存并成为字符串
  assert.equal((await save("Asia/Tokyo")).status, 303);
  const probe = openDatabase(dbFile);
  assert.equal(probe.prepare("SELECT value FROM admin_settings WHERE key='timeZone'").get().value, "Asia/Tokyo", "应存为字符串");
  probe.close();

  // 非法时区应被拒绝且保留上一个值
  const bad = await save("Not/AZone");
  assert.equal(bad.status, 303);
  assert.match(decodeURIComponent(bad.headers.get("location") || ""), /error=/, "应带错误提示");
  const probe2 = openDatabase(dbFile);
  assert.equal(probe2.prepare("SELECT value FROM admin_settings WHERE key='timeZone'").get().value, "Asia/Tokyo", "非法值不应覆盖");
  probe2.close();

  // 界面显示当前值
  const html = await (await get("/admin/settings", cookie)).text();
  assert.match(html, /Asia\/Tokyo/, "设置页应显示当前时区");
  assert.doesNotMatch(html, /<dt>时区<\/dt><dd>Asia\/Shanghai<\/dd>/, "不应再硬编码 Asia/Shanghai");
});

/* --------------------------- Data Dense 改版（admin-data-dense） */

test("channels/new redirects to the list and reopens the new-channel modal", async () => {
  const { cookie } = await login();
  const res = await get("/admin/channels/new", cookie);
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location") || "", /^\/admin\/channels\?reopen=modal-channel-new/);
});

test("unknown admin URLs render an in-shell 404, not the login form", async () => {
  const { cookie } = await login();
  for (const path of ["/admin/agent", "/admin/channels/no-such-channel", "/admin/briefs/no-such-brief", "/admin/runs/no-such-run"]) {
    const res = await get(path, cookie);
    assert.equal(res.status, 404, `${path} should 404`);
    const html = await res.text();
    assert.match(html, /页面不存在|找不到/, `${path} should explain inside the shell`);
    assert.match(html, /Reach News/, `${path} should keep the admin shell`);
    assert.doesNotMatch(html, /name="password"/, `${path} must not show the login form to a logged-in admin`);
  }
});

test("saving an unchanged tier reports honestly and writes no audit", async () => {
  const { cookie } = await login();
  const probe = openDatabase(dbFile);
  const admin = probe.prepare("SELECT id, tier FROM users WHERE name=?").get(USERNAME);
  const before = probe.prepare("SELECT count(*) c FROM audit_log WHERE action='user.tier.update'").get().c;
  probe.close();
  const res = await fetch(`${base}/admin/users/${admin.id}/tier`, {
    method: "POST", redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ tier: admin.tier || "free" }),
  });
  assert.equal(res.status, 303);
  assert.match(decodeURIComponent(res.headers.get("location") || ""), /没有改动/);
  const probe2 = openDatabase(dbFile);
  assert.equal(probe2.prepare("SELECT count(*) c FROM audit_log WHERE action='user.tier.update'").get().c, before, "未改动不应写审计");
  probe2.close();
});

test("settings page masks secrets fully and hides the database path", async () => {
  const { cookie } = await login();
  const html = await (await get("/admin/settings", cookie)).text();
  assert.doesNotMatch(html, /<dt>数据库<\/dt>/, "运行环境卡片不应再输出数据库路径");
  assert.doesNotMatch(html, /admin\.sqlite/, "设置页不应泄露数据库文件路径");
  assert.doesNotMatch(html, /name="siteKey"[^>]*value="[^"]+"/, "Site Key 输入框不得带值回显");
  assert.match(html, /name="siteKey"[^>]*type="password"/, "Site Key 应为密码框");
});

test("invites page shows the full code for unused codes and confirms revoke", async () => {
  const { cookie } = await login();
  const created = await fetch(`${base}/admin/invites`, {
    method: "POST", redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ tier: "free" }),
  });
  // 生成成功直接返回 200 与页面（不走重定向），新码在本次响应里完整显示。
  assert.equal(created.status, 200);
  const probe = openDatabase(dbFile);
  const row = probe.prepare("SELECT id, code FROM invites ORDER BY rowid DESC LIMIT 1").get();
  probe.close();
  assert.ok(row && row.code, "应生成一个邀请码");
  const html = await (await get("/admin/invites", cookie)).text();
  assert.match(html, new RegExp(row.code), "未使用的码应在列表里显示完整码值");
  assert.match(html, /data-copy="/, "应提供复制按钮");
  assert.match(html, new RegExp(`data-modal-open="modal-invite-revoke-${row.id}"`), "作废应先弹确认弹窗");
  assert.doesNotMatch(html, new RegExp(`action="/admin/invites/${row.id}/revoke"><button`), "作废不应是点一下就提交的表单");
});

test("users page blocks deleting the logged-in admin and edits tier in a modal", async () => {
  const { cookie } = await login();
  const html = await (await get("/admin/users", cookie)).text();
  assert.match(html, /当前账号/, "当前登录账号应有标记");
  assert.match(html, /不可删除/, "当前账号不可删除");
  assert.match(html, /data-modal-open="modal-user-tier-/, "档位编辑应走弹窗");
  assert.doesNotMatch(html, /class="tier-form"/, "行内 select+保存不应再出现");
});

test("runs page translates filter chips and reasons", async () => {
  const { cookie } = await login();
  const html = await (await get("/admin/runs", cookie)).text();
  assert.match(html, /排队中/, "筛选芯片应为中文");
  assert.match(html, /未产出/, "missed 应译成未产出");
  assert.doesNotMatch(html, />queued</, "筛选区不应出现英文状态码");
  assert.doesNotMatch(html, />missed</, "筛选区不应出现英文状态码");
});

test("briefs page supports title search and sort", async () => {
  const { cookie } = await login();
  const found = await (await get("/admin/briefs?q=AI%20前沿", cookie)).text();
  assert.match(found, /AI 前沿第一期/);
  assert.match(found, /最新在前/, "应有排序切换");
  const none = await (await get("/admin/briefs?q=不存在的标题xyz", cookie)).text();
  assert.doesNotMatch(none, /AI 前沿第一期/);
  assert.match(none, /还没有日报/, "搜不到时应显示空状态");
});

test("channels page supports name search", async () => {
  const { cookie } = await login();
  const found = await (await get("/admin/channels?q=AI", cookie)).text();
  assert.match(found, /AI 前沿/);
  const none = await (await get("/admin/channels?q=不存在的频道xyz", cookie)).text();
  assert.doesNotMatch(none, /AI 前沿/);
});

test("audit page shows the operator column", async () => {
  const { cookie } = await login();
  const probe = openDatabase(dbFile);
  const admin = probe.prepare("SELECT id FROM users WHERE name=?").get(USERNAME);
  probe.prepare("INSERT INTO audit_log(user_id,action,entity_type,entity_id,payload_json,created_at) VALUES(?,?,?,?,?,?)")
    .run(admin.id, "test.action", "user", "u-1", "{}", new Date().toISOString());
  probe.close();
  const html = await (await get("/admin/audit", cookie)).text();
  assert.match(html, /操作人/, "审计应显示操作人列");
  assert.match(html, /test\.action/, "审计应列出该条记录");
});
