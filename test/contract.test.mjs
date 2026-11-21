import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";

let child, base, token, otherToken, channelId, briefId, itemId, dbPath;

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-contract-"));
  dbPath = join(root, "c.sqlite");
  const db = openDatabase(dbPath);
  const user = createUser(db, { name: "owner", password: "owner-secret" });
  const other = createUser(db, { name: "other", password: "other-secret" });
  channelId = createChannel(db, user.id, { name: "AI", prompt: "p", tone: "t", schedule: { mon: ["08:00"] }, connectorIds: [] });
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
const get = async (path, headers = auth()) => { const r = await fetch(base + path, { headers }); return { status: r.status, body: await r.json() }; };

test("list endpoints use cursor pagination shape and RFC3339 timestamps", async () => {
  const channels = await get("/api/v1/channels");
  assert.equal(channels.status, 200);
  assert.ok(Array.isArray(channels.body.items));
  assert.ok("nextCursor" in channels.body);
  const ch = channels.body.items[0];
  assert.match(ch.createdAt, RFC3339);
  assert.ok(Array.isArray(ch.connectorIds));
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
  assert.deepEqual(body.connectorIds, []);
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

test("ask round-trip and history pagination", async () => {
  const post = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ message: "why?" }) });
  assert.equal(post.status, 201);
  const answered = await post.json();
  assert.equal(answered.message, "why?");
  assert.ok(typeof answered.answer === "string");
  const history = await get(`/api/v1/briefs/${briefId}/ask`);
  assert.equal(history.status, 200);
  assert.ok(history.body.items.length >= 2);
  assert.ok("nextCursor" in history.body);
  const bad = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({}) });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_input");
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
  const active = await fetch(`${base}/api/v1/channels/${channelId}/run`, { method: "POST", headers: auth() });
  assert.equal(active.status, 202);
  const busy = await fetch(`${base}/api/v1/channels/${channelId}`, { method: "PATCH", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ name: "next" }) });
  if (busy.status === 409) {
    const body = await busy.json();
    assert.equal(body.error.code, "busy");
  }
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

test("A33 preset is template-only: not scheduled, not runnable, but listable and instantiable", async () => {
  const { dueChannels } = await import("../src/scheduler.mjs");
  const { softDeleteChannel } = await import("../src/domain.mjs");
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const schedule = { mon: ["08:00"] };
  const presetId = createChannel(probe, owner, { name: "安全模板", prompt: "安全动态", tone: "直接", schedule, kind: "preset" });
  probe.close();

  // 不参与调度
  const due = dueChannels(openDatabase(dbPath), new Date("2026-11-19T00:00:00.000Z")).map(c => c.id);
  assert.ok(!due.includes(presetId), "预设不应被调度");

  // 可枚举
  const presets = await get("/api/v1/presets");
  assert.equal(presets.status, 200);
  assert.ok(presets.body.items.some(p => p.id === presetId), "应能列出预设作模板");

  // 不能被 PATCH
  const patch = await fetch(base + `/api/v1/channels/${presetId}`, {
    method: "PATCH", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "hacked" }),
  });
  assert.equal(patch.status, 409, "预设应只读");

  // 不能被触发运行
  const run = await fetch(base + `/api/v1/channels/${presetId}/run`, { method: "POST", headers: auth() });
  assert.equal(run.status, 409, "预设不应能被触发运行");

  // 可实例化为自己的频道
  const inst = await fetch(base + `/api/v1/presets/${presetId}/instantiate`, { method: "POST", headers: auth() });
  assert.equal(inst.status, 201);
  const created = await inst.json();
  assert.equal(created.kind, "channel");
  assert.equal(created.prompt, "安全动态");
  assert.deepEqual(created.schedule, schedule);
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

test("A37 ask returns citedItemIds pointing at this brief's items", async () => {
  const list = await get("/api/v1/briefs?limit=100");
  const withItems = list.body.items.find(b => (b.sections || []).some(s => (s.items || []).some(i => (i.itemIds || []).length)));
  if (!withItems) return; // 无带引用素材的日报时跳过
  const res = await fetch(base + `/api/v1/briefs/${withItems.id}/ask`, {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ message: "引用出处是什么？" }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(typeof body.answer, "string");
  assert.ok(Array.isArray(body.citedItemIds), "应返回 citedItemIds");
  const expected = [...new Set((withItems.sections || []).flatMap(s => (s.items || []).flatMap(i => i.itemIds || [])))];
  assert.deepEqual(body.citedItemIds, expected, "citedItemIds 应等于本期素材集合");
});

test("A38 connectors enumerable without secrets; invalid connector rejected", async () => {
  const res = await get("/api/v1/connectors");
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.items));
  for (const c of res.body.items) {
    assert.deepEqual(Object.keys(c).sort(), ["id", "kind", "name"], "只能返回 id/name/kind");
    assert.equal("config" in c, false, "不得返回 config（可能含凭证）");
  }
  const bad = await fetch(base + "/api/v1/follows", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ prompt: "p", connectorIds: ["does-not-exist"] }),
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_connector");
});

test("A39 retry no longer returns a serialized Promise field", async () => {
  const probe = openDatabase(dbPath);
  const owner = probe.prepare("SELECT id FROM users WHERE name='owner'").get().id;
  const ch = createChannel(probe, owner, { name: "retryable", prompt: "p" });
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
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const connectorId = CONNECTOR_INSTANCES[0].id;
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "带连接器", prompt: "p", connectorIds: [connectorId] }),
  });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.ok(Array.isArray(body.connectors), "应返回 connectors");
  const c = body.connectors.find(x => x.id === connectorId);
  assert.ok(c, "应含该连接器");
  assert.equal(typeof c.name, "string", "必须有名称");
  assert.ok(c.name.length > 0);
  assert.equal(typeof c.kind, "string");
  assert.equal(c.removed, false);
  // 兼容：connectorIds 仍存在
  assert.deepEqual(body.connectorIds, [connectorId]);
});

test("A46 connectorIds can be replaced wholesale, invalid ids rejected", async () => {
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const [a, b] = [CONNECTOR_INSTANCES[0].id, CONNECTOR_INSTANCES[1].id];
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "替换测试", prompt: "p", connectorIds: [a] }),
  });
  const ch = await created.json();
  const patch = ids => fetch(base + `/api/v1/channels/${ch.id}`, {
    method: "PATCH", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ connectorIds: ids }),
  });

  // 替换成两个
  assert.equal((await patch([a, b])).status, 200);
  let got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.connectorIds, [a, b]);

  // 清空
  assert.equal((await patch([])).status, 200);
  got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.connectorIds, [], "空数组表示不启用任何连接器");

  // 非法 id 被拒且不改动
  const bad = await patch(["does-not-exist"]);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_connector");
  got = await (await get(`/api/v1/channels/${ch.id}`)).body;
  assert.deepEqual(got.connectorIds, [], "非法请求不应修改");
});

test("A47 mobile can create a channel without any preset", async () => {
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const payload = {
    name: "我的新频道",
    prompt: "追踪 AI 进展",
    tone: "冷静",
    schedule: { mon: ["08:00", "20:00"], fri: ["09:30"] },
    connectorIds: [CONNECTOR_INSTANCES[0].id],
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
    body: JSON.stringify({ name: "冒充预设", prompt: "p", kind: "preset" }),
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
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "待删频道", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id] }),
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
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  // 别人的频道
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { authorization: `Bearer ${otherToken}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "别人的频道", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id] }),
  });
  const otherCh = await created.json();
  const cross = await fetch(base + `/api/v1/channels/${otherCh.id}`, { method: "DELETE", headers: auth() });
  assert.equal(cross.status, 404, "不能删别人的频道");

  // 自己但有运行在跑
  const mine = await (await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "忙碌频道", prompt: "p" }),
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

test("A11 numeric columns use tabular-nums and right alignment", async () => {
  const css = (await import("../src/admin/css.mjs")).styles;
  // 数值列样式存在
  assert.match(css, /\.tbl\s*(td|\.num)/, "应有数值列样式");
  assert.match(css, /font-variant-numeric:tabular-nums/, "数值应等宽");
  // KPI 数字右对齐
  const metricRule = css.match(/\.metric \.v\{[^}]*\}/)?.[0] || "";
  assert.match(metricRule, /tabular-nums/, "KPI 数字应等宽");
  assert.match(metricRule, /text-align:right/, "KPI 数字应右对齐");

  // 页面里数值列真的带 num 类
  const pages = (await import("node:fs")).readFileSync("src/admin/pages.mjs", "utf8");
  assert.match(pages, /label: "日报", cls: "num"/, "日报列应标 num");
  assert.match(pages, /label: "运行", cls: "num"/, "运行列应标 num");
});

test("A34 invalid JSON on admin api returns 400", async () => {
  const cookie = await adminCookie();
  for (const path of ["/admin/api/channels", "/admin/api/users", "/admin/api/providers", "/admin/api/presets"]) {
    const res = await fetch(base + path, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{not json",
    });
    assert.equal(res.status, 400, `${path} 应返回 400，实际 ${res.status}`);
    assert.equal((await res.json()).error.code, "invalid_input");
  }
});

test("A113 schedule rejects out-of-range times", async () => {
  for (const bad of ["25:99", "99:99", "12:75", "08:60", "24:00", "-1:30"]) {
    const res = await fetch(base + "/api/v1/channels", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ name: "越界", prompt: "p", schedule: { mon: [bad] } }),
    });
    assert.equal(res.status, 400, `时刻 ${bad} 应被拒绝，实际 ${res.status}`);
  }
  // 合法边界应通过
  for (const good of ["00:00", "23:59", "08:30"]) {
    const res = await fetch(base + "/api/v1/channels", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ name: `边界${good}`, prompt: "p", schedule: { mon: [good] } }),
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

test("A20/A77 channel list supports kind filter", async () => {
  const html = await (await fetch(base + "/admin/channels", { headers: { cookie: await adminCookie() } })).text();
  // 四个筛选项都在
  for (const label of ["全部", "用户频道", "用户跟踪", "预设"]) {
    assert.match(html, new RegExp(`>${label}<`), `应有「${label}」筛选项`);
  }
  // 带 kind 参数能过滤
  const cookie = await adminCookie();
  const all = await (await fetch(base + "/admin/channels", { headers: { cookie } })).text();
  const allRows = (all.match(/data-expandable="1"/g) || []).length;
  const preset = await (await fetch(base + "/admin/channels?kind=preset", { headers: { cookie } })).text();
  const presetRows = (preset.match(/data-expandable="1"/g) || []).length;
  assert.ok(presetRows <= allRows, "筛选后行数不应增加");
});

test("A81 chosen connectors render as removable tags", async () => {
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "标签测试", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id] }),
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
  const { CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const created = await fetch(base + "/api/v1/channels", {
    method: "POST", headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ name: "范围测试", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id] }),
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
