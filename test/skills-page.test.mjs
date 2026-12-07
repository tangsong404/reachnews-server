import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.mjs";
import { createUser } from "../src/domain.mjs";
import { saveSkill, getSkill, listSkills, setSkillAgents, setSkillEnabled, skillIndexFor } from "../src/skills.mjs";
import { buildContext, skillsPage, renderBody, splitGluedHeading } from "../src/admin/pages.mjs";
import { replaceSkillFiles, collectorPackage, approveCollectorSkill } from "../src/collector-skills.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "spuo-"));
  const db = openDatabase(join(root, "s.sqlite"));
  const user = createUser(db, { name: "admin", password: "correct-horse-battery" });
  const ctx = buildContext(db, { user });
  return { db, user, ctx };
}

const SKILL = { name: "fact-check", description: "核对数字", body: "1. 找数字\n2. 核对", frontmatter: {}, source: "zip" };

/* ---------------------------------------------- A1 不再有手写编辑 */

test("A1 skills page has no markdown editor and no edit entry", () => {
  const { db, ctx } = fixture();
  saveSkill(db, { ...SKILL, agents: [], enabled: false });
  const html = skillsPage(ctx, {});

  assert.doesNotMatch(html, /name="markdown"/, "没有 SKILL.md 全文输入框");
  assert.doesNotMatch(html, /<textarea/, "页面不含任何文本框");
  assert.doesNotMatch(html, /\?edit=/, "没有编辑态链接");
  assert.match(html, /\?view=/, "改为只读查看入口");
  db.close();
});

/* ---------------------------------------------- A2 空状态 */

test("A2 empty state is compact and offers one upload entry", () => {
  const { db, ctx } = fixture();
  const html = skillsPage(ctx, {});

  assert.match(html, /还没有技能/, "有明确空状态");
  assert.match(html, /上传技能/, "有上传入口");
  // 不再有那个占半屏的空表单
  assert.doesNotMatch(html, /rows="16"/, "没有 16 行的空文本框");
  assert.doesNotMatch(html, /新建技能/, "没有常驻的新建表单");
  db.close();
});

/* ---------------------------------------------- A3/A9 上传区与弹窗 */

test("A3/A9 upload lives in a modal with a dropzone, not a bare file input", () => {
  const { db, ctx } = fixture();
  const html = skillsPage(ctx, {});

  assert.match(html, /data-dropzone/, "有拖拽区");
  assert.match(html, /data-dropzone-input/, "文件输入被包裹在拖拽区里");
  assert.match(html, /点击选择或把 zip 拖到这里/, "有引导文案");
  assert.match(html, /modal-skill-upload/, "上传在弹窗内");
  assert.match(html, /data-upload-submit[^>]*disabled/, "未选文件时导入不可用");
  assert.match(html, /enctype="multipart\/form-data"/, "表单支持文件上传");
  // 原生控件被视觉隐藏（class 由 CSS 负责裁剪），并且不是页面主体
  assert.match(html, /class="dropzone-input"/, "原生输入有专门的隐藏类");
  db.close();
});

test("A8 package notes are collapsible, not always visible", () => {
  const { db, ctx } = fixture();
  const html = skillsPage(ctx, {});
  const details = /<details class="upload-hint">/.exec(html);
  assert.ok(details, "说明放在 details 里（默认折叠）");
  assert.doesNotMatch(details[0] + html.slice(details.index, details.index + 20), /<details[^>]*open/, "默认不展开");
  assert.match(html, /拒绝路径穿越/, "安全限制仍可见（展开后）");
  db.close();
});

/* ---------------------------------------------- A4/A6 选中与生效 */

test("A4 selection state is driven by the dropzone script contract", async () => {
  const { readFileSync } = await import("node:fs");
  const layout = readFileSync("src/admin/layout.mjs", "utf8");
  assert.match(layout, /input\.addEventListener\("change", reflect\)/, "选中文件后更新显示");
  assert.match(layout, /submit\.disabled = false/, "选中后启用导入");
  assert.match(layout, /dataTransfer/, "支持拖拽");
  assert.match(layout, /不自动提交|drop[\s\S]{0,200}reflect\(\)/, "拖入只选中不提交");
});

test("A6 a skill only reaches the agents it is bound to", () => {
  const { db } = fixture();
  // 索引只含「已启用」的技能，所以绑定后还要启用才算真正生效。
  const skillId = saveSkill(db, { ...SKILL, agents: ["writer"], enabled: false });
  assert.equal(skillIndexFor(db, "writer").length, 0, "停用时即使绑定了也不生效");

  setSkillEnabled(db, skillId, true);
  assert.equal(skillIndexFor(db, "writer").length, 1, "启用且在绑定范围内才生效");
  assert.equal(skillIndexFor(db, "channel").length, 0, "未绑定的 agent 看不到");

  // 解绑后立刻消失
  setSkillAgents(db, skillId, []);
  assert.equal(skillIndexFor(db, "writer").length, 0, "解绑后不再出现");
  db.close();
});

/* ---------------------------------------------- A7 只读详情 */

test("A7 detail view is read-only but allows rebinding agents", () => {
  const { db, ctx } = fixture();
  const skillId = saveSkill(db, { ...SKILL, agents: [], enabled: false });
  const skill = getSkill(db, skillId);
  const html = skillsPage(ctx, { detail: skill });

  assert.match(html, /skill-readonly/, "正文以只读块呈现");
  assert.match(html, /1\. 找数字/, "正文内容可见");
  assert.doesNotMatch(html, /<textarea/, "不可在页面里改内容");
  assert.doesNotMatch(html, /name="markdown"/, "没有 markdown 提交入口");
  // 绑定关系可以单独调整——否则导入的技能永远无法生效
  assert.match(html, /data-skill-agents/, "有绑定 agent 的表单");
  assert.match(html, /\/agents"/, "提交到绑定路由");
  assert.match(html, /保存范围/, "有保存按钮");
  db.close();
});

test("A7 detail lists attachments when present", () => {
  const { db, ctx } = fixture();
  const skillId = saveSkill(db, { ...SKILL, agents: [] });
  db.prepare("INSERT INTO skill_files(id,skill_id,path,content,size,created_at) VALUES(?,?,?,?,?,?)")
    .run("f1", skillId, "references/notes.md", "内容", 6, new Date().toISOString());
  const html = skillsPage(ctx, { detail: getSkill(db, skillId) });
  assert.match(html, /references\/notes\.md/, "附属文件可见");
  assert.match(html, /附属文件 1 个/, "有文件计数");
  db.close();
});

test("collector approval lists only packaged scripts/*.sh, while legacy attachments remain reviewable", () => {
  const { db, ctx } = fixture();
  const skillId = saveSkill(db, { ...SKILL, agents: ["collector"] });
  const paths = ["scripts/fetch.sh", "scripts/nested/helper.sh", "fetch.sh", "references/example.sh", "scripts/fetch.py", "scripts/fetch.mjs", "scripts/fetch.js", "scripts/fetch.go"];
  replaceSkillFiles(db, skillId, paths.map(path => ({ path, content: "fixture attachment" })));
  approveCollectorSkill(db, skillId, { version: collectorPackage(db, skillId).version, scripts: ["scripts/fetch.sh"] });
  const choices = html => [...html.matchAll(/<input\b[^>]*name="scripts"[^>]*>/g)].map(match => match[0]);
  const html = skillsPage(ctx, { detail: getSkill(db, skillId), connectorsOnly: true });
  assert.deepEqual(choices(html).map(input => /value="([^"]+)"/.exec(input)[1]), ["scripts/fetch.sh", "scripts/nested/helper.sh"]);
  assert.match(choices(html)[0], / checked/);
  assert.doesNotMatch(choices(html)[1], / checked/);
  for (const path of paths) assert.ok(html.includes(path), path + " remains reviewable in attachments");
  // Legacy approval metadata must not silently select replacement shell scripts.
  db.prepare("UPDATE collector_skill_approvals SET scripts_json=? WHERE skill_id=?").run('["scripts/fetch.py"]', skillId);
  const legacyHtml = skillsPage(ctx, { detail: getSkill(db, skillId), connectorsOnly: true });
  assert.match(legacyHtml, /需审查批准/);
  assert.doesNotMatch(legacyHtml, /本版本已批准/);
  for (const input of choices(legacyHtml)) assert.doesNotMatch(input, / checked/);
  db.close();
});

test("collector without a shell entrypoint shows an explicit migration explanation and no choices", () => {
  const { db, ctx } = fixture();
  const skillId = saveSkill(db, { ...SKILL, agents: ["collector"] });
  replaceSkillFiles(db, skillId, ["scripts/fetch.py", "scripts/fetch.mjs", "scripts/fetch.go"].map(path => ({ path, content: "legacy attachment" })));
  const html = skillsPage(ctx, { detail: getSkill(db, skillId), connectorsOnly: true });
  assert.doesNotMatch(html, /<input\b[^>]*name="scripts"/);
  assert.match(html, /无 scripts\/ 下的 \.sh 入口脚本/);
  assert.match(html, /Python、Node、Go 入口不再支持/);
  db.close();
});

/* ---------------------------------------------- A6 启停与删除入口 */

test("A6 list offers enable/disable and delete, with delete confirmation", () => {
  const { db, ctx } = fixture();
  saveSkill(db, { ...SKILL, agents: ["writer"], enabled: true });
  const html = skillsPage(ctx, {});

  assert.match(html, /\/toggle/, "有启停入口");
  assert.match(html, /\/delete/, "有删除入口");
  assert.match(html, /confirm\(/, "删除有二次确认");
  assert.match(html, /查看/, "有查看入口");
  db.close();
});

test("list shows bound agents and enabled state", () => {
  const { db, ctx } = fixture();
  saveSkill(db, { ...SKILL, agents: ["writer", "channel"], enabled: true });
  saveSkill(db, { ...SKILL, name: "other", description: "另一个", agents: [], enabled: false });
  const html = skillsPage(ctx, {});
  assert.match(html, /启用/, "显示启用状态");
  assert.match(html, /停用/, "显示停用状态");
  assert.match(html, /未指定 agent/, "未绑定时有明确标注");
  db.close();
});

/* ---------------------------------------------- 服务端不再接受手写创建 */

test("server has no route that accepts markdown for skills", async () => {
  const { readFileSync } = await import("node:fs");
  const server = readFileSync("src/server.mjs", "utf8");
  // 只允许 zip 导入创建；不应再有读取 input.markdown 的路径
  // 只断言「不再读取 markdown 输入」：input 变量本身仍用于启停与绑定
  assert.doesNotMatch(server, /input\.markdown/, "不再接受 markdown 提交");
  assert.match(server, /\/admin\/skills\/import/, "保留 zip 导入");
  assert.match(server, /\/agents\$\//, "保留只读页的绑定路由");
});

/* ---------------------------- 技能详情入口与列表可收缩性 */

test("skill name links to detail and a labeled detail button exists", () => {
  const { db, ctx } = fixture();
  saveSkill(db, { ...SKILL, agents: [], enabled: false });
  const html = skillsPage(ctx, {});

  // 名字本身可点进详情——比把入口藏在操作区里更容易发现
  assert.match(html, /<a class="cell-link[^"]*" href="\/admin\/skills\?view=/, "技能名是详情链接");
  assert.match(html, /查看详情/, "操作区有明确文案的按钮");
  assert.doesNotMatch(html, />查看<\/a>/, "不再使用容易忽略的「查看」");
  db.close();
});

test("skills with no agent or disabled are called out", () => {
  const { db, ctx } = fixture();
  saveSkill(db, { ...SKILL, agents: [], enabled: false });
  const html = skillsPage(ctx, {});
  assert.match(html, /还没有生效/, "提示技能尚未生效");
  assert.match(html, /点技能名进入详情/, "提示该走哪个入口");
  db.close();
});

test("rows container can shrink so long descriptions do not push actions out", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync("src/admin/css.mjs", "utf8");
  // grid 项默认 min-width:auto 会被长文本撑开，必须显式约束
  const rowsRule = /^\.rows\{([^}]*)\}/m.exec(css)?.[1] || "";
  assert.match(rowsRule, /(?:^|;)display:grid(?:;|$)/, "容器仍使用 grid");
  assert.match(rowsRule, /(?:^|;)grid-template-columns:minmax\(0,1fr\)(?:;|$)/, "grid 列可收缩");
  assert.match(rowsRule, /(?:^|;)align-content:start(?:;|$)/, "稀疏列表顶部对齐，不拉伸填满卡片");
  assert.match(css, /\.rows > \.row\{min-width:0\}/, "行可收缩");
  assert.match(css, /\.row \.t\{[^}]*overflow:hidden/, "文本区裁剪溢出");
  assert.match(css, /\.row \.row-actions\{flex:none/, "操作区不参与压缩");
});

/* ---------------------------- body 用完整 Markdown 渲染 */

test("body renders full markdown: headings, lists, bold, code, quotes", () => {
  const { db, ctx } = fixture();
  const html = renderBody({
    paragraphs: [
      { segments: [{ type: "text", text: "## 小标题一" }] },
      { segments: [{ type: "text", text: "正文含 **粗体** 与 `行内代码`" }] },
      { segments: [{ type: "text", text: "- 列表一\n- 列表二\n\n1. 有序一\n2. 有序二" }] },
      { segments: [{ type: "text", text: "> 引用一段" }] },
      { segments: [{ type: "text", text: "```js\nconst a = 1;\n```" }] },
    ],
  });
  assert.match(html, /<h2>小标题一<\/h2>/, "标题");
  assert.match(html, /<strong>粗体<\/strong>/, "粗体");
  assert.match(html, /<code>行内代码<\/code>/, "行内代码");
  assert.match(html, /<ul>[\s\S]*<li>列表一<\/li>/, "无序列表");
  assert.match(html, /<ol>[\s\S]*<li>有序一<\/li>/, "有序列表");
  assert.match(html, /<blockquote>/, "引用");
  assert.match(html, /<pre><code/, "代码块");
  db.close();
});

test("markdown renderer escapes inline html and blocks unsafe urls", () => {
  const html = renderBody({
    paragraphs: [
      { segments: [{ type: "text", text: "<script>alert(1)</script>" }] },
      { segments: [{ type: "link", text: "坏链接", url: "javascript:alert(1)" }] },
      { segments: [{ type: "text", text: "<img src=x onerror=alert(1)>" }] },
    ],
  });
  assert.doesNotMatch(html, /<script>/, "内联 script 不能执行");
  assert.match(html, /&lt;script&gt;/, "按文本转义输出");
  assert.doesNotMatch(html, /javascript:/, "危险协议不出现在输出里");
  // onerror 以转义文本形式存在是正常的；关键是它没有成为真实标签属性
  assert.doesNotMatch(html, /<img[^>]*onerror/, "不能生成带事件属性的 img 标签");
  assert.match(html, /&lt;img/, "按文本转义输出");
});

test("structured link segments survive markdown rendering", () => {
  const html = renderBody({
    paragraphs: [{ segments: [
      { type: "text", text: "参考 " },
      { type: "link", text: "原文", url: "https://e.test/a" },
      { type: "text", text: " 的说明" },
    ] }],
  });
  assert.match(html, /<a href="https:\/\/e\.test\/a">原文<\/a>/, "link 片段渲染为链接而非纯文本");
});

test("empty or missing body renders nothing", () => {
  assert.equal(renderBody(null), "");
  assert.equal(renderBody({}), "");
  assert.equal(renderBody({ paragraphs: [] }), "");
});

/* ---------------------------- 标题与正文粘连 */

test("glued heading and body are split so the heading still renders", () => {
  // 真实出现过：## 标题句。正文接着写在同一个段落里
  const glued = "## 权重放开、架构换血、27B 压进 10GB。三条消息指向同一股力。Cloudflare 更新了。";
  const out = splitGluedHeading(glued);
  assert.match(out, /^## [^\n]+\n\n/, "标题后应有空行");
  const html = renderBody({ paragraphs: [{ segments: [{ type: "text", text: glued }] }] });
  assert.match(html, /<h2>/, "应渲染出标题");
  assert.doesNotMatch(html, />## /, "不应露出字面 ##");
});

test("already-correct headings and heading-less paragraphs are untouched", () => {
  assert.equal(splitGluedHeading("## 正常标题\n\n正文。"), "## 正常标题\n\n正文。", "已分好的不碰");
  assert.equal(splitGluedHeading("普通段落没有井号。"), "普通段落没有井号。", "无标题的不碰");
  assert.equal(splitGluedHeading("## 只有标题没有正文"), "## 只有标题没有正文", "纯标题不拆");
});

test("long glued block with no punctuation gets a fallback split", () => {
  const long = "## " + "很长的标题文字".repeat(10) + " 正文跟在这里";
  const out = splitGluedHeading(long);
  assert.ok(out.includes("\n\n"), "长块应被拆开，避免整段被当成一个标题");
});