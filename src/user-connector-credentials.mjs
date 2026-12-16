/**
 * 每用户连接器凭据。
 *
 * 连接器账号属于用户，不再由管理员在服务端集中预置。用户在自己的客户端填写，
 * 服务端按 (user_id, skill_id, key) 加密保存；采集运行时只读取频道所属用户的凭据，
 * 解密后仅作为该次沙箱子进程的环境变量，不落日志、不回传页面。
 */
import { encryptValue, decryptValue } from "./connector-credentials.mjs";
import { collectorPermission, collectorSkillStatus, collectorCapability, listCollectorSkills, credentialKeys } from "./collector-skills.mjs";

const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const timestamp = () => new Date().toISOString();

export function ensureUserConnectorCredentialTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_connector_credentials (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    encrypted_value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY(user_id,skill_id,key)
  )`);
}

function requireUser(db, userId) {
  if (typeof userId !== "string" || !userId) throw fail("unauthorized", "需要登录用户");
  const row = db.prepare("SELECT id FROM users WHERE id=? AND deleted_at IS NULL").get(userId);
  if (!row) throw fail("user_not_found", "用户不存在或已删除", 404);
}

/** 只有已批准、当前版本且可用的连接器才能接收凭据。 */
function approvedCollector(db, skillId) {
  const status = collectorSkillStatus(db, skillId);
  if (!status.available) throw fail(status.reason || "collector_unavailable", status.message || "连接器不可用", status.reason === "skill_not_found" ? 404 : 403);
  const permission = collectorPermission(db, skillId);
  if (!permission.approved) throw fail("skill_approval_required", "连接器尚未批准，不能配置凭据");
  return { status, permission };
}

function validateValue(value) {
  if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value) || value.length > 16384) {
    throw fail("invalid_credential", "凭据不能为空，且不得含控制字符或超过 16384 字符");
  }
}

function masterKey(secret) {
  const key = secret === undefined ? process.env.REACH_CREDENTIAL_KEY : secret;
  if (typeof key !== "string" || !key.trim()) throw fail("credential_key_required", "未配置 REACH_CREDENTIAL_KEY，无法加密保存凭据");
  return key;
}

/** 当前用户对某个连接器各键的配置状态；只返回是否已配置，不返回值或掩码。 */
export function userConnectorCredentialStatus(db, skillId, userId) {
  ensureUserConnectorCredentialTables(db);
  requireUser(db, userId);
  const permission = collectorPermission(db, skillId);
  const exists = db.prepare("SELECT 1 FROM user_connector_credentials WHERE user_id=? AND skill_id=? AND key=?");
  return permission.keys.map(key => ({ key, configured: Boolean(exists.get(userId, skillId, key)) }));
}

/** 客户端连接器列表：已批准可用的连接器 + 当前用户各键是否已连接。 */
export function listUserConnectorConnections(db, userId) {
  ensureUserConnectorCredentialTables(db);
  requireUser(db, userId);
  return listCollectorSkills(db).map(skill => {
    const permission = collectorPermission(db, skill.id);
    const keys = permission.keys.map(key => ({
      key,
      configured: Boolean(db.prepare("SELECT 1 FROM user_connector_credentials WHERE user_id=? AND skill_id=? AND key=?").get(userId, skill.id, key)),
    }));
    return {
      id: skill.id, name: skill.name, kind: "skill", description: skill.description, iconUrl: skill.iconUrl || null,
      version: skill.version, keys, connected: keys.every(item => item.configured),
    };
  });
}

/** 保存或轮换当前用户自己的凭据。管理员不能代用户填写。 */
export function saveUserConnectorCredential(db, userId, skillId, key, value, { secret } = {}) {
  ensureUserConnectorCredentialTables(db);
  requireUser(db, userId);
  const [cleanKey] = credentialKeys([key]);
  validateValue(value);
  const { permission } = approvedCollector(db, skillId);
  if (!permission.keys.includes(cleanKey)) throw fail("credential_not_permitted", "该凭据键未被这个连接器的审批许可");
  const encrypted = encryptValue(value, masterKey(secret));
  db.exec("SAVEPOINT user_connector_credential_save");
  try {
    // 事务内重新校验审批，防止保存期间包被替换/撤销。
    const again = approvedCollector(db, skillId).permission;
    if (!again.keys.includes(cleanKey)) throw fail("credential_not_permitted", "该凭据键未被这个连接器的审批许可");
    db.prepare(`INSERT INTO user_connector_credentials(user_id,skill_id,key,encrypted_value,updated_at,updated_by)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id,skill_id,key) DO UPDATE SET encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .run(userId, skillId, cleanKey, encrypted, timestamp(), userId);
    db.exec("RELEASE SAVEPOINT user_connector_credential_save");
  } catch (error) {
    try { db.exec("ROLLBACK TO user_connector_credential_save; RELEASE user_connector_credential_save"); } catch {}
    throw error;
  }
  return { key: cleanKey, configured: true };
}

export function clearUserConnectorCredential(db, userId, skillId, key) {
  ensureUserConnectorCredentialTables(db);
  requireUser(db, userId);
  const [cleanKey] = credentialKeys([key]);
  const result = db.prepare("DELETE FROM user_connector_credentials WHERE user_id=? AND skill_id=? AND key=?").run(userId, skillId, cleanKey);
  return { key: cleanKey, configured: false, changed: result.changes > 0 };
}

function assertCredentialCapability(db, cap) {
  const current = collectorCapability(db, cap.id);
  if (current.version !== cap.version
    || JSON.stringify(current.scripts) !== JSON.stringify(cap.scripts)
    || JSON.stringify(current.keys) !== JSON.stringify(cap.keys)) {
    throw fail("skill_permission_changed", "采集权限或版本已改变，请重新运行");
  }
}

/**
 * 采集运行时的凭据解析：只读频道所属用户的个人凭据。
 * 没有个人凭据就明确失败；不会回退到管理员集中变量或旧的全员共享凭据。
 */
export function readUserConnectorCredentials(db, cap, userId, { secret } = {}) {
  ensureUserConnectorCredentialTables(db);
  if (typeof userId !== "string" || !userId) throw fail("credential_context_required", "采集缺少频道所属用户，无法读取凭据");
  assertCredentialCapability(db, cap);
  const env = {};
  for (const key of cap.keys) {
    const row = db.prepare("SELECT encrypted_value FROM user_connector_credentials WHERE user_id=? AND skill_id=? AND key=?").get(userId, cap.id, key);
    if (!row) throw fail("credential_required", `尚未连接「${cap.name}」：请在客户端填写 ${key} 后重试`);
    try { env[key] = decryptValue(row.encrypted_value, secret); }
    catch { throw fail("credential_invalid", `凭据无法解密：${key}，请在客户端重新填写`); }
  }
  assertCredentialCapability(db, cap);
  return env;
}

/** 管理员后台只读统计：各键已有多少用户连接，不返回任何用户或密文。 */
export function userConnectorCredentialUsage(db, skillId) {
  ensureUserConnectorCredentialTables(db);
  const count = db.prepare("SELECT count(DISTINCT user_id) n FROM user_connector_credentials WHERE skill_id=? AND key=?");
  return collectorPermission(db, skillId).keys.map(key => ({ key, users: count.get(skillId, key).n }));
}
