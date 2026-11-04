// 排程時段的共用規則:一律用台北時間判斷。
// 硬規則:同一主題的同一個時段(同週幾+同時間+同一天)只能有一篇,撞到就往後面的日期排。
export const TZ_MIN = 8 * 60;

// 用 getUTC* 讀 = 台北時間
export const tzDate = (ts) => new Date(Number(ts) + TZ_MIN * 60000);
export const tzParts = (ts) => {
  const d = tzDate(ts);
  return { weekday: d.getUTCDay(), time: d.toISOString().slice(11, 16) };
};
// 台北某一天的 hh:mm 對應的真實時間戳
export const tzTsOn = (d, hh, mm) =>
  Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh || 0, mm || 0) - TZ_MIN * 60000;

export const validSlots = (topic) =>
  (topic?.schedule || []).filter((s) => /^\d{2}:\d{2}$/.test(s.time || ''));

// 佔用鍵:同主題同時間點只能一篇
export const slotKey = (topicId, ts) => `${topicId || ''}@${Number(ts)}`;

// 既有佇列的佔用表(已發、待發都算佔位,避免重複)
export function occupiedSet(items) {
  const set = new Set();
  for (const x of items || []) {
    if (x?.status === 'canceled') continue;
    set.add(slotKey(x.topicId, x.scheduledTs));
  }
  return set;
}

// 這個時間點是否落在主題的指定時段上
export function isOnSlot(slots, ts) {
  const p = tzParts(ts);
  return slots.some((sl) => sl.weekday === p.weekday && sl.time === p.time);
}

// 從 fromTs(含)起往後找第一個「沒被佔用」的指定時段。找不到回 null。
export function nextFreeSlot(slots, fromTs, taken, topicId, maxDays = 400) {
  if (!slots.length) return null;
  const byDay = {};
  for (const sl of slots) (byDay[sl.weekday] = byDay[sl.weekday] || []).push(sl.time);
  for (const k of Object.keys(byDay)) byDay[k].sort();

  const cur = tzDate(fromTs);
  cur.setUTCHours(0, 0, 0, 0);
  for (let d = 0; d < maxDays; d++) {
    for (const tm of (byDay[cur.getUTCDay()] || [])) {
      const [hh, mm] = tm.split(':').map(Number);
      const ts = tzTsOn(cur, hh, mm);
      if (ts < fromTs) continue;
      if (!taken.has(slotKey(topicId, ts))) return ts;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return null;
}
