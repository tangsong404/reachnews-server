#!/usr/bin/env node
/**
 * 清理验收遗留的测试数据。
 *
 * 默认只做 dry-run：打印将要删除的频道、用户与关联记录数量，不改动任何数据。
 * 加 --apply 才真正执行，执行前自动把数据库备份到 /tmp 并打印备份路径。
 *
 * 识别规则：
 *   - 频道：名称以「生产验收」开头
 *   - 用户：名为 prod-verification* / production-check-* / prod-recheck-*，
 *           或无密码、无频道、非第一个创建的重复 admin
 *
 * 不触碰：有密码的 admin、以及名称不以「生产验收」开头的频道（如「安全频道」）。
 *
 * 另外支持只清理「孤儿素材目录」（库中已无对应 run 的散落目录），不动数据库：
 *   node scripts/cleanup-test-data.mjs --prune-orphans            # dry-run
 *   node scripts/cleanup-test-data.mjs --prune-orphans --apply    # 实际删除
 *
 * 用法：
 *   node scripts/cleanup-test-data.mjs            # dry-run
 *   node scripts/cleanup-test-data.mjs --apply    # 实际执行
 */
import { existsSync, unlinkSync, readdirSync, statSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const APPLY = process.argv.includes("--apply");
const PRUNE_ORPHANS = process.argv.includes("--prune-orphans");
const DB_PATH = process.env.DB_PATH || "data/reach-news.sqlite";
const ITEM_ROOT = process.env.ITEM_ROOT || "data/items";

const TEST_CHANNEL_PREFIX = "生产验收";
const TEST_USER_PATTERNS = [/^prod-verification/i, /^production-check-/i, /^prod-recheck-/i];

function openDatabase(file) {
  return new DatabaseSync(file);
}

function isTestChannel(row) {
  return (row.name || "").trim().startsWith(TEST_CHANNEL_PREFIX);
}

function isTestUser(user, adminKeepId) {
  if (user.id === adminKeepId) return false;
  if (TEST_USER_PATTERNS.some(pattern => pattern.test(user.name || ""))) return true;
  // 重复的 admin：无密码、无频道，且不是保留的那个
  if ((user.name || "").trim() === "admin" && !user.password_hash) {
    const hasChannels = user.channel_count > 0;
    return !hasChannels;
  }
  return false;
}

function plan(db) {
  const admin = db.prepare("SELECT id FROM users WHERE name='admin' AND password_hash IS NOT NULL ORDER BY created_at LIMIT 1").get();
  const adminKeepId = admin?.id ?? null;

  const channels = db.prepare(`
    SELECT c.id, c.name,
      (SELECT count(*) FROM briefs b WHERE b.channel_id=c.id) AS briefs,
      (SELECT count(*) FROM runs r WHERE r.channel_id=c.id) AS runs,
      (SELECT count(*) FROM items i JOIN runs r ON r.id=i.run_id WHERE r.channel_id=c.id) AS items
    FROM channels c WHERE c.deleted_at IS NULL
  `).all().filter(isTestChannel);

  const users = db.prepare(`
    SELECT u.id, u.name, u.password_hash,
      (SELECT count(*) FROM channels c WHERE c.user_id=u.id AND c.deleted_at IS NULL) AS channel_count
    FROM users u ORDER BY u.created_at
  `).all().filter(user => isTestUser(user, adminKeepId));

  return { adminKeepId, channels, users };
}

function itemPaths(db, channelId) {
  return db.prepare(`
    SELECT i.content_path FROM items i
    JOIN runs r ON r.id = i.run_id
    WHERE r.channel_id = ?
  `).all(channelId).map(row => row.content_path).filter(Boolean);
}

function report(planResult) {
  const { channels, users } = planResult;
  console.log(`\n数据库：${DB_PATH}`);
  console.log(`模式：${APPLY ? "APPLY（将实际删除）" : "DRY-RUN（只报告，不改动）"}\n`);

  console.log(`测试频道 ${channels.length} 个：`);
  for (const c of channels) {
    console.log(`  - ${c.name}（日报 ${c.briefs} 篇 / 运行 ${c.runs} 次 / 素材 ${c.items} 条）`);
  }
  if (!channels.length) console.log("  （无）");

  console.log(`\n测试用户 ${users.length} 个：`);
  for (const u of users) {
    console.log(`  - ${u.name}${u.password_hash ? "（有密码）" : "（无密码）"}，频道 ${u.channel_count} 个`);
  }
  if (!users.length) console.log("  （无）");

  const kept = planResult.adminKeepId ? "保留 admin（有密码）" : "未找到有密码的 admin";
  console.log(`\n${kept}；名称不以「${TEST_CHANNEL_PREFIX}」开头的频道不受影响。`);
}

function backup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = `/tmp/reach-news-backup-${stamp}.sqlite`;
  const source = openDatabase(DB_PATH);
  source.exec(`VACUUM INTO '${target}'`);
  source.close();
  return target;
}

/**
 * 扫描 item 根目录下不属于任何现存 run 的目录。
 * 这些是历史上删掉运行后遗留的散落文件，库中已无对应记录。
 */
function scanOrphans(db) {
  if (!existsSync(ITEM_ROOT)) return { dirs: [], files: 0, bytes: 0 };
  const validRuns = new Set(db.prepare("SELECT DISTINCT run_id FROM items").all().map(row => row.run_id));
  const dirs = [];
  let files = 0;
  let bytes = 0;
  for (const name of readdirSync(ITEM_ROOT)) {
    const full = join(ITEM_ROOT, name);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    if (validRuns.has(name)) continue;
    // 统计这个目录下的文件
    let dirFiles = 0;
    let dirBytes = 0;
    const walk = dir => {
      for (const child of readdirSync(dir)) {
        const p2 = join(dir, child);
        const s2 = statSync(p2);
        if (s2.isDirectory()) walk(p2);
        else { dirFiles += 1; dirBytes += s2.size; }
      }
    };
    walk(full);
    dirs.push({ name, files: dirFiles, bytes: dirBytes });
    files += dirFiles;
    bytes += dirBytes;
  }
  return { dirs, files, bytes };
}

/** 只清理不属于现存 run 的目录；不触碰数据库。 */
function pruneOrphans(db) {
  const { dirs, files, bytes } = scanOrphans(db);
  console.log(`\n素材根目录：${ITEM_ROOT}`);
  console.log(`模式：${APPLY ? "APPLY（将实际删除）" : "DRY-RUN（只报告）"}\n`);
  console.log(`不属于任何现存运行（run）的目录 ${dirs.length} 个，共 ${files} 个文件、${(bytes / 1024).toFixed(1)} KB：`);
  for (const d of dirs.slice(0, 20)) {
    console.log(`  - ${d.name}（${d.files} 个文件，${(d.bytes / 1024).toFixed(1)} KB）`);
  }
  if (dirs.length > 20) console.log(`  …还有 ${dirs.length - 20} 个`);
  if (!dirs.length) console.log("  （无）");

  if (!APPLY) {
    console.log("\n这是 dry-run，未删除任何文件。确认无误后加 --apply --prune-orphans 执行。");
    return;
  }
  if (!dirs.length) return;

  let removed = 0;
  for (const d of dirs) {
    const full = join(ITEM_ROOT, d.name);
    // 逐个删文件再删目录，避免误删非空目录里的意外内容
    const walk = dir => {
      for (const child of readdirSync(dir)) {
        const p2 = join(dir, child);
        if (statSync(p2).isDirectory()) walk(p2);
        else { unlinkSync(p2); removed += 1; }
      }
    };
    walk(full);
    const rmDir = dir => {
      for (const child of readdirSync(dir)) {
        const p2 = join(dir, child);
        if (statSync(p2).isDirectory()) rmDir(p2);
      }
      rmdirSync(dir);
    };
    rmDir(full);
  }
  console.log(`\n清理完成：删除 ${dirs.length} 个目录、${removed} 个文件，释放 ${(bytes / 1024).toFixed(1)} KB。`);
}

function main() {
  if (!existsSync(DB_PATH)) {
    console.error(`数据库不存在：${DB_PATH}`);
    process.exit(1);
  }
  const db = openDatabase(DB_PATH);

  // 只清理孤儿素材目录：不动数据库里的任何记录
  if (PRUNE_ORPHANS) {
    pruneOrphans(db);
    db.close();
    return;
  }

  const planResult = plan(db);
  report(planResult);

  if (!APPLY) {
    console.log("\n这是 dry-run，未修改任何数据。确认无误后加 --apply 执行。");
    db.close();
    return;
  }

  const total = planResult.channels.length + planResult.users.length;
  if (!total) {
    console.log("\n没有需要清理的数据。");
    db.close();
    return;
  }

  const backupPath = backup();
  console.log(`\n已备份数据库到：${backupPath}`);

  let removedFiles = 0;
  let removedBriefs = 0;
  let removedRuns = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const channel of planResult.channels) {
      // 删素材文件（先收集路径）
      for (const path of itemPaths(db, channel.id)) {
        try { if (existsSync(path)) { unlinkSync(path); removedFiles += 1; } } catch { /* 文件已不存在时忽略 */ }
      }
      // sessions/asks 通过 briefs 关联
      db.prepare("DELETE FROM asks WHERE session_id IN (SELECT id FROM sessions WHERE brief_id IN (SELECT id FROM briefs WHERE channel_id=?))").run(channel.id);
      db.prepare("DELETE FROM sessions WHERE brief_id IN (SELECT id FROM briefs WHERE channel_id=?)").run(channel.id);
      removedBriefs += db.prepare("DELETE FROM briefs WHERE channel_id=?").run(channel.id).changes;
      db.prepare("DELETE FROM pending_changes WHERE channel_id=?").run(channel.id);
      db.prepare("DELETE FROM events WHERE run_id IN (SELECT id FROM runs WHERE channel_id=?)").run(channel.id);
      removedRuns += db.prepare("DELETE FROM items WHERE run_id IN (SELECT id FROM runs WHERE channel_id=?)").run(channel.id).changes > 0
        ? db.prepare("DELETE FROM runs WHERE channel_id=?").run(channel.id).changes
        : db.prepare("DELETE FROM runs WHERE channel_id=?").run(channel.id).changes;
      db.prepare("DELETE FROM channels WHERE id=?").run(channel.id);
    }

    for (const user of planResult.users) {
      db.prepare("DELETE FROM admin_sessions WHERE user_id=?").run(user.id);
      db.prepare("DELETE FROM users WHERE id=?").run(user.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    console.error(`\n清理失败，已回滚：${error.message}`);
    process.exit(1);
  }

  db.close();
  console.log(`\n清理完成：删除频道 ${planResult.channels.length} 个、用户 ${planResult.users.length} 个、日报 ${removedBriefs} 篇、运行 ${removedRuns} 次、素材文件 ${removedFiles} 个。`);
  console.log(`备份保留在：${backupPath}`);
}

main();
