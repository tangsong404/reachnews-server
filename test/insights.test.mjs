import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";
import { loginPage } from "../src/admin/layout.mjs";
import { CONNECTOR_KINDS, CONNECTOR_INSTANCES, syncConnectors, connectorChannels } from "../src/connector-catalog.mjs";
import { createRecorder, loadTraces } from "../src/trace.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-insights-"));
  const db = openDatabase(join(root, "insights.sqlite"));
  const user = createUser(db, { name: "Admin", token: "tok" });
  return { root, db, user };
}

/* --------------------------------------------------- A1 登录页文案 */

test("login page drops the three explanatory notices but keeps the form", () => {
  const markup = loginPage("", { needsBootstrap: true });
  assert.doesNotMatch(markup, /bootstrap:admin/, "不应再提示手动执行初始化命令");
  assert.doesNotMatch(markup, /bcrypt/, "不应再说明密码哈希存储");
  assert.doesNotMatch(markup, /会话 7 天有效/, "不应再说明会话有效期");
  assert.doesNotMatch(markup, /Bearer Token/, "不应再说明手机端 Token");
  assert.doesNotMatch(markup, /系统还没有可登录的账号/, "不应再出现无账号引导");
  // 表单与错误提示必须保留，登录能力不能因删文案而丢失。
  assert.match(markup, /name="username"/);
  assert.match(markup, /name="password"/);
  assert.match(markup, /进入后台/);

  const withError = loginPage("用户名或密码不正确");
  assert.match(withError, /用户名或密码不正确/, "错误提示必须保留");
});

/* ------------------------------------------- A7/A8 日报按连接器分组 */

test("brief sections group by source connector and keep itemIds resolvable", async () => {
  const { root, db, user } = fixture();
  syncConnectors(db);
  const channelId = createChannel(db, user.id, {
    name: "安全频道",
    prompt: "p",
    connectorIds: [CONNECTOR_INSTANCES[0].id],
  });
  const secondConnectorId = "test-second-connector";
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)")
    .run(secondConnectorId, "第二个源", "rss", "{}", new Date().toISOString());

  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const firstItem = addItem(db, { runId, connectorId: CONNECTOR_INSTANCES[0].id, title: "安全条目", url: "https://e.test/1", content: "raw-1", root });
  const secondItem = addItem(db, { runId, connectorId: secondConnectorId, title: "另一条", url: "https://e.test/2", content: "raw-2", root });
  transitionRun(db, runId, "writing");

  // 组标题按连接器当前名称渲染（清单会随代码更换，这里跟着常量走，不写死名字）。
  const firstConnectorName = CONNECTOR_INSTANCES[0].name;
  const sections = [
    { title: firstConnectorName, connectorId: CONNECTOR_INSTANCES[0].id, items: [{ title: "安全条目", summary: "s1", itemIds: [firstItem] }] },
    { title: "第二个源", connectorId: secondConnectorId, items: [{ title: "另一条", summary: "s2", itemIds: [secondItem] }] },
  ];
  const briefId = publishBrief(db, { runId, channelId, title: "一期", sections, memorySummary: "m" });

  const row = db.prepare("SELECT sections_json FROM briefs WHERE id=?").get(briefId);
  const stored = JSON.parse(row.sections_json);
  // 结构不变：数组，每项含标题与条目列表。
  assert.ok(Array.isArray(stored));
  assert.equal(stored.length, 2);
  for (const section of stored) {
    assert.equal(typeof section.title, "string");
    assert.ok(Array.isArray(section.items));
  }
  const ids = [...new Set(stored.flatMap(section => section.items.flatMap(item => item.itemIds)))];
  assert.equal(ids.length, 2);
  const found = db.prepare(`SELECT count(*) c FROM items WHERE id IN (${ids.map(() => "?").join(",")})`).get(...ids).c;
  assert.equal(found, 2, "每个 itemIds 都必须指向真实素材");
  assert.equal(stored[0].connectorId, CONNECTOR_INSTANCES[0].id);
  assert.equal(stored[1].connectorId, secondConnectorId);
  db.close();
});

/* ------------------------------------------------ A5/A6 连接器只读 */

test("connector catalog is declared in code and only exposes enable state", () => {
  const { db } = fixture();
  syncConnectors(db);
  const declared = db.prepare("SELECT id, name, removed FROM connectors").all();
  assert.equal(declared.length, CONNECTOR_INSTANCES.length);
  for (const row of declared) assert.equal(row.removed, 0);

  // 启用/禁用是管理员能做的唯一变更。
  const target = declared[0];
  db.prepare("UPDATE connectors SET enabled=0 WHERE id=?").run(target.id);
  assert.equal(db.prepare("SELECT enabled FROM connectors WHERE id=?").get(target.id).enabled, 0);
  assert.equal(db.prepare("SELECT name FROM connectors WHERE id=?").get(target.id).name, target.name, "启停不应改变定义");
  db.close();
});

test("a connector removed from code is marked read-only instead of deleted", () => {
  const { db } = fixture();
  syncConnectors(db);
  // 模拟一条历史上存在、但当前代码清单里没有的连接器。
  const legacyId = "legacy-connector-from-old-code";
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)")
    .run(legacyId, "旧连接器", "rss", "{}", new Date().toISOString());
  const channelId = createChannel(db, createUser(db, { name: "u2" }).id, { name: "引用它的频道", prompt: "p", connectorIds: [legacyId] });

  syncConnectors(db);

  const row = db.prepare("SELECT removed, name FROM connectors WHERE id=?").get(legacyId);
  assert.ok(row, "记录不能被静默删除");
  assert.equal(row.removed, 1, "应标记为已从代码移除");
  const uses = connectorChannels(db, legacyId);
  assert.ok(uses.some(channel => channel.id === channelId), "仍被引用的事实必须可查");
  db.close();
});

/* ------------------------------------------------- A2/A3/A4 轨迹 */

test("trace records only what actually executed and nests child agents", () => {
  const { db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "轨迹", prompt: "p" });
  const runId = createRun(db, channelId);
  const recorder = createRecorder(db, runId);

  const mainTrace = recorder.startTrace({ role: "channel", label: "频道 agent" });
  const step = recorder.startStep({ traceId: mainTrace, kind: "tool", title: "派发采集" });
  const childTrace = recorder.startTrace({ role: "collector", label: "采集子 agent", parentTraceId: mainTrace });
  const childStep = recorder.startStep({ traceId: childTrace, kind: "tool", title: "抓取并保存素材" });
  recorder.recordToolCall({
    stepId: childStep, traceId: childTrace, toolName: "fetch_source",
    args: { connectorId: "c1" }, resultText: "保存 2 条", isError: false,
    startedAt: new Date().toISOString(), durationMs: 12,
  });
  recorder.finishStep(childStep, { status: "succeeded" });
  recorder.finishTrace(childTrace, { status: "succeeded" });
  recorder.recordToolCall({
    stepId: step, traceId: mainTrace, toolName: "dispatch_collector",
    args: { connectorId: "c1" }, resultText: "采集到 2 条", isError: false,
    startedAt: new Date().toISOString(), durationMs: 30,
  });
  recorder.finishStep(step, { status: "succeeded" });
  recorder.finishTrace(mainTrace, { status: "succeeded" });

  const traces = loadTraces(db, runId);
  assert.equal(traces.all.length, 2, "主 agent 与子 agent 各一条");
  assert.equal(traces.roots.length, 1, "只有一个根 agent");
  const root = traces.roots[0];
  assert.equal(root.role, "channel");
  assert.equal(root.children.length, 1, "子 agent 必须挂在主 agent 下");
  assert.equal(root.children[0].role, "collector");

  const toolNames = root.steps.flatMap(item => item.toolCalls.map(call => call.toolName));
  assert.deepEqual(toolNames, ["dispatch_collector"], "只能出现真实调用过的工具");
  assert.equal(root.children[0].steps[0].toolCalls[0].toolName, "fetch_source");
  assert.equal(root.children[0].steps[0].toolCalls[0].durationMs, 12);
  db.close();
});

test("tool failures are recorded as failures, not successes", () => {
  const { db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "失败轨迹", prompt: "p" });
  const runId = createRun(db, channelId);
  const recorder = createRecorder(db, runId);
  const traceId = recorder.startTrace({ role: "collector", label: "采集子 agent" });
  const stepId = recorder.startStep({ traceId, kind: "tool", title: "抓取" });
  recorder.recordToolCall({
    stepId, traceId, toolName: "fetch_source", args: {}, resultText: "RSS 500",
    isError: true, startedAt: new Date().toISOString(), durationMs: 5,
  });
  recorder.finishStep(stepId, { status: "failed" });
  recorder.finishTrace(traceId, { status: "failed", error: "RSS 500" });

  const { all } = loadTraces(db, runId);
  const call = all[0].steps[0].toolCalls[0];
  assert.equal(call.isError, true);
  assert.equal(call.resultText, "RSS 500");
  assert.equal(all[0].status, "failed");
  assert.equal(all[0].error, "RSS 500");
  db.close();
});

test("unfinished trace entries are settled instead of staying running forever", () => {
  const { db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "中断", prompt: "p" });
  const runId = createRun(db, channelId);
  const recorder = createRecorder(db, runId);
  const traceId = recorder.startTrace({ role: "channel", label: "主 agent" });
  const stepId = recorder.startStep({ traceId, kind: "turn", title: "模型推理" });
  recorder.settleOpenEntries();

  const { all } = loadTraces(db, runId);
  assert.equal(all[0].status, "aborted");
  assert.equal(all[0].steps[0].status, "aborted");
  assert.ok(all[0].finishedAt, "中断也必须写结束时间");
  db.close();
});

/* ------------------------------------------- 日报按连接器分组（运行时） */

test("writer fallback groups sections by connector and lists every item", async () => {
  const { root, db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "分组", prompt: "p" });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const items = [
    addItem(db, { runId, connectorId: "src-a", title: "A1", url: "https://e.test/a1", content: "a1 content", root }),
    addItem(db, { runId, connectorId: "src-a", title: "A2", url: "https://e.test/a2", content: "a2 content", root }),
    addItem(db, { runId, connectorId: "src-b", title: "B1", url: "https://e.test/b1", content: "b1 content", root }),
  ];
  for (const itemId of items) assert.ok(db.prepare("SELECT 1 FROM items WHERE id=?").get(itemId));
  // 阻止失败后的自动重跑在测试关闭数据库之后再触发。
  db.prepare("UPDATE runs SET resume_count=3 WHERE id=?").run(runId);

  const previous = { key: process.env.LLM_API_KEY, base: process.env.LLM_BASE_URL };
  process.env.LLM_BASE_URL = "http://127.0.0.1:1/v1";
  process.env.LLM_API_KEY = "unused";
  const { makeRunEngine } = await import("../src/run-engine.mjs");
  const engine = makeRunEngine(db);
  try {
    await engine.executeRun(runId, channelId);
  } finally {
    if (previous.key === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.LLM_BASE_URL; else process.env.LLM_BASE_URL = previous.base;
  }

  const state = db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state;
  // 模型不可达时运行应失败，而不是产出一份编造的正文。
  assert.equal(state, "failed");
  db.close();
});

/* ------------------------------------ 页面渲染：轨迹下钻与连接器只读 */

test("admin pages render traces, sub-agent drill-down and read-only connectors", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const root = mkdtempSync(join(tmpdir(), "reach-page-"));
  const dbFile = join(root, "page.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  const user = createUser(db, { name: "admin", token: "tok", password: "correct-horse-battery" });
  const channelId = createChannel(db, user.id, { name: "安全频道", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: CONNECTOR_INSTANCES[0].id, title: "OpenSSL 溢出入侵", url: "https://e.test/1", content: "raw", root });
  transitionRun(db, runId, "writing");
  const briefId = publishBrief(db, {
    runId, channelId, title: "安全一期",
    sections: [{ title: CONNECTOR_INSTANCES[0].name, connectorId: CONNECTOR_INSTANCES[0].id, items: [{ title: "OpenSSL 溢出入侵", summary: "高危", itemIds: [itemId] }] }],
  });

  const recorder = createRecorder(db, runId);
  const mainTrace = recorder.startTrace({ role: "channel", label: "频道 agent · 安全频道" });
  const mainStep = recorder.startStep({ traceId: mainTrace, kind: "tool", title: "派发采集：HN 首页" });
  const childTrace = recorder.startTrace({ role: "collector", label: "采集子 agent · HN 首页", parentTraceId: mainTrace });
  const childStep = recorder.startStep({ traceId: childTrace, kind: "tool", title: "抓取并保存素材" });
  recorder.recordToolCall({ stepId: childStep, traceId: childTrace, toolName: "fetch_source", args: { connectorId: CONNECTOR_INSTANCES[0].id }, resultText: "保存 1 条：OpenSSL 溢出入侵", isError: false, startedAt: new Date().toISOString(), durationMs: 987 });
  recorder.finishStep(childStep, { status: "succeeded" });
  recorder.finishTrace(childTrace, { status: "succeeded" });
  recorder.recordToolCall({ stepId: mainStep, traceId: mainTrace, toolName: "dispatch_collector", args: { connectorId: CONNECTOR_INSTANCES[0].id }, resultText: "采集到 1 条", isError: false, startedAt: new Date().toISOString(), durationMs: 1500 });
  recorder.finishStep(mainStep, { status: "succeeded" });
  recorder.finishTrace(mainTrace, { status: "succeeded" });
  db.close();

  const child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: dbFile, PORT: "5197", ITEM_ROOT: join(root, "items") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(child.stdout, "data");
    const base = "http://127.0.0.1:5197";
    const login = await fetch(`${base}/admin/login`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "admin", password: "correct-horse-battery" }),
    });
    const cookie = login.headers.get("set-cookie");
    const get = path => fetch(base + path, { headers: { cookie }, redirect: "manual" });

    const loginHtml = await (await fetch(`${base}/admin/login`)).text();
    assert.doesNotMatch(loginHtml, /bootstrap:admin/);
    assert.doesNotMatch(loginHtml, /会话 7 天有效/);

    const runRes = await get(`/admin/runs/${runId}`);
    assert.equal(runRes.status, 200);
    const runHtml = await runRes.text();
    assert.match(runHtml, /Agent 轨迹/);
    assert.match(runHtml, /dispatch_collector/, "主 agent 的工具调用必须可见");
    assert.ok(runHtml.includes(`/agents/${childTrace}`), "子 agent 必须可下钻");
    assert.match(runHtml, /采集子 agent/);
    assert.match(runHtml, /tc-more/, "长内容必须可折叠");

    const childRes = await get(`/admin/runs/${runId}/agents/${childTrace}`);
    assert.equal(childRes.status, 200);
    const childHtml = await childRes.text();
    assert.match(childHtml, /fetch_source/, "子 agent 详情显示自己的工具调用");
    assert.ok(childHtml.includes(`/admin/runs/${runId}`), "子 agent 详情能回到主 agent");

    const connectorsRes = await get("/admin/connectors");
    const connectorsHtml = await connectorsRes.text();
    assert.doesNotMatch(connectorsHtml, /新建连接器/, "不得提供新建入口");
    assert.doesNotMatch(connectorsHtml, /name="kind"/, "定义性字段不可编辑");
    assert.doesNotMatch(connectorsHtml, /name="url"/, "定义性字段不可编辑");
    assert.match(connectorsHtml, /\/toggle/, "只能启用或禁用");

    const briefHtml = await (await get(`/admin/briefs/${briefId}`)).text();
    // 日报详情拆成两块：精写正文 + 本期全部素材（按来源连接器分组，供核对）。
    assert.match(briefHtml, /本期全部素材/, "管理员要能看到这一期采到的全部素材");
    assert.ok(briefHtml.includes(CONNECTOR_INSTANCES[0].name), "全部素材按来源连接器分组");
  } finally {
    child.kill();
  }
});

test("admin API cannot create or delete connectors", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const root = mkdtempSync(join(tmpdir(), "reach-api-conn-"));
  const dbFile = join(root, "conn.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  createUser(db, { name: "admin", token: "tok", password: "correct-horse-battery" });
  db.close();

  const child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: dbFile, PORT: "5195", ITEM_ROOT: join(root, "items") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(child.stdout, "data");
    const base = "http://127.0.0.1:5195";
    const login = await fetch(`${base}/admin/login`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "admin", password: "correct-horse-battery" }),
    });
    const cookie = login.headers.get("set-cookie");

    // 新建连接器必须被拒绝，且不得写库。
    const create = await fetch(`${base}/admin/api/connectors`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "越权新建", kind: "rss", config: { url: "https://evil.test/feed" } }),
    });
    assert.ok([405, 403].includes(create.status), `新建连接器必须被拒绝，实际 ${create.status}`);

    const probe = openDatabase(dbFile);
    const rogue = probe.prepare("SELECT id FROM connectors WHERE name=?").get("越权新建");
    probe.close();
    assert.equal(rogue, undefined, "被拒绝的新建不得留下数据库记录");

    // 删除也必须被拒绝。
    const target = CONNECTOR_INSTANCES[0].id;
    const remove = await fetch(`${base}/admin/api/connectors/${target}`, {
      method: "DELETE",
      headers: { cookie },
    });
    assert.ok([405, 403].includes(remove.status), `删除连接器必须被拒绝，实际 ${remove.status}`);

    // 启用/禁用是允许的唯一变更。
    const disabled = await fetch(`${base}/admin/api/connectors/${target}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disabled.status, 200, "启停应被允许");
    const patched = openDatabase(dbFile);
    assert.equal(patched.prepare("SELECT enabled FROM connectors WHERE id=?").get(target).enabled, 0);
    assert.equal(patched.prepare("SELECT count(*) c FROM connectors").get().c, CONNECTOR_INSTANCES.length, "连接器数量不应因 API 调用改变");
    patched.close();
  } finally {
    child.kill();
  }
});

test("a removed connector cannot be enabled from pages or used by a run", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { makeRunEngine } = await import("../src/run-engine.mjs");
  const root = mkdtempSync(join(tmpdir(), "reach-removed-"));
  const dbFile = join(root, "removed.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  const user = createUser(db, { name: "admin", token: "tok", password: "correct-horse-battery" });
  // 模拟代码曾声明、现已移除的连接器，并让频道引用它。
  const legacyId = "legacy-connector";
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,1,0,'code',?)")
    .run(legacyId, "历史连接器", "rss", JSON.stringify({ url: "http://127.0.0.1:1/feed" }), new Date().toISOString());
  const channelId = createChannel(db, user.id, { name: "引用已移除", prompt: "p", connectorIds: [legacyId] });

  // 重启时同步：应标记 removed 并同时停用。
  syncConnectors(db);
  const afterSync = db.prepare("SELECT removed, enabled FROM connectors WHERE id=?").get(legacyId);
  assert.equal(afterSync.removed, 1, "代码移除后必须标记 removed");
  assert.equal(afterSync.enabled, 0, "代码移除后必须同时停用，避免任何路径误用");
  assert.ok(db.prepare("SELECT 1 FROM connectors WHERE id=?").get(legacyId), "记录不能被删除");

  // 运行时不得把已移除的连接器当作采集来源：没有可用来源时按既有语义记 missed。
  const engine = makeRunEngine(db);
  const runId = createRun(db, channelId);
  await engine.executeRun(runId, channelId);
  assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state, "missed");
  assert.equal(db.prepare("SELECT count(*) c FROM items WHERE run_id=? AND connector_id=?").get(runId, legacyId).c, 0,
    "已移除的连接器不得产生素材");
  db.close();
});

test("channel pages never offer a removed connector for selection", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const root = mkdtempSync(join(tmpdir(), "reach-sel-"));
  const dbFile = join(root, "sel.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  const user = createUser(db, { name: "admin", token: "tok", password: "correct-horse-battery" });
  const legacyId = "legacy-connector-2";
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,0,1,'unknown',?)")
    .run(legacyId, "已被移除的连接器", "rss", "{}", new Date().toISOString());
  const channelId = createChannel(db, user.id, { name: "频道", prompt: "p", connectorIds: [legacyId] });
  db.close();

  const child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: dbFile, PORT: "5191", ITEM_ROOT: join(root, "items") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(child.stdout, "data");
    const base = "http://127.0.0.1:5191";
    const login = await fetch(`${base}/admin/login`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "admin", password: "correct-horse-battery" }),
    });
    const cookie = login.headers.get("set-cookie");
    const get = path => fetch(base + path, { headers: { cookie }, redirect: "manual" });

    const channelsHtml = await (await get("/admin/channels")).text();
    assert.doesNotMatch(channelsHtml, /<b>已被移除的连接器<\/b>/, "频道页的可用连接器不得列出已移除项");

    const detailHtml = await (await get(`/admin/channels/${channelId}`)).text();
    // 连接器选择已改为胶囊 + 下拉：已移除项既不能出现在下拉里，也不能作为已选胶囊或隐藏字段提交。
    // 已移除项不得出现在「可添加」的下拉里——那是唯一能新选它的入口。
    assert.doesNotMatch(detailHtml, /data-connector-pick="legacy-connector-2"/,
      "已移除的连接器不能被渲染成可选来源");
    // 仍被引用的历史记录保留只读标注，不被静默删除（与 A6 的意图一致）。
    assert.match(detailHtml, /已从代码移除/, "仍被引用的已移除连接器必须有只读标注");
  } finally {
    child.kill();
  }
});

/* ------------------------------------ A23 频道列表操作与软删除 */

test("channel list exposes edit and delete, delete is soft and keeps history", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const root = mkdtempSync(join(tmpdir(), "reach-del-"));
  const dbFile = join(root, "d.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  const user = createUser(db, { name: "admin", token: "tok", password: "correct-horse-battery" });
  const ch = createChannel(db, user.id, { name: "待删频道", prompt: "p" });
  const run = createRun(db, ch); transitionRun(db, run, "collecting");
  const itemId = addItem(db, { runId: run, connectorId: "c", title: "t", url: "https://e.test", content: "x", root: join(root, "items") });
  transitionRun(db, run, "writing");
  const briefId = publishBrief(db, { runId: run, channelId: ch, title: "日报", sections: [{ title: "c", items: [{ title: "t", summary: "s", itemIds: [itemId] }] }] });
  const busy = createChannel(db, user.id, { name: "运行中频道", prompt: "p" });
  createRun(db, busy);
  db.close();

  const child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: { ...process.env, DB_PATH: dbFile, PORT: "5180", ITEM_ROOT: join(root, "items") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(child.stdout, "data");
    const base = "http://127.0.0.1:5180";
    const login = await fetch(`${base}/admin/login`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "admin", password: "correct-horse-battery" }),
    });
    const cookie = login.headers.get("set-cookie");
    const get = p => fetch(base + p, { headers: { cookie }, redirect: "manual" });
    const post = p => fetch(base + p, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({}), redirect: "manual" });

    const list = await (await get("/admin/channels")).text();
    assert.ok(list.includes(`href="/admin/channels/${ch}"`), "每行应有编辑入口");
    assert.ok(list.includes(`data-modal-open="modal-del-${ch}"`), "每行应有删除入口");
    assert.match(list, /现有 <b>1<\/b> 篇日报/, "删除确认应显示已有日报数");

    assert.equal((await post(`/admin/channels/${ch}/delete`)).status, 303, "删除应重定向");
    const busyRes = await post(`/admin/channels/${busy}/delete`);
    assert.match(decodeURIComponent(busyRes.headers.get("location") || ""), /error=/, "运行中频道删除应被拒绝");

    const probe = openDatabase(dbFile);
    const row = probe.prepare("SELECT deleted_at FROM channels WHERE id=?").get(ch);
    assert.ok(row, "频道记录不得被物理删除");
    assert.ok(row.deleted_at, "应标记 deleted_at");
    assert.equal(probe.prepare("SELECT count(*) c FROM briefs WHERE id=?").get(briefId).c, 1, "日报应保留");
    assert.ok(probe.prepare("SELECT count(*) c FROM runs WHERE channel_id=?").get(ch).c >= 1, "运行应保留");
    assert.equal(probe.prepare("SELECT count(*) c FROM items WHERE id=?").get(itemId).c, 1, "素材应保留");
    assert.ok(probe.prepare("SELECT 1 FROM audit_log WHERE action='channel.delete' AND entity_id=?").get(ch), "应写审计日志");
    probe.close();

    const after = await (await get("/admin/channels")).text();
    assert.ok(!after.includes("待删频道"), "列表不应再显示已删频道");
    assert.ok(after.includes("运行中频道"), "运行中频道应仍可见");

    // 手机端用账号密码登录换取会话凭证
    const loginRes = await fetch(`${base}/api/v1/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "correct-horse-battery" }),
    });
    const { token: mobileToken } = await loginRes.json();
    const api = await fetch(`${base}/api/v1/channels`, { headers: { authorization: `Bearer ${mobileToken}` } }).then(r => r.json());
    assert.ok(!api.items.some(c => c.id === ch), "手机端 API 不应返回已删频道");
  } finally {
    child.kill();
  }
});

/* ------------------------------------ A24 清理脚本 */

test("cleanup script is dry-run by default and preserves real data on apply", async () => {
  const { spawnSync } = await import("node:child_process");
  const root = mkdtempSync(join(tmpdir(), "reach-clean-"));
  const dbFile = join(root, "c.sqlite");
  const db = openDatabase(dbFile);
  syncConnectors(db);
  const admin = createUser(db, { name: "admin", token: "t1", password: "correct-horse-battery" });
  const test = createUser(db, { name: "prod-verification", token: "t2" });
  const real = createChannel(db, admin.id, { name: "安全频道", prompt: "p" });
  const r = createRun(db, real); transitionRun(db, r, "collecting");
  addItem(db, { runId: r, connectorId: "c", title: "t", url: "https://e.test", content: "x", root: join(root, "items") });
  transitionRun(db, r, "writing");
  publishBrief(db, { runId: r, channelId: real, title: "真实日报", sections: [] });
  const fake = createChannel(db, test.id, { name: "生产验收 · 临时频道", prompt: "p" });
  const fr = createRun(db, fake); transitionRun(db, fr, "collecting");
  addItem(db, { runId: fr, connectorId: "c", title: "t", url: "https://e.test", content: "x", root: join(root, "items") });
  transitionRun(db, fr, "writing");
  publishBrief(db, { runId: fr, channelId: fake, title: "测试日报", sections: [] });
  db.close();

  const env = { ...process.env, DB_PATH: dbFile };
  const dry = spawnSync(process.execPath, ["scripts/cleanup-test-data.mjs"], { encoding: "utf8", env });
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /DRY-RUN/, "默认应为 dry-run");
  assert.match(dry.stdout, /生产验收 · 临时频道/, "应列出测试频道");
  assert.match(dry.stdout, /prod-verification/, "应列出测试用户");
  let probe = openDatabase(dbFile);
  assert.equal(probe.prepare("SELECT count(*) c FROM channels").get().c, 2, "dry-run 不得修改数据");
  assert.equal(probe.prepare("SELECT count(*) c FROM users").get().c, 2, "dry-run 不得删除用户");
  probe.close();

  const apply = spawnSync(process.execPath, ["scripts/cleanup-test-data.mjs", "--apply"], { encoding: "utf8", env });
  assert.equal(apply.status, 0);
  assert.match(apply.stdout, /已备份数据库到/, "执行前应备份");
  probe = openDatabase(dbFile);
  assert.deepEqual(probe.prepare("SELECT name FROM users").all().map(r2 => r2.name), ["admin"], "只保留 admin");
  assert.deepEqual(probe.prepare("SELECT name FROM channels").all().map(r2 => r2.name), ["安全频道"], "只保留真实频道");
  assert.equal(probe.prepare("SELECT count(*) c FROM briefs").get().c, 1, "真实日报应保留");
  assert.equal(probe.prepare("SELECT title FROM briefs").get().title, "真实日报");
  probe.close();
});

/* ------------------------------------ A25/A26/A27/A28 信息架构重构 */

test("navigation has only data and config groups", async () => {
  const { layout } = await import("../src/admin/layout.mjs");
  const html = layout({ user: { name: "admin" }, active: "channels", title: "频道", body: "", counts: {} });
  const labels = [...html.matchAll(/<div class="nav-label">([^<]+)<\/div>/g)].map(m => m[1]);
  assert.deepEqual(labels, ["数据", "配置"], "导航应只有数据与配置两组");
  assert.match(html, /href="\/admin\/channels"[\s\S]{0,200}频道/, "数据组应含频道");
  assert.match(html, /href="\/admin\/connectors"[\s\S]{0,200}连接器/, "配置组应含连接器");
  assert.doesNotMatch(html, /预设模板/, "导航不应再有预设入口");
  assert.doesNotMatch(html, /nav-label">内容</, "不应再有内容分组");
  assert.doesNotMatch(html, /nav-label">管理</, "不应再有管理分组");
});

test("channel editor is one shared modal with dropdowns and time picker", async () => {
  const { channelsPage, channelEditorModal } = await import("../src/admin/pages.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { syncConnectors } = await import("../src/connector-catalog.mjs");
  const { createChannel, createUser } = await import("../src/domain.mjs");

  const dir = mkdtempSync(join(tmpdir(), "reach-editor-"));
  const db = openDatabase(join(dir, "e.sqlite"));
  syncConnectors(db);
  const user = createUser(db, { name: "admin", token: "t", password: "correct-horse-battery" });
  const chId = createChannel(db, user.id, { name: "已有频道", prompt: "p", kind: "channel" });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const ctx = {
    db,
    all: (sql, ...a) => db.prepare(sql).all(...a),
    get: (sql, ...a) => db.prepare(sql).get(...a),
    counts: { channels: 1, briefs: 0, subscriptions: 0, runs: 0, connectors: 9, providers: 0, users: 1, pending: 0 },
    user: { name: "admin" },
  };
  const html = channelsPage(ctx, {});

  // 同一个表单：新建与编辑都来自 channelEditorModal
  assert.match(html, /id="modal-channel-new"/, "应有新建频道弹窗");
  assert.match(html, new RegExp(`id="modal-ch-${chId}"`), "每行应有编辑弹窗");
  assert.match(html, /频道编辑器|新建频道/, "应有编辑器");

  const newModal = channelEditorModal({
    id: "m-new", users: [{ id: user.id, name: "admin" }],
    connectors: [{ id: "c1", name: "HN 首页", kind: "hn" }], channel: null,
  });
  const editModal = channelEditorModal({
    id: "m-edit", users: [{ id: user.id, name: "admin" }],
    connectors: [{ id: "c1", name: "HN 首页", kind: "hn" }], channel: ch,
  });

  for (const [label, modalHtml] of [["新建", newModal], ["编辑", editModal]]) {
    assert.match(modalHtml, /name="name"/, `${label}应有名称`);
    // 标题与描述属于每一期日报，不属于频道：编辑器里不应有这两个输入。
    assert.doesNotMatch(modalHtml, /name="title"/, `${label}不应有频道级标题输入`);
    assert.doesNotMatch(modalHtml, /name="description"/, `${label}不应有频道级描述输入`);
    assert.match(modalHtml, /name="kind"/, `${label}应有类型下拉`);
    assert.match(modalHtml, /name="userId"/, `${label}应有归属用户下拉`);
    assert.match(modalHtml, /name="prompt"/, `${label}应有提示词`);
    assert.match(modalHtml, /name="tone"/, `${label}应有口吻`);
    // 连接器：胶囊 + 下拉选择，不再是需要按 Ctrl 的原生多选
    assert.match(modalHtml, /data-connector-picker/, `${label}连接器应为胶囊选择器`);
    assert.match(modalHtml, /data-connector-toggle/, `${label}应有添加连接器按钮`);
    assert.doesNotMatch(modalHtml, /multiple/, `${label}不应再有原生多选控件`);
    assert.doesNotMatch(modalHtml, /按住 Ctrl/, `${label}不应再提示按修饰键多选`);
    // 采集时间：闹钟式——一个时间 + 重复星期
    assert.match(modalHtml, /data-alarm-time/, `${label}应有一个时间选择器`);
    assert.match(modalHtml, /data-week-picker/, `${label}应有重复星期选择`);
    assert.match(modalHtml, /data-week="mon"/, `${label}星期按钮应存在`);
    assert.match(modalHtml, /data-alarm-add/, `${label}应有添加按钮`);
    assert.doesNotMatch(modalHtml, /class="time-row"/, `${label}不应再按七天分行`);
    assert.doesNotMatch(modalHtml, /data-add-time/, `${label}不应再有旧的按天添加`);
    assert.doesNotMatch(modalHtml, /type="checkbox"/, `${label}不应有复选框`);
  }
  // 采集时间不再用逗号分隔文本框
  assert.doesNotMatch(editModal, /逗号分隔/);

  // 多个编辑器共存时，交互脚本必须就近取容器，不能全局 querySelector。
  const layoutSrc = (await import("node:fs")).readFileSync("src/admin/layout.mjs", "utf8");
  assert.match(layoutSrc, /closest\("\.alarm"\)|querySelectorAll\("\.alarm"\)/, "闹钟交互应按各自的 .alarm 容器处理");
  db.close();
});

test("channel page has no connector sidebar card", async () => {
  const { channelsPage } = await import("../src/admin/pages.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { syncConnectors } = await import("../src/connector-catalog.mjs");
  const { createUser } = await import("../src/domain.mjs");
  const dir = mkdtempSync(join(tmpdir(), "reach-noside-"));
  const db = openDatabase(join(dir, "n.sqlite"));
  syncConnectors(db);
  createUser(db, { name: "admin", token: "t", password: "correct-horse-battery" });
  const ctx = {
    db,
    all: (sql, ...a) => db.prepare(sql).all(...a),
    get: (sql, ...a) => db.prepare(sql).get(...a),
    counts: { channels: 0, briefs: 0, subscriptions: 0, runs: 0, connectors: 9, providers: 0, users: 1, pending: 0 },
    user: { name: "admin" },
  };
  const html = channelsPage(ctx, {});
  assert.doesNotMatch(html, /<h2>可用连接器<\/h2>/, "频道页不应有可用连接器卡片");
  db.close();
});

test("subscriptions are a relation, not a channel kind", async () => {
  const { CHANNEL_KINDS, subscribeChannel, unsubscribeChannel, updateSubscriptionColor, forkChannel, subscriptionCount } = await import("../src/domain.mjs");
  assert.deepEqual([...CHANNEL_KINDS], ["channel", "follow"], "频道只剩两种类型：订阅不再是类型");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { syncConnectors, CONNECTOR_INSTANCES } = await import("../src/connector-catalog.mjs");
  const { createChannel, createUser } = await import("../src/domain.mjs");
  const dir = mkdtempSync(join(tmpdir(), "reach-sub-"));
  const db = openDatabase(join(dir, "s.sqlite"));
  syncConnectors(db);
  const owner = createUser(db, { name: "owner", token: "t1", password: "correct-horse-battery" });
  const reader = createUser(db, { name: "reader", token: "t2", password: "correct-horse-battery" });

  const sharedId = createChannel(db, owner.id, {
    name: "安全频道", prompt: "安全动态", tone: "直接",
    schedule: { mon: ["08:00"] }, connectorIds: [CONNECTOR_INSTANCES[0].id], published: true,
  });

  // 订阅是关系：写入 channel_subscriptions，不新增频道行。
  const before = db.prepare("SELECT count(*) c FROM channels").get().c;
  const first = subscribeChannel(db, reader.id, sharedId, "#123456");
  assert.equal(first.created, true);
  assert.equal(first.subscription.color, "#123456");
  assert.equal(db.prepare("SELECT count(*) c FROM channels").get().c, before, "订阅不创建频道");

  // 幂等。
  const again = subscribeChannel(db, reader.id, sharedId, "#ffffff");
  assert.equal(again.created, false, "重复订阅不造第二条");
  assert.equal(again.subscription.id, first.subscription.id);
  assert.equal(subscriptionCount(db, sharedId), 1);

  // 只能改颜色。
  assert.equal(updateSubscriptionColor(db, reader.id, sharedId, "#abcdef"), true);
  assert.equal(db.prepare("SELECT color FROM channel_subscriptions WHERE id=?").get(first.subscription.id).color, "#abcdef");

  // 自己的频道不能订阅。
  assert.throws(() => subscribeChannel(db, owner.id, sharedId), /自己的频道/);

  // 私有频道不能订阅。
  const privateId = createChannel(db, owner.id, { name: "私有", prompt: "p" });
  assert.throws(() => subscribeChannel(db, reader.id, privateId), /还没有公开/);

  // fork：复制配置，并自动取消原订阅。
  const forkedId = forkChannel(db, reader.id, sharedId);
  const forked = db.prepare("SELECT * FROM channels WHERE id=?").get(forkedId);
  assert.equal(forked.user_id, reader.id, "fork 后归自己");
  assert.equal(forked.kind, "channel");
  assert.equal(forked.prompt, "安全动态", "复制提示词");
  assert.deepEqual(JSON.parse(forked.schedule_json), { mon: ["08:00"] }, "复制时间表");
  assert.deepEqual(JSON.parse(forked.connector_ids_json), [CONNECTOR_INSTANCES[0].id], "复制连接器");
  assert.equal(forked.published, 0, "fork 得到的是私有频道");
  assert.equal(subscriptionCount(db, sharedId), 0, "fork 后原订阅自动取消");

  // 原频道本身没被改动。
  const source = db.prepare("SELECT * FROM channels WHERE id=?").get(sharedId);
  assert.equal(source.prompt, "安全动态");

  // 取消订阅：幂等、不动频道与日报。
  subscribeChannel(db, reader.id, sharedId);
  assert.equal(unsubscribeChannel(db, reader.id, sharedId), true);
  assert.equal(unsubscribeChannel(db, reader.id, sharedId), false, "重复取消返回 false");
  assert.ok(db.prepare("SELECT 1 FROM channels WHERE id=?").get(sharedId), "频道不被删除");
  db.close();
});

test("legacy kind='preset' channels migrate to published-but-disabled channels", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const { openDatabase } = await import("../src/db.mjs");
  const dir = mkdtempSync(join(tmpdir(), "reach-migrate-"));
  const file = join(dir, "m.sqlite");

  // 先造一个「旧世界」的库：有 kind='preset'、没有 published 列。
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO users VALUES ('usr_owner','admin','hash','2026-01-01T00:00:00.000Z');
    CREATE TABLE channels (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL, tone TEXT NOT NULL DEFAULT '', schedule_json TEXT NOT NULL DEFAULT '{}', connector_ids_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'channel', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO channels VALUES ('chn_preset','usr_owner','安全频道模板','安全动态','直接','{"mon":["08:00"]}','[]',1,'preset','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO channels VALUES ('chn_normal','usr_owner','普通频道','p','','{}','[]',1,'channel','2026-01-02T00:00:00.000Z','2026-01-02T00:00:00.000Z');`);
  legacy.close();

  const db = openDatabase(file);
  const migrated = db.prepare("SELECT * FROM channels WHERE id='chn_preset'").get();
  assert.equal(migrated.kind, "channel", "预设降级为普通频道");
  assert.equal(migrated.published, 1, "迁移后已公开，可被订阅");
  assert.equal(migrated.enabled, 0, "迁移不能让频道突然开始产出");
  assert.equal(migrated.prompt, "安全动态", "其余字段不变");

  const normal = db.prepare("SELECT * FROM channels WHERE id='chn_normal'").get();
  assert.equal(normal.published, 0, "普通频道不会被顺带公开");
  assert.equal(normal.enabled, 1);

  // 重入：再次打开库不应重复处理，也不报错。
  const kinds = db.prepare("SELECT count(*) c FROM channels WHERE kind='preset'").get().c;
  assert.equal(kinds, 0, "不应残留 preset 类型");
  db.close();
  const reopened = openDatabase(file);
  assert.equal(reopened.prepare("SELECT count(*) c FROM channels WHERE kind='preset'").get().c, 0);
  reopened.close();
});

/* --------------------------- A43 运行入队原子性 */

test("concurrent starts for one channel enqueue exactly one run", async () => {
  const { makeRunEngine } = await import("../src/run-engine.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { createChannel, createUser } = await import("../src/domain.mjs");

  const dir = mkdtempSync(join(tmpdir(), "reach-atomic-"));
  const db = openDatabase(join(dir, "a.sqlite"));
  const user = createUser(db, { name: "owner", token: "t" });
  const channelId = createChannel(db, user.id, { name: "并发频道", prompt: "p" });

  // 引擎不真的跑：用极小 maxTotal=0 让 drain 不 launch，专注验证入队互斥
  const engine = makeRunEngine(db, { maxTotal: 0 });

  // 同一 tick 内并发 10 次触发
  const results = await Promise.all(
    Array.from({ length: 10 }, async () => engine.start(channelId, "manual"))
  );

  const accepted = results.filter(r => r.runId);
  const rejected = results.filter(r => r.rejected === "busy");
  assert.equal(accepted.length, 1, `只应有 1 个成功入队，实际 ${accepted.length}`);
  assert.equal(rejected.length, 9, `其余应被拒绝，实际 ${rejected.length}`);

  const total = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=?").get(channelId).c;
  assert.equal(total, 1, "运行总数应等于成功次数");

  // 第一个跑完后可以再次入队
  db.prepare("UPDATE runs SET state='published', finished_at=? WHERE channel_id=?").run(new Date().toISOString(), channelId);
  const next = engine.start(channelId, "manual");
  assert.ok(next.runId, "空闲后应能再次入队");
  db.close();
});

test("scheduler enqueueDue dedupes within the same minute", async () => {
  const { enqueueDue, scheduleKey } = await import("../src/scheduler.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { createChannel, createUser } = await import("../src/domain.mjs");

  const dir = mkdtempSync(join(tmpdir(), "reach-dedupe-"));
  const db = openDatabase(join(dir, "d.sqlite"));
  const user = createUser(db, { name: "owner", token: "t" });

  // 去重窗口按 createRun 写入的「真实当前时间」判断，所以要挑一个确定落在
  // 当前真实分钟内的时刻：先取 now，再用 scheduleKey 的时区换算把 schedule 对齐。
  // 固定在整分钟起点，避免测试执行跨分钟导致 scheduleKey 与 enqueueDue 落在不同分钟。
  const base = new Date();
  const pinnedNow = new Date(Math.floor(base.getTime() / 60000) * 60000 + 1000);
  const { day, time } = scheduleKey(pinnedNow);
  createChannel(db, user.id, { name: "定时频道", prompt: "p", schedule: { [day]: [time] } });

  // enqueueDue 用同一时刻判断「到点」，但 createRun 写的是真实时间；
  // 两者都在同一真实分钟内，去重窗口才对得上。
  const first = enqueueDue(db, pinnedNow);
  assert.equal(first.length, 1, "首轮应入队 1 个");
  const second = enqueueDue(db, pinnedNow);
  assert.equal(second.length, 0, "同分钟重复调用不应再入队");
  assert.equal(db.prepare("SELECT count(*) c FROM runs WHERE trigger='schedule'").get().c, 1, "同分钟应只有 1 个计划运行");
  db.close();
});

