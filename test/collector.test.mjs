import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openDatabase} from "../src/db.mjs";
import {encryptValue,decryptValue,maskValue,saveCredential,clearCredential,configuredKeys,readCredentials,saveProxySetting,readProxySettings,proxyConfigured} from "../src/connector-credentials.mjs";
// Generic encrypted data compatibility remains; retired website adapter tests have
// been replaced by collector-skills, collector-shell and HTTP Skill contracts.
test("凭据加密往返、掩码与清除", () => {
  const secret = "test-secret-key";
  const encrypted = encryptValue("ghp_token_value_1234", secret);
  assert.match(encrypted, /^v1:/);
  assert.doesNotMatch(encrypted, /ghp_token_value/, "密文不得包含明文");
  assert.equal(decryptValue(encrypted, secret), "ghp_token_value_1234");
  assert.throws(() => decryptValue(encrypted, "wrong-secret"), /unable to authenticate|bad decrypt|Unsupported state/i);

  // 掩码不再保留末 4 位：末尾字符也会让截图泄露可用的凭证片段。
  // 与环境变量页「不回显明文或末尾字符」的做法一致。
  assert.equal(maskValue("ghp_token_value_1234"), "••••••••");
  assert.equal(maskValue("short"), "••••••••", "短值也整体打码");
  assert.equal(maskValue(""), "");
});

test("凭据存库只留密文，读取需密钥，缺失密钥时保存失败", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-cred-"));
  const db = openDatabase(join(root, "db.sqlite"));
  const secret = "unit-test-secret";
  saveCredential(db, { connectorId: "c1", key: "APIFY_TOKEN", value: "apify_secret_value", secret });

  const row = db.prepare("SELECT value_encrypted FROM connector_credentials WHERE connector_id=? AND key=?").get("c1", "APIFY_TOKEN");
  assert.doesNotMatch(row.value_encrypted, /apify_secret_value/, "库里不得出现明文");
  assert.deepEqual(configuredKeys(db, "c1"), ["APIFY_TOKEN"]);
  assert.equal(readCredentials(db, "c1", { secret }).APIFY_TOKEN, "apify_secret_value");
  assert.deepEqual(readCredentials(db, "c1", { secret: "other" }), {}, "密钥不对时视为未配置");

  assert.throws(() => saveCredential(db, { connectorId: "c2", key: "X", value: "v", secret: "" }), /REACH_CREDENTIAL_KEY/);

  assert.equal(clearCredential(db, { connectorId: "c1", key: "APIFY_TOKEN" }), true);
  assert.deepEqual(configuredKeys(db, "c1"), []);
  db.close();
});

test("代理设置加密存储并可读回", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-proxy-"));
  const db = openDatabase(join(root, "db.sqlite"));
  const secret = "unit-test-secret";
  assert.equal(proxyConfigured(db), false);
  saveProxySetting(db, { key: "HTTPS_PROXY", value: "http://u:p@proxy:8080", secret });
  assert.equal(proxyConfigured(db), true);
  assert.equal(readProxySettings(db, { secret }).HTTPS_PROXY, "http://u:p@proxy:8080");
  saveProxySetting(db, { key: "HTTPS_PROXY", value: "", secret });
  assert.equal(proxyConfigured(db), false, "清除后回到未配置");
  db.close();
});
