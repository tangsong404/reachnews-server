import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { TEST_COLLECTORS } from "./helpers/collector-fixture.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";

let child, base, token, otherToken, channelId, briefId, itemId, dbPath;

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-contract-"));
  dbPath = join(root, "c.sqlite");
  const db = openDatabase(dbPath);
  const {seedCollectorSkills}=await import("./helpers/collector-fixture.mjs");seedCollectorSkills(db);
  const user = createUser(db, { name: "owner", password: "owner-secret" });
  const other = createUser(db, { name: "other", password: "other-secret" });
  // 父频道要挂真实连接器：从日报派生 follow 时会继承它，而空连接器的频道
  // 在新规则下不允许存在（ADR 0014）。connector id 取自代码清单，与服务启动时同步的一致。
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  channelId = createChannel(db, user.id, { name: "AI", prompt: "p", tone: "t", schedule: { mon: ["08:00"] }, collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  itemId = addItem(db, { runId, connectorId: "rss", title: "i1", url: "https://e.test/1", content: "raw-1", root });
  transitionRun(db, runId, "writing");
  briefId = publishBrief(db, { runId, channelId, title: "b1", sections: [{ title: "重点", items: [{ title: "i1", summary: "s", itemIds: [itemId] }] }], memorySummary: "mem" });
  db.close();
  child = spawn(process.execPath, ["src/server.mjs"], { cwd: process.cwd(), env: { ...process.env, DB_PATH: join(root, "c.sqlite"), PORT: "5311", ITEM_ROOT: join(root, "items") }, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  base = "http://127.0.0.1:5311";
  // 新的鉴权模型：用账号密码登录换取会话凭证。
  token = await loginAs("owner", "owner-secret");
  otherToken = await loginAs("other", "other-secret");
});

async function loginAs(username, password) {
  const res = await fetch(`${base}/api/v1/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (res.status !== 200) throw new Error(`login failed for ${username}: ${res.status}`);
  return (await res.json()).token;
}
test.after(() => child?.kill());

const auth = () => ({ authorization: `Bearer ${token}` });

/* ====================================================== 邀请码注册 */

/** 在服务进程已打开的同库上直接造一个邀请码（等价于管理员在后台点生成）。 */
async function makeInvite(tier) {
  const { openDatabase: open } = await import("../src/db.mjs");
  const { createInvite, ensureInviteTable } = await import("../src/invites.mjs");
  const db = open(process.env.DB_PATH || dbPath);
  ensureInviteTable(db);
  const invite = createInvite(db, { tier });
  db.close();
  return invite.code;
}

const registerBody = (overrides = {}) => ({
  nickname: "新人",
  email: "newbie@example.com",
  password: "password-123",
  passwordConfirm: "password-123",
  ...overrides,
});

test("A2 注册成功直接返回会话凭证，邀请码立即失效", async () => {
  const code = await makeInvite("free");
  const res = await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ inviteCode: code })),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.ok(body.token, "注册必须直接给会话凭证");
  assert.ok(body.expiresAt);
  assert.equal(body.user.tier, "free", "档位来自邀请码");
  assert.equal(body.user.email, "newbie@example.com");
  assert.equal(body.capabilities.channelLimit, 1);
  assert.equal(body.capabilities.briefImages, false, "free 没有日报配图");

  // 同一码再用必须失败
  const again = await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "新人2", email: "newbie2@example.com", inviteCode: code })),
  });
  assert.equal(again.status, 400);
  assert.equal((await again.json()).error.code, "invite_used");
});

test("A3 校验失败不消耗邀请码", async () => {
  const code = await makeInvite("free");
  const bad = await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ passwordConfirm: "different-123", inviteCode: code })),
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "password_mismatch");

  // 同一个码换个正常请求仍可用
  const good = await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "校验后", email: "after@example.com", inviteCode: code })),
  });
  assert.equal(good.status, 201, "失败的注册不能把码烧掉");
});

test("A4 注册后可用邮箱或昵称登录", async () => {
  const code = await makeInvite("pro");
  await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "邮箱用户", email: "mail@example.com", inviteCode: code })),
  });

  for (const identifier of ["mail@example.com", "邮箱用户"]) {
    const res = await fetch(`${base}/api/v1/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: identifier, password: "password-123" }),
    });
    assert.equal(res.status, 200, `用 ${identifier} 应当能登录`);
    assert.equal((await res.json()).user.tier, "pro");
  }
});

test("A9 /me 含档位与能力位且不含哈希", async () => {
  const code = await makeInvite("free");
  const reg = await (await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "信息用户", email: "profile@example.com", inviteCode: code })),
  })).json();

  const me = await fetch(`${base}/api/v1/me`, { headers: { authorization: `Bearer ${reg.token}` } });
  assert.equal(me.status, 200);
  const profile = await me.json();
  assert.equal(profile.tier, "free");
  assert.equal(profile.email, "profile@example.com");
  assert.equal(profile.capabilities.ask, true, "free 也有 Ask");
  assert.equal(profile.capabilities.briefImages, false);
  const raw = JSON.stringify(profile);
  assert.doesNotMatch(raw, /password_hash|token_hash/i, "不得泄露任何哈希");
});

test("A6 free 用户建第 2 个频道被配额拒绝", async () => {
  const code = await makeInvite("free");
  const reg = await (await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "配额用户", email: "quota@example.com", inviteCode: code })),
  })).json();
  const headers = { authorization: `Bearer ${reg.token}`, "content-type": "application/json" };
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const collectorSkillIds = [TEST_COLLECTORS[0].id];

  const first = await fetch(`${base}/api/v1/channels`, { method: "POST", headers, body: JSON.stringify({ name: "第一", prompt: "p", collectorSkillIds }) });
  assert.equal(first.status, 201);

  const second = await fetch(`${base}/api/v1/channels`, { method: "POST", headers, body: JSON.stringify({ name: "第二", prompt: "p", collectorSkillIds }) });
  assert.equal(second.status, 403);
  const err = await second.json();
  assert.equal(err.error.code, "channel_quota_exceeded");
  assert.match(err.error.message, /最多拥有 1 个频道/);
});

test("A8 头像：未设置 404，上传后可读取，非图片被拒", async () => {
  const code = await makeInvite("free");
  const reg = await (await fetch(`${base}/api/v1/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(registerBody({ nickname: "头像用户", email: "avatar@example.com", inviteCode: code })),
  })).json();
  const authHeader = { authorization: `Bearer ${reg.token}` };

  const missing = await fetch(`${base}/api/v1/users/${reg.user.id}/avatar`);
  assert.equal(missing.status, 404, "没头像要 404，不是 500");

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(56, 0)]);
  const form = new FormData();
  form.append("avatar", new Blob([png], { type: "image/png" }), "me.png");
  const uploaded = await fetch(`${base}/api/v1/me/avatar`, { method: "POST", headers: authHeader, body: form });
  assert.equal(uploaded.status, 200);

  const read = await fetch(`${base}/api/v1/users/${reg.user.id}/avatar`);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("content-type"), "image/png");

  const notImage = new FormData();
  notImage.append("avatar", new Blob([Buffer.from("plain text")], { type: "image/png" }), "fake.png");
  const rejected = await fetch(`${base}/api/v1/me/avatar`, { method: "POST", headers: authHeader, body: notImage });
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).error.code, "avatar_unsupported_type");
});
const otherAuthHeader = () => ({ authorization: `Bearer ${otherToken}` });
const get = async (path, headers = auth()) => { const r = await fetch(base + path, { headers }); return { status: r.status, body: await r.json() }; };

test("list endpoints use cursor pagination shape and RFC3339 timestamps", async () => {
  const channels = await get("/api/v1/channels");
  assert.equal(channels.status, 200);
  assert.ok(Array.isArray(channels.body.items));
  assert.ok("nextCursor" in channels.body);
  const ch = channels.body.items[0];
  assert.match(ch.createdAt, RFC3339);
  assert.ok(Array.isArray(ch.collectorSkillIds));
  assert.equal(typeof ch.enabled, "boolean");
  assert.ok("lastBriefAt" in ch);

  const briefs = await get(`/api/v1/channels/${channelId}/briefs`);
  assert.equal(briefs.status, 200);
  assert.equal(briefs.body.items.length, 1);
  assert.match(briefs.body.items[0].createdAt, RFC3339);

  const paged = await get("/api/v1/channels?limit=1");
  assert.equal(paged.body.items.length, 1);
});

test("channel detail exposes prompt, tone, schedule and connectors", async () => {
  const { status, body } = await get(`/api/v1/channels/${channelId}`);
  assert.equal(status, 200);
  assert.equal(body.prompt, "p");
  assert.equal(body.tone, "t");
  assert.deepEqual(body.schedule, { mon: ["08:00"] });
  // 频道必须至少挂一个可用连接器（ADR 0014），detail 也要把它展开成 connectors。
  assert.ok(body.collectorSkillIds.length >= 1, "频道应至少有一个连接器");
  assert.equal(body.collectorSkills.length, body.collectorSkillIds.length);
  assert.equal(typeof body.collectorSkills[0].name, "string");
});

test("brief detail returns structured sections with itemIds", async () => {
  const { status, body } = await get(`/api/v1/briefs/${briefId}`);
  assert.equal(status, 200);
  assert.equal(body.title, "b1");
  assert.equal(body.sections[0].items[0].itemIds[0], itemId);
  assert.match(body.createdAt, RFC3339);
});

test("item endpoint returns raw evidence not stored in list payload", async () => {
  const list = await get(`/api/v1/briefs/${briefId}`);
  assert.equal(JSON.stringify(list.body).includes("raw-1"), false);
  const { status, body } = await get(`/api/v1/briefs/${briefId}/items/${itemId}`);
  assert.equal(status, 200);
  assert.equal(body.content, "raw-1");
});

test("ask durably accepts private messages and paginates history without a fake answer", async () => {
  const post = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ message: "why?", requestId: "contract-ask-1" }) });
  assert.equal(post.status, 202);
  const accepted = await post.json();
  assert.equal(accepted.message.text, "why?");
  assert.ok(accepted.conversation.id);
  assert.ok(accepted.execution.id);
  assert.equal(accepted.answer, undefined);
  const history = await get(`/api/v1/briefs/${briefId}/ask`);
  assert.equal(history.status, 200);
  assert.ok(history.body.messages.some(m => m.text === "why?" && m.role === "user"));
  assert.ok("nextMessageSeq" in history.body);
  const bad = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({}) });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_message");
});

test("run creation, status polling and run history", async () => {
  const created = await fetch(`${base}/api/v1/channels/${channelId}/run`, { method: "POST", headers: auth() });
  assert.equal(created.status, 202);
  const { runId, state } = await created.json();
  assert.ok(runId);
  assert.ok(typeof state === "string");
  const status = await get(`/api/v1/runs/${runId}`);
  assert.equal(status.status, 200);
  assert.equal(status.body.id, runId);
  assert.match(status.body.createdAt, RFC3339);
  const history = await get(`/api/v1/channels/${channelId}/runs`);
  assert.equal(history.status, 200);
  assert.ok(history.body.items.some(r => r.id === runId));
});

test("patch channel rejects while a run is active and accepts when idle", async () => {
  // 运行可能在毫秒级结束，因此用「手工插入一条 queued 运行」制造确定的忙碌状态，
  // 而不是依赖一次真实运行的时序。
  const probe = openDatabase(dbPath);
  createRun(probe, channelId);
  probe.close();
  const busy = await fetch(`${base}/api/v1/channels/${channelId}`, { method: "PATCH", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ name: "next" }) });
  assert.equal(busy.status, 409, "有未结束运行时必须拒绝修改");
  assert.equal((await busy.json()).error.code, "busy");
});

test("follow creation from a brief inherits source configuration", async () => {
  const res = await fetch(`${base}/api/v1/follows`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ sourceBriefId: briefId, name: "Follow AI" }) });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  const detail = await get(`/api/v1/channels/${id}`);
  assert.equal(detail.body.kind, "follow");
  assert.equal(detail.body.prompt, "p");
});

test("cursor endpoint returns changes since timestamp", async () => {
  const { status, body } = await get("/api/v1/cursor?since=1970-01-01T00:00:00.000Z");
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.briefs));
  assert.ok(Array.isArray(body.channels));
  assert.ok(body.briefs.some(b => b.id === briefId));
});

test("bearer auth isolates users and shapes errors", async () => {
  const foreign = await get(`/api/v1/briefs/${briefId}`, { authorization: `Bearer ${otherToken}` });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.error.code, "not_found");
  const noToken = await get("/api/v1/channels", {});
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.error.code, "unauthorized");
  const unknown = await get("/api/v1/nope");
  assert.equal(unknown.status, 404);
});

/* ------------------------------------- A29/A30/A31 账号密码鉴权模型 */

test("login endpoint issues a scoped session credential", async () => {
  const res = await fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-secret" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.token, "string");
  assert.ok(body.token.length > 20, "凭证应足够长");
  assert.equal(body.user.name, "owner");
  const expires = Date.parse(body.expiresAt);
  assert.ok(Number.isFinite(expires), "应返回明确的过期时间");
  assert.ok(expires > Date.now(), "过期时间应在未来");
});

test("wrong credentials return one identical 401", async () => {
  const missing = await fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "no-such-user", password: "whatever-1" }),
  });
  const wrongPw = await fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "definitely-wrong" }),
  });
  assert.equal(missing.status, 401);
  assert.equal(wrongPw.status, 401);
  const a = await missing.json();
  const b = await wrongPw.json();
  assert.deepEqual(a, b, "两种情况响应必须完全一致，避免账号枚举");
  assert.doesNotMatch(JSON.stringify(a), /not found|不属于|不存在/i);
});

test("session credential is required on every api v1 endpoint", async () => {
  const noAuth = await fetch(`${base}/api/v1/channels`);
  assert.equal(noAuth.status, 401);
  const badAuth = await fetch(`${base}/api/v1/channels`, { headers: { authorization: "Bearer not-a-real-session" } });
  assert.equal(badAuth.status, 401);
});

test("logout invalidates the credential immediately", async () => {
  const login = await fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-secret" }),
  });
  const { token } = await login.json();
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${base}/api/v1/channels`, { headers })).status, 200);

  const out = await fetch(`${base}/api/v1/logout`, { method: "POST", headers });
  assert.equal(out.status, 200);
  assert.equal((await fetch(`${base}/api/v1/channels`, { headers })).status, 401, "注销后凭证应失效");
});

test("admin session and mobile credential are not interchangeable", async () => {
  const mobile = await fetch(`${base}/api/v1/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-secret" }),
  });
  const { token } = await mobile.json();

  // 手机端凭证不能访问后台
  const admin = await fetch(`${base}/admin/users`, { headers: { cookie: `reach_admin_session=${token}` }, redirect: "manual" });
  assert.equal(admin.status, 302, "手机端凭证不能访问后台页面");

  // 手机端凭证也不能访问管理 API
  const adminApi = await fetch(`${base}/admin/api/users`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(adminApi.status, 401);
});

test("no long-lived token exists anywhere in the api", async () => {
  // 创建用户不再返回 token
  const created = await fetch(`${base}/admin/api/users`, {
    method: "POST",
    headers: { cookie: await adminCookie(), "content-type": "application/json" },
    body: JSON.stringify({ name: "brand-new-user", password: "brand-new-pass-1" }),
  });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.equal("token" in body, false, "创建用户不应再签发 token");
  assert.equal(typeof body.id, "string");
});

/** 取一个后台管理员会话 Cookie（owner 已设密码）。 */
async function adminCookie() {
  const res = await fetch(`${base}/admin/login`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "owner", password: "owner-secret" }),
  });
  return res.headers.get("set-cookie").split(";")[0];
}

/* ------------------- 软删除频道不得从任何 api v1 端点泄露 */

test("soft-deleted channel is 404 from every channel endpoint", async () => {
  const { softDeleteChannel } = await import("../src/domain.mjs");
  const probe = openDatabase(dbPath);
  const doomed = createChannel(probe, probe.prepare("SELECT id FROM users WHERE name=?").get("owner").id, { name: "doomed", prompt: "p" });
  probe.close();

  const before = await get(`/api/v1/channels/${doomed}`);
  assert.equal(before.status, 200, "删除前详情应可取");

  const probe2 = openDatabase(dbPath);
  softDeleteChannel(probe2, doomed);
  probe2.close();

  // 详情、日报、运行、修改、触发 全部应 404
  for (const [label, res] of [
    ["详情", await get(`/api/v1/channels/${doomed}`)],
    ["日报列表", await get(`/api/v1/channels/${doomed}/briefs`)],
    ["运行列表", await get(`/api/v1/channels/${doomed}/runs`)],
    ["修改", await (async () => { const r = await fetch(base + `/api/v1/channels/${doomed}`, { method: "PATCH", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ name: "renamed" }) }); return { status: r.status }; })()],
    ["触发运行", await (async () => { const r = await fetch(base + `/api/v1/channels/${doomed}/run`, { method: "POST", headers: auth() }); return { status: r.status }; })()],
  ]) {
    assert.equal(res.status, 404, `已删除频道的${label}应为 404`);
  }

  // 列表与 cursor 都不应再出现
  const list = await get("/api/v1/channels");
  assert.ok(!list.body.items.some(c => c.id === doomed), "列表不应包含已删除频道");
  const cursor = await get("/api/v1/cursor?since=1970-01-01T00:00:00.000Z");
  assert.ok(!cursor.body.channels.some(c => c.id === doomed), "cursor 不应推回已删除频道");
});

/* --------------------------- 前端需求清单 A32–A39 */

test("A32 cursor never leaks deleted channel briefs", async () => {
  const { softDeleteChannel } = await import("../src/domain.mjs");
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const doomed = createChannel(probe, owner, { name: "cursor-doomed", prompt: "p" });
  const r = createRun(probe, doomed); transitionRun(probe, r, "collecting");
  transitionRun(probe, r, "writing");
  publishBrief(probe, { runId: r, channelId: doomed, title: "已删频道的日报", sections: [] });
  softDeleteChannel(probe, doomed);
  probe.close();

  const cursor = await get("/api/v1/cursor?since=1970-01-01T00:00:00.000Z");
  assert.equal(cursor.status, 200);
  assert.ok(!cursor.body.channels.some(c => c.id === doomed), "cursor.channels 不应含已删频道");
  assert.ok(!cursor.body.briefs.some(b => b.channelId === doomed), "cursor.briefs 不应含已删频道的日报");
  // 字段风格统一：camelCase + 布尔
  for (const c of cursor.body.channels) assert.equal(typeof c.enabled, "boolean", "enabled 应为布尔");
});

test("A33 subscriptions: published channel is shared, subscriber cannot write, fork copies config", async () => {
  const { dueChannels } = await import("../src/scheduler.mjs");
  const { openDatabase } = await import("../src/db.mjs");
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const schedule = { mon: ["08:00"] };
  // 已公开、已启用的频道：共享给订阅者，由服务端统一调度。
  const sharedId = createChannel(probe, owner, { name: "安全频道", prompt: "安全动态", tone: "直接", schedule, published: true,collectorSkillIds:[TEST_COLLECTORS[0].id] });
  probe.close();

  // 公开频道照常参与调度（订阅人数不产生额外运行）。
  // 2026-11-16T00:00:00Z = 上海时间周一 08:00。
  const due = dueChannels(openDatabase(dbPath), new Date("2026-11-16T00:00:00.000Z")).map(c => c.id);
  assert.ok(due.includes(sharedId), "公开频道应参与调度");

  // 预设接口已下线。
  assert.equal((await get("/api/v1/presets")).status, 404, "预设列表应已下线");

  // 订阅者是另一个用户：other 订阅 owner 的公开频道。
  const subscriber = { ...otherAuthHeader(), "content-type": "application/json" };

  // 可发现：discover=1 列出已公开频道，并带着订阅状态。
  const discover = await get("/api/v1/channels?discover=1", otherAuthHeader());
  assert.equal(discover.status, 200);
  const found = discover.body.items.find(c => c.id === sharedId);
  assert.ok(found, "应能在可订阅列表里找到公开频道");
  assert.equal(found.subscribed, false, "还没订阅");
  assert.equal(found.published, true);

  // 订阅。
  const sub = await fetch(base + `/api/v1/channels/${sharedId}/subscribe`, {
    method: "POST", headers: subscriber, body: JSON.stringify({ color: "#ff8800" }),
  });
  assert.equal(sub.status, 201);
  const subscription = await sub.json();
  assert.equal(subscription.color, "#ff8800");

  // 重复订阅幂等：返回 200 且不造第二条。
  const again = await fetch(base + `/api/v1/channels/${sharedId}/subscribe`, {
    method: "POST", headers: subscriber, body: "{}",
  });
  assert.equal(again.status, 200, "重复订阅应幂等");
  assert.equal((await again.json()).id, subscription.id, "应返回同一条订阅");

  // 订阅后默认列表里能看到，并带订阅标识与颜色。
  const mine = await get("/api/v1/channels", otherAuthHeader());
  const listed = mine.body.items.find(c => c.id === sharedId);
  assert.ok(listed, "订阅后应出现在自己的列表里");
  assert.equal(listed.owner, "subscriber");
  assert.equal(listed.subscribed, true);
  assert.equal(listed.subscriptionColor, "#ff8800");
  assert.equal(listed.prompt, "安全动态", "读得到共享配置");

  // 订阅者只读：不能改、不能触发运行、不能删除。
  assert.equal((await fetch(base + `/api/v1/channels/${sharedId}`, {
    method: "PATCH", headers: subscriber, body: JSON.stringify({ name: "hacked" }),
  })).status, 403, "订阅者不能 PATCH");
  assert.equal((await fetch(base + `/api/v1/channels/${sharedId}/run`, { method: "POST", headers: otherAuthHeader() })).status, 403, "订阅者不能触发运行");

  // 只能改颜色，其余字段被忽略。
  const recolor = await fetch(base + `/api/v1/channels/${sharedId}/subscribe`, {
    method: "PATCH", headers: subscriber,
    body: JSON.stringify({ color: "#00aaff", prompt: "改写提示词", schedule: { mon: ["09:00"] } }),
  });
  assert.equal(recolor.status, 200);
  const recolored = await recolor.json();
  assert.equal(recolored.subscriptionColor, "#00aaff");
  assert.equal(recolored.prompt, "安全动态", "订阅者不能改提示词");
  assert.deepEqual(recolored.schedule, schedule, "订阅者不能改时间表");

  // fork：复制配置成自己的频道，并自动取消原订阅。
  const fork = await fetch(base + `/api/v1/channels/${sharedId}/fork`, {
    method: "POST", headers: subscriber, body: "{}",
  });
  assert.equal(fork.status, 201);
  const forked = await fork.json();
  assert.equal(forked.kind, "channel", "fork 得到自己的普通频道");
  assert.equal(forked.prompt, "安全动态", "复制提示词");
  assert.equal(forked.tone, "直接", "复制口吻");
  assert.deepEqual(forked.schedule, schedule, "复制时间表");
  assert.equal(forked.owner, "creator", "fork 后是自己的频道");
  assert.equal(forked.subscribed, false, "fork 后不再订阅");
  assert.equal((await get(`/api/v1/channels/${sharedId}`, otherAuthHeader())).status, 404, "取消订阅后原频道立即不可见");
});

test("A33c unpublishing hides the channel from subscribers but keeps the relation", async () => {
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const chId = createChannel(probe, owner, { name: "会取消公开的频道", prompt: "p", published: true });
  probe.close();

  const sub = { ...otherAuthHeader(), "content-type": "application/json" };
  assert.equal((await fetch(base + `/api/v1/channels/${chId}/subscribe`, { method: "POST", headers: sub, body: "{}" })).status, 201);
  assert.equal((await get(`/api/v1/channels/${chId}`, otherAuthHeader())).status, 200, "公开时订阅者可见");

  // 管理员取消公开。
  const off = await fetch(base + `/admin/channels/${chId}/publish`, {
    method: "POST",
    headers: { cookie: await adminCookie(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ published: "0" }),
    redirect: "manual",
  });
  assert.equal(off.status, 303);

  assert.equal((await get(`/api/v1/channels/${chId}`, otherAuthHeader())).status, 404, "取消公开后订阅者立即不可见");
  const mine = await get("/api/v1/channels", otherAuthHeader());
  assert.ok(!mine.body.items.some(c => c.id === chId), "取消公开后不出现在订阅者列表");
  const cursor = await get("/api/v1/cursor", otherAuthHeader());
  assert.ok(!cursor.body.channels.some(c => c.id === chId), "cursor 也不应再返回");

  // 关系仍在：重新公开即恢复。
  await fetch(base + `/admin/channels/${chId}/publish`, {
    method: "POST",
    headers: { cookie: await adminCookie(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ published: "1" }),
    redirect: "manual",
  });
  assert.equal((await get(`/api/v1/channels/${chId}`, otherAuthHeader())).status, 200, "重新公开后订阅关系自动恢复");
});

test("A33b own channel cannot be subscribed; private channel is not discoverable", async () => {
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const privateId = createChannel(probe, owner, { name: "私有频道", prompt: "p" });
  probe.close();

  // 私有频道不出现在可发现列表（对任何人都一样）。
  const discover = await get("/api/v1/channels?discover=1");
  assert.ok(!discover.body.items.some(c => c.id === privateId), "私有频道不应出现在可订阅列表");

  // 别人订阅私有频道被拒绝：不是自己的、也没公开。
  assert.equal((await fetch(base + `/api/v1/channels/${privateId}/subscribe`, { method: "POST", headers: otherAuthHeader() })).status, 403, "非创建者不能订阅私有频道");
  // 连详情也读不到：私有频道对非创建者不可见。
  assert.equal((await fetch(base + `/api/v1/channels/${privateId}`, { headers: otherAuthHeader() })).status, 404, "私有频道对非创建者不可见");

  // 自己的频道不需要订阅。
  const own = await fetch(base + `/api/v1/channels/${privateId}/subscribe`, { method: "POST", headers: auth() });
  assert.equal(own.status, 409, "订阅自己的频道应被拒绝");
  assert.equal((await own.json()).error.code, "own_channel");
});

test("A34 brief and run endpoints 404 for deleted channel", async () => {
  const { softDeleteChannel } = await import("../src/domain.mjs");
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const ch = createChannel(probe, owner, { name: "doomed2", prompt: "p" });
  const r = createRun(probe, ch); transitionRun(probe, r, "collecting");
  const iid = addItem(probe, { runId: r, connectorId: "rss", title: "t", url: "https://e.test/x", content: "x", root: probe.__root || "data/items" });
  transitionRun(probe, r, "writing");
  const bid = publishBrief(probe, { runId: r, channelId: ch, title: "b", sections: [] });
  softDeleteChannel(probe, ch);
  probe.close();

  for (const [label, path] of [
    ["日报详情", `/api/v1/briefs/${bid}`],
    ["素材原文", `/api/v1/briefs/${bid}/items/${iid}`],
    ["Ask 历史", `/api/v1/briefs/${bid}/ask`],
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, `已删频道的${label}应 404`);
  }
  const regen = await fetch(base + `/api/v1/briefs/${bid}/regenerate`, { method: "POST", headers: auth() });
  assert.equal(regen.status, 404, "已删频道的日报不应能重生成");
});

test("A35 GET /api/v1/briefs returns cross-channel briefs with sort tie-breaker", async () => {
  const first = await get("/api/v1/briefs?limit=100");
  assert.equal(first.status, 200);
  assert.ok(Array.isArray(first.body.items));
  assert.ok("nextCursor" in first.body);
  // 分页不重不漏
  const seen = new Set(first.body.items.map(b => b.id));
  assert.equal(seen.size, first.body.items.length, "同页不应重复");
  if (first.body.nextCursor) {
    const second = await get(`/api/v1/briefs?limit=100&cursor=${first.body.nextCursor}`);
    for (const b of second.body.items) assert.ok(!seen.has(b.id), "跨页不应重复");
  }
  // 含频道信息，避免客户端再查一次
  for (const b of first.body.items) {
    assert.equal(typeof b.channelId, "string");
    assert.equal(typeof b.channelName, "string", "应含 channelName");
  }
});

test("A36 negative cursor never returns data nor a negative nextCursor", async () => {
  for (const cursor of [-1, -5, -100]) {
    const res = await get(`/api/v1/briefs?cursor=${cursor}&limit=2`);
    assert.equal(res.status, 200);
    const next = res.body.nextCursor;
    assert.ok(next === null || Number(next) >= 0, `nextCursor 不应为负，实际 ${next}`);
  }
});

test("A37 ask accepts an asynchronous source question without claiming unperformed citations", async () => {
  const list = await get("/api/v1/briefs?limit=100");
  const withItems = list.body.items.find(b => (b.sections || []).some(s => (s.items || []).some(i => (i.itemIds || []).length)));
  if (!withItems) return; // 无带引用素材的日报时跳过
  const res = await fetch(base + `/api/v1/briefs/${withItems.id}/ask`, {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ message: "引用出处是什么？", requestId: "contract-source-question-1" }),
  });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.answer, undefined);
  assert.equal(body.citedItemIds, undefined, "尚未生成回答时不得伪称引用了全部素材");
  assert.ok(body.conversation.id);
  assert.ok(body.execution.id);
});

test("A38 connectors enumerable without secrets; invalid connector rejected", async () => {
  const res = await get("/api/v1/connectors");
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.items));
  for (const c of res.body.items) {
    assert.deepEqual(Object.keys(c).sort(), ["connected", "description", "iconUrl", "id", "keys", "kind", "name", "version"], "连接器目录只能返回安全元数据与当前用户连接状态");
    assert.equal("config" in c, false, "不得返回 config（可能含凭证）");
    for (const key of c.keys) { assert.equal(typeof key.key, "string"); assert.equal(typeof key.configured, "boolean"); assert.equal("value" in key, false); }
  }
  const bad = await fetch(base + "/api/v1/follows", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ prompt: "p", collectorSkillIds: ["does-not-exist"] }),
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_collector_skill");
});

test("A39 retry no longer returns a serialized Promise field", async () => {
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const ch = createChannel(probe, owner, { name: "retryable", prompt: "p",collectorSkillIds:[TEST_COLLECTORS[0].id] });
  const r = createRun(probe, ch, "manual");
  transitionRun(probe, r, "collecting");
  transitionRun(probe, r, "failed", "boom");
  probe.prepare("UPDATE runs SET resume_count=0 WHERE id=?").run(r);
  probe.close();

  const res = await fetch(base + `/api/v1/runs/${r}/retry`, { method: "POST", headers: auth() });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal("queued" in body, false, "不应返回 drain 的内部 Promise");
  assert.equal(typeof body.runId, "string");
  assert.equal(body.state, "queued");
});

/* --------------------------- A40–A42 请求加固 */

test("A40 malformed JSON body returns 400, not 500", async () => {
  // 每个 JSON 端点都应把「解析失败」识别成客户端错误，而不是 500。
  for (const path of ["/api/v1/login", "/api/v1/follows"]) {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: "{ this is not json",
    });
    assert.notEqual(res.status, 500, `${path} 不应返回 500`);
    assert.equal(res.status, 400, `${path} 应为 400，实际 ${res.status}`);
    assert.equal((await res.json()).error?.code, "invalid_input");
  }
});

test("A41 throttled login returns Retry-After within the window", async () => {
  // 连续失败触发限流
  let last;
  for (let i = 0; i < 8; i++) {
    last = await fetch(base + "/api/v1/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "throttle-target", password: `wrong-${i}` }),
    });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429, "应触发限流");
  const header = last.headers.get("retry-after");
  assert.ok(header, "应带 Retry-After 头");
  const seconds = Number(header);
  assert.ok(Number.isInteger(seconds) && seconds > 0, `Retry-After 应为正整数，实际 ${header}`);
  assert.ok(seconds <= 300, `不应超过 5 分钟窗口，实际 ${seconds}`);
  const body = await last.json();
  assert.equal(body.retryAfterSeconds, seconds, "响应体应与头一致");
});

test("A42 triggering a channel with an active run returns 409 and creates no second run", async () => {
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const ch = createChannel(probe, owner, { name: "busy-channel", prompt: "p" });
  // 造一个未结束的运行
  createRun(probe, ch);
  probe.close();

  const first = await fetch(base + `/api/v1/channels/${ch}/run`, { method: "POST", headers: auth() });
  assert.equal(first.status, 409, "已有运行时应拒绝");
  assert.equal((await first.json()).error.code, "busy");

  const probe2 = openDatabase(dbPath);
  const count = probe2.prepare("SELECT count(*) c FROM runs WHERE channel_id=?").get(ch).c;
  probe2.close();
  assert.equal(count, 1, "不应产生第二个运行");
});

/* --------------------------- A45–A47 手机端频道 CRUD */

test("A45 channel DTO carries connector names, not just uuids", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const connectorId = TEST_COLLECTORS[0].id;
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "带连接器", prompt: "p", collectorSkillIds: [connectorId] }),
  });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.ok(Array.isArray(body.collectorSkills), "应返回 connectors");
  const c = body.collectorSkills.find(x => x.id === connectorId);
  assert.ok(c, "应含该连接器");
  assert.equal(typeof c.name, "string", "必须有名称");
  assert.ok(c.name.length > 0);
  assert.equal(c.available,true);
  assert.equal(typeof c.description,"string");
  // 兼容：collectorSkillIds 仍存在
  assert.deepEqual(body.collectorSkillIds, [connectorId]);
});

test("A46 collectorSkillIds can be replaced wholesale, invalid ids rejected", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const [a, b] = [TEST_COLLECTORS[0].id, TEST_COLLECTORS[1].id];
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "替换测试", prompt: "p", collectorSkillIds: [a] }),
  });
  const ch = await created.json();
  const patch = ids => fetch(base + `/api/v1/channels/${ch.id}`, {
    method: "PATCH", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ collectorSkillIds: ids }),
  });

  // 替换成两个
  assert.equal((await patch([a, b])).status, 200);
  let got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.collectorSkillIds, [a, b]);

  // 清空被拒绝：频道必须至少挂一个可用连接器（ADR 0014）
  const emptied = await patch([]);
  assert.equal(emptied.status, 400);
  assert.equal((await emptied.json()).error.code, "collector_skill_required");
  got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.collectorSkillIds, [a, b], "清空请求不应修改");

  // 非法 id 被拒且不改动
  const bad = await patch(["does-not-exist"]);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_collector_skill");
  got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.collectorSkillIds, [a, b], "非法请求不应修改");
});

test("A47 mobile can create a channel without any preset", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const payload = {
    name: "我的新频道",
    prompt: "追踪 AI 进展",
    tone: "冷静",
    schedule: { mon: ["08:00", "20:00"], fri: ["09:30"] },
    collectorSkillIds: [TEST_COLLECTORS[0].id],
  };
  const res = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 201);
  const ch = await res.json();
  assert.equal(ch.name, payload.name);
  assert.equal(ch.prompt, payload.prompt);
  assert.equal(ch.tone, payload.tone);
  assert.equal(ch.kind, "channel", "用户不能自建 preset");
  assert.deepEqual(ch.schedule, payload.schedule, "每天多个时刻应保留");
  assert.deepEqual(ch.schedule.mon, ["08:00", "20:00"], "同一天多个时刻");
  assert.equal(ch.enabled, true);

  // 必填缺失
  const missing = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "只有名字" }),
  });
  assert.equal(missing.status, 400);

  // 试图自建 preset 应被忽略，仍是 channel
  const asPreset = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    // 必须带连接器，否则会先被 ADR 0014 的规则挡在 connector_required，测不到 kind。
    body: JSON.stringify({ name: "冒充预设", prompt: "p", kind: "preset", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  });
  assert.equal((await asPreset.json()).kind, "channel", "kind 不可被客户端指定");

  // 非法时间表被拒
  const badSchedule = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "x", prompt: "p", schedule: { monday: ["08:00"] } }),
  });
  assert.equal(badSchedule.status, 400);
});

/* --------------------------- A48–A49 删除频道与读取时区 */

test("A48 mobile can soft-delete own channel, history preserved", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "待删频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  });
  const ch = await created.json();

  const del = await fetch(base + `/api/v1/channels/${ch.id}`, { method: "DELETE", headers: auth() });
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { id: ch.id, deleted: true });

  // 之后全部 404
  assert.equal((await get(`/api/v1/channels/${ch.id}`)).status, 404, "详情应 404");
  assert.equal((await get(`/api/v1/channels/${ch.id}/briefs`)).status, 404, "日报列表应 404");
  assert.equal((await get(`/api/v1/channels/${ch.id}/runs`)).status, 404, "运行列表应 404");

  // 列表与 cursor 不再出现
  const list = await get("/api/v1/channels?limit=100");
  assert.ok(!list.body.items.some(c => c.id === ch.id), "列表不应含已删频道");
  const cursor = await get("/api/v1/cursor?since=1970-01-01T00:00:00.000Z");
  assert.ok(!cursor.body.channels.some(c => c.id === ch.id), "cursor 不应含已删频道");

  // 历史记录仍在（软删除）
  const probe = openDatabase(dbPath);
  assert.ok(probe.prepare("SELECT 1 FROM channels WHERE id=?").get(ch.id), "频道记录应保留");
  assert.ok(probe.prepare("SELECT deleted_at FROM channels WHERE id=?").get(ch.id).deleted_at, "应标记 deleted_at");
  probe.close();

  // 重复删除 404
  assert.equal((await fetch(base + `/api/v1/channels/${ch.id}`, { method: "DELETE", headers: auth() })).status, 404);
});

test("A48b cannot delete another user's channel, nor a busy one", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  // 别人的频道
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { authorization: `Bearer ${otherToken}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "别人的频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  });
  const otherCh = await created.json();
  const cross = await fetch(base + `/api/v1/channels/${otherCh.id}`, { method: "DELETE", headers: auth() });
  assert.equal(cross.status, 404, "不能删别人的频道");

  // 自己但有运行在跑
  const mine = await (await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    // 必须带连接器（ADR 0014），否则这一步就先失败了。
    body: JSON.stringify({ name: "忙碌频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  })).json();
  const probe = openDatabase(dbPath);
  createRun(probe, mine.id);
  probe.close();
  const busy = await fetch(base + `/api/v1/channels/${mine.id}`, { method: "DELETE", headers: auth() });
  assert.equal(busy.status, 409, "运行中不能删");
  assert.equal((await busy.json()).error.code, "busy");
});

test("A49 settings exposes current time zone only", async () => {
  const res = await get("/api/v1/settings");
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.timeZone, "string");
  assert.ok(res.body.timeZone.length > 0);
  // 只读且最小：不应暴露并发上限等管理端参数
  assert.equal("maxTotal" in res.body, false);
  assert.equal("maxCollectors" in res.body, false);
  // 无写接口
  const post = await fetch(base + "/api/v1/settings", { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: "{}" });
  assert.equal(post.status, 404);

  // 配置非法时回退默认值
  const probe = openDatabase(dbPath);
  probe.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES('timeZone','Not/AZone',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
  probe.close();
  const fallback = await get("/api/v1/settings");
  assert.equal(fallback.body.timeZone, "Asia/Shanghai", "非法配置应回退默认值");
});

/* --------------------------- 最终验收发现的 4 项缺陷回归 */

test("A11 numeric columns use tabular-nums; KPI numbers follow the Data Dense stat card", async () => {
  const css = (await import("../src/admin/css.mjs")).styles;
  // 数值列样式存在
  assert.match(css, /\.tbl\s*(td|\.num)/, "应有数值列样式");
  assert.match(css, /font-variant-numeric:tabular-nums/, "数值应等宽");
  // KPI 数字：Data Dense 统计卡（admin-data-dense 取代 Dashboard Layout 的右对齐大字）——
  // 标签、数字、变化率三行左对齐堆叠，数字 18px/600 等宽；原来标签左上、数字右下
  // 的排布会在卡片里留下一大片空白（2026-12-03 评审的问题）。
  const metricRule = css.match(/\.metric \.v\{[^}]*\}/)?.[0] || "";
  assert.match(metricRule, /tabular-nums/, "KPI 数字应等宽");
  assert.match(metricRule, /font-size:18px/, "KPI 数字应为 18px");
  assert.match(metricRule, /font-family:var\(--mono\)/, "KPI 数字应用等宽字体");

  // 页面里数值列真的带 num 类
  const pages = (await import("node:fs")).readFileSync("src/admin/pages.mjs", "utf8");
  assert.match(pages, /label: "日报", cls: "num"/, "日报列应标 num");
  assert.match(pages, /label: "运行", cls: "num"/, "运行列应标 num");
});

test("A34 invalid JSON on admin api returns 400", async () => {
  const cookie = await adminCookie();
  for (const path of ["/admin/api/channels", "/admin/api/users", "/admin/api/providers"]) {
    const res = await fetch(base + path, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{not json",
    });
    assert.equal(res.status, 400, `${path} 应返回 400，实际 ${res.status}`);
    assert.equal((await res.json()).error.code, "invalid_input");
  }
});

test("A113 schedule rejects out-of-range times", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const collectorSkillIds = [TEST_COLLECTORS[0].id];
  for (const bad of ["25:99", "99:99", "12:75", "08:60", "24:00", "-1:30"]) {
    const res = await fetch(base + "/api/v1/channels", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      // 带上连接器，否则会先被 ADR 0014 的规则拦成 connector_required，测不到时刻校验。
      body: JSON.stringify({ name: "越界", prompt: "p", collectorSkillIds, schedule: { mon: [bad] } }),
    });
    assert.equal(res.status, 400, `时刻 ${bad} 应被拒绝，实际 ${res.status}`);
    assert.equal((await res.json()).error.code, "invalid_input", `时刻 ${bad} 应报 invalid_input`);
  }
  // 合法边界应通过
  for (const good of ["00:00", "23:59", "08:30"]) {
    const res = await fetch(base + "/api/v1/channels", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ name: `边界${good}`, prompt: "p", collectorSkillIds, schedule: { mon: [good] } }),
    });
    assert.equal(res.status, 201, `时刻 ${good} 应被接受`);
  }
});

test("A62 failed modal submission keeps draft and reopens", async () => {
  const cookie = await adminCookie();
  // 用已存在的用户名提交，触发失败
  const res = await fetch(base + "/admin/users", {
    method: "POST", redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name: "owner", password: "some-valid-pass" }),
  });
  assert.equal(res.status, 303);
  const location = res.headers.get("location");
  assert.match(decodeURIComponent(location), /error=/, "应带错误");
  assert.match(decodeURIComponent(location), /reopen=modal-user/, "应带 reopen 参数");
  assert.match(decodeURIComponent(location), /draft=/, "应带草稿 id");

  // 打开该页面：弹窗应被重新打开，已填用户名应回填
  const html = await (await fetch(base + location, { headers: { cookie } })).text();
  assert.match(html, /showModal\(\)/, "应有自动重开脚本");
  assert.match(html, /id="modal-user"/, "应有该弹窗");
  assert.match(html, /value="owner"/, "用户名应回填");
  // 密码不回填（不入库）
  const pwInput = html.match(/id="u-pass"[^>]*>/)?.[0] || "";
  assert.doesNotMatch(pwInput, /value="some-valid-pass"/, "密码不应回填");
});

/* --------------------------- 第二轮验收发现的 5 项缺陷 */

test("A20/A77 channel list filters by publication state", async () => {
  const cookie = await adminCookie();
  const html = await (await fetch(base + "/admin/channels", { headers: { cookie } })).text();
  // 筛选项改按公开状态：预设类型已取消。
  for (const label of ["全部", "已公开", "私有"]) {
    assert.match(html, new RegExp(`>${label}<`), `应有「${label}」筛选项`);
  }
  // 预设作为类型与入口都已下线：没有预设筛选项，也没有实例化按钮。
  assert.doesNotMatch(html, /href="\/admin\/channels\?kind=/, "不应再有按 kind 筛选的链接");
  assert.doesNotMatch(html, />实例化</, "实例化按钮应移除");
  assert.doesNotMatch(html, /预设模板/, "预设页不应再出现在导航与页面中");

  const all = (html.match(/data-expandable="1"/g) || []).length;
  const published = ((await (await fetch(base + "/admin/channels?published=published", { headers: { cookie } })).text()).match(/data-expandable="1"/g) || []).length;
  const priv = ((await (await fetch(base + "/admin/channels?published=private", { headers: { cookie } })).text()).match(/data-expandable="1"/g) || []).length;
  assert.ok(published <= all && priv <= all, "筛选后行数不应增加");
  assert.equal(published + priv, all, "已公开 + 私有应覆盖全部频道");
  // 非法筛选值回退为全部。
  const bogus = ((await (await fetch(base + "/admin/channels?published=bogus", { headers: { cookie } })).text()).match(/data-expandable="1"/g) || []).length;
  assert.equal(bogus, all, "非法筛选值应回退为全部");
});

test("A81 chosen connectors render as removable tags", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "标签测试", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  });
  const ch = await created.json();
  const cookie = await adminCookie();
  const html = await (await fetch(base + `/admin/channels/${ch.id}`, { headers: { cookie } })).text();
  assert.match(html, /class="connector-tag"/, "已选连接器应渲染为标签");
  assert.match(html, /data-remove-connector="[^"]+"/, "标签应有移除按钮");
});

test("A62 every modal keeps its draft on failure", async () => {
  const cookie = await adminCookie();
  // Provider：缺名称
  let res = await fetch(base + "/admin/providers", {
    method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ baseUrl: "https://example.test/v1" }),
  });
  let loc = decodeURIComponent(res.headers.get("location") || "");
  assert.match(loc, /reopen=modal-provider/, "Provider 失败应带 reopen");
  assert.match(loc, /draft=/, "Provider 失败应带 draft");

  // 频道新建：缺提示词
  const probe = openDatabase(dbPath);
  const adminId = probe.prepare("SELECT id FROM users WHERE name='owner'").get()?.id || probe.prepare("SELECT id FROM users").get().id;
  probe.close();
  res = await fetch(base + "/admin/channels", {
    method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name: "半填", userId: adminId, prompt: "", tone: "冷静" }),
  });
  loc = decodeURIComponent(res.headers.get("location") || "");
  assert.match(loc, /reopen=modal-channel-new/, "新建频道失败应带 reopen");
  assert.match(loc, /draft=/, "新建频道失败应带 draft");

  // 重置密码：用户不存在
  res = await fetch(base + "/admin/users/password", {
    method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name: "no-such-user", password: "valid-pass-123" }),
  });
  loc = decodeURIComponent(res.headers.get("location") || "");
  assert.match(loc, /reopen=modal-reset-password/, "重置密码失败应带 reopen");
});

test("A113 schedule range validated on every write path", async () => {
  const { TEST_COLLECTORS } = await import("./helpers/collector-fixture.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "范围测试", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] }),
  });
  const ch = await created.json();

  // PATCH 也必须拒绝越界
  for (const bad of ["25:99", "12:75", "23:60"]) {
    const res = await fetch(base + `/api/v1/channels/${ch.id}`, {
      method: "PATCH", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ schedule: { mon: [bad] } }),
    });
    assert.equal(res.status, 400, `PATCH 传 ${bad} 应 400`);
  }
  // 非法日期键
  const badKey = await fetch(base + `/api/v1/channels/${ch.id}`, {
    method: "PATCH", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ schedule: { monday: ["08:00"] } }),
  });
  assert.equal(badKey.status, 400, "非法日期键应 400");

  // 管理端表单也拒绝
  const cookie = await adminCookie();
  const probe = openDatabase(dbPath);
  const uid = probe.prepare("SELECT id FROM users WHERE name='owner'").get()?.id || probe.prepare("SELECT id FROM users").get().id;
  probe.close();
  const formRes = await fetch(base + "/admin/channels", {
    method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ name: "x", prompt: "p", userId: uid, sched_mon: "12:75" }),
  });
  assert.match(decodeURIComponent(formRes.headers.get("location") || ""), /error=/, "管理端越界应报错");
});
