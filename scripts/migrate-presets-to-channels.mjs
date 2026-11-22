#!/usr/bin/env node
/**
 * 把旧的 presets 表迁入 channels，并统一处理存量 `kind='preset'` 频道。
 *
 * 背景：预设不再是频道类型。订阅是「用户 × 频道」上的关系，公开由 channels.published 表达。
 * 因此：
 *   1. 旧 presets 表中的模板被复制成普通频道，标记 published=1；
 *   2. 已有的 `kind='preset'` 频道被降级为普通频道，同样 published=1；
 *   3. 两者都置 enabled=0——迁移本身不能让这些频道突然开始产出并分发给订阅者，
 *      何时启用由管理员决定。
 *
 * 归属：模板挂到有密码的 admin 名下（已确认 Q1=A），不改 user_id NOT NULL 约束。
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

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}

function main() {
  if (!existsSync(DB_PATH)) {
    console.error(`数据库不存在：${DB_PATH}`);
    process.exit(1);
  }
  const db = open(DB_PATH);

  // presets 表可能早已不存在：本次迁移的主力是 channels 里遗留的 kind='preset'。
  const hasPresetsTable = hasTable(db, "presets");
  if (!hasPresetsTable && !hasColumn(db, "channels", "kind")) {
    console.log("既没有 presets 表也没有 channels.kind 列，无需迁移。");
    db.close();
    return;
  }

  const admin = db.prepare("SELECT id,name FROM users WHERE name='admin' AND password_hash IS NOT NULL ORDER BY created_at LIMIT 1").get();
  const presets = hasPresetsTable ? db.prepare("SELECT * FROM presets ORDER BY created_at").all() : [];

  console.log(`\n数据库：${DB_PATH}`);
  console.log(`模式：${APPLY ? "APPLY（将实际迁移）" : "DRY-RUN（只报告）"}\n`);

  if (!admin) {
    console.error("找不到有密码的 admin 账号，无法确定预设归属。请先创建或设置 admin 密码。");
    db.close();
    process.exit(1);
  }
  console.log(`预设归属：${admin.name}（${admin.id}）\n`);

  // 脚本要写 published，而旧库可能还没有这一列——补列是迁移的前置条件。
  // openDatabase 通常会在启动时补，但「先迁移再启动」的顺序要求脚本自己负责。
  if (!hasColumn(db, "channels", "published")) {
    db.exec("ALTER TABLE channels ADD COLUMN published INTEGER NOT NULL DEFAULT 0");
    console.log("已为 channels 补充 published 列。\n");
  }

  // 已经被旧脚本迁成 kind='preset' 的频道，也要一并降级。
  const legacyPresetChannels = hasColumn(db, "channels", "kind")
    ? db.prepare("SELECT id,name FROM channels WHERE kind='preset'").all()
    : [];
  if (legacyPresetChannels.length) {
    console.log(`另有 ${legacyPresetChannels.length} 个频道仍是 kind='preset'，将被降级为「已公开 + 停用」的普通频道：`);
    for (const c of legacyPresetChannels) console.log(`  - ${c.name}`);
    console.log("");
  }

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

  const insert = db.prepare(`INSERT INTO channels(id,user_id,name,prompt,tone,schedule_json,connector_ids_json,enabled,kind,published,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,0,'channel',1,?,?)`);
  let migrated = 0;
  let skipped = 0;
  let demoted = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const p of presets) {
      if (db.prepare("SELECT id FROM channels WHERE id=?").get(p.id)) {
        skipped += 1;
        continue;
      }
      // enabled=0：迁移不触发真实产出；published=1：迁移后即可被订阅。
      insert.run(p.id, admin.id, p.name, p.prompt, p.tone || "", p.schedule_json || "{}", p.connector_ids_json || "[]", p.created_at, p.created_at);
      migrated += 1;
    }
    demoted = db.prepare("UPDATE channels SET kind='channel', published=1, enabled=0, updated_at=? WHERE kind='preset'").run(new Date().toISOString()).changes;
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    console.error(`\n迁移失败，已回滚：${error.message}`);
    process.exit(1);
  }

  console.log(`\n迁移完成：写入 ${migrated} 个频道，降级 ${demoted} 个存量 preset 频道，跳过 ${skipped} 个已存在的。`);
  console.log("迁移后的频道均为 published=1、enabled=0：可被订阅，但需管理员启用后才会调度。");
  console.log(`旧的 presets 表保留未删（数据已复制）；确认无误后可手工 DROP TABLE presets。`);
  console.log(`备份保留在：${backupPath}`);
  db.close();
}

main();
