'use client';

// 總覽:每個發文時段有沒有文章,缺的點進去就能補;下面列出要處理的事與各療程的文章數。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { getJson } from '@/lib/fetch-json.js';
import { fetchCanonicalProfile } from '@/lib/profile-store.js';
import { CANONICAL_PROFILE_NAME } from '@/lib/verticals.js';
import { planDays, fmtTs, dayKey, tzDate, WD } from '@/lib/slots.js';
import { makeProductCheck, openProducts, closedProducts } from '@/lib/open-products.js';
import { topicRows, productRows, findIssues, nextPending } from '@/lib/overview.js';

const RELOAD_AFTER_MS = 60000;
const TYPE_TAG = { image: '圖片', long: '長文' };
const queueHref = (it, show) => `/schedule?view=queue&show=${show || it.status}&item=${encodeURIComponent(it.id)}`;
const writeHref = (topicId, e) => `/post?tab=produce&topic=${encodeURIComponent(topicId)}&date=${dayKey(e.ts)}&time=${e.time}`;

export default function OverviewPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState(14);
  const loadedAt = useRef(0);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    const soft = (p) => p.catch(() => null);   // 這幾項讀不到也還能看排程
    try {
      const [topics, queue, settings, profile, threads] = await Promise.all([
        getJson('/api/topics'), getJson('/api/queue'), soft(getJson('/api/settings')),
        fetchCanonicalProfile(CANONICAL_PROFILE_NAME), soft(getJson('/api/threads/post')),
      ]);
      loadedAt.current = Date.now();
      setData({ topics: topics.topics, items: queue.items, settings, products: profile.profile?.products || null, connected: threads ? !!threads.configured : null, now: Date.now() });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    load();
    const onVis = () => { if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > RELOAD_AFTER_MS) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [load]);

  const view = useMemo(() => {
    if (!data) return null;
    const { topics, items, settings, products, now } = data;
    const check = products?.length ? makeProductCheck(products) : null;
    const days = planDays({ topics, items, weatherDaily: settings?.weatherDaily, fromTs: now, days: range, now });
    const table = topicRows({ topics, days });
    const byProduct = products ? productRows({ products, topics, items, now }) : [];
    return {
      days, ...table, byProduct, check,
      gaps: table.rows.reduce((a, r) => a + r.gaps, 0),
      have: table.rows.reduce((a, r) => a + r.have, 0),
      issues: findIssues({ topics, items, days, rows: table.rows, products: byProduct, check, now }),
      next: nextPending(items),
      closed: closedProducts(products),
      open: openProducts(products),
    };
  }, [data, range]);

  return (
    <main className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-200 pb-3">
        <div>
          <h1 className="font-display text-xl font-bold text-brand-600">總覽</h1>
          <p className="mt-1 text-[13px] text-sand-500">每個發文時段有沒有文章,缺的點一下就能補。</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-sand-600">
          {view?.next && <span>下一則:<Link href={queueHref(view.next)} className="font-medium text-brand-600 hover:underline">{fmtTs(view.next.scheduledTs)} {view.next.topicName}</Link></span>}
          {data?.connected === true && <span className="text-down">✓ Threads 已連接</span>}
          {data?.connected === false && <Link href="/settings" className="font-medium text-gold-700 underline">⚠ Threads 未連接,去設定</Link>}
          <button type="button" onClick={load} disabled={busy} className="btn-secondary !px-2.5 !py-1 text-xs">{busy ? '讀取中…' : '重新整理'}</button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          讀不到排程資料({error})。{data ? '下面是上一次讀到的內容。' : ''}請按「重新整理」再試一次。
        </div>
      )}
      {!data && !error && <div className="card text-sm text-sand-500">讀取排程資料中…</div>}

      {view && (
        <>
          <GapTable view={view} range={range} setRange={setRange} />
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <Issues issues={view.issues} checked={!!view.check} />
            <Products view={view} />
          </div>
        </>
      )}
    </main>
  );
}

function GapTable({ view, range, setRange }) {
  const { days, rows, extra, gaps, have } = view;
  const total = gaps + have;
  const missing = (d) => d.gaps.length;
  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-sand-900">
            {gaps ? <>未來 {range} 天還缺 <span className="num text-3xl text-gold-600">{gaps}</span> 篇文章</> : total ? `未來 ${range} 天的時段都有文章了` : '還沒有發文時段'}
          </h2>
          <p className="mt-1 text-[13px] text-sand-500">
            共 {total} 個時段,已有 {have} 篇。{gaps > 0 && '沒補的,當天排程會自動寫一篇發出去(不附圖,也不會先給你看)。'}
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="看幾天">
          {[14, 30].map((n) => (
            <button key={n} type="button" onClick={() => setRange(n)} aria-pressed={range === n}
              className={`rounded-md border px-3 py-1 text-xs font-semibold ${range === n ? 'border-brand-600 bg-brand-600 text-white' : 'border-sand-200 bg-white text-sand-600 hover:bg-sand-50'}`}>{n} 天</button>
          ))}
        </div>
      </div>
      {total > 0 && <div className="h-1.5 overflow-hidden rounded-full bg-gold-100"><div className="h-full bg-brand-500" style={{ width: `${Math.round((have / total) * 100)}%` }} /></div>}

      {rows.length === 0 ? (
        <p className="rounded-lg bg-sand-50 px-4 py-6 text-center text-sm text-sand-500">還沒有主題排進每週時段。<Link href="/schedule" className="font-medium text-brand-600 underline">去排時段</Link></p>
      ) : (
        <div className="-mx-5 overflow-x-auto px-5">
          <table className="w-full border-separate border-spacing-0 text-center">
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 z-10 min-w-[136px] border-b border-sand-200 bg-white pb-2 pr-2 text-left text-xs font-medium text-sand-500">主題</th>
                {days.map((d) => (
                  <th key={d.key} scope="col" className={`min-w-[54px] border-b border-sand-200 px-0.5 pb-2 text-xs font-medium ${d.isToday ? 'bg-brand-50 text-brand-700' : 'text-sand-500'}`}>
                    <span className="num block text-[11px]">{d.isToday ? '今天' : `${tzDate(d.ts).getUTCMonth() + 1}/${tzDate(d.ts).getUTCDate()}`}</span>
                    {WD[d.weekday]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className="sticky left-0 z-10 max-w-[168px] border-b border-sand-100 bg-white py-1.5 pr-2 text-left align-middle font-normal">
                    <Link href={`/post?topic=${encodeURIComponent(r.id)}`} title="開啟主題設定" className="text-[13px] font-medium leading-snug text-sand-800 hover:text-brand-600 hover:underline">{r.topic.name}</Link>
                    {TYPE_TAG[r.topic.type] && <span className="ml-1 text-[11px] text-sand-500">{TYPE_TAG[r.topic.type]}</span>}
                    {r.gaps > 0
                      ? <Link href={`/post?tab=produce&topic=${encodeURIComponent(r.id)}&n=${r.gaps}`} className="mt-0.5 block text-xs font-semibold text-gold-700 hover:underline">補 {r.gaps} 篇 →</Link>
                      : <span className="mt-0.5 block text-xs text-down">都有文章</span>}
                  </th>
                  {days.map((d) => <Cell key={d.key} day={d} entries={r.cells[d.key]} topic={r.topic} check={view.check} />)}
                </tr>
              ))}
              {extra.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className="sticky left-0 z-10 border-b border-sand-100 bg-white py-1.5 pr-2 text-left align-middle text-[13px] font-medium text-sand-600">{r.topic.name}</th>
                  {days.map((d) => <Cell key={d.key} day={d} entries={r.cells[d.key]} topic={r.topic} check={view.check} />)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="sticky left-0 z-10 bg-white pt-2 text-left text-xs font-medium text-sand-500">當天缺幾篇</th>
                {days.map((d) => <td key={d.key} className={`num pt-2 text-xs ${missing(d) ? 'font-semibold text-gold-700' : 'text-sand-400'}`}>{missing(d) || '0'}</td>)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

// 每一格的樣子。狀態一律寫字,不只靠顏色分辨
const LOOK = {
  gap: ['補', 'border-dashed border-gold-500 bg-gold-50 font-semibold text-gold-700 hover:bg-gold-100'],
  pending: ['待發', 'border-brand-200 bg-brand-50 text-brand-700 hover:border-brand-400'],
  posted: ['已發', 'border-transparent bg-sand-100 text-sand-600 hover:bg-sand-200'],
  failed: ['失敗', 'border-red-300 bg-red-50 font-semibold text-red-700 hover:border-red-500'],
  blocked: ['要改', 'border-red-300 bg-red-50 font-semibold text-red-700 hover:border-red-500'],
  missed: ['沒發', 'border-transparent text-sand-500'],
  auto: ['自動', 'border-transparent text-sand-500'],
};
function Cell({ day, entries, topic, check }) {
  return (
    <td className={`border-b border-sand-100 px-0.5 py-1.5 align-middle ${day.isToday ? 'bg-brand-50/60' : ''}`}>
      <div className="space-y-1">
        {entries.map((e, i) => {
          const kind = e.kind === 'pending' && check?.(e.item.text).length ? 'blocked' : e.kind;
          const [word, look] = LOOK[kind] || LOOK.pending;
          const cls = `block rounded border px-0.5 py-0.5 text-[11px] leading-tight ${look}`;
          const inner = <><span className="num block">{e.time}</span>{word}</>;
          const label = `${topic.name},${fmtTs(e.ts)},${kind === 'gap' ? '還沒有文章,點選去寫' : word}`;
          const href = kind === 'gap' ? writeHref(topic.id, e) : e.item ? (kind === 'posted' ? e.item.permalink : queueHref(e.item, kind === 'blocked' ? 'blocked' : '')) : '';
          if (!href) return <span key={i} className={cls} title={label}>{inner}</span>;
          if (kind === 'posted') return <a key={i} href={href} target="_blank" rel="noreferrer" className={cls} title={`${label},到 Threads 看`} aria-label={`${label},到 Threads 看`}>{inner}</a>;
          return <Link key={i} href={href} className={cls} title={label} aria-label={label}>{inner}</Link>;
        })}
      </div>
    </td>
  );
}

const TONE = { stop: ['要處理', 'border-red-200 bg-red-50 text-red-700'], warn: ['提醒', 'border-gold-200 bg-gold-50 text-gold-700'], info: ['參考', 'border-sand-200 bg-sand-50 text-sand-600'] };
function Issues({ issues, checked }) {
  return (
    <section className="card">
      <h2 className="font-display text-base font-bold text-sand-900">需要處理</h2>
      {!checked && <p className="mt-2 rounded-lg bg-gold-50 px-3 py-2 text-xs text-gold-700">讀不到品牌頁的療程清單,現在沒辦法檢查有沒有提到沒開放的項目。</p>}
      {issues.length === 0 ? <p className="mt-2 text-sm text-sand-500">目前沒有要處理的事。</p> : (
        <ul className="mt-2 divide-y divide-sand-100">
          {issues.map((i) => (
            <li key={i.key} className="flex items-start gap-3 py-2.5">
              <span className={`mt-0.5 shrink-0 rounded border px-1.5 text-[11px] font-semibold ${TONE[i.tone][1]}`}>{TONE[i.tone][0]}</span>
              <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-sand-700">{i.text}</p>
              <Link href={i.href} className="btn-secondary shrink-0 !px-2.5 !py-1 text-xs">{i.action}</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Products({ view }) {
  if (!view.open.length) return null;
  return (
    <section className="card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-bold text-sand-900">各療程的文章數</h2>
        <Link href="/brand" className="text-xs font-medium text-brand-600 hover:underline">改開放的療程</Link>
      </div>
      <p className="mt-1 text-xs text-sand-500">開放 {view.open.length} 個,關閉 {view.closed.length} 個。貼文只能提開放的療程,其他的寫不出來也發不出去。</p>
      <table className="mt-3 w-full text-[13px]">
        <thead>
          <tr className="text-xs text-sand-500">
            <th scope="col" className="border-b border-sand-200 pb-1.5 text-left font-medium">療程</th>
            <th scope="col" className="border-b border-sand-200 pb-1.5 pl-2 text-right font-medium">近 30 天已發</th>
            <th scope="col" className="border-b border-sand-200 pb-1.5 pl-2 text-right font-medium">待發</th>
            <th scope="col" className="border-b border-sand-200 pb-1.5 pl-2 text-right font-medium">會寫到的主題</th>
          </tr>
        </thead>
        <tbody>
          {view.byProduct.map((p) => {
            const none = !p.posted && !p.pending;
            return (
              <tr key={p.name} className={none ? 'bg-gold-50/70' : ''}>
                <th scope="row" className="border-b border-sand-100 py-1.5 pr-2 text-left font-normal leading-snug text-sand-800">{p.name}{none && <span className="ml-1 text-xs font-semibold text-gold-700">沒有文章</span>}</th>
                <td className="num border-b border-sand-100 py-1.5 pl-2 text-right">{p.posted}</td>
                <td className="num border-b border-sand-100 py-1.5 pl-2 text-right">{p.pending}</td>
                <td className={`num border-b border-sand-100 py-1.5 pl-2 text-right ${p.topics.length ? '' : 'font-semibold text-gold-700'}`} title={p.topics.map((t) => t.name).join('、')}>{p.topics.length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
