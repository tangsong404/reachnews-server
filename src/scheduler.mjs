import { createRun, transitionRun } from "./domain.mjs";

export function scheduleKey(date = new Date(), timeZone = "Asia/Shanghai") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return { day: map.weekday.toLowerCase(), time: `${map.hour}:${map.minute}` };
}
export function isDue(schedule, date = new Date()) {
  const { day, time } = scheduleKey(date);
  return Array.isArray(schedule?.[day]) && schedule[day].includes(time);
}
export function dueChannels(db, date = new Date()) {
  const { day, time } = scheduleKey(date);
  return db.prepare("SELECT * FROM channels WHERE enabled=1").all().filter(channel => {
    try { const schedule = JSON.parse(channel.schedule_json); return Array.isArray(schedule?.[day]) && schedule[day].includes(time); } catch { return false; }
  });
}
export function enqueueDue(db, date = new Date()) {
  const minute = new Date(date); minute.setSeconds(0, 0);
  return dueChannels(db, date).flatMap(channel => {
    const existing = db.prepare("SELECT id FROM runs WHERE channel_id=? AND trigger='schedule' AND created_at>=? AND created_at<? LIMIT 1").get(channel.id, minute.toISOString(), new Date(minute.getTime() + 60_000).toISOString());
    return existing ? [] : [createRun(db, channel.id, "schedule")];
  });
}
export function markMissed(db, runId, reason = "queue-timeout") { transitionRun(db, runId, "missed", reason); }
