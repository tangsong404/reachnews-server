import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import {
  createUser, createChannel, createRun, transitionRun, addItem, publishBrief,
  settleStaleRuns, RUN_OVERALL_TIMEOUT_MS,
} from "../src/domain.mjs";
import { scheduleToReminders, weekdayLabel, channelEditorModal } from "../src/admin/pages.mjs";
import { seedCollectorSkills, TEST_COLLECTORS } from "./helpers/collector-fixture.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-ux-"));
  const db = openDatabase(join(root, "ux.sqlite"));
  seedCollectorSkills(db);
  const user = createUser(db, { name: "admin", password: "correct-horse-battery" });
  return { root, db, user };
}

/* --------------------------------------------- A1/A2 闹钟式时间 */

test("schedule collapses into time+weekday reminders", () => {
  const reminders = scheduleToReminders({ mon: ["08:00"], tue: ["08:00"], wed: ["08:00"], sat: ["20:30"] });
  assert.equal(reminders.length, 2, "同时间多天合并成一条，不同时间各自一条");
  // 按时间排序：08:00 在前
  assert.equal(reminders[0].time, "08:00");
  assert.deepEqual(reminders[0].days, ["mon", "tue", "wed"]);
  assert.equal(reminders[1].time, "20:30");
  assert.deepEqual(reminders[1].days, ["sat"]);
});

test("same weekday with two times stays two reminders", () => {
  const reminders = scheduleToReminders({ mon: ["08:00", "20:00"] });
  assert.equal(reminders.length, 2, "同一天两个时刻是两条提醒");
  assert.deepEqual(reminders.map(r => r.time), ["08:00", "20:00"]);
});

test("weekday labels merge contiguous ranges", () => {
  assert.equal(weekdayLabel(["mon", "tue", "wed", "thu", "fri"]), "周一至周五");
  assert.equal(weekdayLabel(["sat", "sun"]), "周六、周日", "两天的连续段不写成「周六至周日」");
  assert.equal(weekdayLabel(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]), "每天");
  assert.equal(weekdayLabel(["mon", "wed"]), "周一、周三", "不连续时逐个列出");
  assert.equal(weekdayLabel([]), "不重复");
  assert.equal(weekdayLabel(["mon", "tue", "wed", "fri"]), "周一、周二、周三、周五", "断开的段不强行合并");
});

test("editor renders one time picker plus weekday buttons, not seven rows", () => {
  const { db, user } = fixture();
  const chId = createChannel(db, user.id, {
    name: "频道", prompt: "p", schedule: { mon: ["08:00"], tue: ["08:00"] },
    collectorSkillIds: [TEST_COLLECTORS[0].id],
  });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const html = channelEditorModal({
    id: "m", users: [{ id: user.id, name: "admin" }],
    connectors: [{ id: TEST_COLLECTORS[0].id, name: TEST_COLLECTORS[0].name, kind: "hn" }],
    channel: ch,
  });

  assert.match(html, /data-alarm-time/, "有一个时间选择器");
  assert.match(html, /data-week-picker/, "有重复星期选择");
  assert.equal((html.match(/data-week="/g) || []).length, 7, "七个星期按钮");
  assert.doesNotMatch(html, /class="time-row"/, "不再按七天分行");
  // 已存在的 08:00（周一、周二）渲染成一条提醒，带两个隐藏字段
  assert.match(html, /data-alarm-row/, "已有提醒被渲染");
  assert.match(html, /class="alarm-time">08:00</, "显示时间");
  assert.match(html, /class="alarm-days">周一、周二</, "显示重复星期");
  assert.equal((html.match(/name="sched_mon"/g) || []).length, 1, "隐藏字段仍按天提交");
  assert.equal((html.match(/name="sched_tue"/g) || []).length, 1);
  db.close();
});

/* --------------------------------------------- A3 存储格式不变 */

test("schedule storage format is unchanged by the new input", () => {
  const { db, user } = fixture();
  const schedule = { mon: ["08:00"], tue: ["08:00"], sun: ["20:30"] };
  const chId = createChannel(db, user.id, { name: "c", prompt: "p", schedule });
  const row = db.prepare("SELECT schedule_json FROM channels WHERE id=?").get(chId);
  assert.deepEqual(JSON.parse(row.schedule_json), schedule, "落库仍是 { day: [HH:MM] }");
  // 再经闹钟折叠回来，语义等价
  const back = scheduleToReminders(JSON.parse(row.schedule_json));
  assert.deepEqual(back.find(r => r.time === "08:00").days, ["mon", "tue"]);
  db.close();
});

/* --------------------------------------------- A4 采集 Skill胶囊 */

test("connector picker is chips plus a dropdown, no multi-select", () => {
  const { db, user } = fixture();
  const chId = createChannel(db, user.id, {
    name: "c", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id],
  });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const connectors = TEST_COLLECTORS.slice(0, 3).map(c => ({ id: c.id, name: c.name, kind: c.kind }));
  const html = channelEditorModal({ id: "m", users: [{ id: user.id, name: "admin" }], connectors, channel: ch });

  assert.match(html, /data-connector-picker/, "胶囊容器");
  assert.match(html, /data-connector-chip=/, "已选项渲染成胶囊");
  assert.match(html, /data-connector-toggle/, "有添加按钮");
  assert.match(html, /data-connector-menu/, "有下拉菜单");
  assert.doesNotMatch(html, /\smultiple[\s>]/, "不再有原生多选");
  assert.doesNotMatch(html, /按住\s*Ctrl/, "不再提示按修饰键");
  // 已选项在下拉里被禁用，避免重复添加
  assert.match(html, new RegExp(`data-connector-pick="${TEST_COLLECTORS[0].id}"[^>]*disabled`), "已选项在下拉里不可再选");
  // 提交仍用 collectorSkillIds
  assert.match(html, /name="collectorSkillIds"/, "提交新Skill字段");
  db.close();
});

/* --------------------------------------------- A5/A6 已删频道日报 */

test("admin sees briefs of deleted channels, mobile rules unchanged", async () => {
  const { root, db, user } = fixture();
  const ch = createChannel(db, user.id, { name: "将删频道", prompt: "p" });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");
  const item = addItem(db, { runId: run, connectorId: "hn", title: "素材", url: "https://e.test/x", content: "c", root: join(root, "items") });
  transitionRun(db, run, "writing");
  const briefId = publishBrief(db, { runId: run, channelId: ch, title: "历史一期", sections: [{ title: "hn", items: [{ title: "素材", summary: "s", itemIds: [item] }] }] });

  const { softDeleteChannel, liveBrief, liveChannel } = await import("../src/domain.mjs");
  softDeleteChannel(db, ch);

  // 手机端视角：不可见（规则不变）
  assert.equal(liveBrief(db, briefId, user.id), undefined, "手机端仍看不到已删频道的日报");

  // 管理员视角：列表仍包含，并标注
  const { buildContext, briefsPage, briefDetailPage } = await import("../src/admin/pages.mjs");
  const ctx = buildContext(db, { user: { name: "admin" } });
  const listHtml = briefsPage(ctx, {});
  assert.match(listHtml, /历史一期/, "管理员列表仍列出已删频道的日报");
  assert.match(listHtml, /频道已删除/, "并标注频道已删除");

  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  const detailHtml = briefDetailPage(ctx, { brief: row });
  assert.match(detailHtml, /历史一期/, "详情仍可打开");
  assert.match(detailHtml, /频道已删除/, "详情也标注");
  db.close();
});

/* --------------------------------------------- 频道不再承载标题与描述 */

test("channel no longer carries title or description", () => {
  const { db, user } = fixture();
  // 即便调用方传入 title/description，也不该被写进频道：它们属于每一期日报。
  const chId = createChannel(db, user.id, { name: "只有名称", prompt: "p", title: "误传标题", description: "误传描述" });
  const row = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  // 新库不再建这两列；即便旧库残留，代码也不读写、接口不返回。
  assert.equal(row.title, undefined, "频道不存标题");
  assert.equal(row.description, undefined, "频道不存描述");
  assert.equal(row.name, "只有名称", "频道以 name 展示");
  db.close();
});

/* --------------------------------------------- A9 僵尸运行收尾 */

test("stale runs are settled to failed and free the channel", () => {
  const { db, user } = fixture();
  const ch = createChannel(db, user.id, { name: "卡住的频道", prompt: "p" });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");

  // 把创建时间改到很久以前，模拟进程中断留下的僵尸运行
  const longAgo = new Date(Date.now() - RUN_OVERALL_TIMEOUT_MS - 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE runs SET created_at=?, started_at=? WHERE id=?").run(longAgo, longAgo, run);

  const settled = settleStaleRuns(db);
  assert.deepEqual(settled, [run], "超时运行被收尾");

  const after = db.prepare("SELECT state, missed_reason FROM runs WHERE id=?").get(run);
  assert.equal(after.state, "failed", "状态改为 failed");
  assert.match(after.missed_reason, /stale-collecting-timeout/, "记录了收尾原因");

  // 频道不再被占用：活跃运行数为 0
  const active = db.prepare("SELECT count(*) c FROM runs WHERE channel_id=? AND state IN ('queued','collecting','writing')").get(ch).c;
  assert.equal(active, 0, "频道不再被僵尸运行占用");
  db.close();
});

test("fresh runs are not settled", () => {
  const { db, user } = fixture();
  const ch = createChannel(db, user.id, { name: "正在跑", prompt: "p" });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");

  const settled = settleStaleRuns(db);
  assert.deepEqual(settled, [], "未超时的运行不被收尾");
  assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(run).state, "collecting");
  db.close();
});

test("settlement tolerates a run already finished elsewhere", () => {
  const { db, user } = fixture();
  const ch = createChannel(db, user.id, { name: "c", prompt: "p" });
  const run = createRun(db, ch);
  transitionRun(db, run, "collecting");
  const longAgo = new Date(Date.now() - RUN_OVERALL_TIMEOUT_MS - 3600_000).toISOString();
  db.prepare("UPDATE runs SET created_at=?, started_at=? WHERE id=?").run(longAgo, longAgo, run);
  // 别处已经把它推进到 published
  transitionRun(db, run, "writing");
  transitionRun(db, run, "published");

  const settled = settleStaleRuns(db);
  assert.deepEqual(settled, [], "已结束的运行不在收尾范围");
  assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(run).state, "published");
  db.close();
});

/* ---------------------------------------- 失效采集 Skill引用不能挡住保存 */

test("编辑器不提交界面上看不见的采集 Skill（旧实例残留）", () => {
  const { db, user } = fixture();
  // 模拟升级前的老频道：还挂着已被标记为 removed 的旧采集 Skill。
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,1,1,'unknown',?)")
    .run("legacy-connector", "旧实例", "hn", "{}", new Date().toISOString());
  const channelId = createChannel(db, user.id, {
    name: "老频道",
    prompt: "p",
    schedule: { mon: ["08:00"] },
    collectorSkillIds: [TEST_COLLECTORS[0].id],
  });
  db.prepare("UPDATE channels SET collector_skill_ids_json=? WHERE id=?").run(JSON.stringify(["legacy-connector",TEST_COLLECTORS[0].id]),channelId);
  const channel = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
  const connectors=TEST_COLLECTORS;

  const html = channelEditorModal({ id: "m", users: [{ id: user.id, name: "admin" }], connectors, channel });

  // 关键：失效引用既不能出现在隐藏字段里（会让保存被拒），也不能只出现在胶囊里（用户以为它还在）。
  assert.doesNotMatch(html, /value="legacy-connector"/, "失效采集 Skill不得出现在隐藏字段");
  assert.doesNotMatch(html, /data-connector-chip="legacy-connector"/, "失效采集 Skill不得渲染成胶囊");
  assert.match(html, new RegExp(`value="${TEST_COLLECTORS[0].id}"`), "可用采集 Skill必须保留");
  // 用户要被告知发生了什么，否则只会看到「未选择采集 Skill」。
  assert.match(html, /已停用或已移除的采集 Skill/, "失效引用要被明确提示");
});

test("只有失效引用时编辑器显示未选择并有提示", () => {
  const { db, user } = fixture();
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,enabled,removed,source,created_at) VALUES(?,?,?,?,0,0,'unknown',?)")
    .run("disabled-connector", "已停用实例", "rss", "{}", new Date().toISOString());
  const channelId=createChannel(db,user.id,{name:"停用频道",prompt:"p",enabled:false});
  db.prepare("UPDATE channels SET collector_skill_ids_json=? WHERE id=?").run(JSON.stringify(["disabled-connector"]),channelId);
  const channel = db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
  // 页面只把「可用」采集 Skill交给编辑器，这里沿用同一口径。
  const connectors = db.prepare("SELECT id,name,kind FROM connectors WHERE removed=0 AND enabled=1 ORDER BY name").all();

  const html = channelEditorModal({ id: "m", users: [{ id: user.id, name: "admin" }], connectors, channel });
  assert.doesNotMatch(html, /value="disabled-connector"/, "已停用采集 Skill不得出现在隐藏字段");
  assert.match(html, /data-empty/, "没有可用选择时显示空状态");
  assert.match(html, /已停用或已移除的采集 Skill/, "要告诉用户原因");
});

/* ------------------------------------------- 日报软删除 */

test("删除日报是软删除：从列表消失但记录与素材保留", async () => {
  const { root, db, user } = fixture();
  const { addItem, publishBrief, softDeleteBrief, transitionRun, createRun } = await import("../src/domain.mjs");
  const channelId = createChannel(db, user.id, { name: "频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: TEST_COLLECTORS[0].id, title: "素材", url: "https://e.test/x", content: "raw", root });
  transitionRun(db, runId, "writing");
  const briefId = publishBrief(db, {
    runId, channelId, title: "要删的一期",
    sections: [{ title: "组", connectorId: TEST_COLLECTORS[0].id, items: [{ title: "素材", summary: "s", itemIds: [itemId] }] }],
    memorySummary: "m",
  });

  const first = softDeleteBrief(db, briefId);
  assert.deepEqual(first, { found: true, changed: true });
  // 幂等：再删一次不报错也不改时间戳
  const stamp = db.prepare("SELECT deleted_at FROM briefs WHERE id=?").get(briefId).deleted_at;
  assert.deepEqual(softDeleteBrief(db, briefId), { found: true, changed: false });
  assert.equal(db.prepare("SELECT deleted_at FROM briefs WHERE id=?").get(briefId).deleted_at, stamp, "重复删除不应更新时间");

  // 数据都还在：日报行、素材引用、素材原文
  assert.ok(db.prepare("SELECT id FROM briefs WHERE id=?").get(briefId), "日报记录保留");
  assert.ok(db.prepare("SELECT id FROM items WHERE id=?").get(itemId), "素材记录保留");
  const path = db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path;
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(path, "utf8"), "raw", "素材原文保留");

  // 不存在的日报
  assert.deepEqual(softDeleteBrief(db, "does-not-exist"), { found: false, changed: false });
});

test("删除的日报不再出现在后台列表与运行详情", async () => {
  const { root, db, user } = fixture();
  const { addItem, publishBrief, softDeleteBrief, transitionRun, createRun } = await import("../src/domain.mjs");
  const { briefsPage, runDetailPage } = await import("../src/admin/pages.mjs");
  const channelId = createChannel(db, user.id, { name: "频道", prompt: "p", collectorSkillIds: [TEST_COLLECTORS[0].id] });
  const mk = title => {
    const runId = createRun(db, channelId);
    transitionRun(db, runId, "collecting");
    const itemId = addItem(db, { runId, connectorId: TEST_COLLECTORS[0].id, title: "i", url: "https://e.test/x", content: "r", root });
    transitionRun(db, runId, "writing");
    const id = publishBrief(db, { runId, channelId, title, sections: [{ title: "g", connectorId: TEST_COLLECTORS[0].id, items: [{ title: "i", summary: "s", itemIds: [itemId] }] }], memorySummary: "m" });
    return { id, runId };
  };
  const kept = mk("保留期");
  const doomed = mk("删除期");
  softDeleteBrief(db, doomed.id);

  const ctx = { db, all: (sql, ...a) => db.prepare(sql).all(...a), get: (sql, ...a) => db.prepare(sql).get(...a), user, counts: { channels: 1, briefs: 1, runs: 2, connectors: 1, providers: 0, users: 1, pending: 0, subscriptions: 0 } };
  const html = briefsPage(ctx);
  assert.ok(html.includes("保留期"), "未删除的仍在列表");
  assert.ok(!html.includes("删除期"), "已删除的不在列表");

  // 运行详情里也不再显示这一期
  const runRow = db.prepare("SELECT * FROM runs WHERE id=?").get(doomed.runId);
  const runHtml = runDetailPage(ctx, { run: runRow });
  assert.ok(!runHtml.includes("删除期"), "运行详情不再展示已删除的日报");
});
