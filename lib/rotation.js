// 自動寫文怎麼輪流:同一個主題每寫一篇就往下一號,療程、變數、寫法都照這個號碼換。
// 以前的號碼是「星期幾」,同一個主題每週都抽到同一題;每日自動那篇則一直是同一個主題、同一種寫法。
// 純計算,不讀寫資料(給 cron/tick 用)。
import { isOpen, openDims, dimsOf } from './open-products.js';
import { dayKey, tzDate, tsOf, validSlots } from './slots.js';

const DAY_MS = 86400000;

// 找一個與 total 互質、約 0.618×total 的步長:照號碼跳著取,每個都輪得到,而且前後兩篇差很多
function pickStride(total) {
  if (total <= 2) return 1;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const base = Math.max(2, Math.round(total * 0.6180339887));
  for (let k = 0; k < total; k++) {
    const up = base + k; if (up < total && gcd(up, total) === 1) return up;
    const dn = base - k; if (dn > 1 && gcd(dn, total) === 1) return dn;
  }
  return 1;
}

// 區分變數交叉組合,取第 n 組:每個維度各自輪,前後兩篇的每個維度都會換。
// 第 k 個維度每輪完一圈就多跳過 k 個,維度之間的搭配才不會固定
function crossCombo(dims, n) {
  const values = dims.map(({ values: v }, k) => v[((n + Math.floor(n / v.length) * k) * pickStride(v.length)) % v.length]);
  return { label: dims.map((d) => d.label).join('×'), value: values.filter(Boolean).join(' · ') };
}

// 提示詞裡用 ①②③ 列出來的切角。主題沒有設區分變數時拿來輪流,不然 AI 每次都自己挑同一個
const anglesOf = (prompt) => (String(prompt || '').match(/[①-⑳][^①-⑳。]+/g) || []).map((s) => s.slice(1).trim()).filter(Boolean);

// 主題有綁療程時,第 n 號帶哪一個(★ 出現次數是 3 倍),整理成給 AI 看的說明
function treatmentContext(topic, products, n) {
  const list = (topic.treatments || []).map((name) => products.find((p) => p.name === name)).filter((p) => p && isOpen(p))
    .flatMap((p) => Array(topic.starred?.includes(p.name) ? 3 : 1).fill(p));
  if (!list.length) return '';
  const p = list[(n * pickStride(list.length)) % list.length];
  const inj = topic.inject || {};
  return [
    inj.name !== false && `療程名稱:${p.name}`,
    inj.price !== false && p.promo_offer && `價格優惠:${p.promo_offer}`,
    p.features && `特點:${p.features}`,
    inj.imageFocus !== false && p.image_focus && `強化圖片方向:${p.image_focus}`,
  ].filter(Boolean).join('\n');
}

// 這個主題接下來是第幾號。號碼記在每一篇的 seq;以前的文章沒有記,就從已經有的篇數接著算
export function nextSeq(items, topicId) {
  const mine = items.filter((x) => x.topicId === topicId);
  return mine.reduce((max, x) => Math.max(max, (Number(x.seq) || 0) + 1), mine.length);
}

// 第 n 號要寫什麼(直接展開給 writePost)。變數裡沒開放的療程不拿來寫
export function recipeFor(topic, products, check, n) {
  const own = openDims(dimsOf(topic), check);
  const combo = crossCombo(own.length ? own : openDims([{ label: '切角', values: anglesOf(topic.prompt) }], check), n);
  return { variant: n, treatmentContext: treatmentContext(topic, products, n), varLabel: combo.label, variableValue: combo.value };
}

// 一篇的開頭,盡量停在標點:切在字詞中間的話,AI 會接著那半個詞亂寫。用 [...字串] 切才不會把表情符號切成一半
const opening = (text, chars) => {
  const all = [...String(text || '').replace(/\s+/g, ' ').trim()];
  const head = all.slice(0, chars).join('');
  const cut = all.length > chars ? head.search(/[,。!?、,!?][^,。!?、,!?]*$/) : -1;
  return cut > chars / 2 ? head.slice(0, cut) : head;
};

// 時間最接近的幾篇的開頭,給 AI 看「這些已經寫過」。isMine:哪些算同一類。
// 提到沒開放療程的舊文不放,免得 AI 照著寫
export function recentOpenings(items, isMine, whenTs, check, { mine = 5, others = 3, chars = 45 } = {}) {
  const left = { true: mine, false: others };
  const out = [];
  const dist = (x) => Math.abs((x.scheduledTs || 0) - whenTs);
  for (const x of items.filter((i) => i.status !== 'failed').sort((a, b) => dist(a) - dist(b))) {
    if (!left.true && !left.false) break;
    const same = !!isMine(x);
    if (!left[same]) continue;
    const text = opening(x.text, chars);
    if (!text || check(text).length) continue;
    left[same] -= 1;
    out.push(text);
  }
  return out;
}

// ── 每日自動那一篇寫哪個主題 ──
const DAILY_REST_DAYS = 5;   // 寫過的主題至少休息這麼多天
// 主題名稱有寫月份的(例:12月促銷文)只在那個月挑
const monthOf = (name) => Number((String(name).match(/(?:^|\D)(1[0-2]|[1-9])\s*月/) || [])[1]) || 0;

// 依序看:今天沒有這個主題的文章 → 最近幾天的每日自動沒寫過 → 昨天和明天也沒有 → 平均瀏覽高 → 最久沒寫。
// 前面的條件分不出高下才看後面的,所以條件都不符合時還是挑得出一個。
//   avg:{ 主題 id: 每篇平均瀏覽 },沒有資料的主題當成一般水準,才有機會輪到
export function chooseDailyTopic({ topics, items, avg = {}, now = Date.now() }) {
  const today = dayKey(now);
  const month = tzDate(now).getUTCMonth() + 1;
  const pool = topics.filter((t) => t.enabled !== false && t.name && [0, month].includes(monthOf(t.name)));
  const on = (key) => new Set(items.filter((x) => dayKey(x.scheduledTs || 0) === key).map((x) => x.topicId));
  const [busy, yesterday, tomorrow] = [0, -1, 1].map((d) => on(dayKey(now + d * DAY_MS)));
  const nextWeekday = tzDate(now + DAY_MS).getUTCDay();   // 明天的時段多半還沒寫,看每週時段才知道
  const near = (t) => yesterday.has(t.id) || tomorrow.has(t.id) || validSlots(t).some((s) => s.weekday === nextWeekday);
  const last = {};
  for (const x of items) if (String(x.id).startsWith('auto-')) last[x.topicId] = Math.max(last[x.topicId] || 0, x.scheduledTs || 0);
  const lastOf = (t) => last[t.id] || 0;
  const restedFrom = tsOf(today) - DAILY_REST_DAYS * DAY_MS;   // 這之後寫過的還在休息
  const known = Object.values(avg);
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const rank = (t) => {
    const rested = lastOf(t) < restedFrom;
    return [busy.has(t.id) ? 1 : 0, rested ? 0 : 1, near(t) ? 1 : 0, rested ? -(avg[t.id] ?? mean) : 0, lastOf(t)];
  };
  const cmp = (a, b) => { const i = a.r.findIndex((v, k) => v !== b.r[k]); return i < 0 ? 0 : a.r[i] - b.r[i]; };
  return pool.map((t) => ({ t, r: rank(t) })).sort(cmp)[0]?.t || null;
}
