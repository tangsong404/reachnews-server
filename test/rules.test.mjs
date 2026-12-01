import {seedCollectorSkills,TEST_COLLECTORS} from "./helpers/collector-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";
import { makeRunEngine } from "../src/run-engine.mjs";

async function fakeProvider(content) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content), role: "assistant" } }] }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}/v1` };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "reach-rules-"));
  const db = openDatabase(join(root, "rules.sqlite"));
  seedCollectorSkills(db);
  const user = createUser(db, { name: "Admin", token: "tok" });
  return { root, db, user };
}

async function waitFor(fn, timeoutMs = 3000) {
  const started = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error("timeout waiting for condition");
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

test("run with no configured Skill is rejected before enqueue", async () => {
  const { db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "empty", prompt: "p" });
  const engine = makeRunEngine(db);
  assert.throws(()=>engine.start(channelId),{code:"collector_skill_required"});
  assert.equal(db.prepare("SELECT count(*) c FROM runs").get().c,0);
  db.close();
});

test("writing failure keeps items and records failed", async () => {
  const { root, db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "boom", prompt: "p" });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "rss", title: "t", url: "https://e.test", content: "raw", root });
  db.prepare("UPDATE runs SET resume_count=3 WHERE id=?").run(runId);
  const engine = makeRunEngine(db);
  const previous = { key: process.env.LLM_API_KEY, base: process.env.LLM_BASE_URL };
  delete process.env.LLM_API_KEY; delete process.env.LLM_BASE_URL;
  try {
    await engine.executeRun(runId, channelId);
  } finally {
    if (previous.key !== undefined) process.env.LLM_API_KEY = previous.key;
    if (previous.base !== undefined) process.env.LLM_BASE_URL = previous.base;
  }
  assert.equal(db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state, "failed");
  assert.equal(db.prepare("SELECT count(*) c FROM items WHERE run_id=?").get(runId).c, 1);
  const path = db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path;
  assert.ok(existsSync(path));
  assert.equal(readFileSync(path, "utf8"), "raw");
  db.close();
});

test("overall timeout fails the run and aborts collection", async () => {
  const { db, user } = fixture();
  const slow = createServer((req, res) => { setTimeout(() => { res.writeHead(200); res.end("<rss></rss>"); }, 5000).unref(); });
  slow.listen(0, "127.0.0.1");
  await once(slow, "listening");
  const url = `http://127.0.0.1:${slow.address().port}/feed`;
  const connectorId = crypto.randomUUID();
  db.prepare("INSERT INTO connectors(id,name,kind,config_json,created_at) VALUES(?,?,?,?,?)").run(connectorId, "slow", "rss", JSON.stringify({ url }), new Date().toISOString());
  const channelId = createChannel(db, user.id, { name: "slow", prompt: "p", collectorSkillIds:[TEST_COLLECTORS[0].id] });
  const previous={base:process.env.LLM_BASE_URL,key:process.env.LLM_API_KEY,model:process.env.LLM_MODEL};
  process.env.LLM_BASE_URL=url;process.env.LLM_API_KEY="test";process.env.LLM_MODEL="test";
  const engine = makeRunEngine(db, { timeoutMs: 60 });
  const { runId } = engine.start(channelId);
  await waitFor(() => db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state === "failed" ? true : null);
  const row = db.prepare("SELECT state,missed_reason FROM runs WHERE id=?").get(runId);
  assert.equal(row.state, "failed");
  assert.equal(row.missed_reason, "overall-timeout");
  for(const [key,name]of [['base','LLM_BASE_URL'],['key','LLM_API_KEY'],['model','LLM_MODEL']]){if(previous[key]===undefined)delete process.env[name];else process.env[name]=previous[key];}
  slow.closeAllConnections();slow.close();
  db.close();
});

test("resume reuses retained items without collecting again", async () => {
  const { root, db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "resume", prompt: "p" });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "rss", title: "kept", url: "https://e.test", content: "evidence", root });
  transitionRun(db, runId, "failed", "writing crashed");
  const provider = await fakeProvider({ title: "Resumed", summary: "Retained evidence", body: { paragraphs: [{ segments: [{ type: "text", text: "Retained evidence " }, { type: "link", text: "kept", url: "https://e.test" }] }] }, memorySummary: "m" });
  process.env.LLM_BASE_URL = provider.url; process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "test-model";
  try {
    const engine = makeRunEngine(db);
    engine.resume(runId);
    await waitFor(() => db.prepare("SELECT state FROM runs WHERE id=?").get(runId).state === "published" ? true : null);
    const row = db.prepare("SELECT state,trigger,resume_count FROM runs WHERE id=?").get(runId);
    assert.equal(row.state, "published");
    assert.equal(row.trigger, "resume");
    assert.equal(row.resume_count, 1);
    const brief = db.prepare("SELECT title FROM briefs WHERE run_id=?").get(runId);
    assert.equal(brief.title, "Resumed");
    assert.equal(db.prepare("SELECT count(*) c FROM items WHERE run_id=?").get(runId).c, 1);
  } finally {
    delete process.env.LLM_BASE_URL; delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL;
    provider.server.close();
    db.close();
  }
});

test("resume is rejected more than once", async () => {
  const { db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "once", prompt: "p" });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  transitionRun(db, runId, "failed", "boom");
  const engine = makeRunEngine(db);
  engine.resume(runId);
  assert.throws(() => engine.resume(runId), /not resumable/);
  db.close();
});

test("new brief never overwrites an older brief", () => {
  const { root, db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "versions", prompt: "p" });
  const first = createRun(db, channelId);
  transitionRun(db, first, "collecting");
  const firstItem = addItem(db, { runId: first, connectorId: "rss", title: "a", url: "https://a.test", content: "a", root });
  transitionRun(db, first, "writing");
  const firstBrief = publishBrief(db, { runId: first, channelId, title: "v1", sections: [{ title: "x", items: [{ itemIds: [firstItem] }] }] });
  const second = createRun(db, channelId);
  transitionRun(db, second, "collecting");
  const secondItem = addItem(db, { runId: second, connectorId: "rss", title: "b", url: "https://b.test", content: "b", root });
  transitionRun(db, second, "writing");
  const secondBrief = publishBrief(db, { runId: second, channelId, title: "v2", sections: [{ title: "y", items: [{ itemIds: [secondItem] }] }] });
  assert.notEqual(firstBrief, secondBrief);
  const briefs = db.prepare("SELECT id,title FROM briefs WHERE channel_id=? ORDER BY created_at").all(channelId);
  assert.equal(briefs.length, 2);
  assert.deepEqual(briefs.map(b => b.title), ["v1", "v2"]);
  assert.equal(db.prepare("SELECT count(*) c FROM sessions WHERE brief_id=?").get(firstBrief).c, 1);
  db.close();
});

test("item raw files stay on disk after publication", () => {
  const { root, db, user } = fixture();
  const channelId = createChannel(db, user.id, { name: "files", prompt: "p" });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "rss", title: "t", url: "https://e.test", content: "raw body", root });
  transitionRun(db, runId, "writing");
  publishBrief(db, { runId, channelId, title: "b", sections: [{ title: "x", items: [{ itemIds: [itemId] }] }] });
  const path = db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path;
  assert.ok(existsSync(path));
  assert.equal(readFileSync(path, "utf8"), "raw body");
  db.close();
});

test("pending change applies approved patch to channel", async () => {
  const { db, user } = fixture();
  const { applyPendingChange } = await import("../src/domain.mjs");
  const channelId = createChannel(db, user.id, { name: "before", prompt: "old", tone: "neutral" });
  const changeId = crypto.randomUUID();
  db.prepare("INSERT INTO pending_changes(id,channel_id,patch_json,status,created_at) VALUES(?,?,?,?,?)").run(changeId, channelId, JSON.stringify({ name: "after", tone: "warm", schedule: { mon: ["08:00"] }, collectorSkillIds:[TEST_COLLECTORS[0].id] }), "approved", new Date().toISOString());
  applyPendingChange(db, changeId);
  const row = db.prepare("SELECT name,tone,schedule_json,collector_skill_ids_json FROM channels WHERE id=?").get(channelId);
  assert.equal(row.name, "after");
  assert.equal(row.tone, "warm");
  assert.deepEqual(JSON.parse(row.schedule_json), { mon: ["08:00"] });
  assert.deepEqual(JSON.parse(row.collector_skill_ids_json), [TEST_COLLECTORS[0].id]);
  assert.equal(db.prepare("SELECT status FROM pending_changes WHERE id=?").get(changeId).status, "applied");
  db.close();
});
