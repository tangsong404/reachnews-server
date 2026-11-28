import { createRun, transitionRun } from "./domain.mjs";
import { pauseUnavailableCollectorChannels } from "./collector-skills.mjs";

export function scheduleKey(date = new Date(), timeZone = "Asia/Shanghai") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return { day: map.weekday.toLowerCase(), time: `${map.hour}:${map.minute}` };
}
export function isDue(schedule, date = new Date(), timeZone = "Asia/Shanghai") {
  const { day, time } = scheduleKey(date, timeZone);
  return Array.isArray(schedule?.[day]) && schedule[day].includes(time);
}
export function dueChannels(db, date = new Date(), timeZone = "Asia/Shanghai") {
  pauseUnavailableCollectorChannels(db);
  const { day, time } = scheduleKey(date, timeZone);
  // 软删除的频道不再参与调度。
  // 公开频道由创建者这一份配置统一调度：订阅者数量不产生额外运行，服务端只产出一期日报。
  return db.prepare("SELECT * FROM channels WHERE enabled=1 AND deleted_at IS NULL").all().filter(channel => {
    try { const schedule = JSON.parse(channel.schedule_json); return Array.isArray(schedule?.[day]) && schedule[day].includes(time); } catch { return false; }
  });
}
/**
 * 把当前到点的频道入队。
 *
 * 「同分钟是否已入队」与 createRun 放在同一个写事务里：多实例或重入时
 * 先查后写会各入一个，事务保证只有一个成功。
 */
export function enqueueDue(db, date = new Date(), timeZone = "Asia/Shanghai") {
  const minute = new Date(date); minute.setSeconds(0, 0);
  const from = minute.toISOString();
  const to = new Date(minute.getTime() + 60_000).toISOString();
  const due = dueChannels(db, date, timeZone);
  if (!due.length) return [];

  const created = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const channel of due) {
      const existing = db.prepare("SELECT id FROM runs WHERE channel_id=? AND trigger='schedule' AND created_at>=? AND created_at<? LIMIT 1").get(channel.id, from, to);
      if (existing) continue;
      created.push(createRun(db, channel.id, "schedule"));
    }
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
    throw error;
  }
  return created;
}
export function markMissed(db, runId, reason = "queue-timeout") { transitionRun(db, runId, "missed", reason); }
