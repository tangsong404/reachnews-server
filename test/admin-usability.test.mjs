import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import {
  createUser, createChannel, createRun, transitionRun, addItem, publishBrief,
  channelDisplayTitle, settleStaleRuns, RUN_OVERALL_TIMEOUT_MS,
} from "../src/domain.mjs";
import { scheduleToReminders, weekdayLabel, channelEditorModal } from "../src/admin/pages.mjs";
import { syncConnectors, CONNECTOR_INSTANCES } from "../src/connector-catalog.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-ux-"));
  const db = openDatabase(join(root, "ux.sqlite"));
  syncConnectors(db);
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
    connectorIds: [CONNECTOR_INSTANCES[0].id],
  });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const html = channelEditorModal({
    id: "m", users: [{ id: user.id, name: "admin" }],
    connectors: [{ id: CONNECTOR_INSTANCES[0].id, name: CONNECTOR_INSTANCES[0].name, kind: "hn" }],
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

/* --------------------------------------------- A4 连接器胶囊 */

test("connector picker is chips plus a dropdown, no multi-select", () => {
  const { db, user } = fixture();
  const chId = createChannel(db, user.id, {
    name: "c", prompt: "p", connectorIds: [CONNECTOR_INSTANCES[0].id],
  });
  const ch = db.prepare("SELECT * FROM channels WHERE id=?").get(chId);
  const connectors = CONNECTOR_INSTANCES.slice(0, 3).map(c => ({ id: c.id, name: c.name, kind: c.kind }));
  const html = channelEditorModal({ id: "m", users: [{ id: user.id, name: "admin" }], connectors, channel: ch });

  assert.match(html, /data-connector-picker/, "胶囊容器");
  assert.match(html, /data-connector-chip=/, "已选项渲染成胶囊");
  assert.match(html, /data-connector-toggle/, "有添加按钮");
  assert.match(html, /data-connector-menu/, "有下拉菜单");
  assert.doesNotMatch(html, /\smultiple[\s>]/, "不再有原生多选");
  assert.doesNotMatch(html, /按住\s*Ctrl/, "不再提示按修饰键");
  // 已选项在下拉里被禁用，避免重复添加
  assert.match(html, new RegExp(`data-connector-pick="${CONNECTOR_INSTANCES[0].id}"[^>]*disabled`), "已选项在下拉里不可再选");
  // 提交仍用 connectorIds
  assert.match(html, /name="connectorIds"/, "提交字段名不变");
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

/* --------------------------------------------- A7 标题与描述 */

test("channel title falls back to name when empty", () => {
  const { db, user } = fixture();
  const noTitle = createChannel(db, user.id, { name: "只有名称", prompt: "p" });
  const row = db.prepare("SELECT * FROM channels WHERE id=?").get(noTitle);
  assert.equal(row.title, "", "未填标题时存空串，不写死成 name");
  assert.equal(channelDisplayTitle(row), "只有名称", "展示时回退到 name");

  const withTitle = createChannel(db, user.id, { name: "内部名", prompt: "p", title: "对外标题", description: "一句话说明" });
  const row2 = db.prepare("SELECT * FROM channels WHERE id=?").get(withTitle);
  assert.equal(channelDisplayTitle(row2), "对外标题");
  assert.equal(row2.description, "一句话说明");
  // 标题与提示词是不同字段
  assert.notEqual(row2.prompt, row2.title);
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
