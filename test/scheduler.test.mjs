import {seedCollectorSkills,TEST_COLLECTORS} from "./helpers/collector-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { scheduleKey, isDue } from "../src/scheduler.mjs";

test("scheduler uses Asia/Shanghai weekday and clock", () => {
  const key = scheduleKey(new Date("2026-11-19T00:00:00.000Z"));
  assert.deepEqual(key, { day: "thu", time: "08:00" });
  assert.equal(isDue({ thu: ["08:00"] }, new Date("2026-11-19T00:00:00.000Z")), true);
  assert.equal(isDue({ fri: ["08:00"] }, new Date("2026-11-19T00:00:00.000Z")), false);
});

test("soft-deleted channels are excluded from scheduling", async () => {
  const { openDatabase } = await import("../src/db.mjs");
  const { createChannel, createUser, softDeleteChannel } = await import("../src/domain.mjs");
  const { dueChannels } = await import("../src/scheduler.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const dir = mkdtempSync(join(tmpdir(), "reach-sched-"));
  const db = openDatabase(join(dir, "s.sqlite"));
  seedCollectorSkills(db);
  const user = createUser(db, { name: "admin", token: "t" });
  // 同一时间表：一个正常、一个待删
  const schedule = { thu: ["08:00"] };
  const alive = createChannel(db, user.id, { name: "活跃", prompt: "p", collectorSkillIds:[TEST_COLLECTORS[0].id],schedule });
  const doomed = createChannel(db, user.id, { name: "已删", prompt: "p", collectorSkillIds:[TEST_COLLECTORS[0].id],schedule });

  const at = new Date("2026-11-19T00:00:00.000Z");
  const before = dueChannels(db, at).map(c => c.id);
  assert.ok(before.includes(alive), "正常频道应被调度");
  assert.ok(before.includes(doomed), "删除前也应被调度");

  softDeleteChannel(db, doomed);
  const after = dueChannels(db, at).map(c => c.id);
  assert.ok(after.includes(alive), "正常频道仍应被调度");
  assert.ok(!after.includes(doomed), "软删除的频道不应再被调度");

  // 记录仍在（软删除不是物理删除）
  assert.ok(db.prepare("SELECT 1 FROM channels WHERE id=?").get(doomed), "记录应保留");
  db.close();
});

/* --------------------------- A44 时区可配置 */

test("scheduleKey respects an explicit time zone", async () => {
  const { scheduleKey } = await import("../src/scheduler.mjs");
  // 2026-11-19T00:00:00Z = 北京 08:00（周四）= 东京 09:00（周四）
  const at = new Date("2026-11-19T00:00:00.000Z");
  assert.deepEqual(scheduleKey(at, "Asia/Shanghai"), { day: "thu", time: "08:00" });
  assert.deepEqual(scheduleKey(at, "Asia/Tokyo"), { day: "thu", time: "09:00" });
  assert.deepEqual(scheduleKey(at, "UTC"), { day: "thu", time: "00:00" });
});

test("dueChannels uses the time zone it is given, not a hardcoded one", async () => {
  const { dueChannels } = await import("../src/scheduler.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openDatabase } = await import("../src/db.mjs");
  const { createChannel, createUser } = await import("../src/domain.mjs");

  const dir = mkdtempSync(join(tmpdir(), "reach-tz-"));
  const db = openDatabase(join(dir, "t.sqlite"));
  seedCollectorSkills(db);
  const user = createUser(db, { name: "owner", token: "t" });
  // 东京 09:00 == UTC 00:00 == 北京 08:00
  const chId = createChannel(db, user.id, { name: "东京频道", prompt: "p", collectorSkillIds:[TEST_COLLECTORS[0].id],schedule: { thu: ["09:00"] } });
  const at = new Date("2026-11-19T00:00:00.000Z");

  assert.ok(!dueChannels(db, at, "Asia/Shanghai").some(c => c.id === chId), "北京 08:00 时东京频道不应到点");
  assert.ok(dueChannels(db, at, "Asia/Tokyo").some(c => c.id === chId), "东京 09:00 应到点");
  db.close();
});
