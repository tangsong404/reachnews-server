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

test("一个小标题下允许多个正文短段", () => {
  const body = { paragraphs: [
    { segments: [{ type: "text", text: "## 开源项目 Acme 新增流式输出" }] },
    { segments: [{ type: "text", text: "Acme 把长文档切块后并行推理，可以直接替换现有的串行调用。" }] },
    { segments: [{ type: "text", text: "新版本把首字延迟从 1.2 秒降到 200 毫秒，代价是显存占用增加约 30%。" }] },
    { segments: [{ type: "text", text: "适合交互式场景，批处理收益不明显。" }] },
  ]};
  assert.deepEqual(findBodyStructureDefects(body), [], "多段是合法结构，不应被判成缺陷");
});
