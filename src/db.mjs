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
CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, prompt TEXT NOT NULL, tone TEXT NOT NULL DEFAULT '', schedule_json TEXT NOT NULL DEFAULT '{}', connector_ids_json TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'channel', published INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connectors (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, removed INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'unknown', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), state TEXT NOT NULL, trigger TEXT NOT NULL, started_at TEXT, finished_at TEXT, missed_reason TEXT, resume_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), connector_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, published_at TEXT, content_path TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS briefs (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), channel_id TEXT NOT NULL REFERENCES channels(id), title TEXT NOT NULL, summary TEXT, sections_json TEXT NOT NULL, body_json TEXT, memory_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, brief_id TEXT NOT NULL REFERENCES briefs(id), summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS asks (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_changes (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), patch_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, type TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS model_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, tone TEXT NOT NULL DEFAULT '', schedule_json TEXT NOT NULL DEFAULT '{}', connector_ids_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT UNIQUE NOT NULL, scope TEXT NOT NULL DEFAULT 'admin', expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
-- 邮箱验证码：只存哈希，不存明文。用途区分 register / reset-password。
CREATE TABLE IF NOT EXISTS email_verifications (id TEXT PRIMARY KEY, email TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, consumed_at TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, request_ip TEXT);

-- 三个 agent 各自的提示词覆盖值。空表表示全部使用内置默认。
-- role: channel（主 agent）/ collector（采集）/ writer（写作）
CREATE TABLE IF NOT EXISTS agent_prompts (role TEXT PRIMARY KEY, prompt TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);

-- 技能：按 Agent Skills 规范，一份 SKILL.md（YAML frontmatter + Markdown 正文）。
-- body 是 frontmatter 之后的正文；agents 是以逗号分隔的生效角色。
CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL, body TEXT NOT NULL, frontmatter_json TEXT NOT NULL DEFAULT '{}', agents TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'inline', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

-- 技能的附属文件（导入 zip 时保留；scripts/ 只存储不执行）。
CREATE TABLE IF NOT EXISTS skill_files (id TEXT PRIMARY KEY, skill_id TEXT NOT NULL REFERENCES skills(id), path TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_skill_files_skill ON skill_files(skill_id, path);
-- Host-owned collector approvals are separate from the user-supplied Skill manifest.
CREATE TABLE IF NOT EXISTS collector_skill_approvals (skill_id TEXT PRIMARY KEY REFERENCES skills(id), package_hash TEXT NOT NULL, scripts_json TEXT NOT NULL DEFAULT '[]', keys_json TEXT NOT NULL DEFAULT '[]', approved_by TEXT, approved_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS collector_skill_credentials (skill_id TEXT NOT NULL REFERENCES skills(id), key TEXT NOT NULL, encrypted_value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT, PRIMARY KEY(skill_id,key));
-- Per-user connector credentials: each user connects their own account; decrypted only inside the owning user's run.
CREATE TABLE IF NOT EXISTS user_connector_credentials (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE, key TEXT NOT NULL, encrypted_value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT, PRIMARY KEY(user_id,skill_id,key));
CREATE INDEX IF NOT EXISTS idx_user_connector_credentials_skill ON user_connector_credentials(skill_id,key);
-- Central secrets are opt-in per collector AND approved package version; never migrate local credentials implicitly.
CREATE TABLE IF NOT EXISTS collector_environment_variables (key TEXT PRIMARY KEY, encrypted_value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
CREATE TABLE IF NOT EXISTS collector_environment_grants (skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE, key TEXT NOT NULL REFERENCES collector_environment_variables(key) ON DELETE CASCADE, package_hash TEXT NOT NULL, PRIMARY KEY(skill_id,key));
CREATE INDEX IF NOT EXISTS idx_collector_environment_grants_key ON collector_environment_grants(key);
-- Display-only assets: replacing an icon must never invalidate a script approval.
CREATE TABLE IF NOT EXISTS collector_skill_icons (skill_id TEXT PRIMARY KEY REFERENCES skills(id) ON DELETE CASCADE, svg TEXT NOT NULL, version TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
-- Agent 运行轨迹：一次运行下的 agent（主 agent 与其派生的子 agent）。
CREATE TABLE IF NOT EXISTS agent_traces (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), parent_trace_id TEXT, role TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', started_at TEXT NOT NULL, finished_at TEXT, error TEXT);
-- 轨迹内的步骤：agent 的一次推理轮次或一次工具调用批次。
CREATE TABLE IF NOT EXISTS agent_steps (id TEXT PRIMARY KEY, trace_id TEXT NOT NULL REFERENCES agent_traces(id), run_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'running', started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER);
-- 步骤内的工具调用：真实执行的入参、结果与成败。
CREATE TABLE IF NOT EXISTS agent_tool_calls (id TEXT PRIMARY KEY, step_id TEXT NOT NULL REFERENCES agent_steps(id), trace_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, tool_name TEXT NOT NULL, args_json TEXT NOT NULL DEFAULT '{}', result_text TEXT NOT NULL DEFAULT '', is_error INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER);
CREATE INDEX IF NOT EXISTS idx_channels_user ON channels(user_id);
CREATE INDEX IF NOT EXISTS idx_channels_kind ON channels(kind);
-- 订阅是「用户 × 频道」的关系，不是一种频道类型；颜色是订阅者唯一可写字段。
CREATE TABLE IF NOT EXISTS channel_subscriptions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), channel_id TEXT NOT NULL REFERENCES channels(id), color TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(user_id, channel_id));
CREATE INDEX IF NOT EXISTS idx_channel_subscriptions_channel ON channel_subscriptions(channel_id, created_at);
CREATE INDEX IF NOT EXISTS idx_channel_subscriptions_user ON channel_subscriptions(user_id, created_at);
-- 登录失败计数：用于简单限流，避免暴力猜测密码。
-- 弹窗表单的一次性草稿：提交失败后回填，读一次即删。
CREATE TABLE IF NOT EXISTS form_drafts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, modal_id TEXT NOT NULL, values_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_form_drafts_user ON form_drafts(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS login_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, ip TEXT, succeeded INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_channel_created ON runs(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_run ON items(run_id);
CREATE INDEX IF NOT EXISTS idx_briefs_channel_created ON briefs(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);
CREATE INDEX IF NOT EXISTS idx_agent_traces_run ON agent_traces(run_id, started_at);
CREATE INDEX IF NOT EXISTS idx_agent_steps_trace ON agent_steps(trace_id, seq);
CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_step ON agent_tool_calls(step_id, seq);
CREATE INDEX IF NOT EXISTS idx_email_verifications_lookup ON email_verifications(email, purpose, created_at DESC);`);
  migrate(db);
  db.prepare("INSERT OR REPLACE INTO schema_meta(key,value) VALUES ('version',?)").run(String(SCHEMA_VERSION));
  return db;
}

/**
 * 增量迁移：为已存在的 users 表补充后台登录所需列。
 * SQLite 不支持 ADD COLUMN IF NOT EXISTS，因此先读表结构再决定是否添加。
 */
function migrate(db) {
  // Cancellation is a durable request, separate from completion after worker cleanup.
  // All three service processes may open the same old database concurrently.
  // Hold the write lock while inspecting AND adding columns, not just at ALTER.
  db.exec("BEGIN IMMEDIATE");
  try {
    const runColumns = new Set(db.prepare("PRAGMA table_info(runs)").all().map(c => c.name));
    for (const column of ["cancel_requested_at", "cancel_requested_by", "cancel_reason"]) {
      if (!runColumns.has(column)) db.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`);
    }
    // Preserve collector identity and static assets without allowing execution after deletion.
    // Inspect under the same lock as ALTER: API/admin/scheduler may start together.
    const skillColumns = new Set(db.prepare("PRAGMA table_info(skills)").all().map(c => c.name));
    if (!skillColumns.has("deleted_at")) db.exec("ALTER TABLE skills ADD COLUMN deleted_at TEXT");
    db.exec("COMMIT");
  } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  // 连接器由代码声明：removed 标记代码已移除的定义，source 只记录来源。
  const connectorColumns = new Set(db.prepare("PRAGMA table_info(connectors)").all().map(c => c.name));
  if (!connectorColumns.has("removed")) db.exec("ALTER TABLE connectors ADD COLUMN removed INTEGER NOT NULL DEFAULT 0");
  if (!connectorColumns.has("source")) db.exec("ALTER TABLE connectors ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown'");

  // 频道软删除：deleted_at 非空表示已删除，记录保留以便追溯。
  const channelColumns = new Set(db.prepare("PRAGMA table_info(channels)").all().map(c => c.name));
  if (!channelColumns.has("deleted_at")) db.exec("ALTER TABLE channels ADD COLUMN deleted_at TEXT");
  if (!channelColumns.has("collector_skill_ids_json")) db.exec("ALTER TABLE channels ADD COLUMN collector_skill_ids_json TEXT NOT NULL DEFAULT '[]'");
  if (!channelColumns.has("collection_paused_reason")) db.exec("ALTER TABLE channels ADD COLUMN collection_paused_reason TEXT");
  // 公开频道：管理员可把频道公开给其他用户订阅；普通用户没有公开入口。
  if (!channelColumns.has("published")) db.exec("ALTER TABLE channels ADD COLUMN published INTEGER NOT NULL DEFAULT 0");
  // 频道不再承载标题与描述：它们属于每一期日报。旧库里若已有这两列，保留不动
  // （SQLite 删列需重建表，风险大于收益），但代码不再读写，任何接口也不再返回。

  // 日报正文：可读成稿单独存一列。历史期数没有正文，保持 NULL，客户端按 sections 降级。
  const briefColumns = new Set(db.prepare("PRAGMA table_info(briefs)").all().map(c => c.name));
  if (!briefColumns.has("body_json")) db.exec("ALTER TABLE briefs ADD COLUMN body_json TEXT");
  // 日报自己的描述：由模型按本期内容写一到两句，与 memory_summary（运行记忆）分开。
  if (!briefColumns.has("summary")) db.exec("ALTER TABLE briefs ADD COLUMN summary TEXT");
  // 日报软删除：deleted_at 非空表示管理员已把它移出列表，记录与素材仍可追溯。
  // 与频道的软删除同一思路——删的是「可见性」，不是数据。
  if (!briefColumns.has("deleted_at")) db.exec("ALTER TABLE briefs ADD COLUMN deleted_at TEXT");
  // 索引建在迁移之后：旧库的 channels 还没有 published 列，先建索引会报 no such column。
  db.exec("CREATE INDEX IF NOT EXISTS idx_channels_published ON channels(published, deleted_at)");
  // 存量预设降级为普通频道：已公开但停用，由管理员决定何时启用。
  // 订阅是关系而非类型，因此 preset 这个 kind 不再保留。
  migratePresets(db);

  // 会话按用途隔离：admin（后台页面）与 mobile（手机端 API）互不通用。
  const sessionColumns = new Set(db.prepare("PRAGMA table_info(admin_sessions)").all().map(c => c.name));
  if (!sessionColumns.has("scope")) db.exec("ALTER TABLE admin_sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'admin'");

  const columns = new Set(db.prepare("PRAGMA table_info(users)").all().map(c => c.name));
  if (!columns.has("password_hash")) db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
  if (!columns.has("last_login_at")) db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT");
  // 注册信息：邮箱（暂不验证，但用于登录与唯一性）与头像路径。
  if (!columns.has("email")) db.exec("ALTER TABLE users ADD COLUMN email TEXT");
  if (!columns.has("avatar_path")) db.exec("ALTER TABLE users ADD COLUMN avatar_path TEXT");
  // 档位：admin / free / pro。存量账号一律视为 admin——
  // 它们都是在本需求之前由管理员创建的，降级会让现有后台用户突然失去权限。
  if (!columns.has("tier")) {
    db.exec("ALTER TABLE users ADD COLUMN tier TEXT NOT NULL DEFAULT 'admin'");
    // 新列默认 admin 只对本迁移成立；之后新建的用户由 createUser 显式指定 free。
  }
  // Product rename, not a downgrade. Include soft-deleted rows for safe restoration.
  db.prepare("UPDATE users SET tier='pro' WHERE tier='ultra'").run();
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invites'").get())db.prepare("UPDATE invites SET tier='pro' WHERE tier='ultra'").run();
  // 用户软删除：deleted_at 非空表示管理员已删除该账号。
  // 与频道/日报同一思路——删的是可见性与登录能力，不是数据：
  // 他名下的频道、日报、素材、运行记录全部保留，便于追溯。
  if (!columns.has("deleted_at")) db.exec("ALTER TABLE users ADD COLUMN deleted_at TEXT");
  // 昵称与邮箱的唯一性：**只约束未删除的账号**。
  //
  // 软删除的账号不应继续占着名字——用户删号后，那个昵称/邮箱应当能被新人注册，
  // 否则「删除」就名不副实。这里用部分唯一索引（partial unique index）表达这个语义。
  //
  // 必须先 DROP 再 CREATE：`CREATE ... IF NOT EXISTS` 不会更新已存在索引的定义，
  // 老库里那两条全表唯一索引不会被替换掉，问题会一直存在。
  for (const [name, statement] of [
    ["idx_users_email_live", "CREATE UNIQUE INDEX idx_users_email_live ON users(email) WHERE email IS NOT NULL AND deleted_at IS NULL"],
    ["idx_users_name_live", "CREATE UNIQUE INDEX idx_users_name_live ON users(name) WHERE deleted_at IS NULL"],
  ]) {
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name)) {
        // 历史数据可能已有违背新约束的重复项（例如同一名字下有多个已删除账号），
        // 建索引失败时保留数据、由注册流程的显式检查兜底，不让服务起不来。
        db.exec(statement);
      }
    } catch {
      // 建不起来就靠注册时的检查保证唯一，不阻断启动。
    }
  }
  // 旧的全表唯一索引必须移除：否则已删除账号仍然占着名字。
  for (const legacy of ["idx_users_email", "idx_users_name"]) {
    try { db.exec(`DROP INDEX IF EXISTS ${legacy}`); } catch { /* 不存在或已被移除 */ }
  }
}

/**
 * 存量 `kind='preset'` 迁移。
 *
 * 预设不再是频道类型：它变成「已公开、但停用的普通频道」，由管理员决定何时启用。
 * 已存在同名普通频道或迁移目标本身已是普通频道时不重复处理，保证可重入。
 */
function migratePresets(db) {
  const presets = db.prepare("SELECT id FROM channels WHERE kind='preset'").all();
  if (!presets.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // enabled=0：迁移本身不能让这些频道突然开始产出真实日报并分发给订阅者。
    db.prepare("UPDATE channels SET kind='channel', published=1, enabled=0, updated_at=? WHERE kind='preset'").run(now());
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
    throw error;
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
