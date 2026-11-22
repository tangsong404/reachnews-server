#!/usr/bin/env node
/**
 * 清空业务数据，只保留可登录的 admin 账号与代码声明的连接器。
 *
 * 清除范围：频道（含软删除的）、运行、日报、素材（含磁盘文件）、会话、对话、
 *          事件、待确认变更、审计日志、预设。
 * 保留：有密码的 admin 账号、连接器登记（由代码声明，重新同步即可）。
 *
 * 默认 dry-run 只报告；加 --apply 才执行，执行前自动备份到 /tmp 并打印路径。
 *
 * 用法：
 *   node scripts/reset-data.mjs            # dry-run
 *   node scripts/reset-data.mjs --apply    # 执行
 */
import { existsSync, readdirSync, statSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const APPLY = process.argv.includes("--apply");
const DB_PATH = process.env.DB_PATH || "data/reach-news.sqlite";
const ITEM_ROOT = process.env.ITEM_ROOT || "data/items";

const TABLES = [
  ["asks", "SELECT id FROM asks JOIN sessions ON sessions.id=asks.session_id"],
  ["sessions", null],
  ["events", null],
  ["items", null],
  ["briefs", null],
  ["runs", null],
  ["pending_changes", null],
  ["audit_log", null],
  ["channel_subscriptions", null],
  ["channels", null],
];

function count(db, table) {
  try { return db.prepare(`SELECT count(*) c FROM ${table}`).get().c; } catch { return 0; }
}

function main() {
  if (!existsSync(DB_PATH)) {
    console.error(`数据库不存在：${DB_PATH}`);
    process.exit(1);
  }
  const db = new DatabaseSync(DB_PATH);
  const admin = db.prepare("SELECT id,name FROM users WHERE name='admin' AND password_hash IS NOT NULL ORDER BY created_at LIMIT 1").get();

  console.log(`\n数据库：${DB_PATH}`);
  console.log(`素材目录：${ITEM_ROOT}`);
  console.log(`模式：${APPLY ? "APPLY（将实际清空）" : "DRY-RUN（只报告）"}\n`);
  console.log("将要清空的表：");
  for (const [table] of TABLES) {
    const n = count(db, table);
    console.log(`  ${table.padEnd(16)} ${n} 行`);
  }
  const users = count(db, "users");
  console.log(`\n保留：users（${users} 个，含 admin${admin ? ` ${admin.name}` : ""}）、connectors（代码声明）`);

  if (!APPLY) {
    console.log("\n这是 dry-run，未修改任何数据。确认无误后加 --apply 执行。");
    db.close();
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `/tmp/reach-news-reset-backup-${stamp}.sqlite`;
  db.exec(`VACUUM INTO '${backupPath}'`);
  console.log(`\n已备份数据库到：${backupPath}`);

  // 先清库、成功后再删磁盘文件：避免库回滚了但文件已删，造成记录指向不存在的文件。
  let removedFiles = 0;
  const itemPathsBefore = db.prepare("SELECT content_path FROM items").all().map(r => r.content_path).filter(Boolean);

  try {
    // 外键在事务内关闭校验，按依赖顺序从叶子往根删；开关必须放在 BEGIN 之外才生效。
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN IMMEDIATE");
    db.exec("DELETE FROM asks");
    db.exec("DELETE FROM sessions");
    db.exec("DELETE FROM events");
    db.exec("DELETE FROM items");
    db.exec("DELETE FROM briefs");
    db.exec("DELETE FROM runs");
    db.exec("DELETE FROM pending_changes");
    db.exec("DELETE FROM audit_log");
    // 订阅关系先于频道删除：预设类型已取消，订阅是「用户 × 频道」的关系表。
    try { db.exec("DELETE FROM channel_subscriptions"); } catch { /* 旧库可能还没有这张表 */ }
    db.exec("DELETE FROM channels");
    db.exec("COMMIT");
    db.exec("PRAGMA foreign_keys = ON");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 已无事务 */ }
    db.exec("PRAGMA foreign_keys = ON");
    db.close();
    console.error(`\n清空失败，已回滚（磁盘文件未动）：${error.message}`);
    process.exit(1);
  }

  // 库已提交，现在删掉这些素材文件（只删库中记录过的路径，不盲扫目录）
  for (const path of itemPathsBefore) {
    try { if (existsSync(path)) { unlinkSync(path); removedFiles += 1; } } catch { /* 文件已不存在 */ }
  }
  // 清理因此变空的 run 目录
  if (existsSync(ITEM_ROOT)) {
    for (const name of readdirSync(ITEM_ROOT)) {
      const full = join(ITEM_ROOT, name);
      if (!statSync(full).isDirectory()) continue;
      const isEmpty = dir => readdirSync(dir).every(child => {
        const p = join(dir, child);
        return statSync(p).isDirectory() && isEmpty(p);
      });
      if (isEmpty(full)) {
        const rmDir = dir => {
          for (const child of readdirSync(dir)) {
            const p = join(dir, child);
            if (statSync(p).isDirectory()) rmDir(p);
          }
          rmdirSync(dir);
        };
        rmDir(full);
      }
    }
  }

  console.log("\n清空后各表：");
  for (const [table] of TABLES) console.log(`  ${table.padEnd(16)} ${count(db, table)} 行`);
  console.log(`  users            ${count(db, "users")} 行（保留）`);
  console.log(`\n完成：删除素材文件 ${removedFiles} 个。`);
  console.log(`备份保留在：${backupPath}`);
  db.close();
}

main();
