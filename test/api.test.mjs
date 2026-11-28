import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import {seedCollectorSkills} from "./helpers/collector-fixture.mjs";
import { createChannel, createUser } from "../src/domain.mjs";

let child, base, token, channelId;
test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-api-"));
  const setup = openDatabase(join(root, "api.sqlite"));
  const user = createUser(setup, { name: "test", password: "test-secret" });
  const skills=seedCollectorSkills(setup);
  channelId = createChannel(setup, user.id, { name: "AI", prompt: "news",collectorSkillIds:[skills[0].id] }); setup.close();
  child = spawn(process.execPath, ["src/server.mjs"], { cwd: process.cwd(), env: { ...process.env, DB_PATH: join(root, "api.sqlite"), PORT: "5199", ITEM_ROOT: join(root, "items") }, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data"); base = "http://127.0.0.1:5199";
  const loginRes = await fetch(`${base}/api/v1/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "test", password: "test-secret" }) });
  token = (await loginRes.json()).token;
});
test.after(() => child?.kill());

test("health and authentication contract", async () => {
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual((await health.json()).ok, true);
  const unauthorized = await fetch(`${base}/api/v1/channels`);
  assert.equal(unauthorized.status, 401);
});

test("channel list, run creation, and SSR admin", async () => {
  const headers = { authorization: `Bearer ${token}` };
  const channels = await fetch(`${base}/api/v1/channels`, { headers });
  assert.equal(channels.status, 200);
  assert.equal((await channels.json()).items[0].id, channelId);
  const run = await fetch(`${base}/api/v1/channels/${channelId}/run`, { method: "POST", headers });
  assert.equal(run.status, 202);
  const runBody = await run.json(); assert.ok(["queued", "collecting", "writing", "published", "missed"].includes(runBody.state));
  const admin = await fetch(`${base}/`, { redirect: "manual" });
  assert.equal(admin.status, 302);
  assert.match(admin.headers.get("location"), /^\/admin\/login/);
});
