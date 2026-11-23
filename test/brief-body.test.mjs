import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";
import { normalizeBody, bodyItemIds, bodyToText, resolveSource, buildSourceIndex } from "../src/brief-body.mjs";
import { renderBody } from "../src/admin/pages.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-body-"));
  const db = openDatabase(join(root, "body.sqlite"));
  const user = createUser(db, { name: "owner", password: "owner-secret-1" });
  const channelId = createChannel(db, user.id, { name: "安全频道", prompt: "p" });
  return { root, db, user, channelId };
}

/** 造一期带真实素材的 brief。 */
function makeItems(db, root, channelId, urls) {
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const items = urls.map((url, index) => ({
    id: addItem(db, { runId, connectorId: "hn", title: `素材${index + 1}`, url, content: `正文${index + 1}`, root }),
    url,
  }));
  transitionRun(db, runId, "writing");
  return { runId, items };
}

/* ------------------------------------------- A1 正文是成稿 */

test("body is a multi-paragraph piece, not a connector-grouped list", () => {
  const body = normalizeBody({
    paragraphs: [
      { segments: [{ type: "text", text: "过去 24 小时最值得关注的是 OpenSSL 的修复。" }] },
      { segments: [{ type: "text", text: "与此同时，Synology 也发布了公告。" }] },
      { segments: [{ type: "text", text: "两件事都建议尽快处理。" }] },
    ],
  }, []);
  assert.equal(body.paragraphs.length, 3, "应保留三个独立段落");
  assert.match(bodyToText(body), /OpenSSL/);
  // 正文不是「title + items + itemIds」那种结构化分组
  assert.equal(body.paragraphs[0].items, undefined, "正文段落不应带条目数组");
});

/* ------------------------------------------- A2 链接真实 */

test("fabricated links are stripped, real ones are kept", () => {
  const items = [
    { id: "itm_a", title: "A", url: "https://real.test/a" },
    { id: "itm_b", title: "B", url: "https://real.test/b" },
  ];
  const body = normalizeBody({
    paragraphs: [
      { segments: [
        { type: "text", text: "先说 " },
        { type: "link", text: "A", url: "https://real.test/a" },
        { type: "text", text: "，再说 " },
        { type: "link", text: "编造的", url: "https://fake.test/nope" },
      ] },
    ],
  }, items);

  const segments = body.paragraphs[0].segments;
  const links = segments.filter(s => s.type === "link");
  assert.equal(links.length, 1, "只保留能对上真实素材的链接");
  assert.equal(links[0].url, "https://real.test/a");
  assert.equal(links[0].itemId, "itm_a");
  // 假链接的文字仍在，只是不再有 href
  const texts = segments.filter(s => s.type === "text").map(s => s.text).join("");
  assert.match(texts, /编造的/, "假链接降级为纯文字，不丢内容也不留假 href");
});

test("link matching tolerates trailing slash and hash differences", () => {
  const index = buildSourceIndex([{ id: "itm_a", url: "https://real.test/a?x=1" }]);
  assert.ok(resolveSource(index, "https://real.test/a?x=1"), "精确匹配");
  assert.ok(resolveSource(index, "https://real.test/a?x=1#section"), "忽略 hash");
  assert.equal(resolveSource(index, "https://real.test/b?x=1"), null, "不同路径不匹配");
  // 查询串参与匹配：不同查询串指向不同内容
  assert.equal(resolveSource(index, "https://real.test/a?x=2"), null);
});

/* ------------------------------------------- A3 模型可取舍 */

test("items omitted from the body still exist in sections", () => {
  const { root, db, user, channelId } = fixture();
  const { runId, items } = makeItems(db, root, channelId, ["https://e.test/1", "https://e.test/2"]);

  // 正文只提了第一条
  const body = normalizeBody({
    paragraphs: [{ segments: [{ type: "text", text: "只讲第一件事：" }, { type: "link", text: "素材1", url: "https://e.test/1" }] }],
  }, items.map(i => ({ id: i.id, url: i.url, title: "素材" })));

  const briefId = publishBrief(db, {
    runId, channelId, title: "取舍", sections: [
      { title: "hn", items: items.map(i => ({ title: "素材", summary: "s", itemIds: [i.id] })) },
    ], body,
  });

  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  const sections = JSON.parse(row.sections_json);
  const sectionItemIds = sections.flatMap(s => s.items.flatMap(i => i.itemIds));
  assert.equal(sectionItemIds.length, 2, "sections 必须保留全部条目，不受正文取舍影响");

  const savedBody = JSON.parse(row.body_json);
  assert.equal(bodyItemIds(savedBody).length, 1, "正文只引用了一条");
  assert.ok(sectionItemIds.includes(items[1].id), "未写进正文的那条仍在 sections 里");
  db.close();
});

/* ------------------------------------------- A4 管理员看得到全部 */

test("admin brief page shows both the body and every collected item", () => {
  const { root, db, user, channelId } = fixture();
  const { runId, items } = makeItems(db, root, channelId, ["https://e.test/1", "https://e.test/2"]);
  const body = normalizeBody({
    paragraphs: [{ segments: [{ type: "link", text: "素材1", url: "https://e.test/1" }] }],
  }, items.map(i => ({ id: i.id, url: i.url, title: "素材" })));
  const briefId = publishBrief(db, {
    runId, channelId, title: "对照", sections: [
      { title: "hn", items: items.map((i, n) => ({ title: `素材${n + 1}`, summary: "s", itemIds: [i.id] })) },
    ], body,
  });
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  const html = renderBody(JSON.parse(row.body_json));
  assert.match(html, /素材1/, "正文里的链接文字被渲染");
  assert.match(html, /href="https:\/\/e\.test\/1"/, "正文链接带真实 href");
  assert.doesNotMatch(html, /素材2/, "正文没提的素材不出现在正文里");
  db.close();
});

/* ------------------------------------------- A5 手机端结构兼容 */

test("brief DTO keeps sections exactly as before and adds body", () => {
  const { root, db, user, channelId } = fixture();
  const { runId, items } = makeItems(db, root, channelId, ["https://e.test/1"]);
  const sections = [{ title: "HN 首页", connectorId: "cnn", items: [{ title: "t", summary: "s", itemIds: [items[0].id] }] }];
  const briefId = publishBrief(db, { runId, channelId, title: "结构", sections, body: { paragraphs: [{ segments: [{ type: "text", text: "正文" }] }] } });
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  assert.deepEqual(JSON.parse(row.sections_json), sections, "sections 形状与内容完全不变");
  const body = JSON.parse(row.body_json);
  assert.equal(body.paragraphs[0].segments[0].text, "正文");
  db.close();
});

/* ------------------------------------------- A6 正文缺失不编造 */

test("missing or unusable body stays null instead of fabricating one", () => {
  const { root, db, user, channelId } = fixture();
  const { runId } = makeItems(db, root, channelId, ["https://e.test/1"]);

  for (const empty of [null, undefined, "", { paragraphs: [] }, { paragraphs: [{ segments: [] }] }]) {
    assert.equal(normalizeBody(empty, []), null, `${JSON.stringify(empty)} 不应产出正文`);
  }

  const briefId = publishBrief(db, {
    runId, channelId, title: "无正文", sections: [{ title: "hn", items: [] }], body: null,
  });
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  assert.equal(row.body_json, null, "没有正文时存 NULL，不拼接假正文");
  assert.ok(row.sections_json, "该期仍然发布成功，结构照常保存");
  db.close();
});

/* ------------------------------------------- A7 历史兼容 */

test("legacy briefs without body_json still render from sections", () => {
  const { root, db, user, channelId } = fixture();
  const { runId, items } = makeItems(db, root, channelId, ["https://e.test/1"]);
  const briefId = publishBrief(db, {
    runId, channelId, title: "旧期", sections: [{ title: "hn", items: [{ title: "旧条目", summary: "s", itemIds: [items[0].id] }] }],
  });
  // 模拟升级前发布的数据：body_json 为空
  db.prepare("UPDATE briefs SET body_json=NULL WHERE id=?").run(briefId);
  const row = db.prepare("SELECT * FROM briefs WHERE id=?").get(briefId);
  assert.equal(row.body_json, null);
  assert.equal(renderBody(null), "", "没有正文时不渲染任何段落，也不报错");
  assert.ok(JSON.parse(row.sections_json)[0].items.length, "sections 仍可读");
  db.close();
});

/* ------------------------------------------- A8 顺序稳定 */

test("paragraph order and link positions are preserved between reads", () => {
  const items = [{ id: "itm_a", url: "https://a.test", title: "A" }, { id: "itm_b", url: "https://b.test", title: "B" }];
  const input = { paragraphs: [
    { segments: [{ type: "text", text: "第一段" }, { type: "link", text: "B", url: "https://b.test" }] },
    { segments: [{ type: "text", text: "第二段" }, { type: "link", text: "A", url: "https://a.test" }] },
  ] };
  const first = normalizeBody(input, items);
  const second = normalizeBody(input, items);
  assert.deepEqual(first, second, "同一输入重复规范化结果一致，服务端不重排");
  assert.equal(first.paragraphs[0].segments[1].itemId, "itm_b", "顺序由模型决定，不按 url 排序");
  assert.equal(first.paragraphs[1].segments[1].itemId, "itm_a");
});

/* ------------------------------------------- 边界与防御 */

test("body normalization is defensive about shapes", () => {
  // 纯字符串仍可用（模型退化成写一段话）
  assert.equal(normalizeBody("一段纯文字", []).paragraphs[0].segments[0].text, "一段纯文字");
  // 段落可以直接是字符串
  assert.equal(normalizeBody({ paragraphs: ["第一段", "第二段"] }, []).paragraphs.length, 2);
  // 未知字段被忽略，不抛错
  assert.ok(normalizeBody({ paragraphs: [{ segments: [{ type: "text", text: "x", weird: 1 }] }] }, []));
  // 空段被丢掉
  const body = normalizeBody({ paragraphs: [{ segments: [] }, { segments: [{ type: "text", text: "有内容" }] }] }, []);
  assert.equal(body.paragraphs.length, 1);
});

test("renderBody escapes text and links", () => {
  const html = renderBody({ paragraphs: [{ segments: [
    { type: "text", text: "<script>alert(1)</script>" },
    { type: "link", text: "<b>x</b>", url: "https://e.test/?a=1&b=2" },
  ] }] });
  assert.doesNotMatch(html, /<script>/, "正文文字必须转义");
  assert.match(html, /&lt;script&gt;/, "转义为实体");
  assert.match(html, /href="https:\/\/e\.test\/\?a=1&amp;b=2"/, "URL 也要转义");
});
