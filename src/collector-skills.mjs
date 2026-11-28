/** Collector capabilities are uploaded Skills, never application source adapters. */
import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { collectorIconUrl } from "./collector-icons.mjs";
import { encryptValue, decryptValue, maskValue } from "./connector-credentials.mjs";

const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const timestamp = () => new Date().toISOString();
const fail = (code, message) => Object.assign(new Error(message), { code, status: 400 });
export function safePackagePath(value) {
  if (typeof value !== "string" || !value || value.length > 240 || /[\\\x00-\x1f\x7f]/.test(value) || value.startsWith("/") || value.includes(":")) throw fail("invalid_skill_path", "技能附件路径不安全");
  if (value.split("/").some(p => !p || p === "." || p === "..") || posix.normalize(value) !== value) throw fail("invalid_skill_path", "技能附件路径不安全");
  return value;
}
export function collectorPackage(db, skillId) {
  // IDs only: no name lookup that could grant a different capability after a rename.
  const row = db.prepare("SELECT * FROM skills WHERE id=?").get(skillId);
  if (!row) return null;
  const files = db.prepare("SELECT path,content FROM skill_files WHERE skill_id=? ORDER BY path,id").all(skillId);
  const paths = new Set();
  for (const file of files) {
    safePackagePath(file.path);
    if (paths.has(file.path) || file.path === "SKILL.md") throw fail("invalid_skill_package", "技能附件路径重复或覆盖 SKILL.md，请重新上传");
    paths.add(file.path);
  }
  const manifest = { name: row.name, description: row.description, body: row.body, frontmatter: json(row.frontmatter_json, {}), files };
  const version = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  return { ...manifest, id: row.id, version, enabled: Boolean(row.enabled), agents: row.agents.split(",").filter(Boolean) };
}
function approvalRow(db, id) { return db.prepare("SELECT * FROM collector_skill_approvals WHERE skill_id=?").get(id); }
export function collectorSkillStatus(db, skillId) {
  const pkg = collectorPackage(db, skillId);
  if (!pkg) return { id: skillId, iconUrl: null, available: false, reason: "skill_not_found", message: "采集技能不存在" };
  let reason = null;
  const approval = approvalRow(db, skillId);
  if (!pkg.enabled) reason = "skill_disabled";
  else if (!pkg.agents.includes("collector")) reason = "collector_role_required";
  else if (!approval || approval.package_hash !== pkg.version) reason = "skill_approval_required";
  const messages = { skill_disabled: "采集技能已停用", collector_role_required: "技能未绑定采集角色", skill_approval_required: "技能版本尚未批准执行" };
  return { id: pkg.id, name: pkg.name, description: pkg.description, iconUrl: collectorIconUrl(db,pkg.id), version: pkg.version, available: !reason, reason, message: messages[reason] || "可用" };
}
export function listCollectorSkills(db, { includeUnavailable = false } = {}) {
  return db.prepare("SELECT id,agents FROM skills ORDER BY name").all()
    .filter(s => s.agents.split(",").includes("collector"))
    .map(s => collectorSkillStatus(db, s.id)).filter(s => includeUnavailable || s.available);
}
export function validateCollectorSkillIds(db, ids, { required = true } = {}) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw fail("invalid_collector_skill", "collectorSkillIds 必须是技能 ID 数组");
  const distinct = [...new Set(ids)];
  for (const id of distinct) { const s = collectorSkillStatus(db, id); if (!s.available) throw fail("invalid_collector_skill", s.message); }
  if (required && !distinct.length) throw fail("collector_skill_required", "请至少绑定一个已批准的采集 Skill");
  return distinct;
}
const FORBIDDEN_ENV = /^(?:PATH|HOME|SHELL|ENV|BASH_ENV|IFS|LANG|LC_.*|TZ|SHELLOPTS|BASHOPTS|PS[0-9]|GCONV_PATH|LOCPATH|OPENSSL_CONF|GLIBC_TUNABLES|LD_.*|DYLD_.*|PYTHON.*|NODE.*|BUN.*|DENO.*|.*PROXY|REACH_.*|LLM_.*|DB_PATH|PORT|PWD|TMP.*|SSL_CERT.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i;
export function credentialKeys(keys) {
  if (!Array.isArray(keys) || keys.length > 30 || keys.some(k => typeof k !== "string" || !/^[A-Z][A-Z0-9_]{1,79}$/.test(k) || FORBIDDEN_ENV.test(k))) throw fail("invalid_credential_key", "凭据键须为大写环境变量名，且不能覆盖运行时或生产配置");
  return [...new Set(keys)].sort();
}
export function approveCollectorSkill(db, skillId, { version, scripts = [], keys = [], userId = null } = {}) {
  const pkg = collectorPackage(db, skillId);
  if (!pkg || !pkg.agents.includes("collector")) throw fail("collector_role_required", "请先将技能绑定到采集角色");
  if (version !== pkg.version) throw fail("skill_version_changed", "技能版本已变化，请刷新后重新审查");
  if (!Array.isArray(scripts) || !scripts.length) throw fail("script_required", "请至少批准一个入口脚本");
  const approved = [...new Set(scripts)].map(p => {
    safePackagePath(p);
    if (!/^scripts\/.+\.(?:py|mjs|js)$/.test(p) || !pkg.files.some(f => f.path === p)) throw fail("invalid_script", "只能批准包内 scripts/ 下的 Python/Node 入口");
    return p;
  });
  const allowedKeys = credentialKeys(keys);
  db.prepare(`INSERT INTO collector_skill_approvals(skill_id,package_hash,scripts_json,keys_json,approved_by,approved_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(skill_id) DO UPDATE SET package_hash=excluded.package_hash,scripts_json=excluded.scripts_json,keys_json=excluded.keys_json,approved_by=excluded.approved_by,approved_at=excluded.approved_at`)
    .run(skillId, version, JSON.stringify(approved), JSON.stringify(allowedKeys), userId, timestamp());
  return collectorSkillStatus(db, skillId);
}
export function revokeCollectorSkill(db, skillId) {
  db.prepare("DELETE FROM collector_skill_approvals WHERE skill_id=?").run(skillId);
  return pauseUnavailableCollectorChannels(db);
}
export function collectorPermission(db, skillId) {
  const pkg = collectorPackage(db, skillId);
  const row = approvalRow(db, skillId);
  return { version: pkg?.version || null, approved: Boolean(pkg && row?.package_hash === pkg.version),
    scripts: row ? json(row.scripts_json, []) : [], keys: row ? json(row.keys_json, []) : [], approvedAt: row?.approved_at || null };
}
export function collectorCapability(db, skillId) {
  const status = collectorSkillStatus(db, skillId);
  if (!status.available) throw fail(status.reason, status.message);
  return { ...collectorPackage(db, skillId), ...collectorPermission(db, skillId) };
}
export function assertCollectorCapability(db, cap) {
  const current = collectorCapability(db, cap.id);
  if (current.version !== cap.version || JSON.stringify(current.scripts) !== JSON.stringify(cap.scripts) || JSON.stringify(current.keys) !== JSON.stringify(cap.keys)) throw fail("skill_permission_changed", "采集权限或版本已改变，请重新运行");
}
export function saveCollectorCredential(db, skillId, key, value, { secret, userId = null } = {}) {
  const permission = collectorPermission(db, skillId);
  if (!permission.approved || !permission.keys.includes(key)) throw fail("credential_not_permitted", "该凭据键尚未被管理员许可");
  if (typeof value !== "string" || value.includes('\u0000') || value.length > 16384) throw fail("invalid_credential", "凭据格式或长度不正确");
  // Encrypt BEFORE a write: a missing key cannot leave a partially configured secret.
  const encrypted = encryptValue(value, secret);
  db.prepare(`INSERT INTO collector_skill_credentials(skill_id,key,encrypted_value,updated_at,updated_by) VALUES(?,?,?,?,?)
    ON CONFLICT(skill_id,key) DO UPDATE SET encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(skillId, key, encrypted, timestamp(), userId);
}
export function clearCollectorCredential(db, id, key) { db.prepare("DELETE FROM collector_skill_credentials WHERE skill_id=? AND key=?").run(id, key); }
export function collectorCredentials(db, cap, { secret } = {}) {
  assertCollectorCapability(db, cap);
  const env = {};
  for (const key of cap.keys) {
    const row = db.prepare("SELECT encrypted_value FROM collector_skill_credentials WHERE skill_id=? AND key=?").get(cap.id, key);
    if (!row) throw fail("credential_required", `缺少采集凭据：${key}`);
    env[key] = decryptValue(row.encrypted_value, secret);
  }
  return env;
}
export function collectorCredentialDisplay(db, id, { secret } = {}) {
  const permission = collectorPermission(db, id);
  return permission.keys.map(key => {
    const row = db.prepare("SELECT encrypted_value FROM collector_skill_credentials WHERE skill_id=? AND key=?").get(id, key);
    let mask = ""; if (row) { try { mask = maskValue(decryptValue(row.encrypted_value, secret)); } catch { mask = "••••（无法解密）"; } }
    return { key, configured: Boolean(row), mask };
  });
}
export function pauseUnavailableCollectorChannels(db) {
  const affected = [];
  for (const row of db.prepare("SELECT id,collector_skill_ids_json,enabled,collection_paused_reason FROM channels WHERE deleted_at IS NULL").all()) {
    const ids = json(row.collector_skill_ids_json, []);
    let problem = "";
    try { validateCollectorSkillIds(db, ids); } catch (e) { problem = e.code || "collector_skill_required"; }
    if (problem) {
      db.prepare("UPDATE channels SET enabled=0,collection_paused_reason=?,updated_at=? WHERE id=?").run(problem, timestamp(), row.id);
      if (row.enabled) affected.push(row.id);
    } else if (row.collection_paused_reason) {
      // NEVER re-enable: the owner must explicitly resume after choosing new capabilities.
      db.prepare("UPDATE channels SET collection_paused_reason=NULL WHERE id=?").run(row.id);
    }
  }
  return affected;
}
export function retireBuiltinCollectors(db) {
  const key = "collector_skills_migration_v1";
  if (db.prepare("SELECT value FROM schema_meta WHERE key=?").get(key)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE connectors SET enabled=0,removed=1").run();
    pauseUnavailableCollectorChannels(db);
    db.prepare("INSERT INTO schema_meta(key,value) VALUES(?,?)").run(key, timestamp());
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}
/** All-or-nothing logical package replacement. Collector execution reads DB snapshots, never mutable materialized legacy dirs. */
export function replaceSkillFiles(db, skillId, files) {
  const paths = new Set(); let bytes = 0;
  for (const f of files) {
    safePackagePath(f.path);
    if (paths.has(f.path) || f.path === "SKILL.md") throw fail("invalid_skill_package", "技能附件路径重复");
    for(const existing of paths)if(existing.startsWith(f.path+'/')||f.path.startsWith(existing+'/'))throw fail('invalid_skill_package','技能附件存在文件与目录前缀冲突');
    paths.add(f.path); const size = Buffer.byteLength(f.content, "utf8"); bytes += size;
    if (size > 2 * 1024 * 1024 || bytes > 10 * 1024 * 1024 || paths.size > 200) throw fail("invalid_skill_package", "技能附件超过大小限制");
  }
  db.prepare("DELETE FROM skill_files WHERE skill_id=?").run(skillId);
  const insert = db.prepare("INSERT INTO skill_files(id,skill_id,path,content,size,created_at) VALUES(?,?,?,?,?,?)");
  for (const f of files) insert.run(randomUUID(), skillId, f.path, f.content, Buffer.byteLength(f.content), timestamp());
  db.prepare("DELETE FROM collector_skill_approvals WHERE skill_id=?").run(skillId);
}
export function sourceSnapshot(item, db) {
  const metadata = typeof item.metadata_json === "string" ? json(item.metadata_json, {}) : (item.metadata || {});
  if (metadata.collectorSkill) return { id: item.connector_id || metadata.collectorSkill.id, name: metadata.collectorSkill.name, kind: "skill", ...metadata.collectorSkill };
  const legacy = db.prepare("SELECT id,name,kind FROM connectors WHERE id=?").get(item.connector_id);
  return legacy || { id: item.connector_id, name: item.connector_id, kind: "archived" };
}
