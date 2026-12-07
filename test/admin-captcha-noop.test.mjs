import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { openDatabase } from "../src/db.mjs";
import { createUser, hashToken } from "../src/domain.mjs";
import { saveCaptchaConfig, readCaptchaConfig } from "../src/captcha.mjs";

const MASTER_KEY = "captcha-test-master-key";
const SITE_KEY = "captcha-existing-public-site-key";
const CAPTCHA_SECRET = "captcha-existing-private-secret";
const OLD_TIMESTAMP = "2000-01-01T00:00:00.000Z";
const PASSWORD = "captcha-admin-test-password";

function fixture(t, { seeded = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "reach-captcha-noop-"));
  const file = join(root, "test.sqlite");
  const db = openDatabase(file);
  t.after(() => db.close());
  if (seeded) {
    saveCaptchaConfig(db, { siteKey: SITE_KEY, secret: CAPTCHA_SECRET }, { secret: MASTER_KEY, userId: "original-admin" });
    db.prepare("UPDATE admin_settings SET updated_at=? WHERE key='captchaSiteKey'").run(OLD_TIMESTAMP);
    db.prepare("UPDATE app_settings_secret SET updated_at=? WHERE key='captchaSecret'").run(OLD_TIMESTAMP);
  }
  return { root, file, db };
}

function snapshot(db) {
  return {
    settings: db.prepare("SELECT * FROM admin_settings ORDER BY key").all(),
    secrets: db.prepare("SELECT * FROM app_settings_secret ORDER BY key").all(),
    audits: db.prepare("SELECT * FROM audit_log WHERE action='captcha.config.save' ORDER BY id").all(),
  };
}

function forbidCaptchaWrites(db) {
  // A no-op must not even execute a redundant INSERT/UPDATE with unchanged data.
  for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
    const row = operation === "DELETE" ? "OLD" : "NEW";
    db.exec(`CREATE TRIGGER reject_captcha_setting_${operation} BEFORE ${operation} ON admin_settings
      WHEN ${row}.key='captchaSiteKey' BEGIN SELECT RAISE(ABORT, 'unexpected captcha setting write'); END;
      CREATE TRIGGER reject_captcha_secret_${operation} BEFORE ${operation} ON app_settings_secret
      WHEN ${row}.key='captchaSecret' BEGIN SELECT RAISE(ABORT, 'unexpected captcha secret write'); END;`);
  }
}

async function httpFixture(t, options = {}) {
  const result = fixture(t, options);
  const admin = createUser(result.db, { name: "captcha-admin", password: PASSWORD });
  const child = spawn(process.execPath, ["src/server.mjs", "--admin"], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      HOME: result.root,
      DB_PATH: result.file,
      ITEM_ROOT: join(result.root, "items"),
      PORT: "0",
      REACH_CREDENTIAL_KEY: options.masterKey ?? MASTER_KEY,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { child.kill(); await exited; });
  const lines = createInterface({ input: child.stdout });
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`CAPTCHA test server startup timed out: ${stderr}`)), 10000);
    const finish = () => { clearTimeout(timeout); lines.close(); };
    lines.on("line", line => {
      const message = JSON.parse(line);
      if (message.listeningPort) { finish(); resolve(message.listeningPort); }
    });
    child.once("error", error => { finish(); reject(error); });
    child.once("exit", code => { finish(); reject(new Error(`CAPTCHA test server exited (${code}): ${stderr}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/admin/login`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: "captcha-admin", password: PASSWORD }),
  });
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie, /^reach_admin_session=/);
  const post = async (input, headers = { cookie }) => {
    const response = await fetch(`${base}/admin/captcha`, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(input),
    });
    return { response, location: new URL(response.headers.get("location"), base) };
  };
  return { ...result, admin, base, cookie, post };
}

test("CAPTCHA empty saves on an unconfigured database create no settings or secrets", t => {
  const { db } = fixture(t, { seeded: false });
  const result = saveCaptchaConfig(db, { siteKey: "  ", secret: "" }, { secret: "" });
  assert.deepEqual(result, { siteKey: "", changed: false });
  const before = snapshot(db);
  forbidCaptchaWrites(db);
  assert.deepEqual(saveCaptchaConfig(db), { siteKey: "", changed: false });
  assert.deepEqual(snapshot(db), before);
  assert.deepEqual(before.settings, []);
  assert.deepEqual(before.secrets, []);
});

test("CAPTCHA empty or identical values are no-ops without ciphertext, timestamps or writer changes", t => {
  const { db } = fixture(t);
  const before = snapshot(db);
  forbidCaptchaWrites(db);
  for (const [input, masterKey] of [
    [{ siteKey: "", secret: "" }, ""],
    [{ siteKey: "  ", secret: "" }, "wrong-key"],
    [{ siteKey: SITE_KEY, secret: "" }, MASTER_KEY],
    [{ siteKey: "", secret: CAPTCHA_SECRET }, MASTER_KEY],
    [{ siteKey: `  ${SITE_KEY}  `, secret: CAPTCHA_SECRET }, MASTER_KEY],
  ]) {
    assert.deepEqual(saveCaptchaConfig(db, input, { secret: masterKey, userId: "another-admin" }), { siteKey: SITE_KEY, changed: false });
    assert.deepEqual(snapshot(db), before);
  }
});

test("CAPTCHA site-only changes do not reencrypt an identical submitted secret", t => {
  const { db } = fixture(t);
  const before = snapshot(db);
  assert.deepEqual(saveCaptchaConfig(db, { siteKey: "new-site-key", secret: CAPTCHA_SECRET }, { secret: MASTER_KEY }), { siteKey: "new-site-key", changed: true });
  const after = snapshot(db);
  assert.deepEqual(after.secrets, before.secrets);
  assert.notEqual(after.settings[0].updated_at, OLD_TIMESTAMP);
});

test("CAPTCHA secret rotation preserves a blank Site Key and updates only its own timestamp", t => {
  const { db } = fixture(t);
  const before = snapshot(db);
  assert.deepEqual(saveCaptchaConfig(db, { siteKey: "  ", secret: "new-private-secret" }, { secret: MASTER_KEY, userId: "new-admin" }), { siteKey: SITE_KEY, changed: true });
  const after = snapshot(db);
  assert.deepEqual(after.settings, before.settings);
  assert.notEqual(after.secrets[0].value_encrypted, before.secrets[0].value_encrypted);
  assert.notEqual(after.secrets[0].updated_at, OLD_TIMESTAMP);
  assert.equal(after.secrets[0].updated_by, "new-admin");
  assert.deepEqual(readCaptchaConfig(db, { secret: MASTER_KEY }), { siteKey: SITE_KEY, secret: "new-private-secret" });
});

test("CAPTCHA missing, whitespace or wrong master keys fail closed before any setting changes", t => {
  const { db } = fixture(t);
  const before = snapshot(db);
  for (const masterKey of ["", null, "  ", "wrong-master-key"]) {
    for (const value of [CAPTCHA_SECRET, "new-private-secret"]) {
      assert.throws(() => saveCaptchaConfig(db, { siteKey: "must-not-save", secret: value }, { secret: masterKey }));
      assert.deepEqual(snapshot(db), before);
    }
  }
  // The original key still decrypts the original data after each failed attempt.
  assert.equal(readCaptchaConfig(db, { secret: MASTER_KEY }).secret, CAPTCHA_SECRET);
});

test("CAPTCHA encryption failure cannot leave the initial Site Key partially saved", t => {
  const { db } = fixture(t, { seeded: false });
  assert.throws(() => saveCaptchaConfig(db, { siteKey: "must-not-save", secret: CAPTCHA_SECRET }, { secret: "" }), /REACH_CREDENTIAL_KEY/);
  const state = snapshot(db);
  assert.deepEqual(state.settings, []);
  assert.deepEqual(state.secrets, []);
});

test("CAPTCHA transaction rolls back Site Key when the subsequent secret write fails", t => {
  const { db } = fixture(t);
  const before = snapshot(db);
  db.exec("CREATE TRIGGER reject_secret BEFORE INSERT ON app_settings_secret BEGIN SELECT RAISE(ABORT, 'test secret write failure'); END");
  assert.throws(() => saveCaptchaConfig(db, { siteKey: "must-rollback", secret: "new-secret" }, { secret: MASTER_KEY }), /test secret write failure/);
  assert.deepEqual(snapshot(db), before);
  db.exec("DROP TRIGGER reject_secret");
  assert.equal(saveCaptchaConfig(db, { siteKey: "after-rollback", secret: "new-secret" }, { secret: MASTER_KEY }).changed, true);
});

test("HTTP admin CAPTCHA empty and identical saves report no change, with zero audit or data writes", async t => {
  const { db, base, cookie, post } = await httpFixture(t);
  const before = snapshot(db);
  forbidCaptchaWrites(db);
  for (const input of [
    { siteKey: "", secret: "" },
    { siteKey: SITE_KEY, secret: "" },
    { siteKey: "", secret: CAPTCHA_SECRET },
    { siteKey: SITE_KEY, secret: CAPTCHA_SECRET },
  ]) {
    const { response, location } = await post(input);
    assert.equal(response.status, 303);
    assert.equal(location.pathname, "/admin/settings");
    assert.equal(location.searchParams.get("ok"), "没有改动");
    assert.equal(location.searchParams.has("error"), false);
    assert.deepEqual(snapshot(db), before);
  }
  const settings = await fetch(`${base}/admin/settings`, { headers: { cookie } });
  assert.equal(settings.status, 200);
  const html = await settings.text();
  assert.equal(html.includes(SITE_KEY), false, "admin HTML must not reveal the existing Site Key");
  assert.equal(html.includes(CAPTCHA_SECRET), false);
  assert.match(html, /name="siteKey"/);
  const publicConfig = await fetch(`${base}/api/v1/auth/captcha`);
  assert.deepEqual(await publicConfig.json(), { enabled: true, siteKey: SITE_KEY }, "the mobile CAPTCHA API intentionally exposes the public Site Key");
});

test("HTTP admin CAPTCHA real change writes one redacted audit and both timestamps", async t => {
  const { db, admin, post } = await httpFixture(t);
  const before = snapshot(db);
  const { response, location } = await post({ siteKey: "new-public-site-key", secret: "new-private-secret" });
  assert.equal(response.status, 303);
  assert.equal(location.searchParams.get("ok"), "人机验证配置已保存");
  const after = snapshot(db);
  assert.equal(after.audits.length, 1);
  assert.equal(after.audits[0].user_id, admin.id);
  assert.deepEqual(JSON.parse(after.audits[0].payload_json), { configured: true });
  assert.notEqual(after.settings[0].updated_at, OLD_TIMESTAMP);
  assert.notEqual(after.secrets[0].updated_at, OLD_TIMESTAMP);
  assert.equal(after.settings[0].updated_at, after.secrets[0].updated_at);
  assert.notEqual(after.secrets[0].value_encrypted, before.secrets[0].value_encrypted);
  assert.equal(after.secrets[0].updated_by, admin.id);
  assert.doesNotMatch(JSON.stringify(after.audits), /new-public-site-key|new-private-secret|value_encrypted|v1:/);
  assert.deepEqual(readCaptchaConfig(db, { secret: MASTER_KEY }), { siteKey: "new-public-site-key", secret: "new-private-secret" });
});

test("HTTP admin CAPTCHA blank Site Key retains its value during secret rotation", async t => {
  const { db, post } = await httpFixture(t);
  const before = snapshot(db);
  const { response, location } = await post({ siteKey: "", secret: "rotated-private-secret" });
  assert.equal(response.status, 303);
  assert.equal(location.searchParams.get("ok"), "人机验证配置已保存");
  const after = snapshot(db);
  assert.deepEqual(after.settings, before.settings);
  assert.equal(after.audits.length, 1);
  assert.deepEqual(JSON.parse(after.audits[0].payload_json), { configured: true });
  assert.equal(readCaptchaConfig(db, { secret: MASTER_KEY }).secret, "rotated-private-secret");
});

test("HTTP admin CAPTCHA site-only setup audits configured false without recording the key", async t => {
  const { db, post } = await httpFixture(t, { seeded: false });
  const { response, location } = await post({ siteKey: SITE_KEY, secret: "" });
  assert.equal(response.status, 303);
  assert.equal(location.searchParams.get("ok"), "人机验证配置已保存");
  const after = snapshot(db);
  assert.equal(after.audits.length, 1);
  assert.deepEqual(JSON.parse(after.audits[0].payload_json), { configured: false });
  assert.deepEqual(after.secrets, []);
  assert.equal(JSON.stringify(after.audits).includes(SITE_KEY), false);
});

test("HTTP admin CAPTCHA rejects absent cookies, Bearer credentials, wrong session scope and demoted roles", async t => {
  const { db, admin, cookie, post } = await httpFixture(t);
  const before = snapshot(db);
  const mobileToken = "isolated-mobile-session-token";
  db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .run("mobile-captcha-session", admin.id, hashToken(mobileToken), "mobile", "2099-01-01T00:00:00.000Z", OLD_TIMESTAMP);
  for (const headers of [
    {},
    { authorization: `Bearer ${mobileToken}` },
    { authorization: `Bearer ${cookie.split("=")[1]}` },
    { cookie: `reach_admin_session=${mobileToken}` },
  ]) {
    const { response, location } = await post({ siteKey: "unauthorized", secret: "unauthorized" }, headers);
    assert.equal(response.status, 302);
    assert.equal(location.pathname, "/admin/login");
    assert.deepEqual(snapshot(db), before);
  }
  db.prepare("UPDATE users SET tier='free' WHERE id=?").run(admin.id);
  const { response, location } = await post({ siteKey: "unauthorized", secret: "unauthorized" });
  assert.equal(response.status, 302);
  assert.equal(location.pathname, "/admin/login");
  assert.deepEqual(snapshot(db), before);
});

test("HTTP admin CAPTCHA wrong or missing restored master keys fail closed with no partial settings or audit", async t => {
  for (const masterKey of ["wrong-restored-master-key", ""]) {
    await t.test(masterKey ? "wrong key" : "missing key", async t => {
      const { db, post } = await httpFixture(t, { masterKey });
      const before = snapshot(db);
      const { response, location } = await post({ siteKey: "must-not-save", secret: CAPTCHA_SECRET });
      assert.equal(response.status, 303);
      assert.match(location.searchParams.get("error"), /^保存失败：/);
      assert.equal(location.searchParams.has("ok"), false);
      assert.deepEqual(snapshot(db), before);
      assert.equal(readCaptchaConfig(db, { secret: MASTER_KEY }).secret, CAPTCHA_SECRET);
    });
  }
});
