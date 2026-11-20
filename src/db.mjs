import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const SCHEMA_VERSION = 1;
export function openDatabase(file = process.env.DB_PATH || "data/reach-news.sqlite") {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;");
  db.exec(`CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, prompt TEXT NOT NULL, tone TEXT NOT NULL DEFAULT '', schedule_json TEXT NOT NULL DEFAULT '{}', connector_ids_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'channel', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connectors (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), state TEXT NOT NULL, trigger TEXT NOT NULL, started_at TEXT, finished_at TEXT, missed_reason TEXT, resume_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), connector_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, published_at TEXT, content_path TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS briefs (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), channel_id TEXT NOT NULL REFERENCES channels(id), title TEXT NOT NULL, sections_json TEXT NOT NULL, memory_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, brief_id TEXT NOT NULL REFERENCES briefs(id), summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS asks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_changes (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), patch_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, type TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, tone TEXT NOT NULL DEFAULT '', schedule_json TEXT NOT NULL DEFAULT '{}', connector_ids_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT UNIQUE NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_channels_user ON channels(user_id);
CREATE INDEX IF NOT EXISTS idx_runs_channel_created ON runs(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_run ON items(run_id);
CREATE INDEX IF NOT EXISTS idx_briefs_channel_created ON briefs(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);`);
  migrate(db);
  db.prepare("INSERT OR REPLACE INTO schema_meta(key,value) VALUES ('version',?)").run(String(SCHEMA_VERSION));
  return db;
}

/**
 * 增量迁移：为已存在的 users 表补充后台登录所需列。
 * SQLite 不支持 ADD COLUMN IF NOT EXISTS，因此先读表结构再决定是否添加。
 */
function migrate(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(users)").all().map(c => c.name));
  if (!columns.has("password_hash")) db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
  if (!columns.has("last_login_at")) db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT");
  // 登录以用户名定位账号，必须唯一；历史数据若有重名则跳过建索引，由创建流程保证唯一。
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_name ON users(name)");
  } catch {
    // 已存在同名历史用户：保留数据，登录时按最早创建的一个处理。
  }
}
export const now = () => new Date().toISOString();
export const id = (prefix) => `${prefix}_${crypto.randomUUID()}`;
export function parseJson(value, fallback) { try { return JSON.parse(value); } catch { return fallback; } }
export function rowToJson(row, jsonFields = []) {
  if (!row) return null;
  const out = { ...row };
  for (const f of jsonFields) out[f] = parseJson(out[f], f.includes("connector_ids") || f.endsWith("Ids") ? [] : {});
  return out;
}
