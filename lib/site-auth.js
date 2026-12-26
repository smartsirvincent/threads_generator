// 網站登入:一組共用密碼(環境變數 SITE_PASSWORD)+ 簽章 cookie。
// 這個站沒有帳號系統,但它能直接發文到 Threads、改排程、花 AI 額度,所以不能讓知道網址的人就進得來。
// 只用 Web Crypto,middleware(Edge)和 API 路由(Node)都能用同一份。

export const SESSION_COOKIE = 'tg_session';
export const SESSION_DAYS = 30;

// 登入保護上線到哪一步:
//   false(現在):SITE_PASSWORD 還沒設之前,網站照舊能用;設好並重新部署,就自動開始要求登入。排程密鑰 CRON_SECRET 也一樣。
//   true:部署出去的站只要漏設就擋下(503),不會悄悄變回任何人都能操作。
// 三個環境變數都設好、確認登入和排程都正常之後,把這裡改成 true。
export const AUTH_REQUIRED = false;

const enc = new TextEncoder();

function b64url(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

// 比對兩個字串,花的時間不隨「前面幾個字對了」而變(避免被一個字一個字試出來)
export function safeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

export function sitePassword() {
  return process.env.SITE_PASSWORD || '';
}

// cookie 內容:「到期時間.簽章」。簽章的金鑰就是密碼本身,所以改了 SITE_PASSWORD,所有舊的登入都會失效。
export async function makeSession(password, now = Date.now()) {
  const exp = now + SESSION_DAYS * 86400000;
  return `${exp}.${await hmac(password, `tg-session-v1.${exp}`)}`;
}

export async function verifySession(value, password, now = Date.now()) {
  if (!value || !password) return false;
  const i = String(value).indexOf('.');
  if (i <= 0) return false;
  const expText = String(value).slice(0, i);
  if (!/^\d{1,16}$/.test(expText)) return false;
  const exp = Number(expText);
  if (!(exp > now)) return false;
  return safeEqual(String(value).slice(i + 1), await hmac(password, `tg-session-v1.${exp}`));
}

// 密碼比對:兩邊先各算一次 HMAC 再比,長度和內容都不會從回應時間漏出去
export async function passwordMatches(input, password) {
  if (!password || typeof input !== 'string' || !input) return false;
  const [a, b] = await Promise.all([hmac('tg-password-compare', input), hmac('tg-password-compare', password)]);
  return safeEqual(a, b);
}

// 路由自己再檢查一次登入。middleware 已經擋過一次,這是第二道,給「會直接發文、會動到 Threads 憑證」的路由用:
// 就算哪天 middleware 的放行清單被改錯,這幾個動作也不會跟著變成公開。
// 回 null = 通過;否則回 { status, error, needLogin },由路由照著回應。
export async function checkLogin(req) {
  const password = sitePassword();
  if (!password) {
    // 跟 middleware 同一套規則:本機開發放行;部署出去的看 AUTH_REQUIRED
    return AUTH_REQUIRED && process.env.NODE_ENV === 'production' ? { status: 503, error: '網站尚未設定登入密碼(環境變數 SITE_PASSWORD),目前不開放。' } : null;
  }
  const header = req?.headers?.get?.('cookie') || '';
  const hit = header.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${SESSION_COOKIE}=`));
  const value = hit ? hit.slice(SESSION_COOKIE.length + 1) : '';
  if (await verifySession(value, password)) return null;
  return { status: 401, error: '請先登入(重新整理頁面即可回到登入畫面)', needLogin: true };
}
