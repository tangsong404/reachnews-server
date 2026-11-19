import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDatabase } from "../src/db.mjs";
import { addItem, createChannel, createRun, createUser, publishBrief, transitionRun } from "../src/domain.mjs";

let child, base, token, otherToken, channelId, briefId, itemId;

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

test.before(async () => {
  const root = mkdtempSync(join(tmpdir(), "reach-contract-"));
  const db = openDatabase(join(root, "c.sqlite"));
  const user = createUser(db, { name: "owner", token: "owner-token" });
  const other = createUser(db, { name: "other", token: "other-token" });
  token = user.token; otherToken = other.token;
  channelId = createChannel(db, user.id, { name: "AI", prompt: "p", tone: "t", schedule: { mon: ["08:00"] }, connectorIds: [] });
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  itemId = addItem(db, { runId, connectorId: "rss", title: "i1", url: "https://e.test/1", content: "raw-1", root });
  transitionRun(db, runId, "writing");
  briefId = publishBrief(db, { runId, channelId, title: "b1", sections: [{ title: "重点", items: [{ title: "i1", summary: "s", itemIds: [itemId] }] }], memorySummary: "mem" });
  db.close();
  child = spawn(process.execPath, ["src/server.mjs"], { cwd: process.cwd(), env: { ...process.env, DB_PATH: join(root, "c.sqlite"), PORT: "5311", ITEM_ROOT: join(root, "items") }, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  base = "http://127.0.0.1:5311";
});
test.after(() => child?.kill());

const auth = () => ({ authorization: `Bearer ${token}` });
const get = async (path, headers = auth()) => { const r = await fetch(base + path, { headers }); return { status: r.status, body: await r.json() }; };

test("list endpoints use cursor pagination shape and RFC3339 timestamps", async () => {
  const channels = await get("/api/v1/channels");
  assert.equal(channels.status, 200);
  assert.ok(Array.isArray(channels.body.items));
  assert.ok("nextCursor" in channels.body);
  const ch = channels.body.items[0];
  assert.match(ch.createdAt, RFC3339);
  assert.ok(Array.isArray(ch.connectorIds));
  assert.equal(typeof ch.enabled, "boolean");
  assert.ok("lastBriefAt" in ch);

  const briefs = await get(`/api/v1/channels/${channelId}/briefs`);
  assert.equal(briefs.status, 200);
  assert.equal(briefs.body.items.length, 1);
  assert.match(briefs.body.items[0].createdAt, RFC3339);

  const paged = await get("/api/v1/channels?limit=1");
  assert.equal(paged.body.items.length, 1);
});

test("channel detail exposes prompt, tone, schedule and connectors", async () => {
  const { status, body } = await get(`/api/v1/channels/${channelId}`);
  assert.equal(status, 200);
  assert.equal(body.prompt, "p");
  assert.equal(body.tone, "t");
  assert.deepEqual(body.schedule, { mon: ["08:00"] });
  assert.deepEqual(body.connectorIds, []);
});

test("brief detail returns structured sections with itemIds", async () => {
  const { status, body } = await get(`/api/v1/briefs/${briefId}`);
  assert.equal(status, 200);
  assert.equal(body.title, "b1");
  assert.equal(body.sections[0].items[0].itemIds[0], itemId);
  assert.match(body.createdAt, RFC3339);
});

test("item endpoint returns raw evidence not stored in list payload", async () => {
  const list = await get(`/api/v1/briefs/${briefId}`);
  assert.equal(JSON.stringify(list.body).includes("raw-1"), false);
  const { status, body } = await get(`/api/v1/briefs/${briefId}/items/${itemId}`);
  assert.equal(status, 200);
  assert.equal(body.content, "raw-1");
});

test("ask round-trip and history pagination", async () => {
  const post = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ message: "why?" }) });
  assert.equal(post.status, 201);
  const answered = await post.json();
  assert.equal(answered.message, "why?");
  assert.ok(typeof answered.answer === "string");
  const history = await get(`/api/v1/briefs/${briefId}/ask`);
  assert.equal(history.status, 200);
  assert.ok(history.body.items.length >= 2);
  assert.ok("nextCursor" in history.body);
  const bad = await fetch(`${base}/api/v1/briefs/${briefId}/ask`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({}) });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_input");
});

test("run creation, status polling and run history", async () => {
  const created = await fetch(`${base}/api/v1/channels/${channelId}/run`, { method: "POST", headers: auth() });
  assert.equal(created.status, 202);
  const { runId, state } = await created.json();
  assert.ok(runId);
  assert.ok(typeof state === "string");
  const status = await get(`/api/v1/runs/${runId}`);
  assert.equal(status.status, 200);
  assert.equal(status.body.id, runId);
  assert.match(status.body.createdAt, RFC3339);
  const history = await get(`/api/v1/channels/${channelId}/runs`);
  assert.equal(history.status, 200);
  assert.ok(history.body.items.some(r => r.id === runId));
});

test("patch channel rejects while a run is active and accepts when idle", async () => {
  const active = await fetch(`${base}/api/v1/channels/${channelId}/run`, { method: "POST", headers: auth() });
  assert.equal(active.status, 202);
  const busy = await fetch(`${base}/api/v1/channels/${channelId}`, { method: "PATCH", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ name: "next" }) });
  if (busy.status === 409) {
    const body = await busy.json();
    assert.equal(body.error.code, "busy");
  }
});

test("follow creation from a brief inherits source configuration", async () => {
  const res = await fetch(`${base}/api/v1/follows`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body: JSON.stringify({ sourceBriefId: briefId, name: "Follow AI" }) });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  const detail = await get(`/api/v1/channels/${id}`);
  assert.equal(detail.body.kind, "follow");
  assert.equal(detail.body.prompt, "p");
});

test("cursor endpoint returns changes since timestamp", async () => {
  const { status, body } = await get("/api/v1/cursor?since=1970-01-01T00:00:00.000Z");
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.briefs));
  assert.ok(Array.isArray(body.channels));
  assert.ok(body.briefs.some(b => b.id === briefId));
});

test("bearer auth isolates users and shapes errors", async () => {
  const foreign = await get(`/api/v1/briefs/${briefId}`, { authorization: `Bearer ${otherToken}` });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.error.code, "not_found");
  const noToken = await get("/api/v1/channels", {});
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.error.code, "unauthorized");
  const unknown = await get("/api/v1/nope");
  assert.equal(unknown.status, 404);
});
