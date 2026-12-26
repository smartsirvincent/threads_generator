// Threads 連線設定:GET 回連線狀態(帳號/到期/最後續期);POST 儲存憑證 / 立即續期 / 解除 / 檢查換掉的舊 token
import { NextResponse } from 'next/server';
import {
  readThreadsAuth, readThreadsAuthState, writeThreadsAuth, saveThreadsAuth, clearThreadsAuth, getThreadsCreds,
  validateThreadsToken, refreshThreadsToken, maybeRefreshThreadsToken, checkPrevTokens,
} from '@/lib/threads.js';
import { checkLogin, sitePassword } from '@/lib/site-auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAY = 86400000;

async function status() {
  const { auth: a, prev } = await readThreadsAuthState();
  const creds = await getThreadsCreds();
  const now = Date.now();
  const expiresTs = a?.expiresTs || 0;
  return {
    configured: creds.ok,
    source: creds.source,               // 'cloud' | 'env'
    username: a?.username || '',
    userId: a?.userId || (creds.source === 'env' ? creds.userId : '') || '',
    expiresTs,
    daysLeft: expiresTs ? Math.round((expiresTs - now) / DAY) : null,
    lastRefreshTs: a?.lastRefreshTs || 0,
    refreshError: a?.refreshError || '',
    encrypted: !!a?.token?.enc,
    encAvailable: !!process.env.TOKEN_SECRET,
    loginOn: !!sitePassword(),          // 有沒有開登入保護(連線設定頁用來提醒)
    // 換 token 之後留著的舊 token:還有幾顆沒確認失效、上次確認全部失效的時間(不含 token 本身)
    prev,
  };
}

export async function GET() {
  try { return NextResponse.json(await status()); }
  catch (e) { return NextResponse.json({ error: e.message }, { status: 500 }); }
}

export async function POST(req) {
  // 這支會換掉或清掉發文用的 token,除了 middleware 之外自己再確認一次登入
  const denied = await checkLogin(req);
  if (denied) return NextResponse.json({ error: denied.error, needLogin: denied.needLogin }, { status: denied.status });
  const body = await req.json().catch(() => ({}));
  const action = body.action || 'save';
  try {
    if (action === 'test') {
      const c = await getThreadsCreds();
      if (!c.ok) return NextResponse.json({ ok: false, error: '尚未設定 Threads 連線' }, { status: 400 });
      try {
        const info = await validateThreadsToken(c.token);
        // 自我修復:若儲存的 userId 與 /me 回的真實 Threads ID 不同,更新成正確的(否則發文會失敗)
        let healed = false;
        const a = await readThreadsAuth();
        if (a && info.id && a.userId !== info.id) {
          await writeThreadsAuth({ ...a, userId: info.id, username: info.username || a.username });
          healed = true;
        }
        return NextResponse.json({ ok: true, username: info.username, id: info.id, source: c.source, healed, status: await status() });
      } catch (e) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
      }
    }
    if (action === 'refresh') {
      const r = await maybeRefreshThreadsToken({ force: true });
      return NextResponse.json({ ...r, status: await status() });
    }
    if (action === 'clear') {
      await clearThreadsAuth();
      return NextResponse.json({ ok: true, cleared: true, status: await status() });
    }
    // 換 token 之後,確認被換掉的舊 token 真的不能用了(只問 Threads「這顆 token 是誰」,不會發文)
    if (action === 'checkPrev') {
      const r = await checkPrevTokens();
      return NextResponse.json({ ok: true, ...r, status: await status() });
    }
    // save
    const userId = String(body.userId || '').trim();
    const accessToken = String(body.accessToken || '').trim();
    if (!userId || !accessToken) return NextResponse.json({ error: '請填 User ID 與 Access Token' }, { status: 400 });

    // 1) 先驗證 token 可用,拿 username 與「真實 Threads user id」(發文一定要用這個 id)
    let info = { id: '', username: '' };
    try { info = await validateThreadsToken(accessToken); }
    catch (e) { return NextResponse.json({ error: `Token 驗證失敗:${e.message}` }, { status: 400 }); }
    const realUserId = info.id || userId; // 以 /me 回的 id 為準,使用者填的常是別的 id

    // 2) 嘗試立即續期以取得精準效期(舊 token >24h 會成功;全新 token 會失敗→退回 60 天估計)
    let finalToken = accessToken;
    let expiresTs = Date.now() + 60 * DAY;
    try {
      const { access_token, expiresIn } = await refreshThreadsToken(accessToken);
      finalToken = access_token;
      expiresTs = Date.now() + expiresIn * 1000;
    } catch (_) { /* 全新 token 尚不可續期,沿用並以 60 天估計 */ }

    await saveThreadsAuth({ userId: realUserId, token: finalToken, username: info.username, expiresTs });
    return NextResponse.json({ ok: true, username: info.username, userId: realUserId, status: await status() });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
