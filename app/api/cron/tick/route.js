// 綜合 cron:①發送到期的排程貼文 ②若開啟「每日自動產文」且今日未產,依近期成效最佳主題產 1 篇並排入佇列
// 外部 cron 每 10 分鐘打這裡(GET);前端也可 POST 手動觸發。一輪只發 1 則,避免多篇擠在同一分鐘。
import { NextResponse } from 'next/server';
import {
  getThreadsCreds, publishThreads, appendPostLog, readPostLog,
  readQueue, writeQueue, readSettings, writeSettings, readTopics, readCanonicalProfile,
  readWeekly, maybeRefreshThreadsToken,
} from '@/lib/threads.js';
import { writePost } from '@/lib/post-writer.js';
import { makeWeatherPost } from '@/lib/weather.js';
import { medicalClinicProfile } from '@/lib/verticals.js';

// 區分變數交叉組合(與前端一致)
function activeDimsOf(topic) {
  if (topic?.activeDims?.length) return topic.activeDims;
  if (topic?.variables?.length) return [{ label: topic.varLabel || '對象', values: topic.variables }];
  return [];
}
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
function crossCombo(dims, idx) {
  if (!dims.length) return { label: '', value: '' };
  const total = dims.reduce((a, d) => a * Math.max(1, (d.values || []).length), 1);
  const stride = pickStride(total);
  let rem = ((((idx * stride) % total) + total) % total);
  const labels = [], values = [];
  for (const d of dims) { const len = Math.max(1, (d.values || []).length); const vi = rem % len; rem = Math.floor(rem / len); labels.push(d.label); values.push((d.values || [])[vi]); }
  return { label: labels.join('×'), value: values.filter(Boolean).join(' · ') };
}

// 依主題綁定的療程排出取用清單(★=3倍),再依 seed 取一個 + 組 context(與前端一致)
function weeklyTreatmentContext(topic, products, seed) {
  const names = topic?.treatments || []; const starred = topic?.starred || [];
  const prods = names.map((n) => products.find((p) => p.name === n)).filter((p) => p && p.include_in_image_gen !== false);
  if (!prods.length) return '';
  const list = []; for (const p of prods) { const w = starred.includes(p.name) ? 3 : 1; for (let k = 0; k < w; k++) list.push(p); }
  const p = list[seed % list.length]; if (!p) return '';
  const inj = topic.inject || {}; const parts = [];
  if (inj.name !== false) parts.push(`療程名稱:${p.name}`);
  if (inj.price !== false && p.promo_offer) parts.push(`價格優惠:${p.promo_offer}`);
  if (p.features) parts.push(`特點:${p.features}`);
  if (inj.imageFocus !== false && p.image_focus) parts.push(`強化圖片方向:${p.image_focus}`);
  return parts.join('\n');
}

export const runtime = 'nodejs';

// 排程時間一律用台北時區計算(Vercel 伺服器跑 UTC,直接用 getHours/setHours 會差 8 小時)
const TZ_MIN = 8 * 60;
const tzNow = () => new Date(Date.now() + TZ_MIN * 60000);   // 用 getUTC* 讀 = 台北時間
const tzKey = (d) => `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
const tzTs = (d, hh, mm) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh || 0, mm || 0) - TZ_MIN * 60000;
export const maxDuration = 300;

const BASE = 'https://graph.threads.net/v1.0';
// ── 發文節奏 ──
// 正常:一輪只發 1 則,其餘留給下一輪(排程每 10 分鐘跑一次),不會好幾篇擠在同一分鐘發。
// 補發:距上一輪超過 90 分鐘,代表外部排程沒準時跑、貼文積壓了,這一輪最多補 4 則、每則間隔 70 秒。
const CATCHUP_AFTER_MS = 90 * 60000;
const CATCHUP_MAX = 4;
const POST_SPACING_MS = 70000;
// 函式上限 300 秒:產文最多用到 150 秒,超過就留給下一輪接著做;發文要在 240 秒前收尾
const MATERIALIZE_BUDGET_MS = 150000;
const RUN_BUDGET_MS = 240000;
const LOCK_TTL_MS = 6 * 60000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 設定一律「重讀 → 只改指定欄位 → 寫回」,不拿幾分鐘前讀到的舊內容整份蓋回去
async function patchSettings(patch) { const cur = await readSettings(); await writeSettings({ ...cur, ...patch }); }
// 到期待發的,最早排的在前
const dueOf = (items, now) => items
  .filter((x) => x.status === 'pending' && (x.scheduledTs || 0) <= now)
  .sort((a, b) => (a.scheduledTs || 0) - (b.scheduledTs || 0));

async function insightsEngagement(mediaId, token) {
  try {
    const qs = new URLSearchParams({ metric: 'likes,replies,reposts,quotes', access_token: token }).toString();
    const r = await fetch(`${BASE}/${mediaId}/insights?${qs}`);
    const d = await r.json();
    let sum = 0; for (const m of (d.data || [])) sum += Number(m?.values?.[0]?.value ?? m?.total_value?.value ?? 0) || 0;
    return sum;
  } catch (_) { return 0; }
}

// 挑「效果最好的主題」:有 insights 用近30天互動最高的 topicName;否則挑最久沒用到的 enabled 主題
async function pickTopic(topics, token) {
  const enabled = topics.filter((t) => t.enabled !== false && t.name);
  if (enabled.length === 0) return null;
  const log = (await readPostLog()).filter((e) => (e.ts || 0) >= Date.now() - 30 * 86400000);
  if (token && log.length) {
    const recent = log.slice(0, 40);
    const byTopic = {};
    for (let i = 0; i < recent.length; i += 5) {
      const chunk = recent.slice(i, i + 5);
      const eng = await Promise.all(chunk.map((e) => e.mediaId ? insightsEngagement(e.mediaId, token) : Promise.resolve(0)));
      chunk.forEach((e, j) => { const k = e.topicName || ''; byTopic[k] = (byTopic[k] || 0) + eng[j]; });
    }
    const best = Object.entries(byTopic).sort((a, b) => b[1] - a[1])[0]?.[0];
    const match = enabled.find((t) => t.name === best);
    if (match) return match;
  }
  // fallback:挑最久沒在 log 出現過的(輪替求多元)
  const lastUsed = {};
  for (const e of (await readPostLog())) { const k = e.topicName; if (k && !(k in lastUsed)) lastUsed[k] = e.ts || 0; }
  return enabled.slice().sort((a, b) => (lastUsed[a.name] || 0) - (lastUsed[b.name] || 0))[0];
}

async function run() {
  const t0 = Date.now();
  const out = { posted: 0, failed: 0, remaining: 0, autoGenerated: false, autoTopic: '', tokenRefresh: null };

  // 上鎖:補發時一輪可能跑好幾分鐘,別讓另一輪同時進來把同一則發兩次
  const s0 = await readSettings();
  if (t0 - (s0.tickLockTs || 0) < LOCK_TTL_MS) return { ...out, skipped: '上一輪還在跑' };
  const sinceLast = t0 - (s0.lastTickTs || 0);
  await writeSettings({ ...s0, tickLockTs: t0 });
  try {
    return await runLocked(t0, sinceLast, out);
  } finally {
    try { await patchSettings({ tickLockTs: 0, lastTickTs: t0 }); } catch (_) {}
  }
}

async function runLocked(t0, sinceLast, out) {
  // ⓪ token 自動續期(剩 <10 天就換新的,永不因過期而斷)
  try { out.tokenRefresh = await maybeRefreshThreadsToken(); } catch (e) { out.tokenRefresh = { refreshed: false, error: String(e.message).slice(0, 200) }; }

  const { token, ok } = await getThreadsCreds();
  if (!ok) return { ...out, error: 'Threads 未設定' };

  // ⓪-2 每週排程 → 今天的時段materialize成佇列(每天一次)。排程設在各「主題」上(topic.schedule)。
  try {
    const s2 = await readSettings();
    const today = tzNow();
    const dateKey = tzKey(today);
    if (s2.lastWeeklyDate !== dateKey) {
      const dow = today.getUTCDay();
      const topics = await readTopics();
      // 今天佇列裡已經有的(含手動送排程、已發),用來避免同一主題同一天重複
      const existing = await readQueue();
      const dayStart = tzTs(today, 0, 0);
      const dayEnd = dayStart + 86400000;
      const sameDay = existing.filter((x) => (x.scheduledTs || 0) >= dayStart && (x.scheduledTs || 0) < dayEnd);
      const hhmmTz = (ts) => new Date(ts + TZ_MIN * 60000).toISOString().slice(11, 16);
      // 收集今天要發的 (topic, time);已經有同主題的貼文就不再重複排
      const due = [];
      for (const topic of topics) {
        if (topic.enabled === false) continue;
        const slots = (topic.schedule || []).filter((s) => s.weekday === dow && /^\d{2}:\d{2}$/.test(s.time || ''));
        if (!slots.length) continue;
        const mine = sameDay.filter((x) => x.topicId === topic.id);
        // 當天該主題已有的則數 >= 排定時段數 → 整個略過(例如使用者已手動排了)
        let quota = slots.length - mine.length;
        if (quota <= 0) continue;
        for (const slot of slots) {
          if (quota <= 0) break;
          if (mine.some((x) => hhmmTz(x.scheduledTs) === slot.time)) continue; // 同時段已有,跳過
          due.push({ topic, time: slot.time });
          quota--;
        }
      }
      let made = 0;
      let unfinished = false;
      if (due.length) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        const products = prof.products || [];
        let seed = 0;
        for (const { topic, time } of due) {
          // 產文比以前慢(新模型、超字數還會重寫一次),一輪做不完就留給下一輪接著做,不要整輪逾時白做
          if (Date.now() - t0 > MATERIALIZE_BUDGET_MS) { unfinished = true; break; }
          const [hh, mm] = String(time).split(':').map(Number);
          const whenTs = tzTs(today, hh === undefined ? 12 : hh, mm);
          const id = `wk-${dateKey}-${topic.id}-${time.replace(':', '')}`;
          try {
            const tc = weeklyTreatmentContext(topic, products, dow + seed);
            const combo = crossCombo(activeDimsOf(topic), dow + seed);
            const text = await writePost({ type: topic.type, topicName: topic.name, prompt: topic.prompt, brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic, variant: dow + seed, treatmentContext: tc, culture: !!topic.culture, varLabel: combo.label, variableValue: combo.value });
            if (text) {
              // 產完才重讀佇列、只加這一則:產文那十幾秒內使用者新排的,不會被舊資料蓋掉
              const latest = await readQueue();
              if (!latest.some((x) => x.id === id)) {
                latest.push({ id, text, topicId: topic.id, topicName: topic.name, type: topic.type, scheduledTs: whenTs, status: 'pending', mediaId: '', permalink: '', error: '', auto: true });
                await writeQueue(latest);
                made++;
              }
            }
          } catch (e) { unfinished = true; out.weeklyError = String(e.message).slice(0, 200); }
          seed++;
        }
      }
      // 全部做完才記「今天做過了」;沒做完的下一輪接著補(已產的會被上面的同時段檢查跳過)
      if (!unfinished) await patchSettings({ lastWeeklyDate: dateKey });
      out.weeklyMaterialized = made;
      if (unfinished) out.weeklyUnfinished = true;
    }
  } catch (e) { out.weeklyError = String(e.message).slice(0, 200); }

  // ⓪-3 每日定時天氣提醒:到指定時間、當天未發 → 抓「當下天氣」產文並排入(當天發)
  try {
    const s3 = await readSettings();
    const wd = s3.weatherDaily;
    if (wd && wd.enabled && /^\d{2}:\d{2}$/.test(wd.time || '')) {
      const today = tzNow();
      const dateKey = tzKey(today);
      const [hh, mm] = wd.time.split(':').map(Number);
      const dueMin = (hh || 0) * 60 + (mm || 0);
      const nowMin = today.getUTCHours() * 60 + today.getUTCMinutes();
      if (s3.lastWeatherDate !== dateKey && nowMin >= dueMin) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        const { text } = await makeWeatherPost({ brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic });
        if (text) {
          const items0 = await readQueue();
          if (!items0.some((x) => x.id === `wx-${dateKey}`)) {
            items0.push({ id: `wx-${dateKey}`, text, topicId: '', topicName: '天氣提醒', type: 'text', scheduledTs: Date.now(), status: 'pending', mediaId: '', permalink: '', error: '', auto: true });
            await writeQueue(items0);
          }
        }
        await patchSettings({ lastWeatherDate: dateKey });
        out.weatherPosted = !!text;
      }
    }
  } catch (e) { out.weatherError = String(e.message).slice(0, 200); }

  // ① 發送到期:一則一則來。每則都重讀佇列再挑、發完只改那一則,不拿舊資料整份寫回
  const catchup = sinceLast > CATCHUP_AFTER_MS;
  const maxThisRun = catchup ? CATCHUP_MAX : 1;
  out.mode = catchup ? 'catchup' : 'normal';
  for (let n = 0; n < maxThisRun; n++) {
    if (n > 0) {
      if (!dueOf(await readQueue(), Date.now()).length) break;
      if (Date.now() - t0 + POST_SPACING_MS > RUN_BUDGET_MS) break;
      await sleep(POST_SPACING_MS);
    }
    const it = dueOf(await readQueue(), Date.now())[0];
    if (!it) break;
    let patch;
    try {
      const { mediaId, permalink } = await publishThreads(it.text, it.imageUrl || '');
      patch = { status: 'posted', mediaId, permalink, postedTs: Date.now(), error: '' };
      out.posted++;
    } catch (e) { patch = { status: 'failed', error: String(e.message).slice(0, 200) }; out.failed++; }
    // 狀態一定要寫回去:沒寫成功的話下一輪會把同一則再發一次,所以失敗就重試
    for (let k = 0; k < 3; k++) {
      try {
        const latest = await readQueue();
        await writeQueue(latest.map((x) => (x.id === it.id ? { ...x, ...patch } : x)));
        break;
      } catch (e) { out.queueWriteError = String(e.message).slice(0, 200); await sleep(1500); }
    }
    if (patch.status === 'posted') {
      try { await appendPostLog({ ts: patch.postedTs, mediaId: patch.mediaId, permalink: patch.permalink, topicId: it.topicId, topicName: it.topicName, type: it.type, textPreview: (it.text || '').slice(0, 60) }); } catch (_) {}
    }
  }

  // ② 每日自動產文
  const now = Date.now();
  const s = await readSettings();
  if (s.dailyAuto && (now - (s.lastAutoTs || 0)) >= 20 * 3600 * 1000 && now - t0 < RUN_BUDGET_MS) {
    try {
      const topics = await readTopics();
      const topic = await pickTopic(topics, token);
      if (topic) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        const combo = crossCombo(activeDimsOf(topic), Math.floor(now / 86400000));
        const text = await writePost({ type: topic.type, topicName: topic.name, prompt: topic.prompt, brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic, culture: !!topic.culture, varLabel: combo.label, variableValue: combo.value });
        if (text) {
          const q = await readQueue();
          q.push({ id: `auto-${now}`, text, topicId: topic.id || '', topicName: topic.name, type: topic.type, scheduledTs: now, status: 'pending', mediaId: '', permalink: '', error: '', auto: true });
          await writeQueue(q);
          await patchSettings({ lastAutoTs: now });
          out.autoGenerated = true; out.autoTopic = topic.name;
        }
      }
    } catch (e) { out.autoError = String(e.message).slice(0, 200); }
  }

  out.remaining = (await readQueue()).filter((x) => x.status === 'pending').length;
  return out;
}

export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get('authorization') || '';
    if (auth !== `Bearer ${secret}`) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try { return NextResponse.json(await run()); } catch (e) { return NextResponse.json({ error: e.message }, { status: 500 }); }
}
export async function POST() {
  try { return NextResponse.json(await run()); } catch (e) { return NextResponse.json({ error: e.message }, { status: 500 }); }
}
