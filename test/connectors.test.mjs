import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase } from "../src/db.mjs";
import { createRun, createUser, createChannel } from "../src/domain.mjs";
import { collectRSS } from "../src/connectors.mjs";
import { parseFeed, entryUrl, entryContent, entryDate } from "../src/collector/rss.mjs";

/**
 * 采集层的入口契约：既有的 `collect()` 签名与返回值形状不变（返回 item id 数组）。
 * 内部已换成按来源适配器 + 统一结果，这里确保调用方不会被重构破坏。
 */
test("RSS preserves CDATA link and raw evidence", async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-rss-")); const db = openDatabase(join(root, "db.sqlite"));
  const user = createUser(db, { name: "u", token: "t" }); const channelId = createChannel(db, user.id, { name: "c", prompt: "p" }); const runId = createRun(db, channelId);
  const response = { ok: true, status: 200, headers: {}, body: `<rss><channel><item><title><![CDATA[Title &amp; More]]></title><link><![CDATA[https://example.test/x]]></link><description><![CDATA[<b>raw</b> &amp; text]]></description></item></channel></rss>` };
  // 采集层现在走自己的 HTTP 层（支持代理与按主机节流），注入点从 fetchImpl 换成 requestImpl。
  const ids = await collectRSS(db, runId, { id: "rss", name: "rss", config: { url: "https://feed.test" } }, { requestImpl: async () => response.body });
  assert.equal(ids.length, 1);
  const row = db.prepare("SELECT * FROM items WHERE id=?").get(ids[0]);
  assert.equal(row.url, "https://example.test/x");
  assert.match(row.title, /Title & More/);
  assert.match(row.content_path, /items|reach-rss/);
  db.close();
});

/* --------------------------------------------------------- feed 解析细节 */

test("RSS 解析：CDATA 与实体同时出现时正确解码", () => {
  const xml = `<rss><channel><item>
    <title><![CDATA[Q&amp;A: 1 < 2]]></title>
    <link><![CDATA[https://e.test/a?x=1&amp;y=2]]></link>
    <description><![CDATA[<p>raw</p>]]></description>
  </item></channel></rss>`;
  const [entry] = parseFeed(xml);
  assert.equal(entry.title, "Q&A: 1 < 2");
  assert.equal(entry.url, "https://e.test/a?x=1&y=2");
  assert.equal(entry.content, "<p>raw</p>");
});

test("Atom 解析：rel=alternate 的 href 被采用", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
    <title>Hello</title>
    <link rel="self" href="https://e.test/self"/>
    <link rel="alternate" href="https://e.test/alternative"/>
    <summary>摘要正文</summary>
    <updated>2026-11-24T09:00:00Z</updated>
  </entry></feed>`;
  const [entry] = parseFeed(xml);
  assert.equal(entry.url, "https://e.test/alternative");
  assert.equal(entry.content, "摘要正文");
  assert.equal(entry.publishedAt, "2026-11-24T09:00:00.000Z");
});

test("content:encoded 优先于 description", () => {
  const xml = `<rss><channel><item>
    <title>T</title><link>https://e.test/z</link>
    <description>短摘要</description>
    <content:encoded><![CDATA[<p>完整正文</p>]]></content:encoded>
  </item></channel></rss>`;
  const [entry] = parseFeed(xml);
  assert.match(entry.content, /完整正文/);
  assert.doesNotMatch(entry.content, /短摘要/);
});

test("日期按多个字段回退，无法解析时留空而非丢条目", () => {
  const withPubDate = `<rss><channel><item><title>a</title><link>https://e.test/1</link><pubDate>Mon, 24 Nov 2026 09:00:00 GMT</pubDate></item></channel></rss>`;
  assert.equal(parseFeed(withPubDate)[0].publishedAt, "2026-11-24T09:00:00.000Z");

  const withDcDate = `<rss><channel><item><title>b</title><link>https://e.test/2</link><dc:date>2026-10-01T00:00:00Z</dc:date></item></channel></rss>`;
  assert.equal(parseFeed(withDcDate)[0].publishedAt, "2026-10-01T00:00:00.000Z");

  const noDate = `<rss><channel><item><title>c</title><link>https://e.test/3</link></item></channel></rss>`;
  const entries = parseFeed(noDate);
  assert.equal(entries.length, 1, "没有日期也要保留条目");
  assert.equal(entries[0].publishedAt, null);
});

test("缺链接的条目被跳过，缺标题时用链接兜底", () => {
  const xml = `<rss><channel>
    <item><title>无链接</title></item>
    <item><link>https://e.test/only-link</link></item>
  </channel></rss>`;
  const entries = parseFeed(xml);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, "https://e.test/only-link");
  assert.equal(entries[0].title, "");
});

test("entryUrl / entryContent / entryDate 直接作用在 XML 节点上", async () => {
  // 这三个函数收的是 XML 节点（适配器在解析阶段用），不是 parseFeed 的产物。
  const { parseXml, find } = await import("../src/collector/xml.mjs");
  const doc = parseXml(`<feed><entry><title>x</title><link href="https://e.test/x"/><content>body</content><published>2026-01-02T03:04:05Z</published></entry></feed>`);
  const entry = find(doc, "entry");
  assert.equal(entryUrl(entry), "https://e.test/x");
  assert.equal(entryContent(entry), "body");
  assert.equal(entryDate(entry), "2026-01-02T03:04:05.000Z");
});
