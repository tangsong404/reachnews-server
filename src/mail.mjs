/**
 * 邮件发送与 SMTP 配置。
 *
 * 用 nodemailer：TLS/STARTTLS、AUTH 多机制、中文编码这些细节它都处理过，
 * 自己写 SMTP 客户端只会在各家服务商的边界行为上反复踩坑。
 *
 * 配置存两处：
 * - 非密钥字段（主机、端口、加密、用户名、发件人）进 admin_settings，明文即可；
 * - 密码进 app_settings_secret，走 AES-256-GCM，与连接器凭据同一套。
 *
 * 未配置时的语义：**明确报错，不静默成功**。
 * 上层（注册流程）据此决定是否降级，而不是以为"发了但没发出去"。
 */
import { now } from "./db.mjs";
import { encryptValue, decryptValue, maskValue } from "./connector-credentials.mjs";

/** 非密钥配置项的键名。 */
export const MAIL_SETTING_KEYS = Object.freeze(["mailHost", "mailPort", "mailSecure", "mailUser", "mailFrom", "mailFromName"]);
/** 密钥键名（加密存储）。 */
export const MAIL_SECRET_KEY = "mailPassword";

const ENCRYPTION_MODES = Object.freeze(["none", "starttls", "tls"]);

export function ensureMailTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings_secret (
    key TEXT PRIMARY KEY,
    value_encrypted TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`);
}

/* ------------------------------------------------------------ 配置读写 */

export function saveMailConfig(db, input = {}, { userId = null, secret } = {}) {
  ensureMailTables(db);
  const host = String(input.host || "").trim();
  const port = Number(input.port);
  const secure = String(input.secure || "starttls").trim();
  const from = String(input.from || "").trim();
  const fromName = String(input.fromName || "").trim();
  const user = String(input.user || "").trim();

  if (!host) throw new Error("SMTP 主机不能为空");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SMTP 端口必须是 1–65535 的整数");
  if (!ENCRYPTION_MODES.includes(secure)) throw new Error(`加密方式只能是 ${ENCRYPTION_MODES.join(" / ")}`);
  if (!from) throw new Error("发件人地址不能为空");

  const upsert = db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at");
  upsert.run("mailHost", host, now());
  upsert.run("mailPort", String(port), now());
  upsert.run("mailSecure", secure, now());
  upsert.run("mailUser", user, now());
  upsert.run("mailFrom", from, now());
  upsert.run("mailFromName", fromName, now());

  // 密码留空表示"不修改"，避免管理员只想改端口却被迫重填密码。
  const password = input.password;
  if (typeof password === "string" && password.length) {
    db.prepare("INSERT INTO app_settings_secret(key,value_encrypted,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_encrypted=excluded.value_encrypted, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
      .run(MAIL_SECRET_KEY, encryptValue(password, secret), now(), userId);
  }
  return { host, port, secure, user, from, fromName };
}

/** 读配置（含解密后的密码）。仅供服务端内部使用，不得直接返回给页面。 */
export function readMailConfig(db, { secret } = {}) {
  ensureMailTables(db);
  const get = key => db.prepare("SELECT value FROM admin_settings WHERE key=?").get(key)?.value;
  let password = "";
  const row = db.prepare("SELECT value_encrypted FROM app_settings_secret WHERE key=?").get(MAIL_SECRET_KEY);
  if (row) {
    try { password = decryptValue(row.value_encrypted, secret); } catch { password = ""; }
  }
  return {
    host: get("mailHost") || "",
    port: Number(get("mailPort") || 587),
    secure: get("mailSecure") || "starttls",
    user: get("mailUser") || "",
    from: get("mailFrom") || "",
    fromName: get("mailFromName") || "",
    password,
  };
}

/** 是否已配置到「能发信」的程度：主机 + 发件人齐备。 */
export function mailConfigured(db) {
  const config = readMailConfig(db);
  return Boolean(config.host && config.from);
}

/** 给管理页用的安全视图：密码只给"是否已配置"与掩码。 */
export function mailConfigForDisplay(db, { secret } = {}) {
  const config = readMailConfig(db, { secret });
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.user,
    from: config.from,
    fromName: config.fromName,
    hasPassword: Boolean(config.password),
    passwordMask: config.password ? maskValue(config.password) : "",
    configured: Boolean(config.host && config.from),
  };
}

/* -------------------------------------------------------------- 发信 */

/**
 * 按配置建立 transport。
 *
 * 三种加密方式映射到 nodemailer 的参数：
 * - `tls`      → secure: true（建立即 TLS，通常 465）
 * - `starttls` → secure: false + requireTLS（先明文再升级，通常 587）
 * - `none`     → secure: false（明文，仅用于内网或本地测试）
 */
export function buildTransport(config, { nodemailer } = {}) {
  const mailer = nodemailer || defaultNodemailer();
  if (!config.host) throw new Error("SMTP 未配置：缺少主机");
  if (!config.from) throw new Error("SMTP 未配置：缺少发件人地址");

  const options = {
    host: config.host,
    port: config.port,
    secure: config.secure === "tls",
    // 自签证书的环境很常见（内网 SMTP），但默认不放开校验；
    // 需要时通过 starttls 让服务端协商，而不是无条件 ignoreTLS。
    ...(config.secure === "starttls" ? { requireTLS: true } : {}),
    ...(config.user ? { auth: { user: config.user, pass: config.password || "" } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  };
  return mailer.createTransport(options);
}

let cachedNodemailer = null;
function defaultNodemailer() {
  if (cachedNodemailer) return cachedNodemailer;
  throw new Error("nodemailer 尚未加载；请通过 sendMail() 调用");
}

/** 懒加载 nodemailer：避免每个导入本模块的文件都背上它。 */
export async function loadNodemailer() {
  if (!cachedNodemailer) {
    const module = await import("nodemailer");
    cachedNodemailer = module.default || module;
  }
  return cachedNodemailer;
}

/**
 * 发一封纯文本邮件。
 *
 * 失败就抛错，让调用方决定是重试、提示还是降级——不吞异常。
 */
export async function sendMail(db, { to, subject, text }, { secret, transportFactory, nodemailer } = {}) {
  if (!to) throw new Error("收件人不能为空");
  const config = readMailConfig(db, { secret });
  const mailer = nodemailer || await loadNodemailer();
  const transport = (transportFactory || buildTransport)(config, { nodemailer: mailer });
  const from = config.fromName ? `"${config.fromName}" <${config.from}>` : config.from;
  return transport.sendMail({ from, to, subject, text });
}

/** 管理页的「发送测试邮件」：真实建连发信，把结果如实返回。 */
export async function sendTestMail(db, { to }, { secret, transportFactory, nodemailer } = {}) {
  if (!to) throw new Error("请填写收件人地址");
  const started = Date.now();
  await sendMail(db, {
    to,
    subject: "Reach News SMTP 测试",
    text: `这是一封测试邮件。\n\n如果你收到它，说明 SMTP 配置可用。\n发送时间：${new Date().toISOString()}`,
  }, { secret, transportFactory, nodemailer });
  return { to, elapsedMs: Date.now() - started };
}

/* ------------------------------------------------------------ 验证码邮件 */

export function verificationMailText(code, { purpose = "register", ttlMinutes = 10 } = {}) {
  const reason = purpose === "reset-password" ? "重置密码" : "注册账号";
  return [
    `你的${reason}验证码是：${code}`,
    "",
    `验证码 ${ttlMinutes} 分钟内有效，请尽快使用。`,
    "如果不是你本人操作，忽略本邮件即可。",
    "",
    "— Reach News",
  ].join("\n");
}

export async function sendVerificationMail(db, { to, code, purpose }, options = {}) {
  const label = purpose === "reset-password" ? "重置密码" : "注册";
  return sendMail(db, {
    to,
    subject: `Reach News ${label}验证码：${code}`,
    text: verificationMailText(code, { purpose }),
  }, options);
}
