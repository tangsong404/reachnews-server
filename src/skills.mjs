/**
 * 技能（Skill）。
 *
 * 按 Agent Skills 规范：一个技能是一份 `SKILL.md`，由 YAML frontmatter 与 Markdown 正文组成。
 * frontmatter 的 `name` 是标识、`description` 说明「什么时候该用」——模型据此判断相关性。
 *
 * **渐进式加载**：平时上下文里只放每个技能的 name 与 description；
 * 模型决定使用某个技能时，才把正文注入。这样挂很多技能也不涨平时的推理成本。
 *
 * 校验规则对齐官方 `quick_validate.py`：只允许 6 个 frontmatter 字段，
 * `name` 必须 kebab-case、不超过 64 字符。
 */

import YAML from "yaml";
import { id as makeId, now } from "./db.mjs";
import { pauseUnavailableCollectorChannels } from "./collector-skills.mjs";

/** 官方 quick_validate.py 允许的全部 frontmatter 字段。 */
export const ALLOWED_FRONTMATTER = Object.freeze(["name", "description", "license", "allowed-tools", "metadata", "compatibility"]);

/** name 约束：kebab-case，≤64，不以连字符开头/结尾，无连续连字符。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9-]+$/;
export const SKILL_NAME_MAX = 64;

/** description 在清单里会被截断，这里给一个宽松上限避免异常输入。 */
export const SKILL_DESCRIPTION_MAX = 1024;

/**
 * 解析 `SKILL.md` 文本。
 *
 * 返回 `{ ok, error?, frontmatter?, body? }`。只做解析，不做业务校验。
 */
export function parseSkillMarkdown(text) {
  const content = String(text || "");
  if (!content.startsWith("---")) {
    return { ok: false, error: "SKILL.md 必须以 YAML frontmatter 开头（首行为 ---）" };
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) {
    return { ok: false, error: "frontmatter 格式不正确：需要以 --- 开始并用 --- 结束" };
  }
  const [, rawYaml, body] = match;
  let frontmatter;
  try {
    frontmatter = parseFrontmatterYaml(rawYaml);
  } catch (error) {
    return { ok: false, error: `frontmatter 不是合法的 YAML：${error.message}` };
  }
  if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
    return { ok: false, error: "frontmatter 必须是一个 YAML 映射" };
  }
  return { ok: true, frontmatter, body: String(body || "") };
}

/**
 * 极简 YAML 解析：只支持 frontmatter 需要的标量、列表与一层嵌套 map。
 *
 * 自己实现而不是引入依赖，是因为 frontmatter 的形状很有限，
 * 而一个完整 YAML 解析器会引入额外体积与「支撑任意 YAML」的假象。
 */
/**
 * 解析 frontmatter。
 *
 * frontmatter 就是标准 YAML——块标量（`|`/`>`）、嵌套 map、列表、引号与多行字符串
 * 都是合法写法。这里用 yaml 库解析，不再自己实现：
 * 手写解析器必然漏掉某些语法分支，会把合法的 SKILL.md 误判成不合法。
 */
export function parseFrontmatterYaml(text) {
  return YAML.parse(String(text ?? ""));
}

/**
 * 校验解析结果是否符合规范。
 * 返回 `{ ok, error?, skill? }`，skill 为规范化后的字段。
 */
export function validateSkill(parsed) {
  if (!parsed?.ok) return { ok: false, error: parsed?.error || "无法解析 SKILL.md" };
  const fm = parsed.frontmatter || {};

  const unexpected = Object.keys(fm).filter(key => !ALLOWED_FRONTMATTER.includes(key));
  if (unexpected.length) {
    return {
      ok: false,
      error: `frontmatter 含不允许的字段：${unexpected.sort().join("、")}。只允许：${ALLOWED_FRONTMATTER.join("、")}`,
    };
  }

  const name = typeof fm.name === "string" ? fm.name.trim() : "";
  if (!name) return { ok: false, error: "frontmatter 缺少 name" };
  if (!SKILL_NAME_PATTERN.test(name)) {
    return { ok: false, error: `name「${name}」不合法：只能用小写字母、数字与连字符` };
  }
  if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) {
    return { ok: false, error: `name「${name}」不合法：不能以连字符开头/结尾，也不能有连续连字符` };
  }
  if (name.length > SKILL_NAME_MAX) {
    return { ok: false, error: `name 过长（${name.length} 字符），上限 ${SKILL_NAME_MAX}` };
  }

  const description = typeof fm.description === "string" ? fm.description.trim() : "";
  if (!description) return { ok: false, error: "frontmatter 缺少 description（它决定模型何时使用这个技能）" };
  if (description.length > SKILL_DESCRIPTION_MAX) {
    return { ok: false, error: `description 过长（${description.length} 字符），上限 ${SKILL_DESCRIPTION_MAX}` };
  }

  const body = String(parsed.body || "").trim();
  if (!body) return { ok: false, error: "SKILL.md 缺少正文：frontmatter 之后需要有具体指令" };

  return {
    ok: true,
    skill: {
      name,
      description,
      body,
      frontmatter: fm,
    },
  };
}

/** 一步到位：解析 + 校验。 */
export function parseAndValidateSkill(text) {
  return validateSkill(parseSkillMarkdown(text));
}

/** 把 frontmatter 与正文重新拼成 SKILL.md 文本（编辑用）。 */
export function renderSkillMarkdown(skill) {
  const fm = skill.frontmatter || {};
  const lines = ["---"];
  lines.push(`name: ${skill.name}`);
  lines.push(`description: ${skill.description}`);
  for (const key of ["license", "compatibility"]) {
    if (typeof fm[key] === "string" && fm[key]) lines.push(`${key}: ${fm[key]}`);
  }
  if (Array.isArray(fm["allowed-tools"]) && fm["allowed-tools"].length) {
    lines.push("allowed-tools:");
    for (const tool of fm["allowed-tools"]) lines.push(`  - ${tool}`);
  } else if (typeof fm["allowed-tools"] === "string" && fm["allowed-tools"]) {
    lines.push(`allowed-tools: ${fm["allowed-tools"]}`);
  }
  if (fm.metadata && typeof fm.metadata === "object" && !Array.isArray(fm.metadata)) {
    lines.push("metadata:");
    for (const [key, value] of Object.entries(fm.metadata)) lines.push(`  ${key}: ${value}`);
  }
  lines.push("---", "", String(skill.body || "").trim(), "");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ 存储 */

/** 角色名规范化：接受逗号分隔字符串或数组。 */
export function normalizeAgents(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(",");
  const allowed = new Set(["channel", "collector", "writer"]);
  return [...new Set(list.map(v => String(v).trim()).filter(v => allowed.has(v)))];
}

export function listSkills(db, { includeDisabled = true, includeDeleted = false } = {}) {
  const conditions = [!includeDeleted && "deleted_at IS NULL", !includeDisabled && "enabled=1"].filter(Boolean);
  const sql = `SELECT * FROM skills${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""} ORDER BY created_at DESC`;
  return db.prepare(sql).all().map(rowToSkill);
}

/** Historical access is explicit; archived collectors are never normal executable skills. */
export function getSkill(db, idOrName, { includeDeleted = false } = {}) {
  const row = db.prepare(`SELECT * FROM skills WHERE (id=? OR name=?)${includeDeleted ? "" : " AND deleted_at IS NULL"}`).get(idOrName, idOrName);
  return row ? rowToSkill(row) : null;
}

function rowToSkill(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    body: row.body,
    frontmatter: safeJson(row.frontmatter_json, {}),
    agents: String(row.agents || "").split(",").filter(Boolean),
    enabled: Boolean(row.enabled),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
  };
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

/** 新建或按 name 更新一个技能；agents 缺省为空（不生效到任何 agent）。 */
export function saveSkill(db, { name, description, body, frontmatter = {}, agents = [], enabled = true, source = "inline" }) {
  const t = now();
  const existing = db.prepare("SELECT id,deleted_at FROM skills WHERE name=?").get(name);
  if (existing?.deleted_at) throw Object.assign(new Error("同名连接器已归档；请使用新名称导入，不能覆盖或恢复历史连接器"), { code: "skill_name_archived", status: 409 });
  const agentList = normalizeAgents(agents).join(",");
  if (existing) {
    const result = db.prepare("UPDATE skills SET description=?, body=?, frontmatter_json=?, agents=?, enabled=?, updated_at=? WHERE id=? AND deleted_at IS NULL")
      .run(description, body, JSON.stringify(frontmatter || {}), agentList, enabled ? 1 : 0, t, existing.id);
    if (!result.changes) throw archivedSkillError();
    db.prepare("DELETE FROM collector_skill_approvals WHERE skill_id=?").run(existing.id);
    pauseUnavailableCollectorChannels(db);
    return existing.id;
  }
  const skillId = makeId("skl");
  db.prepare("INSERT INTO skills(id,name,description,body,frontmatter_json,agents,enabled,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(skillId, name, description, body, JSON.stringify(frontmatter || {}), agentList, enabled ? 1 : 0, source, t, t);
  return skillId;
}

const archivedSkillError = () => Object.assign(new Error("连接器已删除，不能修改或重新启用"), { code: "skill_deleted", status: 400 });
function rejectArchivedSkill(db, skillId) {
  if (db.prepare("SELECT deleted_at FROM skills WHERE id=?").get(skillId)?.deleted_at) throw archivedSkillError();
}

export function setSkillAgents(db, skillId, agents) {
  rejectArchivedSkill(db, skillId);
  const result = db.prepare("UPDATE skills SET agents=?, updated_at=? WHERE id=? AND deleted_at IS NULL").run(normalizeAgents(agents).join(","), now(), skillId);
  if (!result.changes) rejectArchivedSkill(db, skillId);
  pauseUnavailableCollectorChannels(db);
}

export function setSkillEnabled(db, skillId, enabled) {
  rejectArchivedSkill(db, skillId);
  const result = db.prepare("UPDATE skills SET enabled=?, updated_at=? WHERE id=? AND deleted_at IS NULL").run(enabled ? 1 : 0, now(), skillId);
  if (!result.changes) rejectArchivedSkill(db, skillId);
  pauseUnavailableCollectorChannels(db);
}

/** Collectors retain historical identity, source and icons; other skills keep legacy hard deletion. */
export function deleteSkill(db, skillId) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const skill = db.prepare("SELECT agents,deleted_at FROM skills WHERE id=?").get(skillId);
    if (!skill || skill.deleted_at) { db.exec("COMMIT"); return false; }
    // Role removal must not turn historical collectors back into hard-deletable skills.
    const collector = String(skill.agents || "").split(",").includes("collector")
      || Boolean(db.prepare("SELECT 1 FROM collector_skill_icons WHERE skill_id=?").get(skillId))
      || Boolean(db.prepare("SELECT 1 FROM items WHERE connector_id=? LIMIT 1").get(skillId))
      || Boolean(db.prepare("SELECT 1 FROM collector_skill_approvals WHERE skill_id=?").get(skillId));
    if (!collector) db.prepare("DELETE FROM collector_skill_icons WHERE skill_id=?").run(skillId);
    db.prepare("DELETE FROM collector_skill_credentials WHERE skill_id=?").run(skillId);
    db.prepare("DELETE FROM collector_environment_grants WHERE skill_id=?").run(skillId);
    db.prepare("DELETE FROM collector_skill_approvals WHERE skill_id=?").run(skillId);
    let removed;
    if (collector) {
      const t = now();
      removed = db.prepare("UPDATE skills SET enabled=0,deleted_at=?,updated_at=? WHERE id=? AND deleted_at IS NULL").run(t, t, skillId).changes;
    } else {
      db.prepare("DELETE FROM skill_files WHERE skill_id=?").run(skillId);
      removed = db.prepare("DELETE FROM skills WHERE id=?").run(skillId).changes;
    }
    pauseUnavailableCollectorChannels(db);
    db.exec("COMMIT");
    return removed > 0;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw error;
  }
}

/* ------------------------------------------------------- 渐进式加载 */

/**
 * 某个 agent 在本次运行里可见的技能清单：**只含 name 与 description**。
 * 正文不在这里，避免未使用的技能占用上下文。
 */
export function skillIndexFor(db, role) {
  let rows;
  try {
    rows = db.prepare("SELECT name, description, agents FROM skills WHERE enabled=1 AND deleted_at IS NULL ORDER BY name").all();
  } catch {
    return [];
  }
  return rows
    .filter(row => String(row.agents || "").split(",").includes(role))
    .map(row => ({ name: row.name, description: row.description }));
}

/**
 * 把技能清单拼成注入系统提示词的文本段。
 * 只列 name + description，并说明「需要时再取正文」。
 */
export function renderSkillIndex(index = []) {
  if (!index.length) return "";
  return [
    "可用技能（默认只列说明；需要时用 read_skill 取完整步骤再照做）：",
    ...index.map(skill => `- ${skill.name}：${skill.description}`),
  ].join("\n");
}

/** 取某个技能的正文与附属文件（模型决定使用该技能时调用）。 */
export function skillContent(db, name) {
  const skill = getSkill(db, name);
  if (!skill || !skill.enabled) return null;
  let files = [];
  try {
    files = db.prepare("SELECT path, content, size FROM skill_files WHERE skill_id=? ORDER BY path").all(skill.id);
  } catch {
    files = [];
  }
  return { ...skill, files };
}
