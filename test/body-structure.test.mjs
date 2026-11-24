import test from "node:test";
import assert from "node:assert/strict";
const { findBodyStructureDefects } = await import("/var/lib/dsh/reach-news/src/agent.mjs");

test("合格结构没有问题", () => {
  const body = { paragraphs: [
    { segments: [{ type: "text", text: "## 董事会重新任命黄仁勋为 CEO" }] },
    { segments: [{ type: "text", text: "Nvidia 董事会重新任命黄仁勋为总裁、CEO 与董事会成员。官方新闻稿同日跟进。" }] },
  ]};
  assert.deepEqual(findBodyStructureDefects(body), []);
});

test("标题吞掉正文会被检出", () => {
  const body = { paragraphs: [
    { segments: [{ type: "text", text: "## 董事会重新任命黄仁勋为 CEO" + "Nvidia 董事会重新任命黄仁勋为总裁、CEO 与董事会成员，官方新闻稿同日跟进报道。CNBC 报道更值得看的是这件事被放进了什么框架，Foreign Policy 刊出评论，把它写成「美国史上最大的国家安全丑闻」。" }] },
  ]};
  const defects = findBodyStructureDefects(body);
  assert.ok(defects.length > 0, "应检出");
  assert.match(defects[0], /标题过长/);
});

test("标题含多句话会被检出", () => {
  const body = { paragraphs: [
    { segments: [{ type: "text", text: "## 第一件事。第二件事。第三件事。" }] },
    { segments: [{ type: "text", text: "正文。" }] },
  ]};
  const defects = findBodyStructureDefects(body);
  assert.ok(defects.some(d => /多句话/.test(d)), "应提示标题含多句");
});

test("没有小标题会被检出", () => {
  assert.ok(findBodyStructureDefects({ paragraphs: [{ segments: [{ type: "text", text: "只有正文" }] }] }).length > 0);
});

test("正文为空会被检出", () => {
  assert.ok(findBodyStructureDefects(null).length > 0);
  assert.ok(findBodyStructureDefects({ paragraphs: [] }).length > 0);
});
