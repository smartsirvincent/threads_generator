// 依主題產一篇貼文的共用邏輯(給 /api/post/write 與每日自動產文 cron 用)
import { callJSON } from '@/lib/llm.js';
import { clinicContextText } from '@/lib/verticals.js';
import { COUPON_RULE, openProductsRule, blockedRewriteNote, recentRule } from '@/lib/copy-rules.js';
import { makeProductCheck, BlockedProductError } from '@/lib/open-products.js';
import { readProducts } from '@/lib/threads.js';

// 每個型別的字數區間(含標點、換行、hashtag)。產完會檢查,超過上限會要求重寫一次,再超過就裁掉。
export const TYPE_LIMITS = {
  text: { min: 100, max: 200 },
  long: { min: 400, max: 500 },
  image: { min: 80, max: 200 },
};

export const TYPE_SPEC = {
  text: '純文字短貼文:100-200 字,只講一個點、一講完就收,2-3 段以內,口語、開頭要有 hook,少量 emoji,結尾一句軟性 CTA + 1-2 hashtag。',
  long: '長文:400-500 字(務必 <500),故事/衛教/深度觀點,分段清楚、有層次,結尾 CTA + 2-4 hashtag。',
  image: '圖片貼文的圖說文字:80-200 字,搭配一張圖用,重點清楚、口語,1-2 hashtag。',
};

// ── 差異化變數矩陣:同主題不同篇,靠這些軸的「不同組合 + 不同視角」拉開區別度 ──
const POV = [ // 敘事視角/人稱
  '第一人稱親身經歷:妳自己做過這個療程,分享真實過程與感受',
  '閨蜜私下勸敗:像在跟好姊妹咬耳朵推薦,語氣親暱',
  '過來人踩雷提醒:先講自己當初的錯誤/迷思,再給建議',
  '客人最常問的問題:從「最多人問我…」切入做 Q&A',
  '診所現場觀察:從諮詢/療程當天看到的真實情境寫起',
  '旅途中的變美日記:把療程放進一趟曼谷小旅行的其中一天',
];
const HOOK = [ // 開場 hook 類型(第一句話的寫法,每篇務必不同)
  '開場就丟一個讓人很想回答的提問',
  '開場用一個具體場景畫面(時間+地點+動作)',
  '開場先講一個反直覺的事實或破除迷思',
  '開場用一句大膽、有記憶點的短句',
  '開場用小數字/清單預告(例:分享 3 件事)',
  '開場先自嘲或描述一個尷尬小情境',
];
const FOCUS = [ // 內容焦點
  '聚焦「真實感受與效果」',
  '聚焦「划算與預算」(要提 5,000 醫美券就必須寫明是二日套餐才有,否則只講療程本身的划算)',
  '聚焦「恢復期與術後真實狀況」',
  '聚焦「這適合誰、不適合誰」',
  '聚焦「來曼谷旅遊順便變美」的行程感',
  '聚焦「安全與正確觀念」的衛教角度',
  '聚焦「療程前後的心境轉變」',
];
const TONE = [ // 語氣風味
  '溫柔療癒、被同理的感覺',
  '幽默俏皮、帶點自嘲哏',
  '直白坦率、不繞圈子',
  '知性穩重、像懂很多的姊姊',
  '興奮分享、藏不住的好心情',
];
const STRUCT = [ // 篇章結構
  '用一個小故事的起承轉合鋪陳',
  '用條列重點(但仍保有口語溫度)',
  '用一問一答的對話感',
  '用「情境 → 轉折 → 建議」推進',
  '用「心得 → 為什麼 → 溫柔邀約」收束',
];
const MOVE = [ // 內容手法(決定「講什麼、怎麼展開」,拉開實質差異,不只換句型)
  '只挑一個最真實的點深入寫,用細節把它說透,絕不列成好幾點',
  '用一個具體人物的小故事帶出(妳自己/一位姊妹/一個客人),有對話、有畫面',
  '拆解一個常見誤解:先講大家原本怎麼想,再講實際上其實是怎樣',
  '給一個能馬上用的判斷方法或自我檢查點(教她怎麼分辨/怎麼選)',
  '用「以前的擔心」對照「實際體驗到的」做前後對比',
  '像在回一則私訊那樣,直接接住讀者心裡的一句 OS 並回應她',
];
const ANCHOR = [ // 具體情境錨點(逼出畫面,不空泛)
  '綁定一個時間點:週五下班後',
  '綁定一個場景:曼谷飯店的浴室鏡子前',
  '綁定一種心情:拍照又想修圖的那種在意',
  '綁定一個對象:準備參加婚禮/同學會前',
  '綁定一個季節:曼谷很曬的大熱天',
  '綁定一個瞬間:素顏被朋友說氣色變好',
  '綁定一個煩惱:法令紋/膚況讓妳顯老',
];

const pick = (arr, i, stride, off = 0) => arr[((i * stride + off) % arr.length + arr.length) % arr.length];

// 各軸步長「與該軸長度互質」→ variant 遞增時每軸都能輪完全部值,且彼此不同步,組合最大化
function variationSpec(variant) {
  const i = Math.max(0, variant | 0);
  return {
    pov: pick(POV, i, 1, 0),      // len6, stride1(互質)
    hook: pick(HOOK, i, 5, 1),    // len6, stride5(互質)
    focus: pick(FOCUS, i, 2, 0),  // len7, stride2(互質)
    tone: pick(TONE, i, 2, 2),    // len5, stride2(互質)
    struct: pick(STRUCT, i, 3, 1),// len5, stride3(互質)
    move: pick(MOVE, i, 5, 2),    // len6, stride5(互質)
    anchor: pick(ANCHOR, i, 3, 3),// len7, stride3(互質)
  };
}

// Threads 是純文字平台:清掉 markdown 粗體/標題等符號(hashtag #tag 保留)
export function sanitizeText(t) {
  let s = String(t || '');
  s = s.replace(/\*\*(.*?)\*\*/gs, '$1').replace(/\*\*/g, '');   // **粗體**
  s = s.replace(/__(.*?)__/gs, '$1').replace(/__/g, '');          // __底線__
  s = s.replace(/`{1,3}/g, '');                                   // 反引號
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');                       // # markdown 標題(hashtag 無空格,不受影響)
  s = s.replace(/^\s{0,3}>\s?/gm, '');                            // > 引用
  s = s.replace(/^\s{0,3}\*\s+/gm, '・');                          // * 項目符號 → ・
  s = s.replace(/曼[\u8a00-\u8fff]/g, '曼谷');                     // AI 偶爾把「曼谷」打成別字(曼謝、曼謾)
  return s.trim();
}

const SYSTEM = `你是醫美診所「泰國醫美 Best Friend」的社群文案,口吻像親暱真誠的閨蜜(用「妳」稱呼)。
請依「主題 + 提示詞 + 型別規格 + 差異化設定」寫一篇可直接發佈的貼文。
規則:繁體中文、口語、有溫度、不浮誇、不硬推銷;**醫療合規**(不用保證見效/永久/最便宜/第一);字數一律以下方【字數硬規則】為準(Threads 本身上限 500 字);可自然帶療程效果/價格/旅遊套餐(療程只限下方「療程硬規則」的開放清單);景點主題則介紹景點並扣「來曼谷變美順便玩」。
${COUPON_RULE}
**用詞硬規則(務必遵守)**:①提到地陪、翻譯、隨行人員、客服等一律用中性稱呼,**不要寫性別**(不出現 男/女/先生/小姐/帥哥/美女/他/她,可用「專人、夥伴、同仁」)。②診所營業時間是**下午 1 點之後**,**不要寫上午/一早/清晨去做醫美或療程**的情境;要提時間就寫下午或傍晚。
**主題必須扣緊**:整篇只能圍繞下方指定的【主題】與提示詞,不可換成其他療程或跑題。
**差異化**:同一主題會產很多篇,務必讓每一篇的「視角、開場、焦點、內容手法、語氣、結構」都明顯不同;**第一句話每篇都要不一樣**,不要每篇都用「原本以為…結果…」這種同款開場;嚴格遵守下方指定的差異化設定。
**嚴禁罐頭(最重要)**:不要每篇都講同樣那幾個點;**禁止用「A?B?還是C?」這種三連並列問句**當內容主體;同一個切入點、同一組理由、同一種排比句型不可以重複出現在系列裡。每篇只從「一個」角度深入,寫出別篇沒有的具體細節、例子或故事;寧可講深一個點,也不要淺淺列一排。
**提示詞怎麼用**:下方「提示詞」是這一系列的「方向與素材庫」,**不是逐字腳本**。請依本篇的差異化設定,從素材庫裡挑「不同的」切入點、例子、賣點來發揮——不要每篇都照抄提示詞裡列的同一組點,也不要每篇都用提示詞給的同一句結尾或同一個開場;可以只用其中一兩個點講深,其他篇用別的點。
**即使提示詞裡寫了固定的開場白、固定的條列(如「三件事 1)2)3)」)、或指定了某句結尾問句,也絕對不要每篇照抄那些字**——把它們當成「其中一種示範」而已。本篇請換成不同的開場、不同的點、不同的結尾句;整個系列裡,同一句結尾問句、同一組並列點最多只能出現一次,其餘篇一律換句話、換角度。
**格式**:Threads 是純文字,**禁止使用任何 markdown 符號**——不要出現 \`**\` 粗體、\`__\`、\`#\` 標題、\`>\` 引用、\`\`\` 等;要強調就用文字或 emoji,結尾 hashtag 用 #標籤 即可。
輸出 JSON(嚴格):{"text":"完整貼文(含換行與 hashtag)"}`;

const CULTURE_SYSTEM = `你是一個「曼谷在地生活/旅遊」風格 Threads 帳號的社群文案,口吻像親暱真誠的閨蜜(用「妳」稱呼)。
依「主題 + 提示詞 + 差異化設定」寫一篇貼文,**完全不談任何產品、品牌、醫美療程、診所、促銷或優惠**,純粹介紹泰國文化/旅遊/生活/美食/景點/節慶/交通/購物/語言/禮俗/小知識,實用有趣、讓人想收藏或分享。
規則:繁體中文、口語、有溫度;不得出現任何產品/品牌/療程/優惠字眼;提到地陪/翻譯/導遊/隨行人員一律中性稱呼、不要寫性別(不出現 男/女/帥哥/美女/他/她);Threads 上限 500 字。
**差異化**:同一主題會產很多篇,每篇的視角、開場、焦點、內容手法、語氣、結構都要明顯不同;第一句每篇不同;嚴禁罐頭(不要每篇講同幾點、禁止「A?B?還是C?」三連問);每篇只深入一個角度。
**格式**:純文字,禁止任何 markdown 符號(不要 \`**\` 粗體、\`__\`、\`#\` 標題、\`>\`、\`\`\`);結尾 hashtag 用 #標籤 即可。
輸出 JSON(嚴格):{"text":"完整貼文(含換行與 hashtag)"}`;

export async function writePost({ type = 'text', topicName = '', prompt = '', brand, brand_persona, audience, clinic, variant = 0, seriesIndex = 0, seriesTotal = 0, treatmentContext = '', culture = false, varLabel = '', variableValue = '', recent = [] }) {
  const t = ['text', 'long', 'image'].includes(type) ? type : 'text';
  const lim = TYPE_LIMITS[t];
  const clinicText = culture ? '' : clinicContextText(clinic);
  const v = variationSpec(variant);
  // 字數擺在最前面、講死數字,不然模型會一路寫到 Threads 的 500 字上限
  const lenBlock = `**字數硬規則(最優先,違反就算這篇失敗)**:整篇含標點、換行、hashtag 合計 ${lim.min}-${lim.max} 字,**絕對不可超過 ${lim.max} 字**。輸出前自己數一遍;太長就砍形容詞、砍第二個例子、砍「其實/真的/而且/不只是」這種填充詞,不要靠縮短句子硬塞更多點。`;
  const shortBlock = lim.max <= 220
    ? `**短文寫法**:上面的差異化設定要體現,但用最精簡的方式——場景一句、重點一兩句、收尾一句就夠,不要鋪陳成完整故事,不要列點,不要前後呼應的長收尾。`
    : '';
  const varBlock = variableValue ? `\n**本篇聚焦【${varLabel || '對象'}:${variableValue}】**:整篇就寫這一個具體對象,寫深寫具體,和系列其他篇的對象完全不同,不要泛談整個主題。` : '';
  const seriesLine = seriesTotal > 1 ? `這是同主題系列的第 ${seriesIndex}/${seriesTotal} 篇,務必和系列其他篇「完全不同款」:不同開場、不同例子、不同句子節奏、不同結尾 CTA,不要重複相同的賣點措辭。\n` : '';
  const variantBlock = `**這一篇的差異化設定(務必嚴格遵守,整篇都要體現)**:
${seriesLine}- 敘事視角:${v.pov}
- 開場方式:${v.hook}(第一句就要用這個方式,且不要和其他篇雷同)
- 內容焦點:${v.focus}(整篇圍繞這個切角發揮,不要面面俱到)
- 語氣風味:${v.tone}
- 篇章結構:${v.struct}
- 內容手法:${v.move}
- 具體情境:${v.anchor}
※以上設定都必須繞著【主題:${topicName}】發揮${culture ? ',純介紹泰國文化/旅遊,完全不談產品/品牌/療程/優惠' : ',不要換成或舉例成不相干的療程'}。`;
  const recentBlock = recentRule(recent, '這篇的開場、場景、人物、例子都要換新的');
  const user = culture
    ? `${lenBlock}
**型別規格**: ${TYPE_SPEC[t]}
${variantBlock}${varBlock}
${shortBlock}${recentBlock}
**主題**: ${topicName}
**提示詞(依此發揮)**: ${prompt || topicName}
**受眾**: ${audience || '20-45 歲、喜歡泰國旅遊的台灣女性'}

請依上面的差異化設定寫這一篇「純泰國文化/旅遊」貼文(完全不談產品/品牌/療程/優惠),直接回 JSON。`
    : `${lenBlock}
**型別規格**: ${TYPE_SPEC[t]}
${variantBlock}${varBlock}
${shortBlock}${recentBlock}
**主題**: ${topicName}
**提示詞(依此發揮)**: ${prompt || topicName}
${treatmentContext ? `**本篇要帶到的療程(依此發揮)**:\n${treatmentContext}\n(若上面有「價格優惠」,務必把實際價格數字寫進文案,不要省略、不要亂編;可自然融入不用生硬)` : ''}
**診所**: ${brand || '泰國醫美 Best Friend'}
**口吻**: ${brand_persona || '閨蜜、真誠、務實'}
**受眾**: ${audience || '20-45 歲、想到曼谷旅遊順便變美的台灣女性'}
${clinicText ? `**診所資訊**(套餐價格以這裡為準,提示詞寫的金額不一樣時用這裡的):\n${clinicText}` : ''}

請依上面的差異化設定寫這一篇貼文,直接回 JSON。`;
  // 療程清單在伺服器這裡自己讀,不靠前端傳(前端的頁面可能是好幾個小時前開的)
  const products = await readProducts();
  const check = makeProductCheck(products);
  // 主題名稱或這篇指定的對象本身就是沒開放的療程:怎麼寫都會違規,不用浪費時間產
  const doomed = check(`${topicName}\n${variableValue}`);
  if (doomed.length) throw new BlockedProductError(doomed);

  const system = `${culture ? CULTURE_SYSTEM : SYSTEM}\n\n${openProductsRule(products)}`;
  return writeChecked({ system, user, max: lim.max, check, maxTokens: 4000 });
}

// 產文 + 檢查(主題貼文與天氣貼文共用)。
//   · 超過字數:重寫一次,再超過就裁掉
//   · 提到沒開放的療程:說明是哪個詞,重寫;三版都還是有,就丟 BlockedProductError,不產出
export async function writeChecked({ system, user, max, check, maxTokens }) {
  let note = '';
  let text = '';
  let hits = [];
  let fallback = '';          // 內容沒問題、只是超過字數的那版(裁短後)。後面的版本更糟時就用它
  let askedShorter = false;
  for (let version = 1; version <= 3; version++) {
    let next;
    try {
      next = sanitizeText((await callJSON({ system, user: user + note, maxTokens })).text);
    } catch (e) {
      // 只是想壓短字數的那次重寫失敗:用手上這版裁短就好。其他情況沒有可以用的版本,照實丟錯
      if (!text || hits.length) throw e;
      return trimToLimit(text, max);
    }
    // 要求壓短、結果反而更長的那版不要
    if (next && !(text && !hits.length && next.length > text.length)) text = next;
    if (!text) return '';
    // 裁過的版本才是真正會發的,所以檢查裁過的
    const final = text.length > max ? trimToLimit(text, max) : text;
    hits = check(final);
    if (!hits.length) {
      if (text.length <= max || askedShorter || version === 3) return final;
      fallback = final;
    } else if (fallback) return fallback;
    if (version === 3) break;
    const problems = [];
    if (hits.length) problems.push(blockedRewriteNote(hits));
    if (text.length > max) {
      askedShorter = true;
      problems.push(`**上一版寫了 ${text.length} 字,超過 ${max} 字上限,不合格。**壓到 ${max} 字以內:只留一個重點、一句收尾、1-2 個 hashtag,鋪陳和第二個例子全部砍掉。`);
    }
    note = `\n\n${problems.join('\n')}\n請用同樣的主題與設定重寫一篇。上一版內容僅供參考,不要照抄句子:\n${text}`;
  }
  throw new BlockedProductError(hits, trimToLimit(text, max));
}

// 裁到上限內:盡量切在句子/換行邊界,並保留結尾那行 hashtag
export function trimToLimit(text, max) {
  const NL = String.fromCharCode(10);
  const lines = text.split(NL);
  const tagLine = /#\S/.test(lines[lines.length - 1] || '') ? lines.pop() : '';
  let body = lines.join(NL).trim();
  const room = max - (tagLine ? tagLine.length + 2 : 0);
  if (body.length > room) {
    body = body.slice(0, room);
    const cut = Math.max(
      body.lastIndexOf('。'), body.lastIndexOf('!'), body.lastIndexOf('?'),
      body.lastIndexOf('!'), body.lastIndexOf('?'), body.lastIndexOf(NL),
    );
    body = (cut > room * 0.5 ? body.slice(0, cut + 1) : body).trim();
  }
  return (tagLine ? body + NL + NL + tagLine : body).slice(0, max);
}
