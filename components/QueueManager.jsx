'use client';

// 待發文章:看接下來要發什麼、改內容、處理沒發出去的。預設只看待發的;已發的、提到沒開放項目的各有一個分頁籤。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getJson, postJson } from '@/lib/fetch-json.js';
import { fetchCanonicalProfile } from '@/lib/profile-store.js';
import { CANONICAL_PROFILE_NAME } from '@/lib/verticals.js';
import { dayKey, fmtDay, fmtTs, tzDate, tzParts, topicGaps, isAutoWeather } from '@/lib/slots.js';
import { makeProductCheck, describeBlocked } from '@/lib/open-products.js';

const TYPE_LABEL = { text: '純文字', long: '長文', image: '圖片' };
const PAGE = 30;
const LIMIT = 500;
const REQUEUE_DAYS = 14;
const TABS = [
  { key: 'pending', label: '待發', empty: '沒有待發的文章。到總覽看哪些時段還缺。' },
  { key: 'failed', label: '沒發出去', empty: '沒有發送失敗的文章。' },
  { key: 'posted', label: '已發', empty: '還沒有發過文章。' },
  { key: 'blocked', label: '提到沒開放的', empty: '沒有文章提到沒開放的項目。' },
];
const topicOf = (it) => it.topicName || '(未指定)';
// 舊紀錄裡的英文錯誤:以前建好草稿就馬上按發佈,Threads 還沒處理完(lib/threads.js 已改成等它好了再發)
const errorText = (e) => (/^The requested resource does not exist/i.test(e || '') ? '當時 Threads 還沒處理完就按了發佈,所以沒發出去。內容沒有問題,可以再發一次。' : e || '沒有記錄原因');
const queue = (body) => postJson('/api/queue', body);

export default function QueueManager() {
  const router = useRouter();
  const sp = useSearchParams();
  const show = TABS.some((t) => t.key === sp.get('show')) ? sp.get('show') : 'pending';
  const focusId = sp.get('item') || '';

  const [items, setItems] = useState(null);
  const [topics, setTopics] = useState([]);
  const [check, setCheck] = useState(null);        // 讀不到療程清單時是 null,就不標「沒開放」
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [edit, setEdit] = useState(null);          // { id, text, error }
  const [busyId, setBusyId] = useState('');
  const [flipped, setFlipped] = useState(new Set());  // 跟「全部顯示全文」相反的那幾則
  const [full, setFull] = useState(false);
  const [lightbox, setLightbox] = useState('');
  const [prices, setPrices] = useState(null);      // 「更新未發價格」的預覽 { items, pick }

  const load = useCallback(async () => {
    try { setItems((await getJson('/api/queue')).items); setError(''); } catch (e) { setError(`讀不到排程(${e.message}),請重新整理再試`); }
  }, []);
  useEffect(() => {
    load();
    getJson('/api/topics').then((d) => setTopics(d.topics)).catch(() => {});
    fetchCanonicalProfile(CANONICAL_PROFILE_NAME).then(({ profile }) => { if (profile?.products?.length) setCheck(() => makeProductCheck(profile.products)); });
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [load]);

  const hits = useMemo(() => {
    const m = new Map();
    if (check) for (const x of items || []) { const h = check(x.text); if (h.length) m.set(x.id, h); }
    return m;
  }, [items, check]);

  const lists = useMemo(() => {
    const all = (items || []).filter((x) => !topicFilter || topicOf(x) === topicFilter);
    const asc = (a, b) => a.scheduledTs - b.scheduledTs; const desc = (a, b) => b.scheduledTs - a.scheduledTs;
    const by = (s) => all.filter((x) => x.status === s);
    const bad = all.filter((x) => hits.has(x.id));
    return {
      pending: by('pending').sort(asc), failed: by('failed').sort(desc), posted: by('posted').sort(desc),
      blocked: [...bad.filter((x) => x.status === 'pending').sort(asc), ...bad.filter((x) => x.status !== 'pending').sort(desc)],
    };
  }, [items, hits, topicFilter]);
  const list = lists[show];

  // 從總覽點某一則過來:把那一則捲到畫面中間
  const focusAt = focusId ? list.findIndex((x) => x.id === focusId) : -1;
  const shown = list.slice(0, Math.max(limit, focusAt + 1));
  const scrolledTo = useRef('');
  useEffect(() => {
    if (focusAt < 0 || scrolledTo.current === focusId) return;
    scrolledTo.current = focusId;
    document.getElementById(`q-${focusId}`)?.scrollIntoView({ block: 'center' });
  }, [focusAt, focusId]);

  const goTab = (key) => { setLimit(PAGE); setEdit(null); router.replace(`/schedule?view=queue&show=${key}`, { scroll: false }); };
  const say = (text) => { setError(''); setMsg(text); };
  const oops = (text) => { setMsg(''); setError(text); };

  async function act(id, fn) {
    setBusyId(id); setError('');
    try { await fn(); await load(); } catch (e) { oops(e.message); } finally { setBusyId(''); }
  }
  const remove = (it) => { if (confirm(`確定刪除這則?\n\n${it.text.slice(0, 60)}…`)) act(it.id, async () => { await queue({ action: 'remove', id: it.id }); say('✓ 已刪除 1 則'); }); };
  const sendNow = (it) => { if (confirm(`確定立即發送這則到 Threads?\n\n${it.text.slice(0, 60)}…`)) act(it.id, async () => { const d = await queue({ action: 'postNow', id: it.id }); say(d.warning ? `⚠ ${d.warning}` : '✓ 已發送 1 則'); }); };
  // 沒發出去的排到這個主題下一個缺文章的時段。太久以前的、寫了別的月份的(「11月促銷」)內容已經過期,不建議改排
  const nextGap = (it) => {
    const t = topics.find((x) => x.id === it.topicId);
    if (!t || it.scheduledTs < Date.now() - REQUEUE_DAYS * 86400000) return null;
    const gap = topicGaps(t, items, { days: 400, limit: 1 })[0];
    const months = [...`${it.topicName} ${it.text}`.matchAll(/(?:^|\D)(1[0-2]|[1-9])\s*月/g)].map((m) => Number(m[1]));
    return gap && months.every((m) => m === tzDate(gap.ts).getUTCMonth() + 1) ? gap : null;
  };
  const requeue = (it, gap) => {
    if (!confirm(`沒發出去的原因:${errorText(it.error)}\n\n要改排到 ${fmtTs(gap.ts)} 嗎?`)) return;
    act(it.id, async () => { const d = await queue({ action: 'update', id: it.id, patch: { text: it.text, status: 'pending', error: '', attemptTs: 0, attemptId: '', scheduledTs: gap.ts } }); say(`✓ 已改排到 ${fmtTs(d.movedTo || gap.ts)}`); });
  };
  async function saveEdit() {
    setBusyId(edit.id);
    try { await queue({ action: 'update', id: edit.id, patch: { text: edit.text } }); setEdit(null); say('✓ 已儲存'); await load(); }
    catch (e) { setEdit((x) => ({ ...x, error: e.message })); } finally { setBusyId(''); }
  }

  // 檢查並重排:不在指定時段的、同主題同時段撞在一起的,往後排到最近的空時段
  async function resolveSlots() {
    say('檢查中…');
    try {
      const pre = await queue({ action: 'resolveSlots', dry: true });
      if (!pre.changed) { say('✓ 檢查過了,沒有需要調整的'); return; }
      const sample = pre.changes.slice(0, 8).map((c) => `· ${c.topicName}:${fmtTs(c.from)} → ${c.to ? fmtTs(c.to) : '找不到空位'}`).join('\n');
      if (!confirm(`有 ${pre.changed} 則要往後重排:\n\n${sample}${pre.changed > 8 ? `\n…還有 ${pre.changed - 8} 則` : ''}\n\n確定重排?`)) { setMsg(''); return; }
      const d = await queue({ action: 'resolveSlots' });
      say(`✓ 已重排 ${d.changed} 則${d.stuck ? `(${d.stuck} 則找不到空位)` : ''}`); load();
    } catch (e) { oops('重排失敗:' + e.message); }
  }
  async function reviewPrices() {
    say('比對價格中…'); setPrices(null);
    try {
      const d = await queue({ action: 'refreshPreview' });
      if (!d.items?.length) { say(d.changesCount ? '沒有待發文章需要更新價格' : '目前沒有價格異動紀錄(在品牌與療程改價並存檔後才會有)'); return; }
      setPrices({ items: d.items, pick: new Set(d.items.map((x) => x.id)) }); setMsg('');
    } catch (e) { oops(e.message); }
  }
  async function applyPrices() {
    try { const d = await queue({ action: 'applyPrices', ids: [...prices.pick] }); setPrices(null); say(`✓ 已更新 ${d.updated} 則的價格`); load(); } catch (e) { oops(e.message); }
  }
  async function clearPosted() {
    const n = (items || []).filter((x) => x.status === 'posted').length;
    if (!n || !confirm(`要清掉 ${n} 則已發紀錄嗎?\n\nThreads 上的貼文不受影響,但月曆和「各療程的文章數」就看不到這些了,而且不能復原。`)) return;
    try { await queue({ action: 'clearPosted' }); say(`✓ 已清掉 ${n} 則已發紀錄`); load(); } catch (e) { oops(e.message); }
  }

  const topicNames = useMemo(() => [...new Set((items || []).map(topicOf))].sort((a, b) => a.localeCompare(b, 'zh-TW')), [items]);

  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="文章狀態">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={show === t.key} onClick={() => goTab(t.key)}
              className={`rounded-md border px-3 py-1.5 text-[13px] font-semibold ${show === t.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-sand-200 bg-white text-sand-600 hover:bg-sand-50'}`}>
              {t.label} <span className="num font-normal">{items ? lists[t.key].length : ''}</span>
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-sand-600"><input type="checkbox" checked={full} onChange={(e) => { setFull(e.target.checked); setFlipped(new Set()); }} className="size-4 rounded border-sand-300 text-brand-600" />顯示全文</label>
        <select aria-label="只看某個主題" className="input w-auto py-1.5 text-xs" value={topicFilter} onChange={(e) => { setTopicFilter(e.target.value); setLimit(PAGE); }}>
          <option value="">全部主題</option>
          {topicNames.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>

      {show === 'pending' && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={resolveSlots} className="btn-secondary !py-1.5 text-xs">檢查並重排時段</button>
          <button type="button" onClick={reviewPrices} className="btn-secondary !py-1.5 text-xs">更新未發價格</button>
        </div>
      )}
      {show === 'posted' && lists.posted.length > 0 && <button type="button" onClick={clearPosted} className="btn-secondary !py-1.5 text-xs !text-red-600">清除已發紀錄</button>}
      {show === 'blocked' && (
        <p className="rounded-lg bg-sand-50 px-3 py-2 text-xs leading-relaxed text-sand-600">
          依品牌頁現在開放的療程檢查。待發的請改掉,不然時間到了會被擋下來。已發的要到 Threads 上刪,這個站沒有刪文權限;其中有些是那個療程還開放時發的。
        </p>
      )}
      {show === 'blocked' && items && !check && <p className="text-xs text-gold-700">讀不到品牌頁的療程清單,現在沒辦法檢查。</p>}

      {(msg || error) && <p role="status" className={`rounded-lg px-3 py-2 text-[13px] ${error ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{error || msg}</p>}

      {prices && (
        <div className="space-y-2 rounded-lg border border-gold-200 bg-gold-50/50 p-3">
          <p className="text-sm font-medium text-gold-700">有 {prices.items.length} 則待發文章寫的是舊價</p>
          {prices.items.map((p) => (
            <label key={p.id} className="flex items-start gap-2 rounded-md border border-gold-200 bg-white p-2 text-xs">
              <input type="checkbox" checked={prices.pick.has(p.id)} onChange={(e) => setPrices((s) => { const pick = new Set(s.pick); e.target.checked ? pick.add(p.id) : pick.delete(p.id); return { ...s, pick }; })} className="mt-0.5 size-4 rounded border-sand-300 text-gold-600" />
              <span className="min-w-0 flex-1">
                <span className="text-sand-500">{p.topicName || '—'} · {fmtTs(p.scheduledTs)}</span>
                {(p.applied || []).map((c, i) => <span key={i} className="block text-gold-700"><span className="line-through">{c.from}</span> → <strong>{c.to}</strong></span>)}
              </span>
            </label>
          ))}
          <div className="flex gap-2">
            <button type="button" onClick={applyPrices} disabled={!prices.pick.size} className="btn-gold text-xs">套用所選 ({prices.pick.size})</button>
            <button type="button" onClick={() => setPrices(null)} className="btn-secondary text-xs">取消</button>
          </div>
        </div>
      )}

      {!items && !error && <p className="py-4 text-sm text-sand-500">讀取中…</p>}
      {items && list.length === 0 && (
        <p className="rounded-lg bg-sand-50 px-4 py-6 text-center text-sm text-sand-500">{TABS.find((t) => t.key === show).empty}{show === 'pending' && <> <Link href="/" className="font-medium text-brand-600 underline">去總覽</Link></>}</p>
      )}

      <ul className="space-y-2">
        {shown.map((it, i) => {
          const editing = edit?.id === it.id;
          const bad = hits.get(it.id);
          const editBad = editing && check ? check(edit.text) : [];
          const gap = it.status === 'failed' && !bad && it.topicId ? nextGap(it) : null;
          const stale = it.status === 'failed' && isAutoWeather(it) && dayKey(it.scheduledTs) !== dayKey(Date.now());   // 過期的天氣提醒
          const newDay = i === 0 || dayKey(shown[i - 1].scheduledTs) !== dayKey(it.scheduledTs);
          const busy = busyId === it.id;
          const open = (full || it.id === focusId) !== flipped.has(it.id);
          const toggle = () => setFlipped((s) => { const n = new Set(s); n.has(it.id) ? n.delete(it.id) : n.add(it.id); return n; });
          return (
            <li key={it.id} id={`q-${it.id}`}>
              {newDay && <p className="pb-1 pt-2 text-xs font-semibold text-sand-600">{fmtDay(it.scheduledTs)}{dayKey(it.scheduledTs) === dayKey(Date.now()) ? ' 今天' : ''}</p>}
              <div className={`rounded-lg border p-3 ${it.id === focusId ? 'border-gold-500 ring-2 ring-gold-500/25' : 'border-sand-200'}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-sand-500">
                  <span className="num font-semibold text-sand-800">{tzParts(it.scheduledTs).time}</span>
                  <span className="font-medium text-sand-800">{topicOf(it)}</span>
                  {TYPE_LABEL[it.type] && <span>{TYPE_LABEL[it.type]}</span>}
                  {show === 'blocked' && <span>{it.status === 'posted' ? '已發' : it.status === 'failed' ? '沒發出去' : '待發'}</span>}
                  {it.type === 'image' && it.status === 'pending' && !it.imageUrl && <span className="font-medium text-gold-700">沒有圖</span>}
                  {it.status === 'posted' && it.permalink && <a href={it.permalink} target="_blank" rel="noreferrer" className="font-medium text-brand-600 underline">到 Threads 看</a>}
                </div>
                {bad && !editing && <p className="mt-1.5 text-xs font-medium text-red-700">{describeBlocked(bad)}</p>}
                {it.status === 'failed' && !bad && <p className="mt-1.5 text-xs text-red-700">{stale ? '這是當天的天氣,已經過了,不用補發,可以直接刪除。' : errorText(it.error)}</p>}

                {editing ? (
                  <div className="mt-2">
                    <textarea aria-label="貼文內容" className="input min-h-[140px] text-sm" value={edit.text} onChange={(e) => setEdit({ id: it.id, text: e.target.value, error: '' })} />
                    <p className={`mt-1 text-xs ${edit.text.length > LIMIT ? 'text-red-700' : 'text-sand-500'}`}>{edit.text.length}/{LIMIT}</p>
                    {(edit.error || editBad.length > 0) && <p className="mt-1 text-xs font-medium text-red-700">{edit.error || `${describeBlocked(editBad)}。改掉才能存。`}</p>}
                    <div className="mt-2 flex gap-2">
                      <button type="button" onClick={saveEdit} disabled={busy || !edit.text.trim() || edit.text.length > LIMIT || editBad.length > 0} className="btn-primary !py-1.5 text-xs">{busy ? '儲存中…' : '儲存'}</button>
                      <button type="button" onClick={() => setEdit(null)} className="btn-secondary !py-1.5 text-xs">取消</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mt-1.5 flex items-start gap-4">
                      <div className="min-w-0 max-w-[68ch] flex-1">
                        <p className={`text-[13px] leading-relaxed text-sand-800 ${open ? 'whitespace-pre-wrap' : 'line-clamp-3 whitespace-pre-line'}`}>{open ? it.text || '(沒有內容)' : (it.text || '(沒有內容)').replace(/\n\s*\n/g, '\n')}</p>
                        <button type="button" onClick={toggle} aria-expanded={open} className="mt-1 text-xs font-medium text-brand-600 hover:underline">{open ? '收合' : '看全文'}</button>
                      </div>
                      {it.imageUrl && <button type="button" onClick={() => setLightbox(it.imageUrl)} aria-label="放大附圖" className="shrink-0 cursor-zoom-in"><img src={it.imageUrl} alt="貼文附圖" loading="lazy" className={`rounded-md border border-sand-200 object-cover ${open ? 'w-32' : 'size-20'}`} /></button>}
                    </div>
                    {it.status !== 'posted' && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {!stale && <button type="button" onClick={() => setEdit({ id: it.id, text: it.text, error: '' })} className="btn-secondary !px-3 !py-1.5 text-xs">編輯</button>}
                        {gap && <button type="button" onClick={() => requeue(it, gap)} disabled={busy} className="btn-primary !px-3 !py-1.5 text-xs">改排到 {fmtTs(gap.ts)}</button>}
                        {!stale && <button type="button" onClick={() => sendNow(it)} disabled={busy || !!bad || !it.text.trim()} className="btn-secondary !px-3 !py-1.5 text-xs">{busy ? '處理中…' : '立即發送'}</button>}
                        <button type="button" onClick={() => remove(it)} disabled={busy} className="btn-secondary !px-3 !py-1.5 text-xs !text-red-600">刪除</button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {list.length > shown.length && <button type="button" onClick={() => setLimit(shown.length + PAGE)} className="btn-secondary w-full text-[13px]">再顯示 {Math.min(PAGE, list.length - shown.length)} 則(還有 {list.length - shown.length} 則)</button>}

      {lightbox && (
        <div onClick={() => setLightbox('')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <img src={lightbox} alt="貼文附圖" className="max-h-[90vh] max-w-[90vw] rounded-lg" />
          <button type="button" onClick={() => setLightbox('')} className="absolute right-4 top-4 rounded-md bg-white px-3 py-1 text-sm text-sand-700">✕ 關閉</button>
        </div>
      )}
    </div>
  );
}
