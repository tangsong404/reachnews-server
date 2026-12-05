/**
 * hCaptcha 服务端校验。
 *
 * 客户端拿到 hCaptcha 的 token 后随请求提交，服务端调 siteverify 核对。
 * 这样密钥不落到客户端，且校验无法被绕过。
 *
 * 未配置时**降级为不要求**（用户确认 Q7）：本地调试与密钥没填好之前不会被拦；
 * 一旦配好，就必须通过。管理页会对未配置状态给出醒目提示，
 * 避免出现「以为在验证其实没验证」的错觉。
 */
import { now } from "./db.mjs";
import { encryptValue, decryptValue, maskValue } from "./connector-credentials.mjs";

export const CAPTCHA_SETTING_KEYS = Object.freeze(["captchaSiteKey"]);
export const CAPTCHA_SECRET_KEY = "captchaSecret";
const VERIFY_URL = "https://hcaptcha.com/siteverify";

export function ensureCaptchaTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings_secret (
    key TEXT PRIMARY KEY,
    value_encrypted TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`);
}

export function saveCaptchaConfig(db, input = {}, { userId = null, secret } = {}) {
  ensureCaptchaTables(db);
  // Site Key 留空表示不修改（与 secret 一致）：管理页的输入框不再回显完整值，
  // 空值提交时若直接覆盖，会把已存的 Key 清空。
  const siteKey = String(input.siteKey || "").trim();
  if (siteKey) {
    db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
      .run("captchaSiteKey", siteKey, now());
  }

  // secret 留空表示不修改。
  const secretValue = input.secret;
  if (typeof secretValue === "string" && secretValue.length) {
    db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
      .run(CAPTCHA_SECRET_KEY, encryptValue(secretValue, secret), now(), userId);
  }
  const effectiveSiteKey = siteKey || db.prepare("SELECT value FROM admin_settings WHERE key='captchaSiteKey'").get()?.value || "";
  return { siteKey: effectiveSiteKey };
}

export function readCaptchaConfig(db, { secret } = {}) {
  ensureCaptchaTables(db);
  const siteKey = db.prepare("SELECT value FROM admin_settings WHERE key='captchaSiteKey'").get()?.value || "";
  let secretValue = "";
  const row = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(CAPTCHA_SECRET_KEY);
  if (row) {
    try { secretValue = decryptValue(row.value_encrypted, secret); } catch { secretValue = ""; }
  }
  return { siteKey, secret: secretValue };
}

/**
 * 是否已配置到「能校验」的程度。
 *
 * 判断依据是**库里有没有 secret 记录**，而不是能不能解密出来：
 * 解密依赖 REACH_CREDENTIAL_KEY，如果拿它当判断条件，
 * 密钥一换或没配，系统就会静默降级成"不要求人机验证"——
 * 那是最危险的失败方式（以为在防脚本，其实门是开的）。
 * 真到用时解不出来，校验会按「验证失败」处理，而不是放行。
 */
export function captchaConfigured(db, { secret } = {}) {
  ensureCaptchaTables(db);
  const siteKey = db.prepare("SELECT value FROM admin_settings WHERE key='captchaSiteKey'").get()?.value || "";
  const hasSecret = Boolean(db.prepare("SELECT 1 FROM app_settings_secret WHERE key=?").get(CAPTCHA_SECRET_KEY));
  return Boolean(siteKey && hasSecret);
}

/** 管理页视图：secret 只给掩码。 */
export function captchaConfigForDisplay(db, { secret } = {}) {
  const config = readCaptchaConfig(db, { secret });
  return {
    siteKey: config.siteKey,
    hasSecret: Boolean(config.secret),
    secretMask: config.secret ? maskValue(config.secret) : "",
    configured: Boolean(config.siteKey && config.secret),
  };
}

/**
 * 校验客户端提交的 captcha token。
 *
 * 返回 `{ ok: true, skipped }` 或 `{ ok: false, code, message }`。
 * `skipped: true` 表示未配置因此没校验——调用方需要知道这件事，
 * 否则会误以为请求真的通过了人机验证。
 */
export async function verifyCaptcha(db, token, {
  secret,
  fetchImpl = fetch,
  remoteIp = null,
  nowMs = Date.now(),
} = {}) {
  const config = readCaptchaConfig(db, { secret });
  if (!config.siteKey || !config.secret) {
    return { ok: true, skipped: true };
  }
  if (!token || !String(token).trim()) {
    return { ok: false, code: "captcha_required", message: "请先完成人机验证" };
  }

  const body = new URLSearchParams({ secret: config.secret, response: String(token).trim() });
  if (remoteIp) body.set("remoteip", remoteIp);

  let payload;
  try {
    const response = await fetchImpl(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    payload = await response.json();
  } catch (error) {
    // 上游不可用时不放行：配了 captcha 就说明要求验证，连不上宁可失败。
    return { ok: false, code: "captcha_unavailable", message: `人机验证服务暂时不可用：${error.message}` };
  }

  if (payload?.success !== true) {
    return { ok: false, code: "captcha_failed", message: "人机验证未通过，请重试" };
  }
  return { ok: true, skipped: false, hostname: payload.hostname || null };
}
