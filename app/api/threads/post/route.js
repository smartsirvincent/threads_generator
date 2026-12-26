// 一鍵發到 Threads(立即)+ 依主題寫入發文 log
import { NextResponse } from 'next/server';
import { getThreadsCreds, publishThreads, appendPostLog } from '@/lib/threads.js';
import { checkLogin } from '@/lib/site-auth.js';

export const runtime = 'nodejs';
export const maxDuration = 120;   // 要等 Threads 處理好才發得出去,平常幾秒,最久 40 幾秒

export async function GET() {
  const c = await getThreadsCreds();
  return NextResponse.json({ configured: c.ok });
}

export async function POST(req) {
  // 這支會立刻發文,除了 middleware 之外自己再確認一次登入
  const denied = await checkLogin(req);
  if (denied) return NextResponse.json({ error: denied.error, needLogin: denied.needLogin }, { status: denied.status });
  try {
    if (!(await getThreadsCreds()).ok) {
      return NextResponse.json({ error: 'Threads 尚未設定,請到「設定 → 連線設定」設定。', configured: false }, { status: 503 });
    }
    const { text, topicId = '', topicName = '', type = '', imageUrl = '' } = await req.json();
    const { mediaId, permalink } = await publishThreads(text, imageUrl);
    // 已經發出去了。紀錄沒寫成功也照樣回報成功,不然畫面顯示失敗、使用者再按一次,同一篇就發兩次。
    let logError = '';
    try { await appendPostLog({ ts: Date.now(), mediaId, permalink, topicId, topicName, type, textPreview: (text || '').slice(0, 60) }); }
    catch (e) { logError = String(e.message).slice(0, 200); }
    return NextResponse.json({ ok: true, id: mediaId, permalink, ...(logError ? { logError } : {}) });
  } catch (e) {
    return NextResponse.json({ error: e.message, blocked: e.blocked }, { status: e.blocked ? 400 : 500 });
  }
}
