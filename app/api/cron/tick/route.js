// 綜合 cron:①發送到期的排程貼文 ②若開啟「每日自動產文」且今日未產,依近期成效最佳主題產 1 篇並排入佇列
// 排程每 10~15 分鐘打這裡(GET 或 POST 都可以,都要帶排程密鑰,見檔尾的 cronGate)。一輪只發 1 則,避免多篇擠在同一分鐘。
import { NextResponse } from 'next/server';
import {
  getThreadsCreds, publishThreads, appendPostLog, readPostLog,
  readQueue, writeQueue, readSettings, writeSettings, readTopics, readCanonicalProfile,
  readWeekly, maybeRefreshThreadsToken, readProducts,
} from '@/lib/threads.js';
import { writePost } from '@/lib/post-writer.js';
import { makeWeatherPost } from '@/lib/weather.js';
import { medicalClinicProfile } from '@/lib/verticals.js';
import { isOpen, makeProductCheck, openDims } from '@/lib/open-products.js';
import { topicGaps } from '@/lib/slots.js';
import { AUTH_REQUIRED, safeEqual } from '@/lib/site-auth.js';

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
  const prods = names.map((n) => products.find((p) => p.name === n)).filter((p) => p && isOpen(p));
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
export const dynamic = 'force-dynamic';   // 每次呼叫都要真的執行,不能被當成靜態結果快取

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
// 函式上限 300 秒:產文最多用到 150 秒,超過就留給下一輪接著做;
// 發一則最久要 40 幾秒(等 Threads 處理,見 lib/threads.js),所以 215 秒之後不再開始發新的一則
const MATERIALIZE_BUDGET_MS = 150000;
const RUN_BUDGET_MS = 215000;
// 天氣文、每日自動產文都要先產文(幾十秒),這一輪已經跑超過這麼久就留給下一輪,免得撞到 300 秒上限被中斷
const GENERATE_START_BUDGET_MS = 200000;
const LOCK_TTL_MS = 6 * 60000;
// 兩輪幾乎同時啟動(排程服務偶爾會重送,或兩個排程來源剛好撞在一起)時,兩邊都會先看到「沒上鎖」。
// 所以寫下自己的編號後等幾秒再讀一次:鎖上還是自己的編號才繼續,否則讓給對方。
const LOCK_SETTLE_MS = 4000;
// 發文前會先在那一則記下「正要發」(同樣寫完等一下再確認是自己的)。
// 超過 ATTEMPT_STALE_MS 還停在「正要發」,代表上次發完沒把結果存回來。
const CLAIM_SETTLE_MS = 2500;
const ATTEMPT_STALE_MS = 10 * 60000;
const STUCK_MSG = '上次發送後結果沒存成功,這則可能已經發出去了。請先到 Threads 確認,沒發出再按「立即發送」。';
// 佇列筆數突然比上一次少一大半時,隔這麼久再讀一次確認
const SHRINK_RECHECK_MS = 3000;
// 發完存結果:最多試幾次、每次多等一點
const WRITEBACK_TRIES = 6;
const WRITEBACK_BACKOFF_MS = 1500;
// 每日自動產文:一天一篇,固定在差不多同一個時間
const AUTO_EVERY_MS = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (e) => String(e?.message || e).slice(0, 200);
// 設定一律「重讀 → 只改指定欄位 → 寫回」,不拿幾分鐘前讀到的舊內容整份蓋回去
async function patchSettings(patch) { const cur = await readSettings(); await writeSettings({ ...cur, ...patch }); }
// 到期待發的,最早排的在前。已經記了「正要發」的不算:那一則可能已經發出去了,不能再發一次
const dueOf = (items, now) => items
  .filter((x) => x.status === 'pending' && !x.attemptTs && (x.scheduledTs || 0) <= now)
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
  const runId = `${t0}-${Math.random().toString(36).slice(2, 10)}`;
  await writeSettings({ ...s0, tickLockTs: t0, tickLockId: runId });
  // 等一下再確認鎖還是自己的(同時啟動的另一輪會把編號蓋掉,後寫的那一輪留下)
  await sleep(LOCK_SETTLE_MS);
  const s1 = await readSettings();
  if (s1.tickLockId !== runId) return { ...out, skipped: '另一輪同時啟動,這一輪讓出' };
  // queueCount:上一輪結束時佇列有幾筆,這一輪拿來比對「筆數有沒有突然少一大半」
  const ctx = { t0, sinceLast, runId, queueCount: Number(s1.queueCount) || 0, queueCountKnown: false };
  try {
    return await runLocked(ctx, out);
  } finally {
    try { await patchSettings({ tickLockTs: 0, lastTickTs: t0, ...(ctx.queueCountKnown ? { queueCount: ctx.queueCount } : {}) }); } catch (_) {}
  }
}

async function runLocked(ctx, out) {
  const { t0, sinceLast, runId } = ctx;
  // ⓪ token 自動續期(剩 <10 天就換新的,永不因過期而斷)
  try { out.tokenRefresh = await maybeRefreshThreadsToken(); } catch (e) { out.tokenRefresh = { refreshed: false, error: errText(e) }; }

  const { token, ok } = await getThreadsCreds();
  if (!ok) return { ...out, error: 'Threads 未設定' };

  // ── 這一輪讀寫佇列都走下面這幾個 ──
  // 佇列是「讀整份 → 改 → 整份寫回」,所以最怕讀到的不是真正的內容(例如突然變成空的)還照樣寫回去。
  // 防法:筆數比上一次看到的少一大半(使用者一次清掉很多,或讀取有問題)就多讀兩次確認;
  // 還是一樣的話這一輪不碰佇列,把新的筆數記下來,下一輪再讀到同樣的才當真。
  let lastQueue = null; let queueFresh = false; let queueBlocked = '';
  const noteQueue = (items) => { ctx.queueCount = items.length; ctx.queueCountKnown = true; lastQueue = items; queueFresh = true; };
  const readQ = async () => {
    if (queueBlocked) throw new Error(queueBlocked);
    const shrunk = (q) => ctx.queueCount >= 20 && q.length < ctx.queueCount / 2;
    let q = await readQueue();
    for (let k = 0; k < 2 && shrunk(q); k++) { await sleep(SHRINK_RECHECK_MS); q = await readQueue(); }
    if (shrunk(q)) {
      queueBlocked = `佇列從 ${ctx.queueCount} 筆變成 ${q.length} 筆,這一輪先不動它,下一輪確認後再繼續`;
      out.queueShrink = { from: ctx.queueCount, to: q.length };
      ctx.queueCount = q.length; ctx.queueCountKnown = true;
      throw new Error(queueBlocked);
    }
    noteQueue(q);
    return q;
  };
  const writeQ = async (items) => { queueFresh = false; await writeQueue(items); noteQueue(items); };
  // 讀佇列,順便收拾「記了正要發、卻一直沒有結果」的:多半是發出去了、結果沒存成功。
  // 不自動重發(同一篇會發兩次),改標成失敗並寫明原因,讓人到 Threads 確認後再決定。
  const readDue = async () => {
    const q = await readQ();
    const nowTs = Date.now();
    const isStuck = (x) => x.status === 'pending' && x.attemptTs && nowTs - x.attemptTs > ATTEMPT_STALE_MS;
    const n = q.filter(isStuck).length;
    if (!n) return q;
    const fixed = q.map((x) => (isStuck(x) ? { ...x, status: 'failed', attemptTs: 0, attemptId: '', error: STUCK_MSG } : x));
    await writeQ(fixed);
    out.stuck = (out.stuck || 0) + n;
    return fixed;
  };
  // 拿掉自己記的「正要發」(確定這一輪不會發它的時候用)
  const releaseClaim = async (id) => {
    const q = await readQueue();
    const cur = q.find((x) => x.id === id);
    if (!cur || cur.status !== 'pending' || cur.attemptId !== runId) return;
    await writeQueue(q.map((x) => (x.id === id ? { ...x, attemptTs: 0, attemptId: '' } : x)));
    queueFresh = false;
  };
  // 挑最早到期的一則 → 記「正要發」並存好 → 等一下讀回來,記號還是自己的才回傳(之後才真的發)。
  // 這幾步有任何一步沒成功就不發:寧可晚一輪,也不要發出去了卻沒紀錄、下一輪又發一次。
  const claimNext = async () => {
    const q = await readDue();
    const it = dueOf(q, Date.now())[0];
    if (!it) return null;
    try {
      await writeQ(q.map((x) => (x.id === it.id ? { ...x, attemptTs: Date.now(), attemptId: runId } : x)));
      await sleep(CLAIM_SETTLE_MS);
      const back = (await readQ()).find((x) => x.id === it.id);
      // 被同時跑的另一輪搶先,或這幾秒內被使用者改掉、刪掉了 → 這一輪不發
      if (!back || back.status !== 'pending' || back.attemptId !== runId) { out.claimLost = true; return null; }
      return back;
    } catch (e) {
      // 記號可能其實寫進去了(只是回應沒收到)。這一輪確定不發它,把記號拿掉,免得它卡著被當成「可能已發出」
      try { await releaseClaim(it.id); } catch (_) {}
      throw e;
    }
  };

  // 寫了幾版都還是提到沒開放的療程(e.blocked):再試也一樣,所以不重試,
  // 在佇列記一則「失敗」並寫明原因,讓人改主題、或自己補一篇。
  const addBlocked = async (item, e) => {
    out.blocked = [...(out.blocked || []), `${item.topicName}:${errText(e)}`];
    const latest = await readQ();
    if (latest.some((x) => x.id === item.id)) return;
    await writeQ([...latest, { ...item, text: e.text || '', status: 'failed', mediaId: '', permalink: '', error: errText(e), auto: true }]);
  };

  // ⓪-2 每週排程 → 今天的時段materialize成佇列(每天一次)。排程設在各「主題」上(topic.schedule)。
  try {
    const s2 = await readSettings();
    const today = tzNow();
    const dateKey = tzKey(today);
    if (s2.lastWeeklyDate !== dateKey) {
      const dow = today.getUTCDay();
      const topics = await readTopics();
      // 今天佇列裡已經有的(含手動送排程、已發),用來避免同一主題同一天重複
      const existing = await readQ();
      // 今天哪些時段還沒有文章:跟總覽、月曆畫面上的「缺」用同一份算法(從今天 00:00 算起,已過的時段也補)
      const due = topics.filter((t) => t.enabled !== false)
        .flatMap((topic) => topicGaps(topic, existing, { fromTs: tzTs(today, 0, 0), days: 1 }).map((g) => ({ topic, time: g.time })));
      let made = 0;
      let unfinished = false;
      if (due.length) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        const products = prof.products || [];
        const check = makeProductCheck(await readProducts());
        let seed = 0;
        for (const { topic, time } of due) {
          // 產文比以前慢(新模型、超字數還會重寫一次),一輪做不完就留給下一輪接著做,不要整輪逾時白做
          if (Date.now() - t0 > MATERIALIZE_BUDGET_MS) { unfinished = true; break; }
          const [hh, mm] = String(time).split(':').map(Number);
          const whenTs = tzTs(today, hh === undefined ? 12 : hh, mm);
          const id = `wk-${dateKey}-${topic.id}-${time.replace(':', '')}`;
          try {
            const tc = weeklyTreatmentContext(topic, products, dow + seed);
            const combo = crossCombo(openDims(activeDimsOf(topic), check), dow + seed);   // 變數裡沒開放的療程不拿來寫
            const text = await writePost({ type: topic.type, topicName: topic.name, prompt: topic.prompt, brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic, variant: dow + seed, treatmentContext: tc, culture: !!topic.culture, varLabel: combo.label, variableValue: combo.value });
            if (text) {
              // 產完才重讀佇列、只加這一則:產文那十幾秒內使用者新排的,不會被舊資料蓋掉
              const latest = await readQ();
              if (!latest.some((x) => x.id === id)) {
                latest.push({ id, text, topicId: topic.id, topicName: topic.name, type: topic.type, scheduledTs: whenTs, status: 'pending', mediaId: '', permalink: '', error: '', auto: true });
                await writeQ(latest);
                made++;
              }
            }
          } catch (e) {
            if (e.blocked) await addBlocked({ id, topicId: topic.id, topicName: topic.name, type: topic.type, scheduledTs: whenTs }, e);
            else { unfinished = true; out.weeklyError = errText(e); }
          }
          seed++;
        }
      }
      // 全部做完才記「今天做過了」;沒做完的下一輪接著補(已產的會被上面的同時段檢查跳過)
      if (!unfinished) await patchSettings({ lastWeeklyDate: dateKey });
      out.weeklyMaterialized = made;
      if (unfinished) out.weeklyUnfinished = true;
    }
  } catch (e) { out.weeklyError = errText(e); out.weeklyUnfinished = true; }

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
      if (s3.lastWeatherDate !== dateKey && nowMin >= dueMin && Date.now() - t0 < GENERATE_START_BUDGET_MS) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        let text = '';
        try {
          ({ text } = await makeWeatherPost({ brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic }));
        } catch (e) {
          if (!e.blocked) throw e;
          await addBlocked({ id: `wx-${dateKey}`, topicId: '', topicName: '天氣提醒', type: 'text', scheduledTs: Date.now() }, e);
        }
        if (text) {
          const items0 = await readQ();
          if (!items0.some((x) => x.id === `wx-${dateKey}`)) {
            items0.push({ id: `wx-${dateKey}`, text, topicId: '', topicName: '天氣提醒', type: 'text', scheduledTs: Date.now(), status: 'pending', mediaId: '', permalink: '', error: '', auto: true });
            await writeQ(items0);
          }
        }
        await patchSettings({ lastWeatherDate: dateKey });
        out.weatherPosted = !!text;
      }
    }
  } catch (e) { out.weatherError = errText(e); }

  // ① 發送到期:一則一則來。每則都重讀佇列再挑、發完只改那一則,不拿舊資料整份寫回
  const catchup = sinceLast > CATCHUP_AFTER_MS;
  const maxThisRun = catchup ? CATCHUP_MAX : 1;
  out.mode = catchup ? 'catchup' : 'normal';
  for (let n = 0; n < maxThisRun; n++) {
    let it;
    try {
      if (n > 0) {
        if (!dueOf(await readDue(), Date.now()).length) break;
        if (Date.now() - t0 + POST_SPACING_MS > RUN_BUDGET_MS) break;
        await sleep(POST_SPACING_MS);
      }
      if (Date.now() - t0 > RUN_BUDGET_MS) break;   // 產文花太久:下一輪再發
      it = await claimNext();
    } catch (e) { out.queueError = errText(e); break; }
    if (!it) break;
    let patch;
    try {
      const { mediaId, permalink } = await publishThreads(it.text, it.imageUrl || '');
      patch = { status: 'posted', mediaId, permalink, postedTs: Date.now(), error: '', attemptTs: 0, attemptId: '' };
      out.posted++;
    } catch (e) {
      // 還沒送出,只是現在讀不到療程清單:拿掉記號,留到下一輪再發
      if (e.retryable) { out.queueError = errText(e); try { await releaseClaim(it.id); } catch (_) {} break; }
      patch = { status: 'failed', error: errText(e), attemptTs: 0, attemptId: '' }; out.failed++;
    }
    // 結果一定要存回去:讀最新的佇列、只改這一則。存不成就隔久一點再試。
    // 全部試完還是存不成 → 那一則會停在「正要發」,下一輪不會重發,10 分鐘後改標成失敗請人確認。
    let saved = false;
    for (let k = 0; k < WRITEBACK_TRIES && !saved; k++) {
      try {
        const latest = await readQueue();
        // 讀到的清單裡沒有這一則:可能剛被刪掉,也可能這次讀取有問題。這時候不能寫(會把別的資料蓋掉)
        if (!latest.some((x) => x.id === it.id)) throw new Error('存結果時在佇列裡找不到這一則');
        const next = latest.map((x) => (x.id === it.id ? { ...x, ...patch } : x));
        queueFresh = false;
        await writeQueue(next);
        noteQueue(next);
        saved = true;
      } catch (e) {
        out.queueWriteError = errText(e);
        if (k < WRITEBACK_TRIES - 1) await sleep(WRITEBACK_BACKOFF_MS * (k + 1));
      }
    }
    if (saved) delete out.queueWriteError;
    if (patch.status === 'posted') {
      try { await appendPostLog({ ts: patch.postedTs, mediaId: patch.mediaId, permalink: patch.permalink, topicId: it.topicId, topicName: it.topicName, type: it.type, textPreview: (it.text || '').slice(0, 60) }); } catch (e) { out.logError = errText(e); }
    }
    if (!saved) break;   // 佇列現在存不進去,這一輪就不要再發下一則了
  }

  // ② 每日自動產文(一天一篇)
  try {
    const now = Date.now();
    const s = await readSettings();
    const prev = Number(s.lastAutoTs) || 0;
    if (s.dailyAuto && now - prev >= AUTO_EVERY_MS && now - t0 < GENERATE_START_BUDGET_MS) {
      const topics = await readTopics();
      const topic = await pickTopic(topics, token);
      if (topic) {
        const prof = { ...medicalClinicProfile(), ...(await readCanonicalProfile() || {}) };
        const check = makeProductCheck(await readProducts());
        const combo = crossCombo(openDims(activeDimsOf(topic), check), Math.floor(now / 86400000));
        let text = ''; let blockedErr = null;
        try {
          text = await writePost({ type: topic.type, topicName: topic.name, prompt: topic.prompt, brand: prof.brand, brand_persona: prof.brand_persona, audience: prof.audience, clinic: prof.clinic, culture: !!topic.culture, varLabel: combo.label, variableValue: combo.value });
        } catch (e) { if (!e.blocked) throw e; blockedErr = e; }
        if (text || blockedErr) {
          // 先記「這一天產過了」再排進佇列。順序反過來的話,佇列寫好、這一步卻沒存成,下一輪會再產一篇。
          // 記的時間對齊上一次(往後推整數個 24 小時),每天就固定在差不多同一個時間產,不會一天比一天晚。
          await patchSettings({ lastAutoTs: prev ? now - ((now - prev) % AUTO_EVERY_MS) : now });
          const item = { id: `auto-${now}`, topicId: topic.id || '', topicName: topic.name, type: topic.type, scheduledTs: now };
          if (blockedErr) await addBlocked(item, blockedErr);
          else {
            const q = await readQ();
            await writeQ([...q, { ...item, text, status: 'pending', mediaId: '', permalink: '', error: '', auto: true }]);
            out.autoGenerated = true; out.autoTopic = topic.name;
          }
        }
      }
    }
  } catch (e) { out.autoError = errText(e); }

  try {
    const q = queueFresh && lastQueue ? lastQueue : await readQ();
    out.remaining = q.filter((x) => x.status === 'pending').length;
  } catch (_) { out.remaining = null; }
  return out;
}

// ── 誰可以觸發排程 ──
// 這個端點不走網站登入(middleware.js 放行這個路徑,因為呼叫端是排程服務,沒有登入 cookie),
// 所以一定要帶密鑰:Authorization: Bearer <CRON_SECRET>。GET、POST 都一樣。
//   · Vercel 排程:專案有設 CRON_SECRET 時會自動帶(值在每次部署上線時讀進去,改了要重新部署)。
//   · GitHub Actions 備援:用 repo secret CRON_SECRET 帶同一個值。
// 還沒設 CRON_SECRET 時:
//   · 部署出去的站,AUTH_REQUIRED(lib/site-auth.js)打開之前照舊放行,排程才不會停。打開之後一律拒絕:
//     寧可排程停下來(Vercel 的執行紀錄會看到失敗),也不要悄悄變回任何知道網址的人都能觸發。
//   · 本機開發一律拒絕:.env 是正式站的金鑰,在本機打一下就會真的發文。
function cronGate(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) {
    if (!AUTH_REQUIRED && process.env.NODE_ENV === 'production') return null;
    return NextResponse.json({ error: '排程密鑰(環境變數 CRON_SECRET)尚未設定,排程暫停' }, { status: 503 });
  }
  if (!safeEqual(req.headers.get('authorization') || '', `Bearer ${secret}`)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  return null;
}

export async function GET(req) {
  const denied = cronGate(req);
  if (denied) return denied;
  try { return NextResponse.json(await run()); } catch (e) { return NextResponse.json({ error: e.message }, { status: 500 }); }
}
export async function POST(req) {
  const denied = cronGate(req);
  if (denied) return denied;
  try { return NextResponse.json(await run()); } catch (e) { return NextResponse.json({ error: e.message }, { status: 500 }); }
}
