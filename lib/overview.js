// 總覽頁的計算:每個主題哪天有文章、哪天缺,有什麼要處理,各療程寫了幾篇。
// 純計算,不讀寫資料(資料由 app/page.jsx 讀好傳進來)。
import { tzParts, tzDate, validSlots, isAutoWeather, fmtDay } from './slots.js';
import { openProducts, mentionsProduct, topicIssues } from './open-products.js';

const DAY_MS = 86400000;
const isWeather = (x) => !x.topicId && /天氣提醒$/.test(x.topicName || '');
const quote = (names) => names.map((n) => `「${n}」`).join('、');

// 發文格子表:一列一個主題、一欄一天。缺最多的主題排最前面。
//   cells[日期] = [{ kind: posted|pending|failed|gap|missed|auto, time, ts, item }]
export function topicRows({ topics, days }) {
  const row = (id, topic, pick) => {
    const cells = {}; let gaps = 0; let have = 0;
    for (const d of days) {
      const list = pick(d).sort((a, b) => a.ts - b.ts);
      cells[d.key] = list;
      gaps += list.filter((e) => e.kind === 'gap').length;
      have += list.filter((e) => e.kind === 'posted' || e.kind === 'pending').length;
    }
    return { id, topic, cells, gaps, have };
  };
  const entry = (x) => ({ kind: x.status, time: tzParts(x.scheduledTs).time, ts: x.scheduledTs, item: x });

  const rows = (topics || [])
    .filter((t) => t.enabled !== false && validSlots(t).length)
    .map((t) => row(t.id, t, (d) => [
      ...d.items.filter((x) => x.topicId === t.id).map(entry),
      ...d.gaps.filter((g) => g.topic.id === t.id).map((g) => ({ kind: 'gap', time: g.time, ts: g.ts })),
      ...d.missed.filter((g) => g.topic.id === t.id).map((g) => ({ kind: 'missed', time: g.time, ts: g.ts })),
    ]))
    .sort((a, b) => b.gaps - a.gaps);

  // 不屬於上面任何一列的貼文也要看得到,不然會以為那天沒東西
  const listed = new Set(rows.map((r) => r.id));
  const weather = row('weather', { name: '天氣提醒' }, (d) => [
    ...d.items.filter(isWeather).map(entry),
    ...(d.weather ? [{ kind: 'auto', time: d.weather.time, ts: d.weather.ts }] : []),
  ]);
  const other = row('other', { name: '其他貼文' }, (d) => d.items.filter((x) => !isWeather(x) && !listed.has(x.topicId)).map(entry));
  const filled = (r) => Object.values(r.cells).some((c) => c.length);
  return { rows, extra: [weather, other].filter(filled) };
}

// 各開放療程寫了幾篇:近 30 天已發、現在待發、有幾個主題會寫到它。寫最少的排最前面。
export function productRows({ products, topics, items, now = Date.now() }) {
  const since = now - 30 * DAY_MS;
  const recent = (items || []).filter((x) => x.status === 'pending' || (x.status === 'posted' && x.scheduledTs >= since));
  const active = (topics || []).filter((t) => t.enabled !== false && !t.culture && validSlots(t).length);
  return openProducts(products).map((p) => {
    const mine = recent.filter((x) => mentionsProduct(p, x.text));
    return {
      name: p.name,
      posted: mine.filter((x) => x.status === 'posted').length,
      pending: mine.filter((x) => x.status === 'pending').length,
      topics: active.filter((t) => (t.treatments || []).includes(p.name) || mentionsProduct(p, [t.prompt, ...(t.activeDims || []).flatMap((d) => d.values || [])].join('\n'))),
    };
  }).sort((a, b) => (a.posted + a.pending) - (b.posted + b.pending));
}

// 需要處理的事,重要的在前。每件都附上去哪裡處理。
export function findIssues({ topics, items, days, rows, products, check, now = Date.now() }) {
  const out = [];
  const topicHref = (id) => `/post?topic=${encodeURIComponent(id)}`;
  const enabled = (topics || []).filter((t) => t.enabled !== false);

  if (check) {
    const bad = (items || []).filter((x) => x.status === 'pending' && check(x.text).length);
    if (bad.length) out.push({ key: 'pending', tone: 'stop', text: `${bad.length} 篇待發文章提到沒開放的項目,時間到了會被擋下、不會發出去。`, action: '去修改', href: '/schedule?view=queue&show=blocked' });

    for (const t of enabled) {
      const is = topicIssues(t, check);
      if (!is.any) continue;
      const parts = [];
      if (is.values.length) parts.push(`有 ${is.values.length} 個變數沒開放(${is.values.slice(0, 4).join('、')}${is.values.length > 4 ? '…' : ''})`);
      if (is.prompt.length) parts.push(`提示詞提到${quote(is.prompt.map((h) => h.term))}`);
      if (is.name.length) parts.push('主題名稱就是沒開放的項目,寫不出文章');
      out.push({ key: `topic-${t.id}`, tone: 'stop', text: `主題「${t.name}」${parts.join(',')}。`, action: '去修正', href: topicHref(t.id) });
    }
  }

  const failed = (items || []).filter((x) => x.status === 'failed' && x.scheduledTs >= now - 7 * DAY_MS);
  if (failed.length) out.push({ key: 'failed', tone: 'stop', text: `近 7 天有 ${failed.length} 篇沒發出去。`, action: '去看原因', href: '/schedule?view=queue&show=failed' });

  for (const r of rows || []) {
    // 主題名稱寫了月份,卻還排在別的月份(「12月促銷文」排到一月)
    const m = /(?:^|\D)(1[0-2]|[1-9])\s*月/.exec(r.topic.name || '');
    if (m) {
      const off = (days || []).filter((d) => !d.isPast && r.cells[d.key].some((e) => e.kind === 'gap' || e.kind === 'pending') && tzDate(d.ts).getUTCMonth() + 1 !== Number(m[1]));
      if (off.length) out.push({ key: `month-${r.id}`, tone: 'warn', text: `「${r.topic.name}」從 ${fmtDay(off[0].ts)} 起還排著時段,會繼續寫 ${m[1]} 月的內容。`, action: '改主題或時段', href: topicHref(r.id) });
    }
    if (r.topic.type === 'image' && r.gaps) out.push({ key: `image-${r.id}`, tone: 'warn', text: `「${r.topic.name}」要附圖,但當天自動寫的文章不會有圖。缺的 ${r.gaps} 篇要先補好。`, action: `補 ${r.gaps} 篇`, href: `/post?tab=produce&topic=${encodeURIComponent(r.id)}` });
  }

  // 有開放卻沒人寫的療程:沒有主題會寫到的去綁定,有主題的直接去產文
  const cold = products.filter((p) => !p.posted && !p.pending);
  const orphan = cold.filter((p) => !p.topics.length);
  if (orphan.length) out.push({ key: 'orphan', tone: 'warn', text: `${quote(orphan.map((p) => p.name))}有開放,但沒有主題會寫到,近 30 天也沒有文章。`, action: '去綁定主題', href: '/post' });
  for (const p of cold.filter((x) => x.topics.length)) out.push({ key: `cold-${p.name}`, tone: 'warn', text: `「${p.name}」近 30 天沒有文章。主題${quote(p.topics.slice(0, 3).map((t) => t.name))}會寫到它。`, action: '去產文', href: `/post?tab=produce&topic=${encodeURIComponent(p.topics[0].id)}` });

  const idle = enabled.filter((t) => !validSlots(t).length);
  if (idle.length) out.push({ key: 'idle', tone: 'info', text: `${quote(idle.map((t) => t.name))}沒有排時段,不會自動發。`, action: '去排時段', href: '/schedule' });
  return out;
}

// 下一則要發的(天氣是當天現寫的,不算在內)
export const nextPending = (items) => (items || []).filter((x) => x.status === 'pending' && !isAutoWeather(x)).sort((a, b) => a.scheduledTs - b.scheduledTs)[0] || null;
