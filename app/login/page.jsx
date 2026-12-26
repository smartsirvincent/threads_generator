'use client';

// 登入頁:輸入共用密碼(Vercel 環境變數 SITE_PASSWORD)。登入後回到原本要去的頁面。
import { useState } from 'react';

// 登入後要回去的頁面:只接受站內路徑,不接受外部網址(避免登入頁被拿來做跳轉)
function safeNextPath(next) {
  const s = String(next || '');
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || s.startsWith('/login') || s.startsWith('/api/')) return '/';
  return s;
}

export default function LoginPage() {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (!password) { setMsg('請輸入密碼'); return; }
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `登入失敗(HTTP ${r.status})`);
      const next = new URLSearchParams(window.location.search).get('next');
      window.location.replace(safeNextPath(next));
    } catch (err) { setMsg(err.message); setBusy(false); }
  }

  return (
    <div className="mx-auto max-w-sm">
      <form onSubmit={submit} className="card space-y-4">
        <div>
          <h1 className="font-display text-xl font-semibold text-sand-900">請先登入</h1>
          <p className="mt-1 text-sm text-sand-600">這個站可以直接發文到 Threads,所以要輸入密碼才能使用。</p>
        </div>
        <div>
          <label className="label" htmlFor="site-password">密碼</label>
          <input id="site-password" className="input" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="btn-primary">{busy ? '登入中…' : '登入'}</button>
          {msg ? <span className="text-sm text-red-600" role="alert">{msg}</span> : null}
        </div>
      </form>
    </div>
  );
}
