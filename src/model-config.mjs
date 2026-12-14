/**
 * 模型供应商配置：由管理员在后台填写，密钥加密存储。
 *
 * 运行顺序：后台已配置时只用后台；后台为空时才回退到 systemd 环境变量，
 * 保证升级瞬间不会因为还没填 Key 而整体不可用。页面上会明确显示当前来源。
 *
 * 非密钥字段存 admin_settings，API Key 存 app_settings_secret（AES-256-GCM，
 * 与连接器凭据同一套）。后台不回显 Key，只显示“已配置”。
 */
import { now } from "./db.mjs";
import { encryptValue, decryptValue } from "./connector-credentials.mjs";

export const MODEL_SETTING_KEYS = Object.freeze(["modelBaseUrl", "modelName", "modelProtocol"]);
export const MODEL_SECRET_KEY = "modelApiKey";
export const MODEL_PROTOCOLS = Object.freeze(["openai-compatible", "anthropic"]);
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

export function ensureModelTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings_secret (
    key TEXT PRIMARY KEY,
    value_encrypted TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`);
}

function settings(db, keys) {
  const get = key => db.prepare("SELECT value FROM admin_settings WHERE key=?").get(key)?.value ?? "";
  return Object.fromEntries(keys.map(key => [key, String(get(key))]));
}

function validateBaseUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("模型地址不是合法 URL"); }
  if (url.username || url.password) throw new Error("模型地址不能包含账号密码");
  if (url.protocol === "https:") return value.replace(/\/$/, "");
  // 只允许本机回环用 HTTP，方便本地联调；公网必须 HTTPS。
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
  if (url.protocol === "http:" && loopback) return value.replace(/\/$/, "");
  throw new Error("模型地址必须使用 HTTPS（本机回环地址除外）");
}

/** 后台保存。apiKey 留空表示不修改；与当前值完全相同时不写库、不更新审计时间。 */
export function saveModelConfig(db, input = {}, { userId = null, secret } = {}) {
  ensureModelTables(db);
  const baseUrl = validateBaseUrl(String(input.baseUrl || "").trim());
  const model = String(input.model || "").trim();
  const protocol = String(input.protocol || "openai-compatible").trim();
  if (!model) throw new Error("模型名称不能为空");
  if (model.length > 200) throw new Error("模型名称过长");
  if (!MODEL_PROTOCOLS.includes(protocol)) throw new Error(`协议只能是 ${MODEL_PROTOCOLS.join(" / ")}`);

  db.exec("SAVEPOINT model_config_save");
  try {
    const current = settings(db, MODEL_SETTING_KEYS);
    const currentRow = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY);
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    let keyChanged = false;
    if (apiKey) {
      // 无法解密旧 Key 时失败关闭，避免覆盖旧密文或误报“没有改动”。
      const previous = currentRow ? decryptValue(currentRow.value_encrypted, secret) : "";
      keyChanged = previous !== apiKey;
    }
    const settingsChanged = current.modelBaseUrl !== baseUrl || current.modelName !== model || current.modelProtocol !== protocol;
    if (!settingsChanged && !keyChanged) {
      db.exec("RELEASE SAVEPOINT model_config_save");
      return { changed: false, source: "admin", baseUrl, model, protocol, hasKey: Boolean(currentRow) };
    }
    const upsert = db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at");
    const t = now();
    upsert.run("modelBaseUrl", baseUrl, t);
    upsert.run("modelName", model, t);
    upsert.run("modelProtocol", protocol, t);
    if (keyChanged) {
      if (typeof secret !== "string" || !secret.trim()) throw new Error("未配置 REACH_CREDENTIAL_KEY，无法加密保存模型密钥");
      db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
        .run(MODEL_SECRET_KEY, encryptValue(apiKey, secret), t, userId);
    }
    db.exec("RELEASE SAVEPOINT model_config_save");
    return { changed: true, source: "admin", baseUrl, model, protocol, hasKey: Boolean(keyChanged || currentRow) };
  } catch (error) {
    db.exec("ROLLBACK TO model_config_save; RELEASE model_config_save");
    throw error;
  }
}

/** 清除后台配置，回退到环境变量。没有后台配置时返回 changed:false。 */
export function clearModelConfig(db) {
  ensureModelTables(db);
  db.exec("SAVEPOINT model_config_clear");
  try {
    const before = db.prepare("SELECT count(*) n FROM admin_settings WHERE key IN (?,?,?)").get(...MODEL_SETTING_KEYS).n
      + db.prepare("SELECT count(*) n FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY).n;
    db.prepare("DELETE FROM admin_settings WHERE key IN (?,?,?)").run(...MODEL_SETTING_KEYS);
    db.prepare("DELETE FROM app_settings_secret WHERE key=?").run(MODEL_SECRET_KEY);
    db.exec("RELEASE SAVEPOINT model_config_clear");
    return { changed: before > 0 };
  } catch (error) {
    db.exec("ROLLBACK TO model_config_clear; RELEASE model_config_clear");
    throw error;
  }
}

/** 页面展示用：不解密、不返回 Key，只说明是否已配置。 */
export function modelConfigForDisplay(db) {
  ensureModelTables(db);
  const current = settings(db, MODEL_SETTING_KEYS);
  const hasKeyRow = Boolean(db.prepare("SELECT 1 FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY));
  const adminConfigured = Boolean(current.modelBaseUrl || current.modelName || hasKeyRow);
  if (adminConfigured) {
    return {
      source: "admin",
      baseUrl: current.modelBaseUrl,
      model: current.modelName || DEFAULT_MODEL,
      protocol: MODEL_PROTOCOLS.includes(current.modelProtocol) ? current.modelProtocol : "openai-compatible",
      hasKey: hasKeyRow,
      configured: Boolean(current.modelBaseUrl && current.modelName && hasKeyRow),
    };
  }
  const envBase = (process.env.LLM_BASE_URL || "").replace(/\/$/, "");
  return {
    source: "env",
    baseUrl: envBase,
    model: process.env.LLM_MODEL || DEFAULT_MODEL,
    protocol: process.env.LLM_PROTOCOL === "anthropic" ? "anthropic" : "openai-compatible",
    hasKey: Boolean(process.env.LLM_API_KEY),
    configured: Boolean(envBase && process.env.LLM_API_KEY),
  };
}

/** 服务端运行时使用：后台优先；没有后台配置时才回退环境变量。 */
export function resolveModelConfig(db, { secret } = {}) {
  ensureModelTables(db);
  const current = settings(db, MODEL_SETTING_KEYS);
  const keyRow = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY);
  const adminConfigured = Boolean(current.modelBaseUrl || current.modelName || keyRow);
  if (adminConfigured) {
    if (!current.modelBaseUrl) throw new Error("模型地址未配置：请在后台「模型」页填写基础地址");
    if (!keyRow) throw new Error("模型 API Key 未配置：请在后台「模型」页填写");
    let key;
    try { key = decryptValue(keyRow.value_encrypted, secret); }
    catch { throw new Error("模型 API Key 无法解密：请检查 REACH_CREDENTIAL_KEY 是否变更"); }
    if (!key) throw new Error("模型 API Key 为空：请在后台重新填写");
    const protocol = MODEL_PROTOCOLS.includes(current.modelProtocol) ? current.modelProtocol : "openai-compatible";
    return {
      source: "admin",
      baseUrl: current.modelBaseUrl,
      key,
      model: current.modelName || DEFAULT_MODEL,
      protocol,
      anthropic: protocol === "anthropic",
    };
  }
  const baseUrl = (process.env.LLM_BASE_URL || "").replace(/\/$/, "");
  const key = process.env.LLM_API_KEY || "";
  if (!baseUrl || !key) throw new Error("模型未配置：请在后台「模型」页填写 API Key");
  return {
    source: "env",
    baseUrl,
    key,
    model: process.env.LLM_MODEL || DEFAULT_MODEL,
    protocol: process.env.LLM_PROTOCOL === "anthropic" ? "anthropic" : "openai-compatible",
    anthropic: process.env.LLM_PROTOCOL === "anthropic",
  };
}
