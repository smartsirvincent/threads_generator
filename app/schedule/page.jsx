'use client';

// 排程:待發文章(QueueManager)/ 月曆 / 每週時段。三個檢視由網址 ?view= 決定,對應上方第二層導覽。
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import QueueManager from '@/components/QueueManager';
import { getJson, postJson } from '@/lib/fetch-json.js';
import { planDays, tzDate, tzParts, tsOf, dayKey, fmtTs, WD } from '@/lib/slots.js';

const WEEK = [
  { d: 1, label: '週一' }, { d: 2, label: '週二' }, { d: 3, label: '週三' },
  { d: 4, label: '週四' }, { d: 5, label: '週五' }, { d: 6, label: '週六' }, { d: 0, label: '週日' },
];
const TYPE_LABEL = { text: '純文字', long: '長文', image: '圖片' };
const hhmm = (ts) => tzParts(ts).time;   // 一律顯示台北時間
// 依主題類型/名稱給格子左側色條
function slotColor(type, name) {
  if ((name || '').match(/天氣|氣候/)) return 'border-l-blue-400';
  if (type === 'image') return 'border-l-gold-400';
  if (type === 'long') return 'border-l-brand-400';
  return 'border-l-sand-300';
}
const VIEWS = {
  queue: ['待發文章', '看接下來要發什麼、改內容,處理沒發出去的。'],
  month: ['月曆', '整個月發了什麼、還缺什麼。標「補」的還沒有文章,點進去就能寫。'],
  week: ['每週時段', '每個主題固定在週幾、幾點發。改了自動存,總覽、月曆、主題產文都跟著變。'],
};

export default function SchedulePage() {
  return <Suspense fallback={null}><SchedulePageInner /></Suspense>;
}

function SchedulePageInner() {
  const sp = useSearchParams();
  const view = VIEWS[sp.get('view')] ? sp.get('view') : 'week';
  const [title, desc] = VIEWS[view];
  return (
    <main className="space-y-6">
      <div className="border-b border-sand-200 pb-3">
        <h1 className="font-display text-xl font-bold text-brand-600">{title}</h1>
        <p className="mt-1 text-[13px] text-sand-500">{desc}</p>
      </div>
      {view === 'queue' ? <QueueManager /> : <PlanView view={view} />}
    </main>
  );
}

// 月曆與每週時段共用同一份主題與設定
function PlanView({ view }) {
  const [qItems, setQItems] = useState([]);
  const [topics, setTopics] = useState([]);
  const [weatherDaily, setWeatherDaily] = useState(null);
  const [dailyAuto, setDailyAuto] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const say = (text) => { setError(''); setMsg(text); if (text.startsWith('✓')) setTimeout(() => setMsg((m) => (m === text ? '' : m)), 2500); };

  useEffect(() => {
    const load = async () => {
      try {
        const [t, q] = await Promise.all([getJson('/api/topics'), getJson('/api/queue')]);
        setTopics(t.topics); setQItems(q.items); setError('');
      } catch (e) { setError(`讀不到排程(${e.message}),請重新整理再試`); }
    };
    load();
    getJson('/api/settings').then((d) => { setDailyAuto(!!d.dailyAuto); setWeatherDaily(d.weatherDaily || null); }).catch(() => setDailyAuto(false));
    // 切回這個分頁時重抓(例如剛在主題庫改了主題)
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // 改主題的每週時段(單一來源)→ 存雲端。只送「時段有變」的主題的 schedule 欄位,伺服器合併到最新版,不會蓋掉別頁的改動
  async function saveTopicsNow(next, done) {
    const ops = next.filter((t) => JSON.stringify(topics.find((o) => o.id === t.id)?.schedule || []) !== JSON.stringify(t.schedule || []))
      .map((t) => ({ id: t.id, fields: { schedule: t.schedule || [] } }));
    if (!ops.length) return;
    const before = topics;
    setTopics(next); say('儲存中…');
    try {
      const d = await postJson('/api/topics', { ops });
      if (Array.isArray(d.topics)) setTopics(d.topics);
      say(done);
    } catch (e) { setTopics(before); setMsg(''); setError(`沒存成功(${e.message}),畫面已還原`); }
  }
  function addSlotToTopic(topicId, weekday, time) {
    const next = topics.map((t) => (t.id !== topicId || (t.schedule || []).some((s) => s.weekday === weekday && s.time === time)
      ? t : { ...t, schedule: [...(t.schedule || []), { weekday, time }] }));
    saveTopicsNow(next, `✓ 已把「${topics.find((t) => t.id === topicId)?.name || ''}」排到 ${WEEK.find((w) => w.d === weekday)?.label} ${time}`);
  }
  function removeSlotFromTopic(topicId, weekday, time) {
    saveTopicsNow(topics.map((t) => (t.id !== topicId ? t : { ...t, schedule: (t.schedule || []).filter((s) => !(s.weekday === weekday && s.time === time)) })), '✓ 已移除該時段');
  }
  function moveTimeRow(fromTime, toTime) {
    if (!/^\d{2}:\d{2}$/.test(toTime) || fromTime === toTime) return;
    saveTopicsNow(topics.map((t) => ({ ...t, schedule: (t.schedule || []).map((s) => (s.time === fromTime ? { ...s, time: toTime } : s)) })), `✓ 已把 ${fromTime} 的時段改到 ${toTime}`);
  }
  async function saveWeatherDaily(wd) {
    const before = weatherDaily; setWeatherDaily(wd);
    try { await postJson('/api/settings', { weatherDaily: wd }); say(wd.enabled ? `✓ 每天 ${wd.time} 自動發天氣` : '✓ 已關閉每日天氣'); }
    catch (e) { setWeatherDaily(before); setError(`沒存成功(${e.message})`); }
  }
  async function toggleDailyAuto(v) {
    setDailyAuto(v);
    try { await postJson('/api/settings', { dailyAuto: v }); say(v ? '✓ 已開啟每日自動產 1 篇' : '✓ 已關閉每日自動產文'); }
    catch (e) { setDailyAuto(!v); setError(`沒存成功(${e.message})`); }
  }

  return (
    <div className="card space-y-3">
      {(msg || error) && <p role="status" className={`rounded-lg px-3 py-2 text-[13px] ${error ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>{error || msg}</p>}
      {view === 'month' ? <MonthlyCalendar qItems={qItems} topics={topics} weatherDaily={weatherDaily} /> : (
        <WeeklyScheduler
          topics={topics}
          todayDow={tzDate(Date.now()).getUTCDay()}
          weatherDaily={weatherDaily}
          dailyAuto={dailyAuto}
          onAdd={addSlotToTopic}
          onRemove={removeSlotFromTopic}
          onMoveTime={moveTimeRow}
          onWeather={saveWeatherDaily}
          onDailyAuto={toggleDailyAuto}
        />
      )}
    </div>
  );
}

// 月曆:實際貼文(已發/待發/失敗)加上還沒有文章的時段。缺哪些由 lib/slots.js 的 planDays 算,跟總覽、排程同一份。
function MonthlyCalendar({ qItems, topics, weatherDaily }) {
  const [offset, setOffset] = useState(0); // 0=本月, +1=次月, -1=上月
  const today = tzDate(Date.now());
  const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1));
  const y = first.getUTCFullYear(), m = first.getUTCMonth() + 1;
  const days = planDays({
    topics, items: qItems, weatherDaily,
    fromTs: tsOf(`${y}-${String(m).padStart(2, '0')}-01`),
    days: new Date(Date.UTC(y, m, 0)).getUTCDate(),
  });
  const cells = [...Array(first.getUTCDay()).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const gaps = days.reduce((a, d) => a + d.gaps.length, 0);

  const statusChip = (it) => it.status === 'posted' ? 'border-l-emerald-400' : it.status === 'failed' ? 'border-l-red-400' : slotColor(it.type, it.topicName);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setOffset(offset - 1)} className="btn-secondary !px-2.5 !py-1 text-xs">← 上月</button>
          <h2 className="font-display text-base font-semibold text-sand-900">{y} 年 {m} 月</h2>
          <button type="button" onClick={() => setOffset(offset + 1)} className="btn-secondary !px-2.5 !py-1 text-xs">下月 →</button>
          {offset !== 0 && <button type="button" onClick={() => setOffset(0)} className="btn-secondary !px-2.5 !py-1 text-xs">回本月</button>}
          {gaps > 0 && <span className="text-[13px] font-semibold text-gold-700">這個月還缺 {gaps} 篇</span>}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-sand-500">
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-emerald-400" />已發</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-sand-300" />待發</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-red-400" />沒發出去</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-dashed border-gold-500 bg-gold-50" />補:還沒有文章</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <div className="grid grid-cols-7 text-center text-[11px] font-medium text-sand-500">
            {WD.map((w) => <div key={w} className="py-1">{w}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((d, i) => {
              if (!d) return <div key={i} className="min-h-[86px] rounded-lg bg-sand-50/40" />;
              return (
                <div key={i} className={`min-h-[86px] rounded-lg border p-1 ${d.isToday ? 'border-brand-400 bg-brand-50/40' : 'border-sand-200 bg-white'}`}>
                  <div className={`mb-0.5 text-[11px] font-medium ${d.isToday ? 'text-brand-700' : 'text-sand-500'}`}>{tzDate(d.ts).getUTCDate()}{d.isToday ? ' 今天' : ''}</div>
                  <div className="space-y-0.5">
                    {[...d.items.map((it) => ({ ts: it.scheduledTs, it })), ...d.gaps, ...d.missed.map((g) => ({ ...g, missed: true })), ...(d.weather ? [{ ...d.weather, auto: true }] : [])].sort((a, b) => a.ts - b.ts).map((x) => {
                      if (x.auto) return <div key="wx" className="px-1 py-0.5 text-[10px] leading-tight text-sand-500">{x.time} 天氣提醒 當天自動寫</div>;
                      if (x.missed) return <div key={x.topic.id + x.time} className="px-1 py-0.5 text-[10px] leading-tight text-sand-500">{x.time} {x.topic.name} 沒發</div>;
                      if (!x.it) return (
                        <Link key={x.topic.id + x.time} href={`/post?tab=produce&topic=${encodeURIComponent(x.topic.id)}&date=${x.key}&time=${x.time}`} title={`${fmtTs(x.ts)}「${x.topic.name}」還沒有文章——點選去寫`}
                          className="block rounded border border-dashed border-gold-500 bg-gold-50 px-1 py-0.5 text-[10px] leading-tight text-gold-700 hover:bg-gold-100">
                          {x.time} {x.topic.name} <strong>補</strong>
                        </Link>
                      );
                      const { it } = x;
                      const late = it.status === 'posted' && it.postedTs && Math.abs(it.postedTs - it.scheduledTs) > 10 * 60000;
                      const inner = (
                        <>
                          <span className="text-sand-700">{hhmm(it.scheduledTs)} {it.topicName || '—'}</span>
                          <span className="ml-0.5 text-sand-500">{TYPE_LABEL[it.type] || ''}</span>
                          {it.status === 'failed' && <span className="ml-0.5 font-medium text-red-600">沒發出去</span>}
                          {late && <span className="ml-0.5 text-red-500" title={`原排 ${fmtTs(it.scheduledTs)},實際發出 ${fmtTs(it.postedTs)}`}>實發{dayKey(it.postedTs) !== dayKey(it.scheduledTs) ? '隔日' : ''}{hhmm(it.postedTs)}</span>}
                        </>
                      );
                      const cls = `block rounded border-l-2 bg-sand-50 px-1 py-0.5 text-[10px] leading-tight ${statusChip(it)}`;
                      return it.topicId
                        ? <Link key={it.id} href={`/post?topic=${encodeURIComponent(it.topicId)}`} title={`${hhmm(it.scheduledTs)} ${it.topicName || ''}——點選開啟主題設定`} className={`${cls} hover:bg-brand-50`}>{inner}</Link>
                        : <div key={it.id} className={cls} title={`${hhmm(it.scheduledTs)} ${it.topicName || ''}`}>{inner}</div>;
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <p className="text-xs leading-relaxed text-sand-500">標「補」的時段如果沒先寫好,當天排程會自動寫一篇(不附圖)。紅字「實發」是實際發出時間比原排時間差超過 10 分鐘。點已經有文章的那一則,會開啟它的主題設定。</p>
    </div>
  );
}

// 可編輯週排程器:時間 × 星期。格子「＋」選主題即排入(寫回該主題 schedule),✕ 移除;時間可改;可新增時段列;含每日天氣列
function WeeklyScheduler({ topics, todayDow, weatherDaily, dailyAuto, onAdd, onRemove, onMoveTime, onWeather, onDailyAuto }) {
  const [extraTimes, setExtraTimes] = useState([]);
  const [newTime, setNewTime] = useState('12:00');
  const [picker, setPicker] = useState(null);   // { weekday, time }
  const [editTime, setEditTime] = useState(null); // { from, to }
  const enabledTopics = topics.filter((t) => t.enabled !== false && t.name);

  const slotMap = {};
  const timeSet = new Set(extraTimes);
  for (const t of topics) for (const s of (t.schedule || [])) {
    if (!/^\d{2}:\d{2}$/.test(s.time || '')) continue;
    timeSet.add(s.time);
    (slotMap[`${s.time}|${s.weekday}`] ||= []).push(t);
  }
  const times = [...timeSet].sort();
  const totalSlots = Object.values(slotMap).reduce((a, x) => a + x.length, 0);
  const wd = weatherDaily || { enabled: false, time: '08:00' };

  function addTimeRow() {
    if (!/^\d{2}:\d{2}$/.test(newTime) || times.includes(newTime)) return;
    setExtraTimes((a) => [...a, newTime]);
  }

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-sand-500">
        在格子裡按「＋」選主題就排進去,✕ 移除;點時間可改整列時段;點主題名稱可以改那個主題的提示詞、變數和療程。
      </p>

      {/* 每日天氣(特別列) */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-200 bg-blue-50/50 px-3 py-2 text-sm text-sand-700">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={!!wd.enabled} onChange={(e) => onWeather({ enabled: e.target.checked, time: wd.time || '08:00' })} className="size-4 rounded border-sand-300 text-brand-600" />
          🌤 每天自動發天氣提醒
        </label>
        <input type="time" value={wd.time || '08:00'} onChange={(e) => onWeather({ enabled: !!wd.enabled, time: e.target.value })} className="rounded-lg border border-sand-200 bg-white px-1.5 py-0.5 text-xs" />
        <span className="text-xs text-sand-500">到點抓當下曼谷天氣產文(不需選主題)</span>
      </div>
      <label className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/50 px-3 py-2 text-sm text-sand-700">
        <input type="checkbox" checked={!!dailyAuto} disabled={dailyAuto === null} onChange={(e) => onDailyAuto(e.target.checked)} className="size-4 rounded border-sand-300 text-brand-600" />
        🤖 每天額外自動產 1 篇
        <span className="text-xs text-sand-500">從近期瀏覽較高的主題輪流寫,同一個主題至少隔 5 天;寫完就發,不占上面的時段</span>
      </label>

      <div className="overflow-x-auto rounded-2xl border border-sand-200">
        <div className="min-w-[840px]">
          <div className="grid grid-cols-8 border-b border-sand-200 bg-sand-50 py-2 text-[11px] font-medium text-sand-500">
            <div className="px-3">時間</div>
            {WEEK.map(({ d, label }) => <div key={d} className={`px-2 ${d === todayDow ? 'font-semibold text-brand-700' : ''}`}>{label}{d === todayDow ? ' ·今天' : ''}</div>)}
          </div>

          {times.length === 0 && (
            <div className="px-3 py-6 text-center text-xs text-sand-400">還沒有任何時段。先在下方「新增時段列」加一個時間(例 12:00),再到格子按「＋」選主題。</div>
          )}

          {times.map((tm) => (
            <div key={tm} className="grid grid-cols-8 items-start border-b border-sand-100 py-2 last:border-0">
              <div className="px-2 pt-1">
                {editTime?.from === tm ? (
                  <input type="time" autoFocus value={editTime.to}
                    onChange={(e) => setEditTime({ from: tm, to: e.target.value })}
                    onBlur={() => { onMoveTime(tm, editTime.to); setExtraTimes((a) => a.map((x) => x === tm ? editTime.to : x)); setEditTime(null); }}
                    className="w-20 rounded border border-brand-300 px-1 text-xs" />
                ) : (
                  <button type="button" onClick={() => setEditTime({ from: tm, to: tm })} title="改這一列的時間" className="text-xs font-medium text-sand-600 hover:text-brand-700">{tm} ✎</button>
                )}
              </div>
              {WEEK.map(({ d }) => {
                const list = slotMap[`${tm}|${d}`] || [];
                const isPick = picker && picker.weekday === d && picker.time === tm;
                const available = enabledTopics.filter((t) => !list.some((x) => x.id === t.id));
                return (
                  <div key={d} className={`min-h-[44px] space-y-1 px-1 ${d === todayDow ? 'bg-brand-50/40' : ''}`}>
                    {list.map((tp) => (
                      <div key={tp.id} className={`group flex items-start justify-between gap-1 rounded-md border border-l-4 border-sand-200 bg-white px-1.5 py-1 shadow-soft ${slotColor(tp.type, tp.name)}`}>
                        <a
                          href={`/post?tab=library&topic=${encodeURIComponent(tp.id)}`}
                          title={`開啟「${tp.name}」設定(提示詞、變數、療程、每週時段)`}
                          className="text-[11px] font-medium leading-tight text-sand-800 underline-offset-2 hover:text-brand-600 hover:underline"
                        >
                          {tp.name}<span className="ml-1 text-[9px] text-sand-400">{TYPE_LABEL[tp.type] || ''}</span>
                        </a>
                        <button type="button" onClick={() => onRemove(tp.id, d, tm)} title="移除" className="shrink-0 text-[11px] text-sand-300 hover:text-red-600">✕</button>
                      </div>
                    ))}
                    {isPick ? (
                      <div className="flex items-center gap-1">
                        <select autoFocus className="w-full rounded border border-brand-300 bg-white px-1 py-0.5 text-[11px]" defaultValue=""
                          onChange={(e) => { if (e.target.value) onAdd(e.target.value, d, tm); setPicker(null); }}>
                          <option value="">選主題…</option>
                          {available.map((t) => <option key={t.id} value={t.id}>{TYPE_LABEL[t.type] || ''}｜{t.name}</option>)}
                        </select>
                        <button type="button" onClick={() => setPicker(null)} className="text-[11px] text-sand-400">✕</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => setPicker({ weekday: d, time: tm })} className="w-full rounded-md border border-dashed border-sand-200 py-0.5 text-[11px] text-sand-300 hover:border-brand-300 hover:text-brand-600">＋</button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input type="time" value={newTime} onChange={(e) => setNewTime(e.target.value)} className="rounded-lg border border-sand-200 px-1.5 py-1 text-xs" />
        <button type="button" onClick={addTimeRow} className="rounded-lg border border-dashed border-brand-300 px-2.5 py-1 text-xs text-brand-600 hover:bg-brand-50">＋ 新增時段列</button>
        <span className="text-[11px] text-sand-400">目前共 {totalSlots} 個每週排程時段 · {enabledTopics.length} 個啟用主題可排</span>
      </div>
    </div>
  );
}
