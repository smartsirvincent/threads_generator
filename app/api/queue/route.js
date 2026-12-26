// 排程佇列:待發貼文清單(存 Cloudinary 固定槽)。GET 列出;POST 依 action 增/刪。
import { NextResponse } from 'next/server';
import { readQueue, writeQueue, readPriceChanges, publishThreads, appendPostLog, readTopics, readProducts } from '@/lib/threads.js';
import { hasCloudinary } from '@/lib/cloudinary.js';
import { tzParts, validSlots, occupiedSet, isOnSlot, nextFreeSlot, slotKey } from '@/lib/slots.js';
import { checkLogin } from '@/lib/site-auth.js';
import { makeProductCheck, describeBlocked } from '@/lib/open-products.js';

export const runtime = 'nodejs';
export const maxDuration = 120;

const newId = () => `q-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 發文前會先在那一則記「正要發」(attemptTs)。這段時間內不讓同一則再被發一次;跟排程(cron/tick)用同一個欄位。
const ATTEMPT_FRESH_MS = 10 * 60000;

// 把發送結果存回佇列:讀最新的、只改這一則,存不成就再試。試完還是不行就丟錯。
async function saveResult(id, patch) {
  let lastErr;
  for (let k = 0; k < 3; k++) {
    try {
      const latest = await readQueue();
      // 讀到的清單裡沒有這一則就不能寫(可能是這次讀取有問題,整份寫回去會把別的資料蓋掉)
      if (!latest.some((x) => x.id === id)) throw new Error('存結果時在佇列裡找不到這一則');
      await writeQueue(latest.map((x) => (x.id === id ? { ...x, ...patch } : x)));
      return;
    } catch (e) { lastErr = e; if (k < 2) await sleep(1000 * (k + 1)); }
  }
  throw lastErr;
}

// 屬於某主題的貼文,只能排在該主題設定的指定時段
async function rejectOffSlot(add, topics) {
  const needCheck = add.filter((x) => x.topicId);
  if (!needCheck.length) return null;
  for (const x of needCheck) {
    const tp = topics.find((t) => t.id === x.topicId);
    if (!tp) continue;
    const slots = validSlots(tp);
    if (!slots.length) return `主題「${tp.name}」還沒有指定時段,不能排程。請先到排程頁設定週幾、幾點。`;
    if (!isOnSlot(slots, x.scheduledTs)) {
      const p = tzParts(x.scheduledTs);
      const WD = ['日', '一', '二', '三', '四', '五', '六'];
      return `主題「${tp.name}」只能排在指定時段,週${WD[p.weekday]} ${p.time} 不在設定內。`;
    }
  }
  return null;
}

// 硬規則:同一主題的同一時段不能有兩篇。撞到就往後找下一個沒人佔的指定時段。
function assignFreeSlots(add, existing, topics) {
  const taken = occupiedSet(existing);
  const moved = [];
  for (const x of add) {
    if (!x.topicId) { taken.add(slotKey('', x.scheduledTs)); continue; }
    const tp = topics.find((t) => t.id === x.topicId);
    const slots = tp ? validSlots(tp) : [];
    if (!slots.length) { taken.add(slotKey(x.topicId, x.scheduledTs)); continue; }
    if (taken.has(slotKey(x.topicId, x.scheduledTs))) {
      const free = nextFreeSlot(slots, x.scheduledTs, taken, x.topicId);
      if (free) { moved.push({ from: x.scheduledTs, to: free, topicName: x.topicName || tp.name }); x.scheduledTs = free; }
    }
    taken.add(slotKey(x.topicId, x.scheduledTs));
  }
  return moved;
}

// 對一段文字套用價格異動(舊→新),回 {text, changed, applied}
function applyChanges(text, changes) {
  let out = text; const applied = [];
  for (const c of changes) {
    if (c.from && out.includes(c.from)) { out = out.split(c.from).join(c.to); applied.push(c); }
  }
  return { text: out, changed: out !== text, applied };
}

export async function GET() {
  try {
    const items = await readQueue();
    items.sort((a, b) => (a.scheduledTs || 0) - (b.scheduledTs || 0));
    return NextResponse.json({ items });
  } catch (e) {
    return NextResponse.json({ items: [], error: e.message });
  }
}

export async function POST(req) {
  // 這支可以立刻發文、也可以排進佇列讓排程去發,除了 middleware 之外自己再確認一次登入
  const denied = await checkLogin(req);
  if (denied) return NextResponse.json({ error: denied.error, needLogin: denied.needLogin }, { status: denied.status });
  try {
    if (!hasCloudinary()) return NextResponse.json({ error: 'Cloudinary 未設定' }, { status: 503 });
    const body = await req.json();
    const action = body.action || 'add';
    let items = await readQueue();

    if (action === 'add') {
      const add = (body.items || [])
        .filter((x) => (x.text || '').trim())
        .map((x) => ({
          id: newId(),
          text: String(x.text).slice(0, 500),
          topicId: x.topicId || '', topicName: x.topicName || '', type: x.type || '',
          imageUrl: x.imageUrl || '',
          scheduledTs: Number(x.scheduledTs) || Date.now(),
          status: 'pending', mediaId: '', permalink: '', error: '',
        }));
      // 提到沒開放的療程就不能排(發文當下還會再檢查一次,見 publishThreads)
      const check = makeProductCheck(await readProducts());
      const blocked = add.map((x, i) => ({ i, hits: check(x.text) })).filter((x) => x.hits.length);
      if (blocked.length) {
        return NextResponse.json({
          error: `${add.length > 1 ? `有 ${blocked.length} 篇` : '這篇'}${describeBlocked(blocked[0].hits)}。整批都還沒排進去,請先修改內容。`,
          blocked,
        }, { status: 400 });
      }
      const topics = await readTopics();
      const bad = await rejectOffSlot(add, topics);
      if (bad) return NextResponse.json({ error: bad }, { status: 400 });
      const moved = assignFreeSlots(add, items, topics);
      items = [...items, ...add];
      await writeQueue(items);
      return NextResponse.json({ ok: true, added: add.length, total: items.length, moved: moved.length, movedDetail: moved.slice(0, 20), assigned: add.map((x) => x.scheduledTs) });
    }
    if (action === 'remove') {
      items = items.filter((x) => x.id !== body.id);
      await writeQueue(items);
      return NextResponse.json({ ok: true, total: items.length });
    }
    if (action === 'clearPosted') {
      items = items.filter((x) => x.status !== 'posted');
      await writeQueue(items);
      return NextResponse.json({ ok: true, total: items.length });
    }
    if (action === 'update') {
      const patch = body.patch || {};
      if (typeof patch.text === 'string') {
        const hits = makeProductCheck(await readProducts())(patch.text);
        if (hits.length) return NextResponse.json({ error: `${describeBlocked(hits)}。還沒存,請先修改內容。`, blocked: hits }, { status: 400 });
      }
      let movedTo = 0;
      // 改時間時同樣守「同主題同時段只能一篇」,撞到就往後排
      if (patch.scheduledTs) {
        const me = items.find((x) => x.id === body.id);
        if (me && me.topicId) {
          const tp = (await readTopics()).find((t) => t.id === me.topicId);
          const slots = tp ? validSlots(tp) : [];
          const taken = occupiedSet(items.filter((x) => x.id !== body.id));
          if (slots.length && taken.has(slotKey(me.topicId, patch.scheduledTs))) {
            const free = nextFreeSlot(slots, Number(patch.scheduledTs), taken, me.topicId);
            if (free) { patch.scheduledTs = free; movedTo = free; }
          }
        }
      }
      items = items.map((x) => x.id === body.id ? { ...x, ...patch } : x);
      await writeQueue(items);
      return NextResponse.json({ ok: true, movedTo });
    }
    // 立即發送「單一」貼文(1 篇 1 篇發)
    if (action === 'postNow') {
      const it = items.find((x) => x.id === body.id);
      if (!it) return NextResponse.json({ error: '找不到該貼文' }, { status: 404 });
      if (it.status === 'posted') return NextResponse.json({ ok: true, already: true });
      // 排程(或另一次點擊)剛記了「正要發」→ 不要同時再發一次
      if (it.attemptTs && Date.now() - it.attemptTs < ATTEMPT_FRESH_MS) {
        return NextResponse.json({ error: '這一則正在發送中。過一兩分鐘重新整理看結果,先不要重複發送。' }, { status: 409 });
      }
      // 先記「正要發」並存好,再發。萬一發出去了、結果卻沒存成,排程看到這個記號就不會把它再發一次。
      // 這一步沒存成功就直接回錯(還沒發,可以放心重試)。
      const attemptId = `now-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
      await writeQueue(items.map((x) => (x.id === it.id ? { ...x, status: 'pending', attemptTs: Date.now(), attemptId } : x)));
      let sent;
      try {
        sent = await publishThreads(it.text, it.imageUrl || '');
      } catch (e) {
        // 沒發出去:記成失敗、拿掉記號。只是暫時讀不到療程清單的話,狀態照舊,等一下可以再試
        const patch = e.retryable ? { status: it.status } : { status: 'failed', error: String(e.message).slice(0, 200) };
        try { await saveResult(it.id, { ...patch, attemptTs: 0, attemptId: '' }); } catch (_) {}
        return NextResponse.json({ error: e.message, blocked: e.blocked }, { status: e.blocked ? 400 : 500 });
      }
      // 到這裡已經發出去了。後面存結果、記紀錄就算失敗,也不能回報成「發送失敗」:使用者會再按一次,同一篇就發兩次。
      const postedTs = Date.now();
      let saveErr = '';
      try { await saveResult(it.id, { status: 'posted', mediaId: sent.mediaId, permalink: sent.permalink, postedTs, error: '', attemptTs: 0, attemptId: '' }); }
      catch (e) { saveErr = String(e.message).slice(0, 200); }
      try { await appendPostLog({ ts: postedTs, mediaId: sent.mediaId, permalink: sent.permalink, topicId: it.topicId, topicName: it.topicName, type: it.type, textPreview: (it.text || '').slice(0, 60) }); } catch (_) {}
      if (saveErr) {
        return NextResponse.json({ ok: true, permalink: sent.permalink, warning: '已經發到 Threads 了,但這則的狀態沒存成功。清單上它暫時還是「待發」,請不要再按一次;到 Threads 確認有這篇之後,把清單上這則刪掉就好。' });
      }
      return NextResponse.json({ ok: true, permalink: sent.permalink });
    }
    // 全盤檢查並重排:①不在指定時段的 ②同主題同時段撞在一起的 → 往後排到最近的空時段
    // body.dry = true 只回報不寫入
    if (action === 'resolveSlots') {
      const topics = await readTopics();
      const slotsOf = (id) => { const tp = topics.find((t) => t.id === id); return tp ? validSlots(tp) : []; };
      const taken = new Set();
      // 已發的、沒綁主題的、主題沒設時段的,都當成固定不動,先佔位
      const movable = [];
      for (const it of items) {
        const slots = it.topicId ? slotsOf(it.topicId) : [];
        if (it.status !== 'pending' || !it.topicId || !slots.length) { taken.add(slotKey(it.topicId, it.scheduledTs)); continue; }
        movable.push(it);
      }
      movable.sort((a, b) => (a.scheduledTs || 0) - (b.scheduledTs || 0));
      // 第一輪:本來就合規又沒撞的,原地不動先佔位
      const rest = [];
      for (const it of movable) {
        const slots = slotsOf(it.topicId);
        if (isOnSlot(slots, it.scheduledTs) && !taken.has(slotKey(it.topicId, it.scheduledTs))) { taken.add(slotKey(it.topicId, it.scheduledTs)); continue; }
        rest.push(it);
      }
      // 第二輪:其餘的往後找空位(不往回排到過去)
      const now = Date.now();
      const changes = [];
      for (const it of rest) {
        const slots = slotsOf(it.topicId);
        const from = Math.max(Number(it.scheduledTs) || now, now);
        const free = nextFreeSlot(slots, from, taken, it.topicId);
        if (!free) { changes.push({ id: it.id, topicName: it.topicName, from: it.scheduledTs, to: null }); continue; }
        taken.add(slotKey(it.topicId, free));
        changes.push({ id: it.id, topicName: it.topicName, from: it.scheduledTs, to: free });
        if (!body.dry) it.scheduledTs = free;
      }
      if (!body.dry && changes.some((c) => c.to)) await writeQueue(items);
      return NextResponse.json({ ok: true, dry: !!body.dry, changed: changes.filter((c) => c.to).length, stuck: changes.filter((c) => !c.to).length, changes: changes.slice(0, 200) });
    }
    // 更新未發價格:預覽(哪些待發貼文會被改) / 套用
    if (action === 'refreshPreview') {
      const changes = (await readPriceChanges()).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      const preview = [];
      for (const it of items) {
        if (it.status !== 'pending') continue;
        const r = applyChanges(it.text, changes);
        if (r.changed) preview.push({ id: it.id, topicName: it.topicName || '', scheduledTs: it.scheduledTs, before: it.text, after: r.text, applied: r.applied });
      }
      return NextResponse.json({ items: preview, changesCount: changes.length });
    }
    if (action === 'applyPrices') {
      const changes = (await readPriceChanges()).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      const ids = new Set(body.ids || []);
      let updated = 0;
      items = items.map((it) => {
        if (it.status !== 'pending' || !ids.has(it.id)) return it;
        const r = applyChanges(it.text, changes);
        if (r.changed) { updated++; return { ...it, text: r.text }; }
        return it;
      });
      await writeQueue(items);
      return NextResponse.json({ ok: true, updated });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
