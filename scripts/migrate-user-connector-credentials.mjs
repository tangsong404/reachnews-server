/**
 * One-time migration: legacy admin-wide connector credentials -> per-user credentials.
 *
 * - Central environment variables are copied (ciphertext, same REACH_CREDENTIAL_KEY) to the
 *   user who last saved them (updated_by) for every approved collector skill granted that key.
 * - Legacy per-skill shared credentials are copied to their updated_by user when present.
 * - Migrated central variables/grants and legacy shared rows are removed so only per-user
 *   credentials remain. Keys that cannot be assigned to a live user are kept and reported.
 * - Never prints values, ciphertext, or the master key.
 */
import { DatabaseSync } from 'node:sqlite';
import { ensureUserConnectorCredentialTables } from '../src/user-connector-credentials.mjs';
import { collectorPermission } from '../src/collector-skills.mjs';

const db = new DatabaseSync(process.env.DB_PATH || 'data/reach-news.sqlite');
db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=10000');
ensureUserConnectorCredentialTables(db);
const now = new Date().toISOString();
const userExists = id => Boolean(id && db.prepare('SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL').get(id));
const summary = { centralMigrated: 0, centralKept: [], legacyMigrated: 0, legacyKept: [] };

db.exec('BEGIN IMMEDIATE');
try {
  const insert = db.prepare(`INSERT INTO user_connector_credentials(user_id,skill_id,key,encrypted_value,updated_at,updated_by)
    VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,skill_id,key) DO NOTHING`);
  const central = db.prepare('SELECT key,encrypted_value,updated_at,updated_by FROM collector_environment_variables ORDER BY key').all();
  for (const variable of central) {
    const target = variable.updated_by;
    if (!userExists(target)) { summary.centralKept.push({ key: variable.key, reason: 'updated_by user missing' }); continue; }
    const grants = db.prepare('SELECT skill_id FROM collector_environment_grants WHERE key=? ORDER BY skill_id').all(variable.key);
    let any = false;
    for (const grant of grants) {
      let permission;
      try { permission = collectorPermission(db, grant.skill_id); } catch { permission = null; }
      if (!permission?.approved || !permission.keys.includes(variable.key)) continue;
      const result = insert.run(target, grant.skill_id, variable.key, variable.encrypted_value, now, target);
      summary.centralMigrated += result.changes;
      any = true;
    }
    if (any || grants.length === 0) {
      db.prepare('DELETE FROM collector_environment_grants WHERE key=?').run(variable.key);
      db.prepare('DELETE FROM collector_environment_variables WHERE key=?').run(variable.key);
    } else {
      summary.centralKept.push({ key: variable.key, reason: 'no approved grant' });
    }
  }

  const legacy = db.prepare(`SELECT skill_id,key,encrypted_value,updated_at,updated_by FROM collector_skill_credentials ORDER BY skill_id,key`).all();
  for (const row of legacy) {
    const target = row.updated_by;
    if (!userExists(target)) { summary.legacyKept.push({ skillId: row.skill_id, key: row.key, reason: 'updated_by user missing' }); continue; }
    let permission;
    try { permission = collectorPermission(db, row.skill_id); } catch { permission = null; }
    if (!permission?.approved || !permission.keys.includes(row.key)) { summary.legacyKept.push({ skillId: row.skill_id, key: row.key, reason: 'connector not approved' }); continue; }
    const result = insert.run(target, row.skill_id, row.key, row.encrypted_value, now, target);
    summary.legacyMigrated += result.changes;
    db.prepare('DELETE FROM collector_skill_credentials WHERE skill_id=? AND key=?').run(row.skill_id, row.key);
  }

  db.prepare('INSERT INTO audit_log(user_id,action,entity_type,entity_id,payload_json,created_at) VALUES(?,?,?,?,?,?)').run(
    null, 'credential.migrate.central', 'credential', null,
    JSON.stringify({ centralMigrated: summary.centralMigrated, legacyMigrated: summary.legacyMigrated, centralKept: summary.centralKept.length, legacyKept: summary.legacyKept.length }), now,
  );
  db.exec('COMMIT');
  console.log(JSON.stringify(summary));
} catch (error) {
  try { db.exec('ROLLBACK'); } catch {}
  throw error;
} finally {
  db.close();
}
