// Threads 發文 + 發文 log + 排程佇列 的共用伺服器邏輯(給 /api/threads/post、/api/queue、/api/cron 用)
import crypto from 'crypto';
import { uploadRawToCloudinary, listRawResources, hasCloudinary, hasAdminCloudinary } from '@/lib/cloudinary.js';
import { makeProductCheck, BlockedProductError } from '@/lib/open-products.js';

const BASE = 'https://graph.threads.net/v1.0';
const LOG_ID = 'threads-generator/postlog/best-friend';
const LOG_PREFIX = 'threads-generator/postlog/';
const QUEUE_ID = 'threads-generator/queue/best-friend';
const QUEUE_PREFIX = 'threads-generator/queue/';
const PRICE_ID = 'threads-generator/pricechanges/best-friend';
const PRICE_PREFIX = 'threads-generator/pricechanges/';
const SETTINGS_ID = 'threads-generator/settings/best-friend';
const SETTINGS_PREFIX = 'threads-generator/settings/';
const AUTH_ID = 'threads-generator/threadsauth/best-friend';
const AUTH_PREFIX = 'threads-generator/threadsauth/';

const DAY = 86400000;
const LONG_LIVED_MS = 60 * DAY; // Threads 長效 token 效期約 60 天
// 雲端 JSON 文件寫入的逾時:卡住就丟錯,讓呼叫端重試或收尾,不要掛到函式執行上限
const DOC_WRITE_TIMEOUT_MS = 60000;

// ── token 靜態加密(有設 TOKEN_SECRET 才加密,否則明文存;讓最敏感的憑證不至於裸放在雲端 JSON) ──
function encToken(text) {
  const key = process.env.TOKEN_SECRET;
  if (!key || !text) return { v: text || '', enc: false };
  const k = crypto.createHash('sha256').update(key).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return { v: Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'), enc: true };
}
function decToken(stored) {
  if (!stored) return '';
  if (!stored.enc) return stored.v || '';
  const key = process.env.TOKEN_SECRET;
  if (!key) return ''; // 無金鑰無法解密
  try {
    const k = crypto.createHash('sha256').update(key).digest();
    const raw = Buffer.from(stored.v, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch (_) { return ''; }
}

// 雲端存的 Threads 憑證(跨裝置、不需重新部署)
// 整份文件的原始內容。解除連線之後可能沒有 userId、只剩「換掉的舊 token」(見 prevTokens),所以另外留這個讀法。
//   預設:讀不到就回 null(跟以前一樣,只影響顯示與「這一輪先不發」)
//   strict:讀取失敗就丟錯,給「讀了要改、改了要寫回」而且不能把讀取失敗當成沒資料的地方用
async function readAuthDoc({ strict = false } = {}) {
  const d = strict
    ? await readDoc(AUTH_PREFIX, 'best-friend')
    : await readDoc(AUTH_PREFIX, 'best-friend').catch(() => null);
  return (d && typeof d === 'object') ? d : null;
}
// 目前可用的憑證(沒有 userId 就當成沒設定)
export async function readThreadsAuth() {
  const d = await readAuthDoc();
  return d?.userId ? d : null;
}
// 設定頁要的兩樣東西一次讀完(每讀一次雲端文件就用掉一次 Cloudinary 管理 API 的額度)
export async function readThreadsAuthState() {
  const d = await readAuthDoc();
  return { auth: d?.userId ? d : null, prev: prevTokenInfo(d) };
}
export async function writeThreadsAuth(auth) {
  if (!hasCloudinary()) throw new Error('Cloudinary 未設定');
  const buffer = Buffer.from(JSON.stringify(auth || {}, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: AUTH_ID, filename: 'threadsauth.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// ── 換 token 時把被換掉的留下來,之後可以檢查它們是不是真的失效了 ──
// 在 Meta 產生新 token 並不會讓舊的失效(舊的還能被拿去續期),要到 Threads 把 app 移除才會。
// 所以換完之後要能確認舊的真的不能用了:被換掉的 token 加密留在 prevTokens,checkPrevTokens 一顆一顆去問 Threads,
// 確認失效的就刪掉。留的是清單不是單一顆:連續換兩次(例如第一次貼錯)時,最早那顆才是最需要確認的,不能被擠掉。
// 沒設 TOKEN_SECRET 就不留(不要在雲端多放一份明文)。
//   prevTokens    = [{ v, enc, ts: 被換掉的時間, okTs: 上次檢查發現「還能用」的時間(沒檢查過是 0) }],新的在前
//   prevCheckedTs = 上次檢查完、清單全部確認失效的時間
const PREV_MAX = 5;
function prevList(doc) {
  return Array.isArray(doc?.prevTokens) ? doc.prevTokens.filter((p) => p && p.v) : [];
}
// 存新 token(或解除連線,newPlain 傳空字串)之後,文件裡跟舊 token 有關的欄位
function prevFields(doc, newPlain) {
  let list = prevList(doc);
  if (process.env.TOKEN_SECRET) {
    const cur = doc?.token ? decToken(doc.token) : '';
    // 清單裡跟「現在這顆」或「新存的這顆」相同的先拿掉,避免重複,也避免把正在用的當成舊的。解不開的留著,檢查時會處理
    list = list.filter((p) => { const t = decToken(p); return !t || (t !== cur && t !== newPlain); });
    if (cur && cur !== newPlain) list.unshift({ ...encToken(cur), ts: Date.now(), okTs: 0 });
    list = list.slice(0, PREV_MAX);
  }
  const out = {};
  if (list.length) out.prevTokens = list;
  if (doc?.prevCheckedTs) out.prevCheckedTs = doc.prevCheckedTs;
  return out;
}
// 給設定頁顯示用(不含 token 本身):還留著幾顆、其中幾顆上次檢查時還能用、上次確認全部失效的時間
function prevTokenInfo(doc) {
  const list = prevList(doc);
  return { count: list.length, aliveCount: list.filter((p) => p.okTs).length, checkedTs: doc?.prevCheckedTs || 0 };
}
// 問 Threads 這顆 token 還能不能用(只查「這顆 token 是誰」,不會發文)。
//   alive   = 還能用
//   dead    = Threads 明確回「這顆 token 無效」(OAuth 錯誤碼 190:過期、被撤銷、app 被移除都是這個碼)
//   unknown = 連不上、被限流或其他錯誤。這種情況不能當成「已失效」
export async function probeThreadsToken(token) {
  try {
    const r = await fetch(`${BASE}/me?fields=id`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(20000) });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.id) return { state: 'alive', message: '' };
    const message = String(d?.error?.message || `HTTP ${r.status}`).slice(0, 200);
    return { state: d?.error?.code === 190 ? 'dead' : 'unknown', message };
  } catch (e) {
    return { state: 'unknown', message: String(e.message).slice(0, 200) };
  }
}
// 檢查換掉的舊 token。確認失效的從雲端刪掉;還能用的留著(記下檢查時間),之後可以再檢查;問不到的原樣留著。
// 回 { total, dead, alive, unknown, lost, message }:各有幾顆。lost = 解不開(TOKEN_SECRET 改過)所以沒辦法檢查的。
export async function checkPrevTokens() {
  // 讀取失敗要丟錯:這裡如果把「讀不到」當成「沒有舊 token」,使用者會以為已經沒事了
  const doc = await readAuthDoc({ strict: true });
  const list = prevList(doc);
  const res = { total: list.length, dead: 0, alive: 0, unknown: 0, lost: 0, message: '' };
  if (!list.length) return res;
  const verdict = new Map();   // 密文 → 結果(每顆的密文都不一樣,拿來認哪一顆)
  for (const p of list) {
    const plain = decToken(p);
    const r = plain ? await probeThreadsToken(plain) : { state: 'lost', message: '' };
    verdict.set(p.v, r.state);
    res[r.state] += 1;
    if (r.state === 'unknown' && !res.message) res.message = r.message;
  }
  if (res.dead || res.alive || res.lost) {
    // 重讀再改:問 Threads 的這幾秒內,排程可能剛好續期寫了新內容,不能拿手上這份舊的整份蓋回去
    const fresh = await readAuthDoc({ strict: true });
    if (!fresh) throw new Error('檢查完了但雲端的憑證文件讀不到,結果沒存下來,請再按一次');
    const now = Date.now();
    const next = prevList(fresh)
      .filter((p) => verdict.get(p.v) !== 'dead' && verdict.get(p.v) !== 'lost')
      .map((p) => (verdict.get(p.v) === 'alive' ? { ...p, okTs: now } : p));
    const { prevTokens: _old, prevCheckedTs: _ts, ...rest } = fresh;
    const out = { ...rest };
    if (next.length) out.prevTokens = next;
    // 「全部確認失效」的時間:清單清空,而且沒有任何一顆是因為解不開才拿掉的,才記
    if (!next.length && !res.lost) out.prevCheckedTs = now;
    await writeThreadsAuth(out);
  }
  return res;
}

// 儲存憑證(token 進來是明文,存前自動加密)
export async function saveThreadsAuth({ userId, token, username = '', expiresTs = 0 }) {
  const now = Date.now();
  const doc = await readAuthDoc();
  const plain = String(token).trim();
  await writeThreadsAuth({
    userId: String(userId).trim(),
    token: encToken(plain),
    username,
    expiresTs: expiresTs || (now + LONG_LIVED_MS),
    updatedTs: now,
    lastRefreshTs: doc?.userId ? (doc.lastRefreshTs || 0) : 0,
    refreshError: '',
    ...prevFields(doc, plain),
  });
}
// 解除連線:目前這顆 token 拿掉,但照樣加密留著當「換掉的舊 token」,之後還能檢查它失效了沒
export async function clearThreadsAuth() {
  const doc = await readAuthDoc();
  await writeThreadsAuth({ ...prevFields(doc, '') });
}

// 取得可用憑證:優先雲端,退回環境變數(向下相容)
export async function getThreadsCreds() {
  try {
    const a = await readThreadsAuth();
    if (a?.userId && a?.token) {
      const token = decToken(a.token);
      if (token) return { userId: a.userId, token, ok: true, source: 'cloud', expiresTs: a.expiresTs || 0 };
    }
  } catch (_) {}
  const userId = process.env.THREADS_USER_ID;
  const token = process.env.THREADS_ACCESS_TOKEN;
  return { userId, token, ok: !!(userId && token), source: 'env', expiresTs: 0 };
}
// 舊的同步版(僅環境變數)保留給尚未改的呼叫端
export function threadsCreds() {
  const userId = process.env.THREADS_USER_ID;
  const token = process.env.THREADS_ACCESS_TOKEN;
  return { userId, token, ok: !!(userId && token) };
}

// 驗證 token 是否有效,回 { id, username }
export async function validateThreadsToken(token) {
  const qs = new URLSearchParams({ fields: 'id,username', access_token: token }).toString();
  const r = await fetch(`${BASE}/me?${qs}`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error?.message || `HTTP ${r.status}`);
  return { id: d.id || '', username: d.username || '' };
}
// 用現有長效 token 換一顆新的(效期重新計 60 天;token 需已存在 >24h)
export async function refreshThreadsToken(token) {
  const qs = new URLSearchParams({ grant_type: 'th_refresh_token', access_token: token }).toString();
  const r = await fetch(`https://graph.threads.net/refresh_access_token?${qs}`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(d?.error?.message || `HTTP ${r.status}`);
  return { access_token: d.access_token, expiresIn: Number(d.expires_in) || (60 * 86400) };
}
// cron 每日呼叫:剩 <thresholdDays 天(預設 10)就自動續期;force 則不管剩幾天都續
export async function maybeRefreshThreadsToken({ thresholdDays = 10, force = false } = {}) {
  let a = await readThreadsAuth();
  if (!a?.userId || !a?.token) return { refreshed: false, reason: 'no-cloud-token' };
  const token = decToken(a.token);
  if (!token) return { refreshed: false, reason: 'cannot-decrypt' };
  // 設了 TOKEN_SECRET 之後,把先前以明文存的 token 加密存回去(只會做一次;內容不變,只是不再裸放在雲端)。
  // 存不成也沒關係,token 照樣能用,下一輪再試。
  const note = {};
  if (process.env.TOKEN_SECRET && !a.token.enc) {
    const sealed = { ...a, token: encToken(token) };
    try { await writeThreadsAuth(sealed); a = sealed; note.encrypted = true; }
    catch (e) { note.encrypted = false; }
  }
  const now = Date.now();
  const expiresTs = a.expiresTs || 0;
  const daysLeft = expiresTs ? Math.round((expiresTs - now) / DAY) : null;
  if (!force && expiresTs && (expiresTs - now) > thresholdDays * DAY) {
    return { refreshed: false, reason: 'not-due', daysLeft, ...note };
  }
  // 續期要問 Threads,來回一兩秒。這中間如果有人在設定頁換了 token 或解除連線,
  // 就不能拿手上這份舊的寫回去(會把剛換上的新 token 蓋成舊的)。寫之前重讀一次確認沒被動過。
  const unchanged = async () => {
    const cur = await readAuthDoc();
    return !!cur && cur.userId === a.userId && (cur.updatedTs || 0) === (a.updatedTs || 0);
  };
  try {
    const { access_token, expiresIn } = await refreshThreadsToken(token);
    if (!(await unchanged())) return { refreshed: false, reason: 'changed-meanwhile', daysLeft, ...note };
    await writeThreadsAuth({ ...a, token: encToken(access_token), expiresTs: now + expiresIn * 1000, lastRefreshTs: now, refreshError: '' });
    return { refreshed: true, daysLeft, newDaysLeft: Math.round(expiresIn / 86400), ...note };
  } catch (e) {
    if (await unchanged()) await writeThreadsAuth({ ...a, refreshError: String(e.message).slice(0, 200) });
    return { refreshed: false, reason: 'error', error: String(e.message).slice(0, 200), daysLeft, ...note };
  }
}

async function tPost(path, params) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${BASE}/${path}?${qs}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `HTTP ${res.status}`);
    err.code = Number(data?.error?.code) || 0; err.httpStatus = res.status;
    throw err;
  }
  return data;
}

// Threads 發文分兩步:先建草稿(container),再按發佈。草稿要處理幾秒到半分鐘,還沒好就按會回
// 「The requested resource does not exist」。以前建好就馬上按,2026-09 到 12 月有 32 則這樣沒發出去。
// 所以先問狀態,好了才按;按了回錯誤就再問一次:其實已經發出去的當成功,還沒發的隔一下再按。
// 同一份草稿只能發佈一次,重按不會變成兩則。官方說明:developers.facebook.com/docs/threads/troubleshooting
const PUBLISH_WAIT_MS = 40000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 值得再按一次的錯誤:連線中斷、對方伺服器出錯、草稿還沒好(24)。token、權限、次數上限這些再按也一樣
const canRetryPublish = (e) => !e.httpStatus || e.httpStatus >= 500 || [1, 2, 24].includes(e.code) || /does not exist/i.test(e.message);
async function containerStatus(id, token) {
  try {
    const qs = new URLSearchParams({ fields: 'status,error_message', access_token: token }).toString();
    const r = await fetch(`${BASE}/${id}?${qs}`, { signal: AbortSignal.timeout(10000) });
    return r.ok ? await r.json() : {};
  } catch (_) { return {}; }   // 查不到狀態就直接試著按發佈
}
// 回傳貼文 id;已經發出去、只是沒收到回應的話回空字串
async function publishContainer(userId, id, token) {
  const until = Date.now() + PUBLISH_WAIT_MS;
  let last = null;
  for (let wait = 1000; ; wait = Math.min(wait * 2, 5000)) {
    await sleep(wait);
    const s = await containerStatus(id, token);
    if (s.status === 'PUBLISHED') return '';
    if (s.status === 'ERROR' || s.status === 'EXPIRED') throw new Error(`Threads 處理這則貼文失敗(${s.error_message || s.status})`);
    if (Date.now() > until) throw new Error(`Threads 一直沒處理好這則貼文,這次沒發出去,可以再發一次${last ? `(${last.message})` : ''}`);
    if (s.status === 'IN_PROGRESS') continue;
    try {
      const d = await tPost(`${userId}/threads_publish`, { creation_id: id, access_token: token });
      return d.id || '';
    } catch (e) {
      if (!canRetryPublish(e)) throw e;
      last = e;
    }
  }
}

// 發一則貼文(有 imageUrl 則發圖文,否則純文字),回 { mediaId, permalink }
export async function publishThreads(text, imageUrl = '') {
  const { userId, token, ok } = await getThreadsCreds();
  if (!ok) throw new Error('Threads 尚未設定(請到「連線設定」設定,或填環境變數)');
  const body = (text || '').trim();
  if (!body && !imageUrl) throw new Error('內容空白');
  if (body.length > 500) throw new Error('超過 500 字');
  // 硬規則:只能提有開放的療程。立即發送、排程、廣告圖片都經過這裡,在這裡擋就不會有漏掉的路徑。
  // 讀不到療程清單會直接丟錯、這次不發:寧可晚一點發,也不要把沒開放的療程發出去。
  const blocked = makeProductCheck(await readProducts())(body);
  if (blocked.length) throw new BlockedProductError(blocked, body);
  const createParams = imageUrl
    ? { media_type: 'IMAGE', image_url: imageUrl, text: body, access_token: token }
    : { media_type: 'TEXT', text: body, access_token: token };
  // 建草稿還不會發出去,對方伺服器出錯時可以放心再建一次
  const create = () => tPost(`${userId}/threads`, createParams);
  const created = await create().catch(async (e) => { if (!canRetryPublish(e)) throw e; await sleep(3000); return create(); });
  if (!created.id) throw new Error('建立容器失敗');
  const mediaId = await publishContainer(userId, created.id, token);
  let permalink = '';
  if (mediaId) try {
    const qs = new URLSearchParams({ fields: 'permalink', access_token: token }).toString();
    const r = await fetch(`${BASE}/${mediaId}?${qs}`, { signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    permalink = d?.permalink || '';
  } catch (_) {}
  return { mediaId, permalink };
}
// 相容舊呼叫:純文字
export async function publishThreadsText(text) { return publishThreads(text, ''); }

// 讀雲端 JSON 文件。
//   回 null = 這份文件還不存在(第一次用)
//   丟錯    = 讀取失敗(網路、Cloudinary 出錯、內容壞掉)
// 這兩種一定要分開。這裡的資料都是「讀整份 → 改 → 整份寫回」,讀取失敗如果也當成「沒有資料」,
// 接下來那次存檔就會把整份資料蓋成空的。所以:會寫回去的讀取一律讓錯誤丟出去,不要吞掉。
async function readDoc(prefix, includes) {
  if (!hasAdminCloudinary()) return null;
  const list = await listRawResources({ prefix });
  const match = list.find((r) => (r.public_id || '').includes(includes));
  if (!match?.secure_url) return null;
  const r = await fetch(match.secure_url, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`讀取雲端資料失敗(${prefix} HTTP ${r.status})`);
  return r.json();
}

// 只拿來顯示/統計:讀不到就當空的
export async function readPostLog() {
  const d = await readDoc(LOG_PREFIX, 'best-friend').catch(() => null);
  return Array.isArray(d?.entries) ? d.entries : [];
}
export async function appendPostLog(entry) {
  if (!hasCloudinary()) return;
  // 要寫回去,所以讀取失敗就丟錯(不能當成空的,否則整份發文紀錄會被蓋掉)
  const d = await readDoc(LOG_PREFIX, 'best-friend');
  const entries = Array.isArray(d?.entries) ? d.entries : [];
  entries.unshift(entry);
  const buffer = Buffer.from(JSON.stringify({ entries: entries.slice(0, 3000) }, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: LOG_ID, filename: 'postlog.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// 讀取失敗會丟錯,不會回空陣列(理由見 readDoc)
export async function readQueue() {
  const d = await readDoc(QUEUE_PREFIX, 'best-friend');
  if (d == null) return [];
  if (!Array.isArray(d.items)) throw new Error('佇列資料格式不對,先不動它');
  return d.items;
}
export async function writeQueue(items) {
  if (!hasCloudinary()) throw new Error('Cloudinary 未設定');
  const buffer = Buffer.from(JSON.stringify({ items: items.slice(0, 3000), savedAt: Date.now() }, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: QUEUE_ID, filename: 'queue.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// 價格異動紀錄:{name, from, to, ts}。/brand 存檔時記錄,更新未發內容時套用。
export async function readPriceChanges() {
  const d = await readDoc(PRICE_PREFIX, 'best-friend');   // 讀取失敗會丟錯(理由見 readDoc)
  return Array.isArray(d?.changes) ? d.changes : [];
}
export async function writePriceChanges(changes) {
  if (!hasCloudinary()) throw new Error('Cloudinary 未設定');
  const buffer = Buffer.from(JSON.stringify({ changes: changes.slice(0, 500), savedAt: Date.now() }, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: PRICE_ID, filename: 'pricechanges.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// 設定(每日自動產文開關等)。讀取失敗會丟錯,不會回預設值(理由見 readDoc):
// 排程每幾分鐘就讀寫一次設定,讀取失敗若回預設值,下一次存檔就把使用者的設定整份洗掉。
export async function readSettings() {
  const d = await readDoc(SETTINGS_PREFIX, 'best-friend');
  return (d && typeof d === 'object') ? d : { dailyAuto: false, lastAutoTs: 0 };
}
export async function writeSettings(s) {
  if (!hasCloudinary()) throw new Error('Cloudinary 未設定');
  const buffer = Buffer.from(JSON.stringify(s, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: SETTINGS_ID, filename: 'settings.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// 每週排程範本(週期性):slots = [{id, weekday(0-6), time 'HH:MM', topicId}]
const WEEKLY_ID = 'threads-generator/weekly/best-friend';
const WEEKLY_PREFIX = 'threads-generator/weekly/';
export async function readWeekly() {
  const d = await readDoc(WEEKLY_PREFIX, 'best-friend').catch(() => null);
  return Array.isArray(d?.slots) ? d.slots : [];
}
export async function writeWeekly(slots) {
  if (!hasCloudinary()) throw new Error('Cloudinary 未設定');
  const buffer = Buffer.from(JSON.stringify({ slots: (slots || []).slice(0, 500), savedAt: Date.now() }, null, 2), 'utf-8');
  await uploadRawToCloudinary(buffer, { publicId: WEEKLY_ID, filename: 'weekly.json', overwrite: true, timeoutMs: DOC_WRITE_TIMEOUT_MS });
}

// 主題庫(讀,給 cron 挑主題用)。讀取失敗會丟錯:
// 當成「沒有主題」的話,排程會以為今天沒有時段要產文,整天的自動產文就被跳過了。
export async function readTopics() {
  const d = await readDoc('threads-generator/topics/', 'best-friend');
  return Array.isArray(d?.topics) ? d.topics : [];
}

// 品牌固定槽(讀,給 cron 帶入品牌/診所)。讀取失敗會丟錯:
// 讀不到就改用內建的預設品牌資料產文,會產出不像這個品牌的內容,不如這一輪先不產、下一輪再試。
export async function readCanonicalProfile() {
  const d = await readDoc('threads-generator/profiles/', '泰國醫美_Best_Friend');
  // 存檔格式是 { name, profile: {品牌、療程、價格…}, savedAt },要用的是裡面那一層。
  // 以前直接把外層攤開用,結果排程自動產的文拿不到使用者存的療程與價格,一直在用程式內建的舊預設值。
  return (d && d.profile && typeof d.profile === 'object') ? d.profile : d;
}

// 目前的療程清單(含有沒有開放),給「只能提有開放的療程」這條規則用。
// 讀取失敗、或還沒存過,都丟錯:不知道哪些有開放的時候,不能當成「全部都可以提」。
// 同一輪會連續用到好幾次,所以記一分鐘。
const PRODUCTS_TTL_MS = 60000;
let productsCache = { ts: 0, list: null };
export async function readProducts() {
  if (productsCache.list && Date.now() - productsCache.ts < PRODUCTS_TTL_MS) return productsCache.list;
  let list = null; let why = '';
  try { list = (await readCanonicalProfile())?.products; } catch (e) { why = `(${String(e.message).slice(0, 80)})`; }
  if (!Array.isArray(list) || !list.length) {
    const err = new Error(`讀不到品牌頁的療程清單,沒辦法確認哪些療程有開放${why}。請稍後再試;一直這樣的話,到「品牌與療程」確認療程都在,再按一次儲存。`);
    err.retryable = true;   // 內容沒有問題,只是現在沒辦法確認:排程看到會留到下一輪,不會記成失敗
    throw err;
  }
  productsCache = { ts: Date.now(), list };
  return list;
}
