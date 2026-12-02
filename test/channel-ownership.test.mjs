import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { openDatabase } from "../src/db.mjs";
import {
  addItem, createChannel, createRun, createUser, findSubscription,
  liveBrief, liveChannel, liveRun, ownedChannelCount, publishBrief,
  softDeleteChannel, subscribeChannel, transferChannelOwnership, transitionRun,
} from "../src/domain.mjs";

function fixture(t, { published = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "reach-ownership-"));
  const file = join(root, "test.sqlite"), db = openDatabase(file);
  t.after(() => db.close());
  const owner = createUser(db, { name: "old owner" });
  const target = createUser(db, { name: "new owner", tier: "free" });
  const viewer = createUser(db, { name: "subscriber", tier: "free" });
  const channelId = createChannel(db, owner.id, {
    name: "Keep this channel", prompt: "Keep prompt", tone: "Keep tone",
    schedule: { hour: 8 }, published, enabled: false,
  });
  return { root, file, db, owner, target, viewer, channelId };
}
const channelRow = (db, channelId) => db.prepare("SELECT * FROM channels WHERE id=?").get(channelId);
const subscriptions = (db, channelId) => db.prepare("SELECT * FROM channel_subscriptions WHERE channel_id=? ORDER BY id").all(channelId);

function publishedHistory(db, channelId, root) {
  const runId = createRun(db, channelId);
  transitionRun(db, runId, "collecting");
  const itemId = addItem(db, { runId, connectorId: "fixture", title: "Evidence", url: "https://example.test/evidence", content: "Original evidence must stay", root });
  transitionRun(db, runId, "writing");
  const briefId = publishBrief(db, { runId, channelId, title: "Historical brief", sections: [{ title: "Evidence", items: [{ itemIds: [itemId] }] }], memorySummary: "Keep memory" });
  return { runId, itemId, briefId };
}

function historyRows(db) {
  return Object.fromEntries(["runs", "items", "briefs", "sessions", "asks", "pending_changes", "events"].map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

test("transfer only changes ownership/timestamp, removes self-subscription and preserves all history", t => {
  const { db, root, owner, target, viewer, channelId } = fixture(t);
  subscribeChannel(db, target.id, channelId, "blue");
  const viewerSubscription = subscribeChannel(db, viewer.id, channelId, "green").subscription;
  const { runId, itemId, briefId } = publishedHistory(db, channelId, root);
  const session = db.prepare("SELECT id FROM sessions WHERE brief_id=?").get(briefId);
  db.prepare("INSERT INTO asks(id,session_id,role,message,created_at) VALUES('ask-history',?,'user','Keep ask','2000-01-01')").run(session.id);
  db.prepare("INSERT INTO pending_changes(id,channel_id,patch_json,status,created_at) VALUES('pending-history',?,'{}','pending','2000-01-01')").run(channelId);
  db.prepare("UPDATE channels SET updated_at='2000-01-01' WHERE id=?").run(channelId);
  const before = channelRow(db, channelId), history = historyRows(db);

  assert.deepEqual(transferChannelOwnership(db, channelId, target.id, { actorId: owner.id }), { changed: true, previousOwnerId: owner.id, ownerId: target.id });
  const after = channelRow(db, channelId);
  assert.notEqual(after.updated_at, before.updated_at);
  assert.deepEqual({ ...after, user_id: before.user_id, updated_at: before.updated_at }, { ...before });
  assert.equal(findSubscription(db, target.id, channelId), undefined);
  assert.equal(findSubscription(db, owner.id, channelId), undefined, "old owner must not be auto-subscribed");
  assert.deepEqual(subscriptions(db, channelId), [viewerSubscription]);
  assert.deepEqual(historyRows(db), history);
  assert.equal(readFileSync(db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path, "utf8"), "Original evidence must stay");
  assert.ok(liveBrief(db, briefId, target.id));
  assert.ok(liveRun(db, runId, target.id));
  assert.equal(liveRun(db, runId, owner.id), undefined);
  assert.equal(liveChannel(db, channelId, owner.id), undefined);
  assert.equal(db.prepare("SELECT id FROM channels WHERE id=? AND published=1 AND deleted_at IS NULL").get(channelId).id, channelId, "old owner can still discover the public channel");
  subscribeChannel(db, owner.id, channelId, "purple");
  assert.ok(liveChannel(db, channelId, owner.id), "public old owner may explicitly re-subscribe");
});

test("existing old-owner subscription and other subscriptions remain byte-for-byte unchanged", t => {
  const { db, owner, target, viewer, channelId } = fixture(t);
  subscribeChannel(db, target.id, channelId, "new-owner-color");
  subscribeChannel(db, viewer.id, channelId, "viewer-color");
  // Legacy ownership edits could leave this relationship behind; preserve it.
  db.prepare("INSERT INTO channel_subscriptions(id,user_id,channel_id,color,created_at) VALUES('legacy-old-owner',?,?,'old-color','2000-01-01')").run(owner.id, channelId);
  const expected = subscriptions(db, channelId).filter(row => row.user_id !== target.id);
  transferChannelOwnership(db, channelId, target.id);
  assert.deepEqual(subscriptions(db, channelId), expected);
  assert.ok(liveChannel(db, channelId, owner.id));
});

test("private transfer revokes old owner's channel and historical read access without deleting history", t => {
  const { db, root, owner, target, channelId } = fixture(t, { published: false });
  const { briefId, runId } = publishedHistory(db, channelId, root);
  db.prepare("INSERT INTO channel_subscriptions(id,user_id,channel_id,color,created_at) VALUES('legacy-private',?,?,'keep','2000-01-01')").run(owner.id, channelId);
  assert.ok(liveBrief(db, briefId, owner.id));
  transferChannelOwnership(db, channelId, target.id);
  assert.equal(liveChannel(db, channelId, owner.id), undefined);
  assert.equal(liveBrief(db, briefId, owner.id), undefined);
  assert.equal(liveRun(db, runId, owner.id), undefined);
  assert.ok(findSubscription(db, owner.id, channelId), "do not silently remove old subscription");
  assert.throws(() => subscribeChannel(db, owner.id, channelId), { code: "not_published" });
  assert.ok(liveChannel(db, channelId, target.id));
  assert.ok(liveBrief(db, briefId, target.id));
});

test("transfer rejects missing/deleted channels and targets without changing any state", t => {
  const { db, owner, target, channelId } = fixture(t);
  const before = channelRow(db, channelId);
  assert.throws(() => transferChannelOwnership(db, "missing", target.id), { code: "channel_not_found", status: 404 });
  assert.throws(() => transferChannelOwnership(db, channelId, "missing"), { code: "target_user_not_found", status: 404 });
  db.prepare("UPDATE users SET deleted_at='2000-01-01' WHERE id=?").run(target.id);
  assert.throws(() => transferChannelOwnership(db, channelId, target.id), { code: "target_user_not_found", status: 404 });
  assert.deepEqual(channelRow(db, channelId), before);
  softDeleteChannel(db, channelId, { ownerId: owner.id });
  assert.throws(() => transferChannelOwnership(db, channelId, owner.id), { code: "channel_not_found", status: 404 });
  assert.ok(channelRow(db, channelId).deleted_at, "must not restore a deleted channel");
});

test("explicit actor must be a live admin, including repeated or same-owner transfers", t => {
  const { db, owner, target, channelId } = fixture(t);
  for (const actorId of [target.id, "missing", null, ""]) {
    assert.throws(() => transferChannelOwnership(db, channelId, target.id, { actorId }), { code: "admin_required", status: 403 });
  }
  db.prepare("UPDATE users SET deleted_at='2000-01-01' WHERE id=?").run(owner.id);
  assert.throws(() => transferChannelOwnership(db, channelId, owner.id, { actorId: owner.id }), { code: "admin_required", status: 403 });
  db.prepare("UPDATE users SET deleted_at=NULL WHERE id=?").run(owner.id);
  transferChannelOwnership(db, channelId, target.id, { actorId: owner.id });
  db.prepare("UPDATE users SET tier='free' WHERE id=?").run(owner.id);
  assert.throws(() => transferChannelOwnership(db, channelId, target.id, { actorId: owner.id }), { code: "admin_required", status: 403 });
});

test("quota counts every live owned channel, ignores subscriptions/deleted channels, and exempts admins", t => {
  const { db, owner, target, channelId } = fixture(t);
  const occupied = createChannel(db, target.id, { name: "Disabled but still owned", enabled: false });
  subscribeChannel(db, target.id, channelId);
  assert.throws(() => transferChannelOwnership(db, channelId, target.id), { code: "channel_quota_exceeded", status: 409 });
  assert.equal(channelRow(db, channelId).user_id, owner.id);
  assert.ok(findSubscription(db, target.id, channelId), "rejected transfer must not remove subscription");
  softDeleteChannel(db, occupied);
  assert.equal(ownedChannelCount(db, target.id), 0);
  transferChannelOwnership(db, channelId, target.id);
  assert.equal(ownedChannelCount(db, target.id), 1);
  for (let i = 0; i < 12; i++) createChannel(db, owner.id, { name: `admin channel ${i}`, enabled: false });
  assert.equal(transferChannelOwnership(db, channelId, owner.id).changed, true);
  const pro = createUser(db, { name: "pro target", tier: "pro" });
  for (let i = 0; i < 10; i++) createChannel(db, pro.id, { name: `pro channel ${i}`, enabled: false });
  assert.throws(() => transferChannelOwnership(db, channelId, pro.id), { code: "channel_quota_exceeded" });
});

test("same-owner and repeated transfers skip quota, keep timestamp, and clean any self-subscription", t => {
  const { db, owner, target, channelId } = fixture(t);
  transferChannelOwnership(db, channelId, target.id);
  createChannel(db, target.id, { name: "Legacy over-quota channel", enabled: false });
  db.prepare("INSERT INTO channel_subscriptions(id,user_id,channel_id,color,created_at) VALUES('legacy-self',?,?,'self','2000-01-01')").run(target.id, channelId);
  const before = channelRow(db, channelId);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(transferChannelOwnership(db, channelId, target.id, { actorId: owner.id }), { changed: false, previousOwnerId: target.id, ownerId: target.id });
    assert.deepEqual(channelRow(db, channelId), before);
  }
  assert.equal(findSubscription(db, target.id, channelId), undefined);
});

for (const state of ["queued", "collecting", "writing"]) {
  test(`active ${state} run blocks transfers (also same-owner) and soft deletion`, t => {
    const { db, owner, target, channelId } = fixture(t);
    const runId = createRun(db, channelId);
    if (state !== "queued") transitionRun(db, runId, "collecting");
    if (state === "writing") transitionRun(db, runId, "writing");
    const before = channelRow(db, channelId);
    subscribeChannel(db, target.id, channelId);
    for (const targetId of [target.id, owner.id]) {
      assert.throws(() => transferChannelOwnership(db, channelId, targetId), { code: "channel_has_active_runs", status: 409 });
    }
    assert.throws(() => softDeleteChannel(db, channelId, { ownerId: owner.id }), /该频道有 1 个运行未结束，请等待完成或先取消/);
    assert.deepEqual(channelRow(db, channelId), before);
    assert.ok(findSubscription(db, target.id, channelId));
    transitionRun(db, runId, "cancelled");
    assert.equal(transferChannelOwnership(db, channelId, target.id).changed, true);
  });
}

test("transfer and deletion nest inside write transactions and failures roll back only their savepoint", t => {
  const { db, owner, target, channelId } = fixture(t);
  subscribeChannel(db, target.id, channelId);
  const before = channelRow(db, channelId), subs = subscriptions(db, channelId);
  db.exec("BEGIN IMMEDIATE");
  try {
    transferChannelOwnership(db, channelId, target.id);
    assert.throws(() => softDeleteChannel(db, channelId, { ownerId: owner.id }), { code: "subscriber_read_only", status: 403 });
    assert.equal(db.isTransaction, true);
    softDeleteChannel(db, channelId, { ownerId: target.id });
    assert.ok(channelRow(db, channelId).deleted_at);
  } finally { db.exec("ROLLBACK"); }
  assert.deepEqual(channelRow(db, channelId), before);
  assert.deepEqual(subscriptions(db, channelId), subs);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE channels SET name='outer transaction edit' WHERE id=?").run(channelId);
    assert.throws(() => transferChannelOwnership(db, channelId, "missing"), { code: "target_user_not_found" });
    assert.equal(db.isTransaction, true);
    db.exec("COMMIT");
  } finally { if (db.isTransaction) db.exec("ROLLBACK"); }
  assert.equal(channelRow(db, channelId).name, "outer transaction edit");
  assert.equal(channelRow(db, channelId).user_id, owner.id);
});

test("subscription cleanup failure rolls back the owner update atomically", t => {
  const { db, owner, target, channelId } = fixture(t);
  subscribeChannel(db, target.id, channelId);
  const before = channelRow(db, channelId), subs = subscriptions(db, channelId);
  db.exec("CREATE TRIGGER reject_subscription_cleanup BEFORE DELETE ON channel_subscriptions BEGIN SELECT RAISE(ABORT, 'cleanup rejected'); END");
  assert.throws(() => transferChannelOwnership(db, channelId, target.id), /cleanup rejected/);
  assert.equal(db.isTransaction, false);
  assert.deepEqual(channelRow(db, channelId), before);
  assert.deepEqual(subscriptions(db, channelId), subs);
  assert.equal(channelRow(db, channelId).user_id, owner.id);
});

test("softDeleteChannel reads latest owner across DB connections, preserves historical material, and keeps legacy errors", t => {
  const { db, file, root, owner, target, viewer, channelId } = fixture(t);
  const other = openDatabase(file); t.after(() => other.close());
  const { itemId } = publishedHistory(db, channelId, root);
  subscribeChannel(db, viewer.id, channelId);
  const history = historyRows(db), subs = subscriptions(db, channelId);
  assert.equal(channelRow(db, channelId).user_id, owner.id, "simulate a stale route owner read");
  transferChannelOwnership(other, channelId, target.id);
  assert.throws(() => softDeleteChannel(db, channelId, { ownerId: owner.id }), { code: "subscriber_read_only", status: 403 });
  assert.equal(channelRow(db, channelId).deleted_at, null);
  assert.deepEqual(softDeleteChannel(db, channelId, { ownerId: target.id }), { channelId });
  assert.equal(channelRow(db, channelId).enabled, 0);
  assert.deepEqual(historyRows(db), history);
  assert.deepEqual(subscriptions(db, channelId), subs);
  assert.equal(readFileSync(db.prepare("SELECT content_path FROM items WHERE id=?").get(itemId).content_path, "utf8"), "Original evidence must stay");
  assert.throws(() => softDeleteChannel(db, channelId), { message: "频道已删除", status: 404 });
  assert.throws(() => softDeleteChannel(db, "missing", { ownerId: owner.id }), { message: "频道不存在", status: 404 });
  const adminPrimitive = createChannel(db, owner.id, { name: "Legacy admin delete", enabled: false });
  assert.deepEqual(softDeleteChannel(db, adminPrimitive), { channelId: adminPrimitive });
});

test("concurrent old-owner delete waits for transfer write lock and then rejects the new owner", async t => {
  const { db, file, owner, target, channelId } = fixture(t);
  const gate = new SharedArrayBuffer(4), ready = new Int32Array(gate);
  const dbUrl = new URL("../src/db.mjs", import.meta.url).href;
  const domainUrl = new URL("../src/domain.mjs", import.meta.url).href;
  const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');(async()=>{const {openDatabase}=await import(workerData.dbUrl);const {softDeleteChannel}=await import(workerData.domainUrl);const db=openDatabase(workerData.file);parentPort.postMessage('ready');parentPort.once('message',()=>{Atomics.store(new Int32Array(workerData.gate),0,1);Atomics.notify(new Int32Array(workerData.gate),0);try{const result=softDeleteChannel(db,workerData.channelId,{ownerId:workerData.ownerId});parentPort.postMessage({result});}catch(error){parentPort.postMessage({code:error.code,status:error.status});}finally{db.close();}});})();`, { eval: true, workerData: { file, channelId, ownerId: owner.id, gate, dbUrl, domainUrl } });
  try {
    await once(worker, "message");
    db.exec("BEGIN IMMEDIATE");
    transferChannelOwnership(db, channelId, target.id);
    const reply = once(worker, "message"); worker.postMessage("delete");
    assert.notEqual(Atomics.wait(ready, 0, 0, 4000), "timed-out");
    db.exec("COMMIT");
    assert.deepEqual((await reply)[0], { code: "subscriber_read_only", status: 403 });
    assert.equal(channelRow(db, channelId).user_id, target.id);
    assert.equal(channelRow(db, channelId).deleted_at, null);
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    await worker.terminate();
  }
});
