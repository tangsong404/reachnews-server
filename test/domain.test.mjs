import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";

test("domain persists users, channels, runs, items, and briefs", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-news-"));
  const db = openDatabase(join(root, "test.sqlite"));
  const user = createUser(db, { name: "Admin", token: "secret" });
  const channelId = createChannel(db, user.id, { name: "AI", prompt: "news", connectorIds: ["rss"] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "rss", title: "Hello", url: "https://example.test", content: "Original evidence" , root });
  assert.equal(readFileSync(db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path, "utf8"), "Original evidence");
  transitionRun(db, runId, "writing");
  const briefId = publishBrief(db, { runId, channelId, title: "AI", sections: [{ title: "重点", items: [{ itemIds: [itemId] }] }] });
  assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state, "published");
  assert.equal(db.prepare("SELECT count(*) c FROM sessions WHERE brief_id=?").get(briefId).c, 1);
  db.close();
});

test("run transition rejects unknown state", () => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), "reach-news-")), "test.sqlite"));
  assert.throws(() => transitionRun(db, "missing", "nope"), /invalid run state/);
  db.close();
});

/* ------------------- cursorPage 真值表（前端清单要求） */

test("cursorPage clamps negative and invalid cursors", async () => {
  const { cursorPage } = await import("../src/domain.mjs");
  const rows = Array.from({ length: 40 }, (_, i) => `row-${i}`);

  // 负游标不得从尾部返回数据
  for (const cursor of ["-1", "-5", "-100", "-0"]) {
    const page = cursorPage(rows, cursor, 20);
    assert.deepEqual(page.items, rows.slice(0, 20), `负游标 ${cursor} 应从头部开始`);
    assert.equal(page.nextCursor, "20");
  }

  // 负数 + 小 limit 不得吐出末尾数据
  const tail = cursorPage(rows, "-5", 2);
  assert.deepEqual(tail.items, ["row-0", "row-1"], "不应读到尾部");
  assert.equal(tail.nextCursor, "2", "nextCursor 不得为负");

  // 非法输入按 0 处理
  for (const cursor of [null, undefined, "", "abc"]) {
    assert.deepEqual(cursorPage(rows, cursor, 2).items, ["row-0", "row-1"]);
  }

  // limit 边界
  assert.equal(cursorPage(rows, "0", 0).items.length, 20, "limit=0 回落到 20");
  assert.equal(cursorPage(rows, "0", -5).items.length, 20, "负 limit 回落到 20");
  assert.equal(cursorPage(rows, "0", 1000).items.length, 40, "limit 上限 100 但不足则全给");

  // 正常翻页
  const second = cursorPage(rows, "20", 10);
  assert.deepEqual(second.items, rows.slice(20, 30));
  assert.equal(second.nextCursor, "30");

  // 最后一页 nextCursor 为 null
  assert.equal(cursorPage(rows, "38", 10).nextCursor, null);
  assert.equal(cursorPage([], "0", 10).nextCursor, null);
});
