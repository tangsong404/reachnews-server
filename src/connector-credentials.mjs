/**
 * 连接器凭据与出口代理的加密存取。
 *
 * 为什么存库而不是只读环境变量：用户要求后台可填写，且凭据会轮换。
 * 为什么必须加密：`connectors` 表会进备份、进 `VACUUM INTO` 副本，
 * 明文 token 落盘等于把密钥复制到每一份备份里。
 *
 * 加密方案：AES-256-GCM，密钥来自 `REACH_CREDENTIAL_KEY`（32 字节 hex 或任意口令经 scrypt 派生）。
 * 未配置密钥时不静默降级为明文——直接抛错，由调用方把「无法保存凭据」如实报出来。
 * 密文格式：`v1:<iv-hex>:<tag-hex>:<ciphertext-hex>`。
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { now } from "./db.mjs";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "v1";

/** 从环境变量派生 32 字节密钥；支持 64 位 hex 直接使用，否则 scrypt 派生。 */
export function deriveKey(secret = process.env.REACH_CREDENTIAL_KEY) {
  if (!secret) throw new Error("未配置 REACH_CREDENTIAL_KEY，无法加密保存凭据");
  const raw = String(secret).trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  // 用固定 salt 派生：密钥本身是秘密，salt 只需稳定，不需要随机。
  return scryptSync(raw, "reach-news-credentials", 32);
}

export function encryptValue(plaintext, secret) {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString("hex"), tag.toString("hex"), ciphertext.toString("hex")].join(":");
}

export function decryptValue(payload, secret) {
  const parts = String(payload || "").split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) throw new Error("凭据密文格式不正确");
  const [, ivHex, tagHex, dataHex] = parts;
  const key = deriveKey(secret);
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]);
  return plaintext.toString("utf8");
}

/**
 * 掩码显示：只保留末 4 位，其余用点填充。
 *
 * 短于 8 位的值一律显示 `••••`：4 位 token 很容易被猜出全貌。
 */
export function maskValue(value) {
  const text = String(value || "");
  if (!text) return "";
  if (text.length < 8) return "••••";
  return `${"•".repeat(Math.min(8, text.length - 4))}${text.slice(-4)}`;
}

/* ------------------------------------------------------------------ 存储 */

export function ensureCredentialTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS connector_credentials (
    connector_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value_encrypted TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    PRIMARY KEY (connector_id, key)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings_secret (
    key TEXT PRIMARY KEY,
    value_encrypted TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`);
}

/** 保存一个凭据（覆盖同名键）。只存密文。 */
export function saveCredential(db, { connectorId, key, value, userId = null, secret }) {
  ensureCredentialTable(db);
  if (!value) throw new Error("凭据不能为空");
  const encrypted = encryptValue(value, secret);
  db.prepare("INSERT INTO connector_credentials(connector_id,key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(connector_id,key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
    .run(connectorId, key, encrypted, now(), userId);
  return true;
}

export function clearCredential(db, { connectorId, key, userId = null }) {
  ensureCredentialTable(db);
  const result = db.prepare("DELETE FROM connector_credentials WHERE connector_id=? AND key=?").run(connectorId, key);
  return result.changes > 0;
}

/** 该连接器已配置了哪些键（只返回键名，不返回任何值）。 */
export function configuredKeys(db, connectorId) {
  ensureCredentialTable(db);
  return db.prepare("SELECT key FROM connector_credentials WHERE connector_id=?").all(connectorId).map(row => row.key);
}

/**
 * 取解密后的凭据，供采集层使用。
 *
 * 解密失败（密钥换过、密文损坏）时不抛给采集调用方，而是跳过该键——
 * 采集会因为「缺凭据」报失败，比整轮崩掉更容易诊断。
 */
export function readCredentials(db, connectorId, { secret, keys = null } = {}) {
  ensureCredentialTable(db);
  const rows = db.prepare("SELECT key, value_encrypted FROM connector_credentials WHERE connector_id=?").all(connectorId);
  const out = {};
  for (const row of rows) {
    if (keys && !keys.includes(row.key)) continue;
    try {
      out[row.key] = decryptValue(row.value_encrypted, secret);
    } catch { /* 解密失败的键视为未配置 */ }
  }
  return out;
}

/**
 * 一组连接器各自的凭据（采集前批量取一次，避免每个连接器各查一次库）。
 */
export const KNOWN_CREDENTIAL_KEYS = Object.freeze(["GITHUB_TOKEN", "APIFY_TOKEN", "OPENBB_API_KEY", "OPENBB_BASE_URL", "LWN_API_KEY"]);

/**
 * 批量取凭据。
 *
 * `declare` 由调用方注入（连接器目录的 `connectorCredentials`），
 * 这样本模块不反向依赖目录，避免循环导入。
 */
export function credentialsForConnectors(db, connectors, { secret, declare = () => [] } = {}) {
  const map = new Map();
  for (const connector of connectors) {
    const declared = declare(connector).map(entry => entry.key);
    const values = readCredentials(db, connector.id, { secret, keys: declared.length ? declared : null });
    // 环境变量作为回退：便于运维在 systemd 里注入，而不用进后台点一遍。
    // 只回退该连接器声明过的键，避免把 A 连接器的凭据交给 B 连接器。
    for (const key of declared) {
      const value = process.env[key];
      if (values[key] === undefined && value) values[key] = value;
    }
    map.set(connector.id, values);
  }
  return map;
}

/* -------------------------------------------------------------- 出口代理 */

export const PROXY_KEYS = Object.freeze(["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]);

export function saveProxySetting(db, { key, value, userId = null, secret }) {
  ensureCredentialTable(db);
  if (!PROXY_KEYS.includes(key)) throw new Error(`不支持的代理设置：${key}`);
  if (!value) {
    db.prepare("DELETE FROM app_settings_secret WHERE key=?").run(key);
    return true;
  }
  db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
    .run(key, encryptValue(value, secret), now(), userId);
  return true;
}

export function readProxySettings(db, { secret } = {}) {
  ensureCredentialTable(db);
  const rows = db.prepare("SELECT key, value_encrypted FROM app_settings_secret").all();
  const out = {};
  for (const row of rows) {
    try { out[row.key] = decryptValue(row.value_encrypted, secret); } catch { /* 忽略损坏项 */ }
  }
  return out;
}

/** 代理是否已配置（只回答布尔，不返回值）。 */
export function proxyConfigured(db) {
  ensureCredentialTable(db);
  const row = db.prepare("SELECT key FROM app_settings_secret WHERE key IN ('HTTPS_PROXY','HTTP_PROXY')").get();
  return Boolean(row);
}

/**
 * 把库里的代理设置应用到环境变量，供采集层的 proxyConfig() 读取。
 *
 * 只在库里确实有值时才覆盖，避免抹掉 systemd 注入的配置。
 */
export function applyProxySettings(db, { secret } = {}) {
  const settings = readProxySettings(db, { secret });
  for (const [key, value] of Object.entries(settings)) {
    if (value) process.env[key] = value;
  }
  return Object.keys(settings).length > 0;
}
