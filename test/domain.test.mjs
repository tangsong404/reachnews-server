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
