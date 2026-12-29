// 文案硬規則:所有產文(主題產文、每日自動、天氣提醒、廣告圖片文案)共用。
// 改這裡就等於一次改掉所有產出的規範,不要在各處各寫一份。
import { openProducts, closedProducts } from '@/lib/open-products.js';

// 「每人 THB 5,000 醫美券」是「變美旅遊二日套餐」的內含權益,不是人人都有的通用優惠。
// 講了卻沒講前提,等於誤導消費者,所以寧可不提。
export const COUPON_RULE = `優惠前提硬規則:「每人 THB 5,000 醫美券」只有購買「變美旅遊二日套餐」才享有,不是單做療程就有。
- 要提這張券,同一句(或緊接的下一句)必須寫清楚前提,例如「參加變美旅遊二日套餐,每人送 THB 5,000 醫美券,現金直接抵」。
- 做不到把前提寫完整,就完全不要提這張券,改講療程本身、中文陪同、費用透明等其他賣點。
- 禁止寫成「每人 5,000 醫美券直接抵」這種沒有前提的講法,也不要暗示單次療程、諮詢或到店就送。`;

// 只能提「有開放」的療程。清單每次都從品牌頁現讀,那邊開放/關閉,這裡就跟著變。
// 這段是寫給 AI 看的;AI 沒照做時,由 open-products.js 的檢查擋下來(產文後、發文前各檢查一次)。
export function openProductsRule(products) {
  const open = openProducts(products).map((p) => p.name);
  const closed = closedProducts(products).map((p) => p.name);
  return `療程硬規則(優先於主題、提示詞和其他規則):
- 整篇只能提到這份「開放中」的療程,舉例、比較、順口帶到、hashtag 都算:${open.join('、') || '(目前沒有開放任何療程,整篇不要點名療程)'}。
- 不在這份清單上的療程、儀器、針劑、手術,一律不能出現${closed.length ? `。目前關閉中的有:${closed.join('、')}` : ''};診所沒有做的項目也一樣,例如植髮、生髮、隆鼻、雙眼皮、抽脂、埋線、飛梭、淨膚、做臉。
- 組合療程要整組一起講,不能把裡面的單項拆出來單獨介紹。
- 主題或提示詞裡如果寫到清單以外的項目,不要照寫:換成清單裡最接近的療程,沒有適合的就只談觀念、服務或行程,不點名療程。
- 需要泛稱時寫「療程」或「醫美」就好,不要用別的療程名稱來舉例。`;
}

// AI 寫出沒開放的療程時,要它重寫的說明
export const blockedRewriteNote = (hits) => `**上一版提到了不能提的項目:${hits.map((h) => `「${h.term}」(${h.why})`).join('、')},不合格。**重寫時這些詞完全不能出現(hashtag、舉例、比較也不行),也不要換個說法指同一種療程;改談開放清單裡的療程,或不點名療程。`;

// 最近幾篇的開頭,讓 AI 知道哪些已經寫過(清單由 rotation.js 的 recentOpenings 挑)。沒有就不加這一段
export const recentRule = (recent, note) => (Array.isArray(recent) && recent.length
  ? `\n**最近已經寫過這些,${note}(曼谷這類地名、療程名稱照常寫)**:\n${recent.map((s) => `- ${s}`).join('\n')}\n`
  : '');

// 其他可延伸的共用規範放這裡,維持單一來源
export const OFFER_RULES = COUPON_RULE;
