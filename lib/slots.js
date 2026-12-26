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

// ── 哪些時段還沒有文章 ──
// 排程(cron/tick)、總覽、月曆、主題產文都用這一份,畫面上寫「缺」的,就是排程當天會自動補寫的那幾篇。
// 算法:同一主題當天已經有幾篇(不管狀態)就先抵掉幾個時段,剩下的才算缺。
const DAY_MS = 86400000;
export const WD = ['日', '一', '二', '三', '四', '五', '六'];
export const dayKey = (ts) => tzDate(ts).toISOString().slice(0, 10);                    // 台北日期 YYYY-MM-DD
export const tsOf = (key, time = '00:00') => Date.parse(`${key}T${time}:00+08:00`);
export const fmtDay = (ts) => { const d = tzDate(ts); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WD[d.getUTCDay()]})`; };
export const fmtTs = (ts) => `${fmtDay(ts)} ${tzParts(ts).time}`;                        // 12/25(五) 16:00

// 一個主題從 fromTs 起 days 天內缺文章的時段,由早到晚 [{ ts, key, time }]
export function topicGaps(topic, items, { fromTs = Date.now(), days = 14, limit = Infinity } = {}) {
  const slots = validSlots(topic);
  if (!slots.length) return [];
  const have = {};
  for (const x of items || []) if (x.topicId === topic.id) (have[dayKey(x.scheduledTs)] ||= []).push(tzParts(x.scheduledTs).time);
  const first = tsOf(dayKey(fromTs));
  const out = [];
  for (let d = 0; d < days && out.length < limit; d++) {
    const key = dayKey(first + d * DAY_MS);
    const mine = have[key] || [];
    const today = slots.filter((s) => s.weekday === tzDate(first + d * DAY_MS).getUTCDay());
    let quota = today.length - mine.length;
    const gaps = [];
    for (const s of today) {
      if (quota <= 0) break;
      if (mine.includes(s.time)) continue;
      quota -= 1;
      gaps.push({ ts: tsOf(key, s.time), key, time: s.time });
    }
    out.push(...gaps.filter((g) => g.ts >= fromTs).sort((a, b) => a.ts - b.ts));
  }
  return out.slice(0, limit);
}

// 每天自動發的天氣提醒(手動產的叫「曼谷天氣提醒」,不會取代自動的那一則)
export const isAutoWeather = (x) => !x.topicId && x.topicName === '天氣提醒';

// 從 fromTs 那天起一天一格:當天的貼文 items、缺文章的時段 gaps、今天已經過了時間卻沒文章的 missed、還沒發的天氣 weather。
// 過去的日子只列貼文:每週時段會改,用現在的設定回推以前缺什麼會不準。
export function planDays({ topics, items, weatherDaily, fromTs = Date.now(), days = 14, now = Date.now() }) {
  const first = tsOf(dayKey(fromTs));
  const todayTs = tsOf(dayKey(now));
  const out = Array.from({ length: days }, (_, i) => {
    const ts = first + i * DAY_MS;
    return { key: dayKey(ts), ts, weekday: tzDate(ts).getUTCDay(), isToday: ts === todayTs, isPast: ts < todayTs, items: [], gaps: [], missed: [], weather: null };
  });
  const byKey = new Map(out.map((d) => [d.key, d]));
  for (const x of items || []) byKey.get(dayKey(x.scheduledTs))?.items.push(x);
  for (const topic of topics || []) {
    if (topic.enabled === false) continue;
    for (const g of topicGaps(topic, items, { fromTs: first, days })) {
      const d = byKey.get(g.key);
      if (!d.isPast) d[g.ts < now ? 'missed' : 'gaps'].push({ ...g, topic });
    }
  }
  for (const d of out) {
    d.items.sort((a, b) => a.scheduledTs - b.scheduledTs);
    d.gaps.sort((a, b) => a.ts - b.ts);
    if (weatherDaily?.enabled && /^\d{2}:\d{2}$/.test(weatherDaily.time || '') && !d.isPast && !d.items.some(isAutoWeather)) {
      d.weather = { time: weatherDaily.time, ts: tsOf(d.key, weatherDaily.time) };
    }
  }
  return out;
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
