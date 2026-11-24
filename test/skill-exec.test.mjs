import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateCommand, materializeSkillFiles, skillDir, runSkillCommand,
  removeSkillDir, ALLOWED_COMMANDS,
} from "../src/skill-exec.mjs";

function useTempSkillRoot() {
  const root = mkdtempSync(join(tmpdir(), "execroot-"));
  process.env.SKILL_ROOT = root;
  return root;
}

/* ---------------------------------------------- 白名单：只读命令 */

test("read-only commands are allowed", () => {
  for (const cmd of ["python3", "node", "ls", "cat", "grep", "jq"]) {
    assert.equal(validateCommand(cmd, ["--version"]).ok, true, `${cmd} 应允许`);
  }
  assert.equal(validateCommand("python3", ["scripts/detect.py", "."]).ok, true, "跑技能自带脚本应允许");
  assert.equal(validateCommand("node", ["scripts/check.mjs", "input.json"]).ok, true);
});

test("unknown commands are rejected", () => {
  for (const cmd of ["bash", "sh", "zsh", "nc", "ssh", "docker", "systemctl"]) {
    const r = validateCommand(cmd, []);
    assert.equal(r.ok, false, `${cmd} 应被拒绝`);
    assert.match(r.error, /不允许执行/, "给出明确原因");
  }
});

test("destructive, networked and privilege-escalating operations are rejected", () => {
  const cases = [
    ["rm", ["-rf", "/"]],
    ["cp", ["a", "b"]],
    ["mv", ["a", "b"]],
    ["chmod", ["777", "x"]],
    ["sudo", ["ls"]],
    ["curl", ["http://x"]],
    ["wget", ["http://x"]],
    ["pip", ["install", "x"]],
    ["npm", ["install"]],
    ["python3", ["-c", "open('/etc/passwd','w')"]],
    ["python3", ["-c", "import subprocess"]],
    ["node", ["-e", "require('child_process').exec('id')"]],
    ["cat", ["/etc/shadow"]],
    ["ls", [">", "out.txt"]],
    ["echo", ["hi", ">", "file"]],
  ];
  for (const [cmd, args] of cases) {
    const r = validateCommand(cmd, args);
    assert.equal(r.ok, false, `${cmd} ${args.join(" ")} 应被拒绝`);
  }
});

test("redirection and shell escapes are caught even with allowed base command", () => {
  assert.equal(validateCommand("cat", ["a.txt", ">", "b.txt"]).ok, false, "输出重定向被拦");
  assert.equal(validateCommand("sed", ["-i", "s/a/b/", "f"]).ok, false, "原地改写被拦");
});

test("empty command is rejected", () => {
  assert.equal(validateCommand("").ok, false);
  assert.equal(validateCommand("   ").ok, false);
});

/* ---------------------------------------------- 文件落地 */

test("skill files are written to disk inside the skill directory", () => {
  const root = useTempSkillRoot();
  const dir = materializeSkillFiles("demo-skill", [
    { path: "SKILL.md", content: "# demo" },
    { path: "scripts/run.py", content: "print('hi')" },
    { path: "ref/notes.md", content: "notes" },
  ]);
  assert.ok(existsSync(join(dir, "SKILL.md")));
  assert.ok(existsSync(join(dir, "scripts/run.py")), "脚本落到 disk 才能执行");
  assert.equal(readFileSync(join(dir, "scripts/run.py"), "utf8"), "print('hi')");
  assert.ok(dir.startsWith(root), "落在技能根目录内");
});

test("path traversal is refused when materializing", () => {
  const root = useTempSkillRoot();
  const dir = materializeSkillFiles("safe-skill", [
    { path: "../../escape.txt", content: "x" },
    { path: "/abs/path.txt", content: "x" },
    { path: "ok.txt", content: "fine" },
  ]);
  assert.ok(!existsSync(join(root, "..", "escape.txt")), "不能写到技能根目录之外");
  assert.ok(existsSync(join(dir, "ok.txt")), "正常文件照常写入");
});

test("removing a skill removes its directory", () => {
  useTempSkillRoot();
  const dir = materializeSkillFiles("gone-skill", [{ path: "SKILL.md", content: "x" }]);
  assert.ok(existsSync(dir));
  assert.equal(removeSkillDir("gone-skill"), true);
  assert.ok(!existsSync(dir));
  assert.equal(removeSkillDir("gone-skill"), false, "重复删除返回 false");
});

/* ---------------------------------------------- 真实执行 */

test("executes an allowed script inside the skill dir", async () => {
  useTempSkillRoot();
  materializeSkillFiles("exec-skill", [
    { path: "scripts/hello.py", content: "print('hello from skill')\n" },
  ]);
  const result = await runSkillCommand("exec-skill", "python3", ["scripts/hello.py"]);
  assert.equal(result.ok, true, `执行应成功，stderr: ${result.stderr}`);
  assert.match(result.stdout, /hello from skill/);
  assert.equal(result.code, 0);
});

test("working directory is the skill dir, not the project", async () => {
  useTempSkillRoot();
  materializeSkillFiles("cwd-skill", [
    { path: "marker.txt", content: "in-skill" },
    { path: "scripts/pwd.py", content: "import os; print(os.path.basename(os.getcwd())); print(open('marker.txt').read())\n" },
  ]);
  const result = await runSkillCommand("cwd-skill", "python3", ["scripts/pwd.py"]);
  assert.equal(result.ok, true, result.stderr);
  assert.match(result.stdout, /cwd-skill/, "工作目录是技能目录");
  assert.match(result.stdout, /in-skill/, "能读到技能自己的文件");
});

test("a rejected command never runs", async () => {
  useTempSkillRoot();
  materializeSkillFiles("block-skill", [{ path: "SKILL.md", content: "x" }]);
  const result = await runSkillCommand("block-skill", "rm", ["-rf", "."]);
  assert.equal(result.ok, false);
  assert.match(result.error, /不允许执行/);
  assert.equal(result.code, null, "根本没有启动进程");
});

test("missing skill directory gives an actionable error", async () => {
  useTempSkillRoot();
  const result = await runSkillCommand("never-imported", "ls", []);
  assert.equal(result.ok, false);
  assert.match(result.error, /目录不存在/);
  assert.match(result.error, /随技能一起导入/, "告诉用户怎么修");
});

test("failing script reports non-zero code and stderr", async () => {
  useTempSkillRoot();
  materializeSkillFiles("fail-skill", [
    { path: "scripts/boom.py", content: "import sys\nsys.stderr.write('boom happened')\nsys.exit(3)\n" },
  ]);
  const result = await runSkillCommand("fail-skill", "python3", ["scripts/boom.py"]);
  assert.equal(result.ok, false);
  assert.equal(result.code, 3, "保留真实退出码");
  assert.match(result.stderr, /boom happened/, "错误输出可读");
});
