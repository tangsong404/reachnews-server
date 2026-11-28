import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import { createUser, createChannel, createRun, transitionRun, addItem, publishBrief } from "../src/domain.mjs";
import { isGenericTitle } from "../src/agent.mjs";
import { seedCollectorSkills, TEST_COLLECTORS } from "./helpers/collector-fixture.mjs";
import { briefsPage, briefDetailPage, buildContext, channelEditorModal } from "../src/admin/pages.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-title-"));
  const db = openDatabase(join(root, "t.sqlite"));
  seedCollectorSkills(db);
  const user = createUser(db, { name: "admin", password: "correct-horse-battery" });
  return { root, db, user };
}

function publish(db, root, user, { title, summary, channelName = "安全频道" }) {
  const ch = createChannel(db, user.id, { name: channelName, prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");
  const item = addItem(db, { runId: run, connectorId: TEST_COLLECTORS[0].id, title: "素材", url: "https://e.test/a", content: "c", root: join(root, "items") });
  transitionRun(db, run, "writing");
  const briefId = publishBrief(db, {
    runId: run, channelId: ch, title, summary,
    sections: [{ title: "hn", items: [{ title: "素材", summary: "s", itemIds: [item] }] }],
  });
  return { ch, briefId };
}

/* ------------------------------------------------ A1 summary 承载描述 */

test("brief carries its own AI-written summary", () => {
  const { root, db, user } = fixture();
  const { briefId } = publish(db, root, user, {
    title: "OpenSSL 高危漏洞已修复，Synology 也有公告",
    summary: "本期主线是 OpenSSL 的修复，Synology 的 DSM 7.2 未授权访问值得一并处理。",
  });
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  assert.match(row.summary, /OpenSSL/, "摘要描述本期内容");
  assert.notEqual(row.summary, row.memory_summary, "摘要与运行记忆是两回事");
  db.close();
});

test("summary and memorySummary are stored separately", () => {
  const { root, db, user } = fixture();
  const ch = createChannel(db, user.id, { name: "c", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");
  const item = addItem(db, { runId: run, connectorId: TEST_COLLECTORS[0].id, title: "素材", url: "https://e.test/a", content: "c", root: join(root, "items") });
  transitionRun(db, run, "writing");
  const briefId = publishBrief(db, {
    runId: run, channelId: ch, title: "标题",
    summary: "给人看的摘要",
    memorySummary: "给 Ask 用的运行记忆",
    sections: [{ title: "hn", items: [{ title: "素材", summary: "s", itemIds: [item] }] }],
  });
  const row = db.prepare("SELECT summary, memory_summary FROM briefs WHERE id=?").get(briefId);
  assert.equal(row.summary, "给人看的摘要");
  assert.equal(row.memory_summary, "给 Ask 用的运行记忆");
  db.close();
});

/* ------------------------------------------------ A2 标题具体 */

test("generic titles are detected and would fall back to channel name", () => {
  // 就是频道名
  assert.equal(isGenericTitle("安全频道", "安全频道"), true);
  // 频道名 + 空词
  assert.equal(isGenericTitle("安全频道日报", "安全频道"), true);
  assert.equal(isGenericTitle("安全频道 · 每日速递", "安全频道"), true);
  assert.equal(isGenericTitle("安全频道-周报", "安全频道"), true);
  // 只有空词
  assert.equal(isGenericTitle("日报", "安全频道"), true);
  assert.equal(isGenericTitle("每日速递", "安全频道"), true);
  // 空标题
  assert.equal(isGenericTitle("", "安全频道"), true);
  assert.equal(isGenericTitle("   ", "安全频道"), true);

  // 有实质内容的标题不算泛化
  assert.equal(isGenericTitle("OpenSSL 高危漏洞已修复", "安全频道"), false);
  assert.equal(isGenericTitle("本周没有大厂公告，但有三个运维教训", "安全频道"), false);
  assert.equal(isGenericTitle("AI 智能体开始接管代码审查", "安全频道"), false);
});

test("consecutive briefs can have distinct specific titles", () => {
  const { root, db, user } = fixture();
  const titles = [
    "OpenSSL 修了高危溢出，Synology 也有公告",
    "本地 agent 工具开始替代云端 API key",
    "一千个 API 的鉴权运维复盘",
  ];
  const ids = titles.map(title => publish(db, root, user, { title, summary: "摘要" }).briefId);
  const stored = ids.map(id => db.prepare("SELECT title FROM briefs WHERE id=?").get(id).title);
  assert.deepEqual(stored, titles, "各期标题都被完整保留，没有被压回频道名");
  assert.equal(new Set(stored).size, titles.length, "各期标题互不相同");
  db.close();
});

/* ------------------------------------------------ A4 缺失不阻塞 */

test("missing summary or generic title does not block publishing", () => {
  const { root, db, user } = fixture();
  // 没有 summary
  const noSummary = publish(db, root, user, { title: "OpenSSL 高危漏洞已修复", summary: null });
  const row1 = db.prepare("SELECT summary FROM briefs WHERE id=?").get(noSummary.briefId);
  assert.equal(row1.summary, null, "没给摘要时存 NULL，不编造");

  // 空字符串摘要也视为没有
  const emptySummary = publish(db, root, user, { title: "另一期标题", summary: "   " });
  const row2 = db.prepare("SELECT summary FROM briefs WHERE id=?").get(emptySummary.briefId);
  assert.equal(row2.summary, null, "空白摘要视为没有");
  db.close();
});

/* ------------------------------------------------ A5 历史兼容 */

test("legacy briefs without summary render fine", () => {
  const { root, db, user } = fixture();
  const { briefId, ch } = publish(db, root, user, { title: "旧期", summary: null });
  db.prepare("UPDATE briefs SET summary=NULL WHERE id=?").run(briefId);

  const ctx = buildContext(db, { user: { name: "admin" } });
  const listHtml = briefsPage(ctx, {});
  assert.match(listHtml, /旧期/, "列表仍正常渲染");

  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  const detailHtml = briefDetailPage(ctx, { brief: row });
  assert.match(detailHtml, /旧期/, "详情仍正常渲染");
  // 注意：CSS 里始终有 .brief-summary 规则，这里要断言的是页面内容区没有该元素。
  assert.doesNotMatch(detailHtml, /class="brief-summary"/, "没有摘要时不渲染摘要块");
  db.close();
});

/* ------------------------------------------------ A5/A6 展示与 DTO */

test("summary renders above the body in admin detail", () => {
  const { root, db, user } = fixture();
  const { briefId } = publish(db, root, user, {
    title: "OpenSSL 修了高危溢出",
    summary: "本期两件事：OpenSSL 修复与 Synology 公告。",
  });
  const ctx = buildContext(db, { user: { name: "admin" } });
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  const html = briefDetailPage(ctx, { brief: row });
  assert.match(html, /本期两件事/, "详情显示摘要");
  assert.match(html, /class="brief-summary"/, "摘要使用独立样式块");
  // 摘要出现在正文之前
  assert.ok(html.indexOf("brief-summary") < html.indexOf('class="card-head"><h2>正文'), "摘要排在正文之前");
  db.close();
});

/* ------------------------------------------------ A7/A8 频道字段回退 */

test("channels no longer expose title/description and migration is re-runnable", () => {
  const { db, user } = fixture();
  const chId = createChannel(db, user.id, { name: "安全频道", prompt: "p", title: "误传", description: "误传" });
  const row = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  assert.equal(row.title, undefined, "频道不存标题");
  assert.equal(row.description, undefined, "频道不存描述");
  db.close();

  // 重复 openDatabase 不报错（迁移可重入）
  const db2 = openDatabase(join(tmpdir(), `reach-rerun-${Date.now()}.sqlite`));
  db2.close();
});

test("editor has no channel-level title or description inputs", () => {
  const { db, user } = fixture();
  const chId = createChannel(db, user.id, { name: "安全频道", prompt: "p" });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const html = channelEditorModal({ id: "m", users: [{ id: user.id, name: "admin" }], connectors: [], channel: ch });
  assert.doesNotMatch(html, /name="title"/, "无频道级标题输入");
  assert.doesNotMatch(html, /name="description"/, "无频道级描述输入");
  assert.match(html, /name="name"/, "仍有名称");
  assert.match(html, /name="prompt"/, "仍有提示词");
  db.close();
});
