import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { createUser, createChannel } from "../src/domain.mjs";

/**
 * ADR 0014：频道必须至少挂一个可用连接器，且停用连接器不得让任何频道失去最后一个来源。
 *
 * 这些用例走真实 HTTP 入口：规则的价值就在于「从任一端点都绕不过去」，
 * 只测领域函数会漏掉那些各自传参的路由分支。
 */

let child, base, token, otherToken, adminCookie;
// 连接器 id 由 src/connector-catalog.mjs 声明，这里不硬编码：从枚举端点取真实值，
// 否则代码清单一改，测试就变成在测一个不存在的 id。
let CONNECTOR_ID;
let SECOND_ID;

/**
 * 解除某连接器上的独占引用：把所有只挂了它的频道改成双源。
 * 停用类用例必须先做这一步，否则前面用例留下的频道会让「合法停用」被规则正确地拒绝。
 */
async function releaseExclusiveUse(connectorId, extraId) {
  const all = (await call("GET", "/api/v1/channels")).body.items;
  for (const ch of all) {
    if (ch.connectorIds.length === 1 && ch.connectorIds[0] === connectorId) {
      const r = await call("PATCH", `/api/v1/channels/${ch.id}`, { connectorIds: [connectorId, extraId] });
      assert.equal(r.status, 200, `无法给 ${ch.name} 补第二个连接器：${JSON.stringify(r.body)}`);
    }
  }
}

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-connector-rule-"));
  const db = openDatabase(join(root, "db.sqlite"));
  createUser(db, { name: "owner", password: "owner-pass-123" });
  createUser(db, { name: "other", password: "other-pass-123" });
  db.close();
  child = spawn(process.execPath, ["src/server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: join(root, "db.sqlite"), ITEM_ROOT: join(root, "items"), PORT: "5231" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout, "data");
  base = "http://127.0.0.1:5231";

  // 手机端凭据必须走登录换会话：createUser 的 token 不是 scope=mobile 的会话。
  const login = async (username, password) => {
    const r = await fetch(`${base}/api/v1/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const body = await r.json();
    if (!body.token) throw new Error(`login failed for ${username}: ${JSON.stringify(body)}`);
    return body.token;
  };
  token = await login("owner", "owner-pass-123");
  otherToken = await login("other", "other-pass-123");

  const listed = await fetch(`${base}/api/v1/connectors`, { headers: { authorization: `Bearer ${token}` } });
  const { items } = await listed.json();
  if (items.length < 2) throw new Error(`需要至少两个可用连接器，实际 ${items.length}`);
  CONNECTOR_ID = items[0].id;
  SECOND_ID = items[1].id;

  // 管理 API 只认 scope=admin 的会话 Cookie，必须单独登录后台。
  const adminLogin = await fetch(`${base}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "owner", password: "owner-pass-123" }),
    redirect: "manual",
  });
  const cookie = adminLogin.headers.get("set-cookie");
  if (!cookie) throw new Error("管理员登录未返回会话 Cookie");
  adminCookie = cookie.split(";")[0];
});
test.after(() => child?.kill());

const h = () => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
const adminCall = async (method, path, body) => {
  const r = await fetch(base + path, {
    method,
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const call = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: h(), body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("创建频道时缺少连接器被拒绝", async () => {
  const { status, body } = await call("POST", "/api/v1/channels", { name: "空频道", prompt: "p" });
  assert.equal(status, 400);
  assert.equal(body.error.code, "connector_required");
});

test("connectorIds 传空数组同样被拒绝", async () => {
  const { status, body } = await call("POST", "/api/v1/channels", { name: "空频道", prompt: "p", connectorIds: [] });
  assert.equal(status, 400);
  assert.equal(body.error.code, "connector_required");
});

test("传了不存在的连接器时报 invalid_connector 而不是 connector_required", async () => {
  const { status, body } = await call("POST", "/api/v1/channels", { name: "坏频道", prompt: "p", connectorIds: ["nope"] });
  assert.equal(status, 400);
  // 顺序很重要：用户要被告知「你选的连接器不可用」，而不是「你没选连接器」。
  assert.equal(body.error.code, "invalid_connector");
});

test("带可用连接器时可以创建", async () => {
  const { status, body } = await call("POST", "/api/v1/channels", { name: "正常频道", prompt: "p", connectorIds: [CONNECTOR_ID] });
  assert.equal(status, 201);
  assert.deepEqual(body.connectorIds, [CONNECTOR_ID]);
});

test("PATCH 不能把连接器清空", async () => {
  const created = await call("POST", "/api/v1/channels", { name: "待清空", prompt: "p", connectorIds: [CONNECTOR_ID] });
  const { status, body } = await call("PATCH", `/api/v1/channels/${created.body.id}`, { connectorIds: [] });
  assert.equal(status, 400);
  assert.equal(body.error.code, "connector_required");
  // 拒绝后原配置未被改动。
  const after = await call("GET", `/api/v1/channels/${created.body.id}`);
  assert.deepEqual(after.body.connectorIds, [CONNECTOR_ID]);
});

test("PATCH 换成另一个可用连接器是允许的", async () => {
  const created = await call("POST", "/api/v1/channels", { name: "换源", prompt: "p", connectorIds: [CONNECTOR_ID] });
  const { status, body } = await call("PATCH", `/api/v1/channels/${created.body.id}`, { connectorIds: [SECOND_ID] });
  assert.equal(status, 200);
  assert.deepEqual(body.connectorIds, [SECOND_ID]);
});

test("手动新建 follow 必须选连接器", async () => {
  const missing = await call("POST", "/api/v1/follows", { prompt: "跟踪某事" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, "connector_required");

  const ok = await call("POST", "/api/v1/follows", { prompt: "跟踪某事", connectorIds: [CONNECTOR_ID] });
  assert.equal(ok.status, 201);
});

test("停用连接器时，会让频道失去最后来源则被拒绝", async () => {
  const created = await call("POST", "/api/v1/channels", { name: "只挂一个源", prompt: "p", connectorIds: [SECOND_ID] });
  assert.equal(created.status, 201);

  const patch = await adminCall("PATCH", `/admin/api/connectors/${SECOND_ID}`, { enabled: false });
  assert.equal(patch.status, 409);
  assert.equal(patch.body.error.code, "connector_in_use");
  assert.match(patch.body.error.message, /只挂一个源/);

  // 连接器仍是启用状态。
  const list = await call("GET", "/api/v1/connectors");
  assert.ok(list.body.items.some(c => c.id === SECOND_ID));
});

test("频道有备用来源后，停用原连接器就能成功", async () => {
  const created = await call("POST", "/api/v1/channels", { name: "双源频道", prompt: "p", connectorIds: [SECOND_ID, CONNECTOR_ID] });
  assert.equal(created.status, 201);
  // 前面用例可能留下独占 SECOND_ID 的频道，全部补上第二个来源后再停用。
  await releaseExclusiveUse(SECOND_ID, CONNECTOR_ID);

  const patch = await adminCall("PATCH", `/admin/api/connectors/${SECOND_ID}`, { enabled: false });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.enabled, false);

  // 恢复现场，避免影响后续用例。
  await adminCall("PATCH", `/admin/api/connectors/${SECOND_ID}`, { enabled: true });
});

test("已删除的频道不再阻止连接器停用", async () => {
  const created = await call("POST", "/api/v1/channels", { name: "将被删除", prompt: "p", connectorIds: [CONNECTOR_ID] });
  // 先确保没有别的频道独占 CONNECTOR_ID：把它们都删掉。
  const all = (await call("GET", "/api/v1/channels")).body.items;
  for (const ch of all) {
    if (ch.connectorIds.length === 1 && ch.connectorIds[0] === CONNECTOR_ID) {
      await call("DELETE", `/api/v1/channels/${ch.id}`);
    }
  }
  // 只剩已删除的引用，停用应放行。
  const patch = await adminCall("PATCH", `/admin/api/connectors/${CONNECTOR_ID}`, { enabled: false });
  assert.equal(patch.status, 200);
  await adminCall("PATCH", `/admin/api/connectors/${CONNECTOR_ID}`, { enabled: true });
  assert.ok(created.body.id);
});

test("停用的连接器不能再被频道引用", async () => {
  await releaseExclusiveUse(SECOND_ID, CONNECTOR_ID);
  const off = await adminCall("PATCH", `/admin/api/connectors/${SECOND_ID}`, { enabled: false });
  assert.equal(off.status, 200, `停用失败：${JSON.stringify(off.body)}`);
  const { status, body } = await call("POST", "/api/v1/channels", { name: "引用停用源", prompt: "p", connectorIds: [SECOND_ID] });
  assert.equal(status, 400);
  assert.equal(body.error.code, "invalid_connector");
  await adminCall("PATCH", `/admin/api/connectors/${SECOND_ID}`, { enabled: true });
});
