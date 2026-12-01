/** Central encrypted environment variables. Metadata never decrypts or exposes secret suffixes. */
import { encryptValue } from "./connector-credentials.mjs";
import { collectorPermission, collectorSkillStatus, credentialKeys } from "./collector-skills.mjs";

const fail = (code, message) => Object.assign(new Error(message), { code, status: 400 });
const validateKey = key => credentialKeys([key])[0];

function grantApproved(db, skillId, key, packageHash) {
  const permission = collectorPermission(db, skillId);
  return collectorSkillStatus(db, skillId).available && permission.approved && permission.keys.includes(key) && permission.version === packageHash;
}

function variableMetadata(db, row) {
  const grants = db.prepare(`SELECT g.skill_id,g.package_hash,s.name FROM collector_environment_grants g
    JOIN skills s ON s.id=g.skill_id WHERE g.key=? ORDER BY s.name,s.id`).all(row.key)
    .map(grant => ({ skillId: grant.skill_id, name: grant.name, approved: grantApproved(db, grant.skill_id, row.key, grant.package_hash) }));
  return { key: row.key, updatedAt: row.updated_at, grants };
}

/** No value, ciphertext, mask or tail is ever read by this API. */
export function listEnvironmentVariables(db) {
  return db.prepare("SELECT key,updated_at FROM collector_environment_variables ORDER BY key").all().map(row => variableMetadata(db, row));
}

/** Creating or rotating a value preserves every grant, including stale version grants. */
export function saveEnvironmentVariable(db, { key, value, userId = null, secret } = {}) {
  key = validateKey(key);
  if (typeof value !== "string" || !value.trim() || value.includes("\u0000") || value.length > 16384) throw fail("invalid_credential", "环境变量值不能为空，且不得含空字符或超过 16384 字符");
  const masterKey = secret === undefined ? process.env.REACH_CREDENTIAL_KEY : secret;
  if (typeof masterKey !== "string" || !masterKey.trim()) throw fail("credential_key_required", "未配置 REACH_CREDENTIAL_KEY，无法加密保存环境变量");
  const encrypted = encryptValue(value, masterKey);
  const updatedAt = new Date().toISOString();
  db.prepare(`INSERT INTO collector_environment_variables(key,encrypted_value,updated_at,updated_by) VALUES(?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(key, encrypted, updatedAt, userId);
  return variableMetadata(db, { key, updated_at: updatedAt });
}

export function deleteEnvironmentVariable(db, key) {
  key = validateKey(key);
  return db.prepare("DELETE FROM collector_environment_variables WHERE key=?").run(key).changes > 0;
}

/** Atomically replace one variable's grants; selecting a collector explicitly binds its current approved hash. */
export function setEnvironmentGrants(db, key, skillIds, { userId = null, expectedVersions } = {}) {
  key = validateKey(key);
  if (!Array.isArray(skillIds) || skillIds.length > 1000 || skillIds.some(id => typeof id !== "string" || !id || id.length > 200)) throw fail("invalid_collector_skill", "环境变量授权须为最多 1000 个连接器 ID 的数组");
  const distinct = [...new Set(skillIds)];
  // Audit attribution belongs to the authenticated route; the grant schema stores only the package binding.
  void userId;
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT key,updated_at FROM collector_environment_variables WHERE key=?").get(key);
    if (!row) throw fail("environment_variable_not_found", "集中环境变量不存在");
    const grants = distinct.map(skillId => {
      const status = collectorSkillStatus(db, skillId);
      const permission = collectorPermission(db, skillId);
      if (expectedVersions !== undefined && (!expectedVersions || typeof expectedVersions !== "object" || Array.isArray(expectedVersions) || !Object.hasOwn(expectedVersions, skillId) || typeof expectedVersions[skillId] !== "string" || expectedVersions[skillId] !== permission.version)) throw fail("skill_version_changed", "连接器版本已变化或缺少所审查的版本，请刷新后重新确认环境变量授权");
      if (!status.available || !permission.approved || !permission.keys.includes(key)) throw fail("credential_not_permitted", "仅可授权当前版本已批准且声明该环境变量键的连接器");
      if (db.prepare("SELECT 1 FROM collector_skill_credentials WHERE skill_id=? AND key=?").get(skillId, key)) throw fail("local_credential_conflict", "连接器仍有同名本地凭据，请先在连接器详情清除旧本地凭据，再授权集中环境变量");
      return { skillId, packageHash: permission.version };
    });
    db.prepare("DELETE FROM collector_environment_grants WHERE key=?").run(key);
    const insert = db.prepare("INSERT INTO collector_environment_grants(skill_id,key,package_hash) VALUES(?,?,?)");
    for (const grant of grants) insert.run(grant.skillId, key, grant.packageHash);
    const result = variableMetadata(db, row);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* Transaction already ended. */ }
    throw error;
  }
}

/** Current, enabled approved collectors that declare this key; stale grants remain visibly selected until reauthorized. */
export function listEnvironmentGrantCandidates(db, key) {
  key = validateKey(key);
  return db.prepare("SELECT id,name FROM skills WHERE deleted_at IS NULL ORDER BY name,id").all()
    .filter(skill => {
      const permission = collectorPermission(db, skill.id);
      return collectorSkillStatus(db, skill.id).available && permission.approved && permission.keys.includes(key);
    })
    .map(skill => ({ ...skill, packageHash: collectorPermission(db, skill.id).version, granted: Boolean(db.prepare("SELECT 1 FROM collector_environment_grants WHERE skill_id=? AND key=?").get(skill.id, key)) }));
}

/** One metadata-only source descriptor per declared key; an invalid central binding never reports a local fallback. */
export function collectorEnvironmentSources(db, skillId) {
  const permission = collectorPermission(db, skillId);
  return permission.keys.map(key => {
    const grant = db.prepare("SELECT package_hash FROM collector_environment_grants WHERE skill_id=? AND key=?").get(skillId, key);
    const environmentExists = Boolean(db.prepare("SELECT 1 FROM collector_environment_variables WHERE key=?").get(key));
    const approved = Boolean(grant && grantApproved(db, skillId, key, grant.package_hash));
    const localExists = Boolean(db.prepare("SELECT 1 FROM collector_skill_credentials WHERE skill_id=? AND key=?").get(skillId, key));
    return { key, source: grant ? "environment" : "local", configured: grant ? approved && environmentExists : localExists, environmentExists, granted: Boolean(grant), approved };
  });
}
