import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/db.mjs";
import { createRun, createUser, createChannel } from "../src/domain.mjs";
import { collectRSS } from "../src/connectors.mjs";

test("RSS preserves CDATA link and raw evidence", async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-rss-")); const db = openDatabase(join(root, "db.sqlite"));
  const user = createUser(db, { name: "u", token: "t" }); const channelId = createChannel(db, user.id, { name: "c", prompt: "p" }); const runId = createRun(db, channelId);
  const response = { ok: true, text: async () => `<rss><channel><item><title><![CDATA[Title &amp; More]]></title><link><![CDATA[https://example.test/x]]></link><description><![CDATA[<b>raw</b> &amp; text]]></description></item></channel></rss>` };
  const ids = await collectRSS(db, runId, { id: "rss", config: { url: "https://feed.test" } }, { fetchImpl: async () => response });
  assert.equal(ids.length, 1); const row = db.prepare("SELECT * FROM items WHERE id=?").get(ids[0]); assert.equal(row.url, "https://example.test/x"); assert.match(row.content_path, /items|reach-rss/); db.close();
});
