/**
 * 创建管理员账号，或为已有账号重置密码。
 *
 *   npm run bootstrap:admin -- <用户名> [密码]
 *
 * 未提供密码时读取 ADMIN_PASSWORD；仍没有则生成随机强密码并只打印一次。
 * 数据库只保存 bcrypt 哈希，明文不落盘、不进日志。
 */
import { randomBytes } from "node:crypto";
import { openDatabase, now } from "../src/db.mjs";
import { hashPassword, hashToken, setPassword } from "../src/domain.mjs";

const db = openDatabase();
const name = (process.argv[2] || "").trim();

if (!name) {
  console.error("用法：npm run bootstrap:admin -- <用户名> [密码]");
  db.close();
  process.exit(1);
}

const generated = !process.argv[3] && !process.env.ADMIN_PASSWORD;
const password = process.argv[3] || process.env.ADMIN_PASSWORD || randomBytes(15).toString("base64url");

const existing = db.prepare("SELECT id FROM users WHERE name=? ORDER BY created_at LIMIT 1").get(name);

let id;
let action;
if (existing) {
  setPassword(db, existing.id, password);
  id = existing.id;
  action = "password-reset";
} else {
  id = `usr_${crypto.randomUUID()}`;
  // 系统不含长期 Token。token_hash 是历史列（非空约束），这里填一个不可用的占位哈希，
  // 不签发任何凭证；登录一律走用户名 + 密码。
  db.prepare("INSERT INTO users(id,name,token_hash,password_hash,created_at) VALUES(?,?,?,?,?)")
    .run(id, name, hashToken(randomBytes(32).toString("base64url")), hashPassword(password), now());
  action = "created";
}

console.log(JSON.stringify({ id, name, action }));
if (generated) {
  console.log(JSON.stringify({ password, warning: "密码只显示这一次，请立即保存到密码管理器" }));
}
db.close();
