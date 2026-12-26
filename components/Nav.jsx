'use client';

// 雙層導覽(仿群益期貨 Threads AI 發文):上層=區塊,下層=區塊內的分頁。
// 順序照每天會做的事:看缺什麼 → 寫 → 排 → 看成效;不常動的設定收在最後一個區塊。
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

export const SECTIONS = [
  { key: 'home', name: '總覽', tabs: [{ href: '/', label: '總覽' }] },
  {
    key: 'write',
    name: '寫文章',
    tabs: [
      { href: '/post?tab=produce', label: '主題產文' },
      { href: '/post?tab=weather', label: '天氣貼文' },
      { href: '/material', label: '廣告圖片' },
    ],
  },
  {
    key: 'publish',
    name: '排程',
    tabs: [
      { href: '/schedule?view=queue', label: '待發文章' },
      { href: '/schedule?view=month', label: '月曆' },
      { href: '/schedule', label: '每週時段' },
    ],
  },
  { key: 'perf', name: '成效分析', tabs: [{ href: '/analytics', label: '成效分析' }] },
  {
    key: 'setup',
    name: '設定',
    tabs: [
      { href: '/brand', label: '品牌與療程' },
      { href: '/post', label: '主題庫' },
      { href: '/settings', label: '連線設定' },
    ],
  },
];

const pathOf = (href) => href.split('?')[0];
const queryOf = (href) => new URLSearchParams(href.split('?')[1] || '');
// /post 和 /schedule 靠 ?tab=、?view= 分頁;其他參數(哪個主題、哪一則)不影響現在在哪一頁
const VIEW_KEYS = ['tab', 'view'];
const isOn = (href, path, sp) => path === pathOf(href) && VIEW_KEYS.every((k) => (queryOf(href).get(k) || '') === (sp.get(k) || ''));

function currentTab(path, sp) {
  const all = SECTIONS.flatMap((section) => section.tabs.map((tab) => ({ section, tab })));
  return all.find((x) => isOn(x.tab.href, path, sp)) || all.find((x) => path === pathOf(x.tab.href)) || all[0];
}

// loginOn:有設登入密碼才需要「登出」
export default function Nav({ loginOn = false }) {
  const path = usePathname() || '';
  const sp = useSearchParams();
  const { section: cur, tab: curTab } = currentTab(path, sp);
  // 登入頁不顯示導覽(還沒登入,點了也只會被導回登入頁)
  if (path === '/login') return null;
  async function logout() {
    try { await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) }); } catch (_) {}
    window.location.href = '/login';
  }
  return (
    <div>
      {/* 上層:區塊 */}
      <nav className="flex flex-wrap items-center gap-0.5 border-b-2 border-sand-200">
        {SECTIONS.map((s) => {
          const on = s.key === cur.key;
          return (
            <Link
              key={s.key}
              href={s.tabs[0].href}
              aria-current={on ? 'page' : undefined}
              className={`-mb-0.5 border-b-[3px] px-2 py-3 text-[15px] font-semibold sm:px-4 sm:text-base transition-colors ${
                on ? 'border-gold-600 text-brand-600' : 'border-transparent text-sand-500 hover:text-brand-600'
              }`}
            >
              {s.name}
            </Link>
          );
        })}
        {loginOn && <button type="button" onClick={logout} className="ml-auto px-2 py-2 text-[13px] sm:px-3 font-medium text-sand-500 transition-colors hover:text-brand-600">
          登出
        </button>}
      </nav>
      {/* 下層:該區塊的分頁(只有一頁的區塊不用再列一次) */}
      {cur.tabs.length > 1 && <nav className="flex flex-wrap gap-0.5 border-b border-sand-200">
        {cur.tabs.map((t) => {
          const on = t === curTab;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={on ? 'page' : undefined}
              className={`-mb-px border-b-[3px] px-3 py-2 text-[13.5px] font-semibold transition-colors ${
                on ? 'border-gold-600 text-brand-600' : 'border-transparent text-sand-500 hover:text-brand-600'
              }`}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>}
    </div>
  );
}
