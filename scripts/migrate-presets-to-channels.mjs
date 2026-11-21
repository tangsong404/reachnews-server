#!/usr/bin/env node
/**
 * 把旧的 presets 表迁入 channels（kind=preset）。
 *
 * 背景：预设与频道字段完全重合（名称/提示词/口吻/时间表/连接器），只差 user_id。
 * 现在预设降级为频道的第三种类型，不再单独建表。
 *
 * 归属：预设挂到有密码的 admin 名下（已确认 Q1=A），不改 user_id NOT NULL 约束。
 *
 * 默认 dry-run：只打印将迁移的条目，不改数据。
 * 加 --apply 才执行，执行前用 VACUUM INTO 备份到 /tmp 并打印路径。
 *
 * 用法：
 *   node scripts/migrate-presets-to-channels.mjs            # dry-run
 *   node scripts/migrate-presets-to-channels.mjs --apply    # 执行
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const APPLY = process.argv.includes("--apply");
const DB_PATH = process.env.DB_PATH || "data/reach-news.sqlite";

function open(file) {
  return new DatabaseSync(file);
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function main() {
  if (!existsSync(DB_PATH)) {
    console.error(`数据库不存在：${DB_PATH}`);
    process.exit(1);
  }
  const db = open(DB_PATH);

  if (!hasTable(db, "presets")) {
    console.log("没有 presets 表，无需迁移。");
    db.close();
    return;
  }

  const admin = db.prepare("SELECT id,name FROM users WHERE name='admin' AND password_hash IS NOT NULL ORDER BY created_at LIMIT 1").get();
  const presets = db.prepare("SELECT * FROM presets ORDER BY created_at").all();

  console.log(`\n数据库：${DB_PATH}`);
  console.log(`模式：${APPLY ? "APPLY（将实际迁移）" : "DRY-RUN（只报告）"}\n`);

  if (!admin) {
    console.error("找不到有密码的 admin 账号，无法确定预设归属。请先创建或设置 admin 密码。");
    db.close();
    process.exit(1);
  }
  console.log(`预设归属：${admin.name}（${admin.id}）\n`);

  console.log(`待迁移预设 ${presets.length} 个：`);
  for (const p of presets) {
    const exists = db.prepare("SELECT id FROM channels WHERE id=?").get(p.id);
    const schedule = JSON.parse(p.schedule_json || "{}");
    const days = Object.keys(schedule).length;
    const connectors = JSON.parse(p.connector_ids_json || "[]").length;
    console.log(`  - ${p.name}（时间表 ${days} 天 / 连接器 ${connectors} 个）${exists ? "  [已存在，将跳过]" : ""}`);
  }
  if (!presets.length) console.log("  （无）");

  if (!APPLY) {
    console.log("\n这是 dry-run，未修改任何数据。确认无误后加 --apply 执行。");
    db.close();
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `/tmp/reach-news-presets-backup-${stamp}.sqlite`;
  db.exec(`VACUUM INTO '${backupPath}'`);
  console.log(`\n已备份数据库到：${backupPath}`);

  const insert = db.prepare(`INSERT INTO channels(id,user_id,name,prompt,tone,schedule_json,connector_ids_json,enabled,kind,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?, 'preset', ?, ?)`);
  let migrated = 0;
  let skipped = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const p of presets) {
      if (db.prepare("SELECT id FROM channels WHERE id=?").get(p.id)) {
        skipped += 1;
        continue;
      }
      insert.run(p.id, admin.id, p.name, p.prompt, p.tone || "", p.schedule_json || "{}", p.connector_ids_json || "[]", 1, p.created_at, p.created_at);
      migrated += 1;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    console.error(`\n迁移失败，已回滚：${error.message}`);
    process.exit(1);
  }

  console.log(`\n迁移完成：写入 ${migrated} 个预设频道，跳过 ${skipped} 个已存在的。`);
  console.log(`旧的 presets 表保留未删（数据已复制）；确认无误后可手工 DROP TABLE presets。`);
  console.log(`备份保留在：${backupPath}`);
  db.close();
}

main();
