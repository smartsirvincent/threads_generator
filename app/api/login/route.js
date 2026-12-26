// 網站登入 / 登出。密碼是環境變數 SITE_PASSWORD(見 lib/site-auth.js),對了就發一個 30 天的登入 cookie。
import { NextResponse } from 'next/server';
import { SESSION_COOKIE, SESSION_DAYS, sitePassword, makeSession, passwordMatches } from '@/lib/site-auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieBase = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });

export async function POST(req) {
  const body = await req.json().catch(() => ({}));

  if (body.action === 'logout') {
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, '', { ...cookieBase(), maxAge: 0 });
    return res;
  }

  const password = sitePassword();
  if (!password) return NextResponse.json({ error: '網站尚未設定登入密碼(環境變數 SITE_PASSWORD)' }, { status: 503 });

  if (!(await passwordMatches(body.password, password))) {
    await sleep(800);   // 每猜錯一次都要多等一下,拖慢亂猜
    return NextResponse.json({ error: '密碼不對' }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await makeSession(password), { ...cookieBase(), maxAge: SESSION_DAYS * 86400 });
  return res;
}
