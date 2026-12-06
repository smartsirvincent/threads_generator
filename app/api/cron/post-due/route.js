// 舊的到點發文端點,已停用。
// 它一次會發好幾則、也不看「正要發」的記號,跟現在的排程(/api/cron/tick)同時跑會把同一篇發兩次。
// 排程一律走 /api/cron/tick;這裡只留一個說明,免得舊的呼叫端拿到 404 不知道為什麼。
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

const gone = () => NextResponse.json({ error: '這個端點已停用,請改用 /api/cron/tick' }, { status: 410 });

export async function GET() { return gone(); }
export async function POST() { return gone(); }
