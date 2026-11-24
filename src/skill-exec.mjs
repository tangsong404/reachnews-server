/**
 * 技能附件的磁盘落地与只读命令执行。
 *
 * 技能可以带 `scripts/`（例如检测脚本）。要让它真的能跑，文件必须落到磁盘上——
 * 存在数据库里的文本没法直接执行。
 *
 * **安全边界（这是刻意的限制，不是未完成的功能）**：
 *   - 只在技能自己的目录内执行，工作目录固定为该技能目录；
 *   - 只允许只读类命令：解释器加脚本、以及 ls/cat/grep 这类查看命令；
 *   - 拒绝任何写入、删除、联网、提权与包管理操作；
 *   - 带超时与输出上限，避免失控。
 *
 * 技能内容由管理员上传，因此视为可信来源；但即便可信，也不该给它整个服务器的权限——
 * 一个手滑的脚本不应该能 rm -rf 数据目录。
 */

import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve, normalize } from "node:path";
import { spawn } from "node:child_process";

/**
 * 技能文件的落地根目录。放在数据目录下，与业务数据隔离。
 *
 * 用函数而不是常量：测试需要在运行时切换根目录，常量会在模块加载时固定住。
 */
export function skillRoot() {
  return process.env.SKILL_ROOT || "data/skills";
}

/** 执行超时（毫秒）。 */
export const EXEC_TIMEOUT_MS = 60_000;
/** 输出上限（字节）。超出部分丢弃并明确标注。 */
export const EXEC_OUTPUT_LIMIT = 200_000;

/**
 * 允许执行的命令白名单。
 *
 * 只收只读类：查看与解释器。解释器本身能读文件也能写文件，
 * 所以下面还有一层「参数里不得出现写操作」的检查。
 */
export const ALLOWED_COMMANDS = new Set([
  "python3", "python", "node", "deno", "bun",
  "ls", "cat", "head", "tail", "wc", "grep", "find", "file", "stat",
  "jq", "sed", "awk", "sort", "uniq", "cut", "tr", "diff", "echo", "pwd",
]);

/**
 * 危险参数模式：出现即拒绝。
 * 覆盖写入重定向、删除、提权、联网、包安装、shell 逃逸。
 */
export const DANGEROUS_PATTERNS = [
  /[>]{1,2}/,                       // 输出重定向（写入文件）
  /\brm\b/, /\brmdir\b/, /\bmv\b/, /\bcp\b/, /\bchmod\b/, /\bchown\b/,
  /\bmkdir\b/, /\btouch\b/, /\bdd\b/, /\bmkfs\b/, /\bshred\b/,
  /\bsudo\b/, /\bsu\b/, /\bdoas\b/, /\bpkexec\b/,
  /\bcurl\b/, /\bwget\b/, /\bnc\b/, /\bnetcat\b/, /\bssh\b/, /\bscp\b/, /\brsync\b/,
  /\bpip\b/, /\bnpm\b/, /\byarn\b/, /\bpnpm\b/, /\bapt\b/, /\byum\b/,
  /\/etc\//, /\/proc\//, /\/sys\//, /\/dev\//,
  // 解释器里的写文件与执行逃逸
  /\bopen\s*\(/, /\.write\s*\(/, /os\.system/, /subprocess/, /shutil\./,
  /\beval\s*\(/, /\bexec\s*\(/, /child_process/, /require\s*\(\s*['"]child_process/,
  /\bfrom\s+os\b/, /\bimport\s+os\b/, /\bimport\s+subprocess\b/,
];

/** 技能在磁盘上的目录。 */
export function skillDir(skillName) {
  const safe = String(skillName).replace(/[^a-z0-9-]/gi, "_");
  return resolve(join(skillRoot(), safe));
}

/**
 * 把技能附件写到磁盘。
 *
 * 只写文本类文件；路径已在校验阶段过滤过（无穿越、无绝对路径），这里再确认一次。
 */
export function materializeSkillFiles(skillName, files = []) {
  const dir = skillDir(skillName);
  mkdirSync(dir, { recursive: true });

  for (const file of files) {
    const rel = normalize(String(file.path || "")).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || rel.startsWith("/")) continue;
    const target = resolve(join(dir, rel));
    // 再确认一次：目标必须仍在技能目录内
    if (!target.startsWith(dir + "/") && target !== dir) continue;
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, file.content ?? "", "utf8");
  }
  return dir;
}

/** 删除技能目录（技能被删除时调用）。 */
export function removeSkillDir(skillName) {
  const dir = skillDir(skillName);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * 校验一条命令是否允许执行。
 * 返回 `{ ok, error? }`——拒绝时给出具体原因，便于 agent 调整。
 */
export function validateCommand(command, args = []) {
  if (typeof command !== "string" || !command.trim()) {
    return { ok: false, error: "命令不能为空" };
  }
  const base = command.trim().split(/\s+/)[0];
  if (!ALLOWED_COMMANDS.has(base)) {
    return { ok: false, error: `不允许执行 ${base}：只支持只读类命令（${[...ALLOWED_COMMANDS].slice(0, 8).join("、")}…）` };
  }
  const argList = args.map(a => String(a));
  const joined = [base, ...argList].join(" ");

  // 原地改写开关：sed -i / awk -i inplace 都能写文件，属于写操作。
  if (base === "sed" && argList.some(a => /^-i/.test(a) || a === "--in-place")) {
    return { ok: false, error: "不允许 sed -i：技能执行只允许读取，不允许原地改写文件。" };
  }
  if (base === "awk" && argList.some(a => /inplace/.test(a))) {
    return { ok: false, error: "不允许 awk inplace：技能执行只允许读取，不允许原地改写文件。" };
  }
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(joined)) {
      return { ok: false, error: `命令包含被禁止的操作：${pattern}。技能执行只允许读取，不允许写入、删除、联网或提权。` };
    }
  }
  return { ok: true };
}

/** 截断过长的输出，并明确标注被截断。 */
function clampOutput(text) {
  const value = String(text ?? "");
  if (Buffer.byteLength(value) <= EXEC_OUTPUT_LIMIT) return { text: value, truncated: false };
  const slice = value.slice(0, Math.floor(EXEC_OUTPUT_LIMIT / 2));
  return { text: `${slice}\n…（输出过长已截断，原长 ${value.length} 字符）`, truncated: true };
}

/**
 * 在技能目录内执行一条只读命令。
 *
 * 返回 `{ ok, code, stdout, stderr, truncated, error? }`。
 */
export function runSkillCommand(skillName, command, args = []) {
  const check = validateCommand(command, args);
  if (!check.ok) return { ok: false, error: check.error, code: null, stdout: "", stderr: "" };

  const dir = skillDir(skillName);
  if (!existsSync(dir)) {
    return { ok: false, error: `技能 ${skillName} 的目录不存在：脚本需要随技能一起导入`, code: null, stdout: "", stderr: "" };
  }

  return new Promise(resolvePromise => {
    const child = spawn(command.trim().split(/\s+/)[0], args.map(a => String(a)), {
      cwd: dir,                       // 固定工作目录：技能自己那一层
      timeout: EXEC_TIMEOUT_MS,
      env: {
        // 最小环境：不给凭证，也不给代理
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: dir,
        LANG: "C.UTF-8",
        PYTHONIOENCODING: "utf-8",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = payload => {
      if (settled) return;
      settled = true;
      resolvePromise(payload);
    };

    child.stdout.on("data", chunk => { if (stdout.length < EXEC_OUTPUT_LIMIT) stdout += chunk.toString("utf8"); });
    child.stderr.on("data", chunk => { if (stderr.length < EXEC_OUTPUT_LIMIT) stderr += chunk.toString("utf8"); });

    child.on("error", error => finish({ ok: false, error: error.message, code: null, stdout: "", stderr: "" }));
    child.on("close", code => {
      const out = clampOutput(stdout);
      const err = clampOutput(stderr);
      finish({
        ok: code === 0,
        code,
        stdout: out.text,
        stderr: err.text,
        truncated: out.truncated || err.truncated,
        timeoutMs: EXEC_TIMEOUT_MS,
      });
    });
  });
}
