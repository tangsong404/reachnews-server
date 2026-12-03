import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { openDatabase, now } from "../src/db.mjs";
import {
  DEFAULT_PROMPTS, getAgentPrompt, setAgentPrompt, getAllAgentPrompts, renderPromptTemplate, AGENT_ROLES,
} from "../src/agent-config.mjs";
import {
  parseSkillMarkdown, validateSkill, parseAndValidateSkill, saveSkill, listSkills, getSkill,
  deleteSkill, skillIndexFor, renderSkillIndex, setSkillAgents, setSkillEnabled, normalizeAgents,
} from "../src/skills.mjs";
import { extractSkillsFromZip, isSafeEntryName, readZipEntries, shouldExclude } from "../src/skill-package.mjs";
import {
  collectorPackage, replaceSkillFiles, approveCollectorSkill, collectorCapability, assertCollectorCapability,
} from "../src/collector-skills.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "asti-"));
  const db = openDatabase(join(root, "a.sqlite"));
  return { root, db };
}

/* ============================================ 提示词配置 */

test("A1 defaults are in effect when nothing is configured", () => {
  const { db } = fixture();
  for (const role of AGENT_ROLES) {
    const { prompt, custom } = getAgentPrompt(db, role);
    assert.equal(custom, false, `${role} 默认未自定义`);
    assert.equal(prompt, DEFAULT_PROMPTS[role], `${role} 使用内置默认`);
    assert.ok(prompt.length > 50, `${role} 默认提示词非空`);
  }
  db.close();
});

test("A1/A2 saving a custom prompt overrides, clearing restores default", () => {
  const { db } = fixture();
  setAgentPrompt(db, "writer", "只写三段，别啰嗦。", now);
  const after = getAgentPrompt(db, "writer");
  assert.equal(after.custom, true);
  assert.equal(after.prompt, "只写三段，别啰嗦。");

  // 其它角色不受影响
  assert.equal(getAgentPrompt(db, "channel").custom, false);

  // 清空 = 恢复默认
  setAgentPrompt(db, "writer", "   ", now);
  const restored = getAgentPrompt(db, "writer");
  assert.equal(restored.custom, false);
  assert.equal(restored.prompt, DEFAULT_PROMPTS.writer);
  db.close();
});

test("A2 config page payload exposes both current and default text", () => {
  const { db } = fixture();
  setAgentPrompt(db, "collector", "只抓前 10 条。", now);
  const all = getAllAgentPrompts(db);
  assert.deepEqual(all.map(item => item.role), ["channel", "collector", "writer", "ask"]);
  const collector = all.find(item => item.role === "collector");
  assert.equal(collector.prompt, "只抓前 10 条。");
  assert.equal(collector.defaultPrompt, DEFAULT_PROMPTS.collector, "默认文本同时可见");
  assert.ok(collector.label && collector.hint, "有展示用的标签与说明");
  const channel = all.find(item => item.role === "channel");
  assert.equal(channel.prompt, DEFAULT_PROMPTS.channel, "未自定义的角色展示默认全文");
  db.close();
});

test("prompt templates substitute placeholders and drop empty markers", () => {
  const rendered = renderPromptTemplate("频道：{{channel}}\n{{tone}}\n正文", { channel: "安全频道", tone: "" });
  assert.match(rendered, /安全频道/);
  assert.doesNotMatch(rendered, /\{\{/, "占位符不能原样留下");
});

/* ============================================ SKILL 解析与校验 */

const VALID_SKILL = `---
name: fact-check
description: 交叉核对事实性断言。当正文出现具体数字或可验证声明时使用。
---

## 步骤

1. 找出所有带数字的断言。
2. 回到素材原文核对。
`;

test("A4 a well-formed SKILL.md parses and validates", () => {
  const parsed = parseSkillMarkdown(VALID_SKILL);
  assert.equal(parsed.ok, true);
  const result = validateSkill(parsed);
  assert.equal(result.ok, true);
  assert.equal(result.skill.name, "fact-check");
  assert.match(result.skill.description, /交叉核对/);
  assert.match(result.skill.body, /回到素材原文核对/);
});

test("A5 missing or illegal name/description is rejected with a specific reason", () => {
  const noName = parseAndValidateSkill(`---\ndescription: x\n---\n正文`);
  assert.equal(noName.ok, false);
  assert.match(noName.error, /缺少 name/);

  const noDesc = parseAndValidateSkill(`---\nname: ok-name\n---\n正文`);
  assert.equal(noDesc.ok, false);
  assert.match(noDesc.error, /缺少 description/);

  for (const bad of ["Bad_Name", "has space", "-leading", "trailing-", "double--hyphen", "UPPER"]) {
    const r = parseAndValidateSkill(`---\nname: ${bad}\ndescription: x\n---\n正文`);
    assert.equal(r.ok, false, `${bad} 应被拒绝`);
  }

  const tooLong = "a".repeat(65);
  const longRes = parseAndValidateSkill(`---\nname: ${tooLong}\ndescription: x\n---\n正文`);
  assert.equal(longRes.ok, false);
  assert.match(longRes.error, /过长/);
});

test("A5 unexpected frontmatter keys are rejected (official allow-list)", () => {
  const res = parseAndValidateSkill(`---\nname: ok\ndescription: x\nargument-hint: [a]\n---\n正文`);
  assert.equal(res.ok, false);
  assert.match(res.error, /不允许的字段.*argument-hint/);
});

test("A5 empty body is rejected", () => {
  const res = parseAndValidateSkill(`---\nname: ok\ndescription: x\n---\n\n  \n`);
  assert.equal(res.ok, false);
  assert.match(res.error, /缺少正文/);
});

test("skill with no frontmatter is rejected", () => {
  const res = parseAndValidateSkill("# 只有正文\n没有 frontmatter");
  assert.equal(res.ok, false);
  assert.match(res.error, /frontmatter/);
});

test("allowed optional fields pass validation", () => {
  const text = `---
name: with-extras
description: 带可选字段
license: Apache-2.0
compatibility: 需要 Node 26
allowed-tools:
  - read_skill
metadata:
  owner: team-a
---

正文内容。
`;
  const res = parseAndValidateSkill(text);
  assert.equal(res.ok, true);
  assert.equal(res.skill.frontmatter.license, "Apache-2.0");
});

/* ============================================ 存取与按 agent 生效 */

test("A4/A6 skills are stored and scoped to the agents they are assigned to", () => {
  const { db } = fixture();
  const parsed = parseAndValidateSkill(VALID_SKILL);
  saveSkill(db, { ...parsed.skill, agents: ["writer"], enabled: true });

  const writerIndex = skillIndexFor(db, "writer");
  assert.equal(writerIndex.length, 1);
  assert.equal(writerIndex[0].name, "fact-check");
  // 只给写作 agent：主/采集看不到
  assert.equal(skillIndexFor(db, "channel").length, 0);
  assert.equal(skillIndexFor(db, "collector").length, 0);

  // 索引里只有 name 与 description，没有正文
  assert.deepEqual(Object.keys(writerIndex[0]).sort(), ["description", "name"]);
  assert.equal(writerIndex[0].body, undefined, "索引不含正文（渐进式加载）");
  db.close();
});

test("A6 disabling a skill removes it from every agent", () => {
  const { db } = fixture();
  const parsed = parseAndValidateSkill(VALID_SKILL);
  const skillId = saveSkill(db, { ...parsed.skill, agents: ["writer", "channel"], enabled: true });
  assert.equal(skillIndexFor(db, "channel").length, 1);

  setSkillEnabled(db, skillId, false);
  assert.equal(skillIndexFor(db, "channel").length, 0);
  assert.equal(skillIndexFor(db, "writer").length, 0);
  db.close();
});

test("A7 skill index text lists only names and descriptions", () => {
  const index = [{ name: "fact-check", description: "核对数字" }, { name: "tone-check", description: "检查口吻" }];
  const text = renderSkillIndex(index);
  assert.match(text, /fact-check：核对数字/);
  assert.match(text, /read_skill/, "提示模型如何取正文");
  assert.equal(renderSkillIndex([]), "", "没有技能时不产出空段");
});

test("agent assignment is normalized and deduplicated", () => {
  assert.deepEqual(normalizeAgents("writer, channel,writer"), ["writer", "channel"]);
  assert.deepEqual(normalizeAgents(["writer", "bogus"]), ["writer"]);
  assert.deepEqual(normalizeAgents(["ask", ...AGENT_ROLES]), ["channel", "collector", "writer"], "提示词角色 Ask 不扩展 Skill 执行授权");
  assert.deepEqual(normalizeAgents(""), []);
});

test("deleting a skill removes it and its files", () => {
  const { db } = fixture();
  const parsed = parseAndValidateSkill(VALID_SKILL);
  const skillId = saveSkill(db, { ...parsed.skill, agents: ["writer"] });
  const t = now();
  db.prepare("INSERT INTO skill_files(id,skill_id,path,content,size,created_at) VALUES(?,?,?,?,?,?)")
    .run("f1", skillId, "references/a.md", "附件", 6, t);

  assert.equal(deleteSkill(db, skillId), true);
  assert.equal(getSkill(db, skillId), null);
  assert.equal(db.prepare("SELECT count(*) c FROM skill_files WHERE skill_id=?").get(skillId).c, 0, "附属文件一并删除");
  db.close();
});

/* ============================================ zip 包 */

/** 构造一个 zip（stored/deflate），用于测试。 */
function makeZip(files, { method = 8 } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const payload = method === 8 ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4); // made by unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

test("A15 a well-formed package imports its skill", () => {
  const zip = makeZip({
    "fact-check/SKILL.md": VALID_SKILL,
    "fact-check/references/notes.md": "参考资料",
  });
  const { skills, rejected } = extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill });
  assert.equal(rejected.length, 0);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "fact-check");
  assert.equal(skills[0].files.length, 1);
  assert.equal(skills[0].files[0].path, "references/notes.md");
});

test("A15 stored (uncompressed) zip also works", () => {
  const zip = makeZip({ "plain/SKILL.md": VALID_SKILL }, { method: 0 });
  const { skills } = extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill });
  assert.equal(skills[0].name, "fact-check");
});

test("A16 multiple skill directories import individually; bad ones are reported", () => {
  const zip = makeZip({
    "good-one/SKILL.md": VALID_SKILL,
    "bad-one/SKILL.md": `---\nname: Bad_Name\ndescription: x\n---\n正文`,
    "no-skill-md/readme.md": "没有 SKILL.md",
  });
  const { skills, rejected } = extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill });
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "fact-check");
  assert.equal(rejected.length, 2, "两个失败的目录被单独报告");
  assert.ok(rejected.some(item => item.dir === "bad-one"));
  assert.ok(rejected.some(item => item.dir === "no-skill-md"));
});

test("A17 path traversal / absolute path / backslash entries reject the whole package", () => {
  for (const bad of ["../evil/SKILL.md", "/etc/passwd", "skill/../../x.md", "skill\\win.md", "C:/win.md"]) {
    assert.equal(isSafeEntryName(bad), false, `${bad} 应判为不安全`);
  }
  const zip = makeZip({ "good/SKILL.md": VALID_SKILL, "../escape.txt": "x" });
  assert.throws(() => extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill }), /不安全路径/);
});

test("A17 symlink entries reject the whole package", () => {
  // 手工构造一个带符号链接属性的条目
  const zip = makeZip({ "skill/SKILL.md": VALID_SKILL });
  const buf = Buffer.from(zip);
  // 找到中央目录条目，把 external attributes 改成符号链接
  for (let i = 0; i < buf.length - 4; i++) {
    if (buf.readUInt32LE(i) === 0x02014b50) {
      buf.writeUInt32LE((0o120777 << 16) >>> 0, i + 38);
      break;
    }
  }
  const entries = readZipEntries(buf);
  assert.ok(entries.some(entry => entry.isSymlink), "构造出的条目应被识别为符号链接");
  assert.throws(() => extractSkillsFromZip(buf, { parseAndValidate: parseAndValidateSkill }), /符号链接/);
});

test("A18 oversized packages are rejected with the limit stated", () => {
  const huge = "x".repeat(2 * 1024 * 1024 + 10);
  const zip = makeZip({ "big/SKILL.md": VALID_SKILL, "big/assets/huge.txt": huge });
  assert.throws(() => extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill }), /上限/);
});

test("A19 attachment files are kept, non-text ones are skipped, scripts are stored not run", () => {
  const zip = makeZip({
    "with-files/SKILL.md": VALID_SKILL,
    "with-files/references/guide.md": "指南",
    "with-files/scripts/helper.py": "print('x')",
    "with-files/assets/logo.png": "not really an image",
  });
  const { skills } = extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill });
  const paths = skills[0].files.map(file => file.path).sort();
  assert.deepEqual(paths, ["references/guide.md", "scripts/helper.py"], "文本附件保留，png 被跳过");
  assert.ok(skills[0].skipped.some(item => item.includes("logo.png")), "跳过的文件有说明");
  // 脚本只是存下来，没有任何执行路径
  const script = skills[0].files.find(file => file.path === "scripts/helper.py");
  assert.match(script.content, /print/);
});

const GO_ATTACHMENTS = {
  "scripts/query.sh": "#!/bin/sh\ncd scripts && go run ./cmd/query \"$@\"\n",
  "scripts/go.mod": "module example.com/rednote\n\ngo 1.23\n",
  "scripts/go.sum": "example.com/dependency v1.0.0 h1:test\n",
  "scripts/go.work": "go 1.23\nuse .\n",
  "scripts/go.work.sum": "example.com/workspace v1.0.0 h1:test\n",
  "scripts/cmd/query/main.go": 'package main\nimport _ "example.com/rednote/internal/xhs/mns"\nfunc main() {}\n',
  "scripts/internal/xhs/mns/keystream_embed.go": 'package mns\nimport _ "embed"\n//go:embed mns_keystreams.json\nvar keys []byte\n//go:embed mns_0101_keystream.json\nvar legacyKeys []byte\n',
  "scripts/internal/xhs/mns/mns_keystreams.json": '{"keys":["中文"]}\n',
  "scripts/internal/xhs/mns/mns_0101_keystream.json": '{"legacy":true}\n',
  "scripts/internal/xhs/profile/reference_profile.json": '{"profile":"reference"}\n',
};

function goPackageFiles() {
  return { "fact-check/SKILL.md": VALID_SKILL, ...Object.fromEntries(
    Object.entries(GO_ATTACHMENTS).map(([path, content]) => [`fact-check/${path}`, content]),
  ) };
}

test("ZIP preserves Go sources, exact module/workspace basenames and go:embed JSON byte-for-byte", () => {
  for (const method of [0, 8]) {
    const { skills, rejected } = extractSkillsFromZip(makeZip(goPackageFiles(), { method }), { parseAndValidate: parseAndValidateSkill });
    assert.deepEqual(rejected, []);
    assert.equal(skills.length, 1);
    assert.deepEqual(skills[0].skipped, []);
    assert.deepEqual(Object.fromEntries(skills[0].files.map(file => [file.path, file.content])), GO_ATTACHMENTS);
    for (const file of skills[0].files) assert.equal(file.size, Buffer.byteLength(GO_ATTACHMENTS[file.path]));
  }
});

test("ZIP Go support does not allow arbitrary module, checksum or binary types", () => {
  const unsupported = ["other.mod", "other.sum", "other.work", "other.work.sum", "GO.MOD", "go.mod.bak", "libgo.so", "query.exe", "query.ps1", "logo.png"];
  const files = goPackageFiles();
  for (const path of unsupported) files[`fact-check/assets/${path}`] = Buffer.from([0xff, 0, 0xfe]);
  const { skills } = extractSkillsFromZip(makeZip(files), { parseAndValidate: parseAndValidateSkill });
  assert.equal(skills[0].files.length, Object.keys(GO_ATTACHMENTS).length);
  assert.equal(skills[0].skipped.length, unsupported.length);
  for (const path of unsupported) assert.ok(skills[0].skipped.includes(`assets/${path}：不是受支持的文本类型，已跳过`));
});

test("ZIP rejects invalid UTF-8 and NUL as text instead of storing replacement characters or binary", () => {
  for (const method of [0, 8]) {
    for (const [data, reason] of [[Buffer.from([0xc3, 0x28]), /UTF-8/], [Buffer.from("source\0code"), /NUL/]]) {
      const files = goPackageFiles();
      const invalidPaths = ["scripts/bad.go", "scripts/nested/go.mod", "scripts/nested/go.sum", "scripts/nested/go.work", "scripts/nested/go.work.sum", "references/bad.json", "scripts/bad.sh"];
      for (const path of invalidPaths) files[`fact-check/${path}`] = data;
      const { skills, rejected } = extractSkillsFromZip(makeZip(files, { method }), { parseAndValidate: parseAndValidateSkill });
      assert.deepEqual(rejected, []);
      assert.equal(skills[0].files.length, Object.keys(GO_ATTACHMENTS).length);
      for (const path of invalidPaths) assert.match(skills[0].skipped.find(item => item.startsWith(`${path}：`)), reason);
      assert.ok(skills[0].files.every(file => !file.content.includes("\ufffd") && !file.content.includes("\0")));
    }
    for (const data of [Buffer.concat([Buffer.from(VALID_SKILL), Buffer.from([0xff])]), Buffer.from(`${VALID_SKILL}\0`)]) {
      const { skills, rejected } = extractSkillsFromZip(makeZip({ "fact-check/SKILL.md": data }, { method }), { parseAndValidate: parseAndValidateSkill });
      assert.deepEqual(skills, []);
      assert.equal(rejected.length, 1);
      assert.match(rejected[0].error, /UTF-8|NUL/);
    }
    // A genuine replacement character is valid UTF-8, not evidence of a failed decoder.
    const { skills } = extractSkillsFromZip(makeZip({ "fact-check/SKILL.md": VALID_SKILL, "fact-check/notes.txt": "\ufeff中文 \ufffd" }, { method }), { parseAndValidate: parseAndValidateSkill });
    assert.equal(skills[0].files[0].content, "\ufeff中文 \ufffd");
  }
});

test("ZIP Go attachments retain whole-package path, symlink, size and count rejection", () => {
  const extract = files => extractSkillsFromZip(makeZip(files), { parseAndValidate: parseAndValidateSkill });
  for (const path of ["fact-check/scripts/../../escape.go", "/tmp/escape.go", "fact-check/scripts/..\\escape.go", "fact-check/scripts/bad\0.go"]) {
    assert.throws(() => extract({ ...goPackageFiles(), [path]: "package main\n" }), /不安全路径/);
  }
  const symlink = makeZip(goPackageFiles());
  let central = symlink.readUInt32LE(symlink.length - 6);
  for (let i = 0; i < symlink.readUInt16LE(symlink.length - 12); i++) {
    const nameLength = symlink.readUInt16LE(central + 28);
    const name = symlink.subarray(central + 46, central + 46 + nameLength).toString("utf8");
    if (name.endsWith("/go.mod")) symlink.writeUInt32LE((0o120777 << 16) >>> 0, central + 38);
    central += 46 + nameLength + symlink.readUInt16LE(central + 30) + symlink.readUInt16LE(central + 32);
  }
  assert.throws(() => extractSkillsFromZip(symlink, { parseAndValidate: parseAndValidateSkill }), /符号链接/);
  assert.throws(() => extract({ ...goPackageFiles(), "fact-check/large.go": "x".repeat(2 * 1024 * 1024 + 1) }), /单文件上限/);
  const total = { "fact-check/SKILL.md": VALID_SKILL };
  for (let i = 0; i < 6; i++) total[`fact-check/part${i}.go`] = "x".repeat(2 * 1024 * 1024);
  assert.throws(() => extract(total), /总大小超过上限/);
  const many = { "fact-check/SKILL.md": VALID_SKILL };
  for (let i = 0; i < 200; i++) many[`fact-check/part${i}.go`] = "package main\n";
  assert.throws(() => extract(many), /文件数超过上限/);
});

test("ZIP imported Go source, module metadata and embedded JSON participate in approval hashes", () => {
  const { db } = fixture();
  try {
    const extract = files => extractSkillsFromZip(makeZip(files), { parseAndValidate: parseAndValidateSkill }).skills[0];
    const original = extract(goPackageFiles());
    const id = saveSkill(db, { ...original, agents: ["collector"] });
    for (const path of Object.keys(GO_ATTACHMENTS).filter(path => !path.endsWith(".sh"))) {
      replaceSkillFiles(db, id, original.files);
      const version = collectorPackage(db, id).version;
      approveCollectorSkill(db, id, { version, scripts: ["scripts/query.sh"] });
      const capability = collectorCapability(db, id);
      const changedFiles = goPackageFiles();
      changedFiles[`fact-check/${path}`] += "\n";
      const changed = extract(changedFiles);
      // Even a stale approval left in place cannot authorize changed attachment content.
      db.prepare("UPDATE skill_files SET content=? WHERE skill_id=? AND path=?")
        .run(changed.files.find(file => file.path === path).content, id, path);
      assert.notEqual(collectorPackage(db, id).version, version, path);
      assert.throws(() => assertCollectorCapability(db, capability), { code: "skill_approval_required" }, path);
      replaceSkillFiles(db, id, changed.files);
      assert.equal(db.prepare("SELECT * FROM collector_skill_approvals WHERE skill_id=?").get(id), undefined);
      assert.throws(() => approveCollectorSkill(db, id, { version, scripts: ["scripts/query.sh"] }), { code: "skill_version_changed" }, path);
    }
  } finally {
    db.close();
  }
});

test("package exclusion rules match the official packager", () => {
  assert.equal(shouldExclude("skill/__pycache__/x.pyc"), true);
  assert.equal(shouldExclude("skill/node_modules/pkg/index.js"), true);
  assert.equal(shouldExclude("skill/.DS_Store"), true);
  assert.equal(shouldExclude("skill/evals/case.md"), true, "顶层 evals 被排除");
  assert.equal(shouldExclude("skill/references/evals/case.md"), false, "嵌套 evals 不排除");
  assert.equal(shouldExclude("skill/references/a.md"), false);
});

test("A15 a flat package with SKILL.md at top level is accepted", () => {
  const zip = makeZip({ "SKILL.md": VALID_SKILL });
  const { skills } = extractSkillsFromZip(zip, { parseAndValidate: parseAndValidateSkill });
  assert.equal(skills[0].name, "fact-check");
});

test("invalid zip bytes are rejected clearly", () => {
  assert.throws(() => extractSkillsFromZip(Buffer.from("not a zip"), { parseAndValidate: parseAndValidateSkill }), /zip/);
});

/* ============================================ 写作 agent 的 JSON 容错 */

test("writer JSON parsing tolerates fences and surrounding prose", async () => {
  const { parseWriterJson } = await import("../src/agent.mjs");
  const payload = { title: "标题", summary: "描述", body: { paragraphs: [] }, sections: [] };
  const json = JSON.stringify(payload);

  assert.deepEqual(parseWriterJson(json), payload, "纯 JSON");
  assert.deepEqual(parseWriterJson(`好的，这是结果：\n\`\`\`json\n${json}\n\`\`\`\n完成`), payload, "带围栏与前后废话");
  assert.deepEqual(parseWriterJson(`说明在前 ${json} 说明在后`), payload, "前后有文字但没围栏");
});

test("writer JSON parsing repairs the common unquoted-value mistake", async () => {
  const { parseWriterJson, repairJson } = await import("../src/agent.mjs");
  // 这是真实出现过的形态："summary": 中文句子（漏了引号）
  const broken = `{"title":"AI 进入工程细节层","summary":本期没有新模型发布，重点是工程实践。","body":{"paragraphs":[]},"sections":[]}`;
  assert.throws(() => JSON.parse(broken), "原始文本确实不是合法 JSON");
  const repaired = parseWriterJson(broken);
  assert.ok(repaired, "修复后应能解析");
  assert.equal(repaired.title, "AI 进入工程细节层");
  assert.match(repaired.summary, /本期没有新模型发布/, "值被正确补上引号");
});

test("writer JSON repair handles trailing commas and curly quotes", async () => {
  const { parseWriterJson } = await import("../src/agent.mjs");
  const trailing = `{"title":"x","summary":"y",}`;
  assert.equal(parseWriterJson(trailing)?.title, "x", "尾随逗号被修掉");

  const curly = `{“title”:“x”,“summary”:“y”}`;
  assert.equal(parseWriterJson(curly)?.title, "x", "中文引号被换掉");
});

test("writer JSON repair does not corrupt valid values", async () => {
  const { parseWriterJson } = await import("../src/agent.mjs");
  const valid = {
    title: "含数字 123 的标题", summary: "带 true/false/null 字样的描述",
    body: { paragraphs: [{ segments: [{ type: "text", text: "正文" }] }] },
    sections: [{ title: "hn", items: [{ title: "t", summary: "s", itemIds: ["itm_a"] }] }],
  };
  assert.deepEqual(parseWriterJson(JSON.stringify(valid)), valid, "合法 JSON 不被改动");
});

test("unparseable writer output returns null instead of throwing", async () => {
  const { parseWriterJson } = await import("../src/agent.mjs");
  assert.equal(parseWriterJson(""), null);
  assert.equal(parseWriterJson("完全不是 JSON"), null);
  assert.equal(parseWriterJson('{"title": '), null);
});

/* ============================ frontmatter 是标准 YAML，不能被误判 */

test("block scalars in frontmatter are valid YAML and must be accepted", () => {
  const literal = `---
name: block-literal
description: |
  第一行说明。
  第二行说明，可以换行。
  触发词：日报、速览
---

正文。
`;
  const parsed = parseSkillMarkdown(literal);
  assert.equal(parsed.ok, true, "字面块标量应能解析");
  const v = validateSkill(parsed);
  assert.equal(v.ok, true, "字面块标量应通过校验");
  assert.match(v.skill.description, /第一行说明/, "块内容被保留");
  assert.match(v.skill.description, /触发词/, "多行内容完整");

  const folded = literal.replace("description: |", "description: >");
  const foldedV = validateSkill(parseSkillMarkdown(folded));
  assert.equal(foldedV.ok, true, "折叠块标量同样合法");
});

test("chomping indicators and nested structures parse correctly", () => {
  const text = `---
name: nested-demo
description: 简单描述
license: MIT
allowed-tools:
  - read_skill
  - dispatch_writer
metadata:
  owner: team-a
  level: 2
compatibility: |
  需要 Node 26。
  需要网络。
---

正文。
`;
  const v = validateSkill(parseSkillMarkdown(text));
  assert.equal(v.ok, true, v.error || "");
  assert.deepEqual(v.skill.frontmatter["allowed-tools"], ["read_skill", "dispatch_writer"], "列表被解析");
  assert.equal(v.skill.frontmatter.metadata.owner, "team-a", "嵌套 map 被解析");
  assert.match(v.skill.frontmatter.compatibility, /Node 26/, "嵌套块标量被解析");
});

test("a real-world style SKILL.md with multiline description validates", () => {
  // 这是曾经被误判为「不是合法 YAML」的真实形态
  const real = `---
name: daily-brief-writing
description: |
  每日盘点写作：从一批候选项中挑出 3–8 条，每条一个小标题加一段正文，
  整篇另有标题与摘要。触发词：每日日报、日报、速览、daily brief
---

# 每日盘点写作

一份盘点由整篇标题、整篇摘要和 3–8 个小标题段落组成。
`;
  const v = validateSkill(parseSkillMarkdown(real));
  assert.equal(v.ok, true, v.error || "");
  assert.equal(v.skill.name, "daily-brief-writing");
  assert.ok(v.skill.description.length > 30);
});

test("genuinely invalid YAML is still rejected with a clear reason", () => {
  const broken = `---
name: [unclosed
description: x
---

正文。
`;
  const parsed = parseSkillMarkdown(broken);
  assert.equal(parsed.ok, false, "非法 YAML 仍要拒绝");
  assert.match(parsed.error, /YAML/);
});

/* ============================ 渐进式加载：附件不灌全文 */

test("skillContent returns files but they must not be injected wholesale", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/agent.mjs", "utf8");

  // read_skill 默认只给正文 + 附件清单；附件全文必须按需取。
  assert.match(src, /附属文件（需要时再调 read_skill 并传 file 参数取内容）/, "默认返回的是清单而非全文");
  assert.doesNotMatch(
    src,
    /skill\.files\.map\(file => `--- \$\{file\.path\} ---\\n\$\{file\.content\}`\)/,
    "不能把所有附件正文拼进返回值",
  );
  assert.match(src, /if \(params\.file\)/, "支持按需取单个附件");
});

test("a skill with many large attachments stays within a sane context budget", async () => {
  const { skillContent } = await import("../src/skills.mjs");
  const { db } = fixture();
  // 造一个「指令很短、附件巨大」的技能——这正是撑爆上下文的形态
  const id = saveSkill(db, { name: "heavy", description: "附件很多", body: "指令很短。", frontmatter: {}, agents: ["writer"] });
  const t = now();
  for (let i = 0; i < 20; i++) {
    db.prepare("INSERT INTO skill_files(id,skill_id,path,content,size,created_at) VALUES(?,?,?,?,?,?)")
      .run(`hf${i}`, id, `ref/doc-${i}.md`, "字".repeat(10_000), 10_000, t);
  }
  const skill = skillContent(db, "heavy");
  const index = renderSkillIndex([{ name: skill.name, description: skill.description }]);
  // 索引只有名字与说明
  assert.ok(index.length < 100, "索引本身很小");
  // 正文很短，附件合计 20 万字
  assert.equal(skill.body.length, 5);
  assert.equal(skill.files.length, 20);
  db.close();
});
