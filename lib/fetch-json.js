// 前端讀寫 API 的共用函式:回應不是成功、或內容帶 error,一律丟錯。
// (有幾支 API 讀取失敗時會回 200 + 空清單 + error,不檢查就會把「讀不到」當成「沒有資料」)
export async function getJson(url) {
  const r = await fetch(url, { cache: 'no-store' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

export async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
