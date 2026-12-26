'use client';

// 連線設定:Threads 連線(網站內設 token,存雲端,60 天效期由 cron 自動續期)
import { useEffect, useState } from 'react';

export default function SettingsPage() {
  const [auth, setAuth] = useState(null);
  const [authUserId, setAuthUserId] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState('');

  async function loadAuth() {
    try { const r = await fetch('/api/threads/auth', { cache: 'no-store' }); const d = await r.json(); setAuth(d); if (d.userId) setAuthUserId(d.userId); }
    catch (_) { setAuth({ configured: false }); }
  }
  useEffect(() => { loadAuth(); }, []);

  async function saveAuth() {
    if (!authUserId.trim() || !authToken.trim()) { setAuthMsg('請填 User ID 與 Access Token'); return; }
    setAuthBusy(true); setAuthMsg('驗證並儲存中…');
    try {
      const r = await fetch('/api/threads/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', userId: authUserId.trim(), accessToken: authToken.trim() }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '儲存失敗');
      setAuth(d.status); setAuthToken('');
      setAuthMsg(`✓ 已連接${d.username ? ' @' + d.username : ''}`);
    } catch (e) { setAuthMsg('✗ ' + e.message); } finally { setAuthBusy(false); }
  }
  async function testAuth() {
    setAuthBusy(true); setAuthMsg('測試連線中…');
    try {
      const r = await fetch('/api/threads/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'test' }) });
      const d = await r.json();
      setAuthMsg(d.ok ? `✓ 連線正常 — 已連到 @${d.username || '?'}` : `✗ 連線失敗:${d.error || '未知錯誤'}`);
    } catch (e) { setAuthMsg('✗ ' + e.message); } finally { setAuthBusy(false); }
  }
  async function refreshAuth() {
    setAuthBusy(true); setAuthMsg('續期中…');
    try {
      const r = await fetch('/api/threads/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'refresh' }) });
      const d = await r.json();
      if (d.status) setAuth(d.status);
      setAuthMsg(d.refreshed ? `✓ 已續期,效期重設為約 ${d.newDaysLeft} 天` : `未續期:${d.error || d.reason || ''}`);
    } catch (e) { setAuthMsg('✗ ' + e.message); } finally { setAuthBusy(false); }
  }
  async function clearAuth() {
    if (!confirm('確定解除 Threads 連線?解除後將無法自動發文。')) return;
    setAuthBusy(true); setAuthMsg('解除中…');
    try {
      const r = await fetch('/api/threads/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'clear' }) });
      const d = await r.json();
      if (d.status) setAuth(d.status);
      setAuthMsg('已解除連線');
    } catch (e) { setAuthMsg('✗ ' + e.message); } finally { setAuthBusy(false); }
  }
  // 換 token 之後,請站台拿被換掉的那一顆去問 Threads 還能不能用
  async function checkPrev() {
    setAuthBusy(true); setAuthMsg('檢查舊 token 中…');
    try {
      const r = await fetch('/api/threads/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'checkPrev' }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '檢查失敗');
      if (d.status) setAuth(d.status);
      if (!d.total) setAuthMsg('沒有留著的舊 token');
      else if (d.alive) setAuthMsg('✗ 舊 token 還能用。請照下方「怎麼換 token」的第 1 步到 Threads 移除 app,再檢查一次');
      else if (d.unknown) setAuthMsg(`無法判斷(${d.message || '連不上 Threads'}),請稍後再檢查一次`);
      else if (d.lost) setAuthMsg('有舊 token 解不開(TOKEN_SECRET 改過),沒辦法檢查,紀錄已移除');
      else setAuthMsg('✓ 舊 token 已失效,已從雲端刪除');
    } catch (e) { setAuthMsg('✗ ' + e.message); } finally { setAuthBusy(false); }
  }

  return (
    <main className="space-y-6">
      <div className="card border-brand-200 bg-brand-50/40">
        <h1 className="font-display text-2xl font-semibold text-sand-900">⚙️ 連線設定</h1>
        <p className="mt-2 text-sm text-sand-600">在這裡設定 Threads 連線。存到雲端後,系統會在效期剩 10 天內自動續期(排程每 15 分鐘會跑一次 <code>/api/cron/tick</code>,順便檢查),不必再進 Vercel 改設定。</p>
        {auth?.loginOn === false && (
          <p className="mt-3 rounded-md border border-gold-200 bg-gold-50 px-3 py-2 text-sm text-gold-700">登入保護還沒開,知道網址的人都能進來操作。到 Vercel 設好登入密碼(SITE_PASSWORD)、重新部署,就會開始要求登入。</p>
        )}
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-sand-800">🧵 Threads 連線</h2>
          {auth?.configured
            ? <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">已連接{auth.username ? ' @' + auth.username : ''}</span>
            : <span className="rounded-full bg-gold-50 px-2.5 py-0.5 text-xs font-medium text-gold-700">未連接</span>}
        </div>
        {auth?.configured && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-sand-500">
            {auth.userId ? <span>User ID:<span className="text-sand-700">{auth.userId}</span></span> : null}
            {auth.source === 'env' ? <span className="text-gold-600">來源:環境變數(建議改用下方表單存雲端,才能自動續期)</span> : null}
            {(auth.daysLeft !== null && auth.daysLeft !== undefined) ? <span className={auth.daysLeft <= 10 ? 'font-medium text-red-600' : 'text-sand-600'}>效期剩 {auth.daysLeft} 天{auth.daysLeft <= 10 ? '(即將自動續期)' : ''}</span> : null}
            {auth.lastRefreshTs ? <span>上次續期:{new Date(auth.lastRefreshTs).toLocaleDateString('zh-TW')}</span> : null}
            {auth.source === 'cloud' ? (auth.encrypted ? <span className="text-emerald-600">🔒 已加密</span> : <span className="text-gold-600">未加密(建議在 Vercel 設 TOKEN_SECRET)</span>) : null}
            {auth.refreshError ? <span className="text-red-600">續期錯誤:{auth.refreshError}</span> : null}
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <label className="label">Threads User ID（數字）</label>
            <input className="input" value={authUserId} onChange={(e) => setAuthUserId(e.target.value)} placeholder="例:17841400000000000" />
          </div>
          <div>
            <label className="label">Access Token（長效）</label>
            <input className="input" type="password" value={authToken} onChange={(e) => setAuthToken(e.target.value)} placeholder="貼上長效 access token" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={saveAuth} disabled={authBusy} className="btn-primary text-sm disabled:opacity-50">💾 驗證並儲存</button>
          {auth?.configured ? <button type="button" onClick={testAuth} disabled={authBusy} className="btn-secondary text-sm">🔌 測試連線</button> : null}
          {auth?.configured && auth?.source === 'cloud' ? <button type="button" onClick={refreshAuth} disabled={authBusy} className="btn-secondary text-sm">🔄 立即續期</button> : null}
          {auth?.configured && auth?.source === 'cloud' ? <button type="button" onClick={clearAuth} disabled={authBusy} className="btn-secondary text-sm !text-red-600">解除連線</button> : null}
          {authMsg && <span className="text-xs text-sand-600">{authMsg}</span>}
        </div>
        {(auth?.prev?.count > 0 || auth?.prev?.checkedTs > 0) ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-sand-200 bg-sand-50 px-3 py-2 text-xs">
            <span className="font-medium text-sand-700">換掉的舊 token{auth.prev.count > 1 ? `(${auth.prev.count} 顆)` : ''}:</span>
            {auth.prev.count > 0
              ? (auth.prev.aliveCount > 0
                ? <span className="font-medium text-red-600">上次檢查時還能用</span>
                : <span className="text-gold-700">還沒檢查</span>)
              : <span className="text-emerald-700">已確認失效(檢查於 {new Date(auth.prev.checkedTs).toLocaleString('zh-TW')})</span>}
            {auth.prev.count > 0 ? <button type="button" onClick={checkPrev} disabled={authBusy} className="btn-secondary !px-2.5 !py-1 text-xs">檢查舊 token 是否已失效</button> : null}
          </div>
        ) : null}
        <p className="text-[11px] leading-relaxed text-sand-400">貼上 <strong>@bestfriend.clinic</strong> 的長效 token（scope 需 threads_basic、threads_content_publish、threads_manage_insights）。Token 不會顯示原文{auth?.encAvailable === true ? ',而且會加密存放' : auth?.encAvailable === false ? ',但加密還沒開(要在 Vercel 設 TOKEN_SECRET)' : ''}。</p>
        <details className="text-xs leading-relaxed text-sand-600">
          <summary className="cursor-pointer font-medium text-sand-700">怎麼換 token(舊的要失效才算換完)</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>用 @bestfriend.clinic 登入 Threads,到「設定 → 更多設定 → 網站權限 → 使用中」,把這個發文用的 app 移除。在 Meta 產生新 token 並不會讓舊的失效,要移除 app 才會。</li>
            <li>回到這裡按「測試連線」,應該會顯示連線失敗,代表舊 token 已經不能用了。</li>
            <li>到 Meta 開發者後台重新產生長效 token(如果要求重新接受測試人員邀請,到 Threads 的「網站權限 → 邀請」接受),貼到上面按「驗證並儲存」。</li>
            <li>儲存後這裡會多出一列「換掉的舊 token」,按「檢查舊 token 是否已失效」再確認一次。這一列沒出現的話,代表舊的那顆沒留到,以第 2 步的結果為準。</li>
          </ol>
          <p className="mt-2">第 1 步到第 3 步之間排程發文會失敗,請挑半小時內沒有排程貼文的時間做。</p>
        </details>
      </div>
    </main>
  );
}
