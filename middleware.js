// 全站登入檢查:除了下面列的路徑,所有頁面與 API 都要先登入(見 lib/site-auth.js)。
import { NextResponse } from 'next/server';
import { AUTH_REQUIRED, SESSION_COOKIE, sitePassword, verifySession } from './lib/site-auth.js';

// 不看登入 cookie 的路徑(要一字不差才算):
//   /login、/api/login  登入本身
//   /api/cron/tick      排程端點。呼叫它的是 Vercel 排程和 GitHub Actions,沒有 cookie;
//                       它自己檢查 Authorization: Bearer <CRON_SECRET>(見該檔)。
//                       這裡如果把它導去登入頁,排程會收到轉址就當成結束,貼文就不會發了,而且不會報錯。
// 要在這裡加新路徑之前先想清楚:加進來就等於對全世界公開,那支程式必須自己會驗證來的人是誰。
const OPEN_PATHS = new Set(['/login', '/api/login', '/api/cron/tick']);

// 建置出來的靜態檔(JS、CSS、字型):裡面沒有資料,登入頁也要用到,所以不用登入。
// 只認「長得就是靜態檔」的路徑。有 %、..、反斜線這類寫法的一律照一般路徑檢查,免得有人借這條路繞過去。
const STATIC_ASSET = /^\/_next\/static\/[A-Za-z0-9_\-./]+$/;
const isStaticAsset = (pathname) => STATIC_ASSET.test(pathname) && !pathname.includes('..');

export async function middleware(req) {
  const { pathname, search } = req.nextUrl;
  if (OPEN_PATHS.has(pathname) || isStaticAsset(pathname)) return NextResponse.next();

  const isApi = pathname.startsWith('/api/');
  const password = sitePassword();
  if (!password) {
    // 沒設 SITE_PASSWORD:本機開發放行;部署出去的,AUTH_REQUIRED 打開之前照舊開放,打開之後一律擋下
    // (寧可整站打不開,也不要因為漏設一個環境變數就變回任何人都能操作)。
    if (!AUTH_REQUIRED || process.env.NODE_ENV !== 'production') return NextResponse.next();
    const msg = '網站尚未設定登入密碼(環境變數 SITE_PASSWORD),目前不開放。';
    return isApi
      ? NextResponse.json({ error: msg }, { status: 503 })
      : new NextResponse(msg, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value, password)) return NextResponse.next();

  if (isApi) return NextResponse.json({ error: '請先登入(重新整理頁面即可回到登入畫面)', needLogin: true }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  url.search = '';
  const next = pathname + (search || '');
  if (next !== '/') url.searchParams.set('next', next);
  return NextResponse.redirect(url);
}

// 故意不設 matcher:每一個請求都經過上面的檢查,靜態檔由上面的 isStaticAsset 放行。
// (用 matcher 排除 _next/static 的寫法,比對的是還沒整理過的原始路徑,不如在這裡看整理過的 pathname 來得確定。)
