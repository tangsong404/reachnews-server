/**
 * 模型供应商配置：由管理员在后台填写，密钥加密存储。
 *
 * 运行顺序：后台已配置时只用后台；后台为空时才回退到 systemd 环境变量，
 * 保证升级瞬间不会因为还没填 Key 而整体不可用。页面上会明确显示当前来源。
 *
 * 非密钥字段存 admin_settings，API Key 与自定义请求头值存 app_settings_secret
 * （AES-256-GCM，与连接器凭据同一套）。后台不回显 Key 或请求头值，只显示“已配置”与请求头名称。
 */
import { now } from "./db.mjs";
import { encryptValue, decryptValue } from "./connector-credentials.mjs";

export const MODEL_SETTING_KEYS = Object.freeze(["modelBaseUrl", "modelName", "modelProtocol"]);
export const MODEL_SECRET_KEY = "modelApiKey";
export const MODEL_HEADER_SECRET_PREFIX = "modelHeader:";
export const MODEL_PROTOCOLS = Object.freeze(["openai-compatible", "anthropic"]);
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

const MAX_MODEL_HEADERS = 30;
const MAX_HEADER_NAME_LENGTH = 120;
const MAX_HEADER_VALUE_LENGTH = 8192;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const BLOCKED_HEADERS = new Set([
  "host", "content-length", "connection", "transfer-encoding", "upgrade",
  "keep-alive", "proxy-connection", "te", "trailer", "expect",
]);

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

/** 解析后台表单/接口传入的自定义请求头；空值表示“不修改现有请求头”。 */
function parseModelHeaders(input) {
  if (input === undefined || input === null) return null;
  let entries;
  if (typeof input === "string") {
    entries = [];
    for (const rawLine of input.replace(/\r\n?/g, "\n").split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const splitAt = line.indexOf(":");
      if (splitAt <= 0) throw new Error("自定义请求头格式不正确，应为 Header-Name: value");
      entries.push({ name: line.slice(0, splitAt), value: line.slice(splitAt + 1) });
    }
  } else if (Array.isArray(input)) {
    entries = input.map(item => {
      if (!item || typeof item !== "object") throw new Error("自定义请求头格式不正确");
      return { name: item.name ?? item.key ?? "", value: item.value ?? "" };
    });
  } else if (typeof input === "object") {
    entries = Object.entries(input).map(([name, value]) => ({ name, value }));
  } else {
    throw new Error("自定义请求头格式不正确");
  }
  if (!entries.length) return null;
  return normalizeModelHeaders(entries);
}

function normalizeModelHeaders(entries) {
  if (entries.length > MAX_MODEL_HEADERS) throw new Error(`自定义请求头最多 ${MAX_MODEL_HEADERS} 个`);
  const seen = new Set();
  return entries.map(entry => {
    const name = String(entry.name ?? "").trim();
    const value = String(entry.value ?? "").trim();
    if (!name || name.length > MAX_HEADER_NAME_LENGTH || !HEADER_NAME_PATTERN.test(name)) {
      throw new Error(`自定义请求头名称不合法：${name || "（空）"}`);
    }
    const lower = name.toLowerCase();
    if (BLOCKED_HEADERS.has(lower)) throw new Error(`不允许设置自定义请求头：${name}`);
    if (seen.has(lower)) throw new Error(`自定义请求头名称重复：${name}`);
    if (!value) throw new Error(`自定义请求头 ${name} 的值不能为空`);
    if (value.length > MAX_HEADER_VALUE_LENGTH) throw new Error(`自定义请求头 ${name} 的值过长`);
    if (/[\r\n\0]/.test(value)) throw new Error(`自定义请求头 ${name} 的值包含非法字符`);
    seen.add(lower);
    return { name, value };
  });
}

function headerRows(db) {
  return db.prepare("SELECT key FROM app_settings_secret WHERE key LIKE 'modelHeader:%' ORDER BY rowid").all()
    .map(row => row.key.slice(MODEL_HEADER_SECRET_PREFIX.length));
}

function headerSecretRows(db) {
  return db.prepare("SELECT key, value_encrypted FROM app_settings_secret WHERE key LIKE 'modelHeader:%' ORDER BY rowid").all();
}

function decryptModelHeaders(rows, secret) {
  const headers = {};
  for (const row of rows) {
    const name = row.key.slice(MODEL_HEADER_SECRET_PREFIX.length);
    try {
      headers[name] = decryptValue(row.value_encrypted, secret);
    } catch {
      throw new Error("模型自定义请求头无法解密：请检查 REACH_CREDENTIAL_KEY 是否变更");
    }
  }
  return headers;
}

function headersEqual(previous, next) {
  const previousNames = Object.keys(previous);
  if (previousNames.length !== next.length) return false;
  const byLowerName = new Map(previousNames.map(name => [name.toLowerCase(), { name, value: previous[name] }]));
  return next.every(header => {
    const old = byLowerName.get(header.name.toLowerCase());
    return Boolean(old && old.name === header.name && old.value === header.value);
  });
}

/** 后台保存。apiKey / headers 留空表示不修改；值完全相同时不写库、不更新审计时间。 */
export function saveModelConfig(db, input = {}, { userId = null, secret } = {}) {
  ensureModelTables(db);
  const baseUrl = validateBaseUrl(String(input.baseUrl || "").trim());
  const model = String(input.model || "").trim();
  const protocol = String(input.protocol || "openai-compatible").trim();
  if (!model) throw new Error("模型名称不能为空");
  if (model.length > 200) throw new Error("模型名称过长");
  if (!MODEL_PROTOCOLS.includes(protocol)) throw new Error(`协议只能是 ${MODEL_PROTOCOLS.join(" / ")}`);
  const nextHeaders = parseModelHeaders(input.headers);

  db.exec("SAVEPOINT model_config_save");
  try {
    const current = settings(db, MODEL_SETTING_KEYS);
    const currentRow = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY);
    const currentHeaderNames = headerRows(db);
    const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    let keyChanged = false;
    if (apiKey) {
      // 无法解密旧 Key 时失败关闭，避免覆盖旧密文或误报“没有改动”。
      const previous = currentRow ? decryptValue(currentRow.value_encrypted, secret) : "";
      keyChanged = previous !== apiKey;
    }
    let headersChanged = false;
    if (nextHeaders) {
      const existing = headerSecretRows(db);
      if (existing.length) {
        // 无法解密旧请求头时同样失败关闭，避免误判“没有改动”或覆盖旧密文。
        headersChanged = !headersEqual(decryptModelHeaders(existing, secret), nextHeaders);
      } else {
        headersChanged = true;
      }
    }
    const settingsChanged = current.modelBaseUrl !== baseUrl || current.modelName !== model || current.modelProtocol !== protocol;
    if (!settingsChanged && !keyChanged && !headersChanged) {
      db.exec("RELEASE SAVEPOINT model_config_save");
      return {
        changed: false, source: "admin", baseUrl, model, protocol,
        hasKey: Boolean(currentRow), hasHeaders: currentHeaderNames.length > 0, headerNames: currentHeaderNames,
      };
    }
    const upsert = db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at");
    const t = now();
    upsert.run("modelBaseUrl", baseUrl, t);
    upsert.run("modelName", model, t);
    upsert.run("modelProtocol", protocol, t);
    if (keyChanged || headersChanged) {
      if (typeof secret !== "string" || !secret.trim()) throw new Error("未配置 REACH_CREDENTIAL_KEY，无法加密保存模型密钥");
    }
    if (keyChanged) {
      db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
        .run(MODEL_SECRET_KEY, encryptValue(apiKey, secret), t, userId);
    }
    if (headersChanged) {
      db.prepare("DELETE FROM app_settings_secret WHERE key LIKE 'modelHeader:%'").run();
      const insertHeader = db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?)");
      for (const header of nextHeaders) {
        insertHeader.run(`${MODEL_HEADER_SECRET_PREFIX}${header.name}`, encryptValue(header.value, secret), t, userId);
      }
    }
    db.exec("RELEASE SAVEPOINT model_config_save");
    const finalHeaderNames = headersChanged ? nextHeaders.map(header => header.name) : currentHeaderNames;
    return {
      changed: true, source: "admin", baseUrl, model, protocol,
      hasKey: Boolean(keyChanged || currentRow), hasHeaders: finalHeaderNames.length > 0, headerNames: finalHeaderNames,
    };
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
      + db.prepare("SELECT count(*) n FROM app_settings_secret WHERE key=? OR key LIKE 'modelHeader:%'").get(MODEL_SECRET_KEY).n;
    db.prepare("DELETE FROM admin_settings WHERE key IN (?,?,?)").run(...MODEL_SETTING_KEYS);
    db.prepare("DELETE FROM app_settings_secret WHERE key=?").run(MODEL_SECRET_KEY);
    db.prepare("DELETE FROM app_settings_secret WHERE key LIKE 'modelHeader:%'").run();
    db.exec("RELEASE SAVEPOINT model_config_clear");
    return { changed: before > 0 };
  } catch (error) {
    db.exec("ROLLBACK TO model_config_clear; RELEASE model_config_clear");
    throw error;
  }
}

/** 清除所有自定义请求头，保留地址/模型/Key。没有请求头时返回 changed:false。 */
export function clearModelHeaders(db) {
  ensureModelTables(db);
  const before = db.prepare("SELECT count(*) n FROM app_settings_secret WHERE key LIKE 'modelHeader:%'").get().n;
  db.prepare("DELETE FROM app_settings_secret WHERE key LIKE 'modelHeader:%'").run();
  return { changed: before > 0 };
}

/** 页面展示用：不解密、不返回 Key 或请求头值，只说明已配置的请求头名称。 */
export function modelConfigForDisplay(db) {
  ensureModelTables(db);
  const current = settings(db, MODEL_SETTING_KEYS);
  const hasKeyRow = Boolean(db.prepare("SELECT 1 FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY));
  const headerNames = headerRows(db);
  const hasHeaders = headerNames.length > 0;
  const adminConfigured = Boolean(current.modelBaseUrl || current.modelName || hasKeyRow || hasHeaders);
  if (adminConfigured) {
    return {
      source: "admin",
      baseUrl: current.modelBaseUrl,
      model: current.modelName || DEFAULT_MODEL,
      protocol: MODEL_PROTOCOLS.includes(current.modelProtocol) ? current.modelProtocol : "openai-compatible",
      hasKey: hasKeyRow,
      hasHeaders,
      headerNames,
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
    hasHeaders: false,
    headerNames: [],
    configured: Boolean(envBase && process.env.LLM_API_KEY),
  };
}

/** 服务端运行时使用：后台优先；没有后台配置时才回退环境变量。 */
export function resolveModelConfig(db, { secret } = {}) {
  ensureModelTables(db);
  const current = settings(db, MODEL_SETTING_KEYS);
  const keyRow = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(MODEL_SECRET_KEY);
  const headerSecretRowsValue = headerSecretRows(db);
  const adminConfigured = Boolean(current.modelBaseUrl || current.modelName || keyRow || headerSecretRowsValue.length);
  if (adminConfigured) {
    if (!current.modelBaseUrl) throw new Error("模型地址未配置：请在后台「模型」页填写基础地址");
    if (!keyRow) throw new Error("模型 API Key 未配置：请在后台「模型」页填写");
    let key;
    try { key = decryptValue(keyRow.value_encrypted, secret); }
    catch { throw new Error("模型 API Key 无法解密：请检查 REACH_CREDENTIAL_KEY 是否变更"); }
    if (!key) throw new Error("模型 API Key 为空：请在后台重新填写");
    const headers = decryptModelHeaders(headerSecretRowsValue, secret);
    const protocol = MODEL_PROTOCOLS.includes(current.modelProtocol) ? current.modelProtocol : "openai-compatible";
    return {
      source: "admin",
      baseUrl: current.modelBaseUrl,
      key,
      model: current.modelName || DEFAULT_MODEL,
      protocol,
      anthropic: protocol === "anthropic",
      headers,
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
    headers: {},
  };
}
