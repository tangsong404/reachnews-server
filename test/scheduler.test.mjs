import test from "node:test";
import assert from "node:assert/strict";
import { scheduleKey, isDue } from "../src/scheduler.mjs";

test("scheduler uses Asia/Shanghai weekday and clock", () => {
  const key = scheduleKey(new Date("2026-11-19T00:00:00.000Z"));
  assert.deepEqual(key, { day: "thu", time: "08:00" });
  assert.equal(isDue({ thu: ["08:00"] }, new Date("2026-11-19T00:00:00.000Z")), true);
  assert.equal(isDue({ fri: ["08:00"] }, new Date("2026-11-19T00:00:00.000Z")), false);
});
