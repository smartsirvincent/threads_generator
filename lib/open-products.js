// 硬規則:貼文只能提「有開放」的療程,其餘一律不能提。
//   · 開放 = 品牌頁療程卡片上的「開放」有打勾(欄位 include_in_image_gen)。
//   · 其餘 = 品牌頁上沒打勾的,以及診所清單上根本沒有的(植髮、隆鼻、雙眼皮…)。
// 前端與伺服器共用同一份判斷(這個檔不能 import 任何伺服器專用的東西)。
//   產文前:copy-rules.js 的 openProductsRule 把清單寫進提示詞
//   產文後:post-writer / weather 檢查,有提到就重寫,還是有就不產出
//   發文前:threads.js 的 publishThreads 再檢查一次,所有發文都經過那裡

export const isOpen = (p) => !!p?.name && p.include_in_image_gen !== false;
export const openProducts = (products) => (products || []).filter(isOpen);
export const closedProducts = (products) => (products || []).filter((p) => p?.name && !isOpen(p));

// 療程詞庫:每一行是同一種療程的各種叫法。
// 開放的療程名稱裡出現這一行的任何一個詞 → 整行都可以提;沒有 → 整行都不能提。
// 要多擋一個詞:加進對應那一行,或直接到品牌頁新增那個療程、不要勾「開放」。
const GROUPS = [
  // 儀器
  ['電波', '電波拉皮', '電波拉提'],
  ['完美電波', 'Oligio'],
  ['熱瑪吉', '鳳凰電波', 'Thermage'],
  ['音波', '音波拉提', '音波拉皮'],
  ['海芙', '海芙音波', 'HIFU'],
  ['極限音波', 'Ultherapy', '美音二代', '超聲刀', '超生刀'],
  ['EMSCULPT', 'EMFACE', '肌動減脂', '磁波椅', 'G動椅'],
  ['水飛梭', '海菲秀', 'HydraFacial'],
  // 雷射、光療
  ['雷射'],
  ['皮秒', '皮秒雷射', 'PicoSure', 'PicoWay'],
  ['除毛', '除毛雷射', '雷射除毛'],
  ['飛梭', '飛梭雷射'],
  ['淨膚', '淨膚雷射', '柔膚雷射', '碳粉雷射', '黑臉娃娃', '白瓷娃娃'],
  ['染料雷射', '二氧化碳雷射', 'CO2雷射', '銩雷射', '鉺雅鉻'],
  ['脈衝光', '彩衝光', '光子嫩膚', 'IPL'],
  // 針劑、填充
  ['玻尿酸', '透明質酸'],
  ['喬雅登', 'Juvederm'],
  ['瑞絲朗', 'Restylane'],
  ['保柔堤', 'Belotero'],
  ['喬雅露', 'Juvelook'],
  ['麗珠蘭', 'Rejuran', '鮭魚針'],
  ['聚光針', 'Skinvive'],
  ['逆時針', 'Profilo'],
  ['童顏針', '舒顏萃', '塑妍萃', 'Sculptra'],
  ['生膠原蛋白', 'Collaju'],
  ['消脂針', '溶脂針'],
  ['肉毒', '肉毒桿菌', '天使肉毒', '保妥適', '瘦臉針', '小臉針', '除皺針', 'Botox', 'Dysport', 'Xeomin'],
  ['水光', '水光針', '水光肌', '水光槍'],
  ['嬰兒針', '菲洛嘉', 'Filorga'],
  ['香奈兒水光', '香奈兒針'],
  ['Vitaran'], ['Lilie M', 'Lilied'], ['Aqua Luna'], ['Booster White'],
  ['洢蓮絲', '依戀詩', '少女針', 'Ellanse'],
  ['精靈針', 'AestheFill'], ['輪廓針'],
  ['微晶瓷', '晶亮瓷', 'Radiesse'],
  ['外泌體'], ['幹細胞'], ['PRP', '自體血小板'], ['自體脂肪', '補脂'],
  ['微針', '滾針', '飛針'],
  ['美白針', '美白點滴', '營養點滴', '點滴療程', '打點滴'],
  ['瘦瘦針', '減重針', '減肥針', '猛健樂', '週纖達', '善纖達', '胰妥讚', 'Ozempic', 'Wegovy', 'Mounjaro', 'Saxenda'],
  // 線材、手術、整形
  ['埋線', '線雕', '魚骨線', '鈴鐺線'],
  ['拉皮'],
  ['植髮', '生髮', '育髮', '毛囊移植', '植眉', '頭皮針', '頭皮注射', '頭皮療程', '低能量光療', 'FUE'],
  ['雙眼皮', '開眼頭', '提眼瞼'],
  ['眼袋手術', '割眼袋', '抽眼袋', '內開眼袋', '外開眼袋', '眼袋內開', '眼袋外開'],
  ['隆鼻', '鼻整形', '鼻雕', '墊鼻', '縮鼻翼'],
  ['隆乳', '隆胸', '豐胸', '胸部整形', '縮乳'],
  ['抽脂', '體雕', '威塑', 'Vaser', '冷凍溶脂', '酷塑', 'CoolSculpting'],
  ['削骨', '正顎', '下巴假體'],
  ['私密處緊實', '私密緊實', '私密處雷射', '私密雷射', '私密整形', '陰道緊實', '陰道雷射'],
  ['變性手術', '性別重置'], ['試管嬰兒', '凍卵'],
  // 紋繡、除痣、換膚、牙齒、眼睛
  ['洗眉', '除眉', '除刺青', '洗刺青', '去刺青', '刺青去除', '刺青移除'],
  ['紋繡', '紋眉', '霧眉', '飄眉', '繡眉', '紋唇', '霧唇', '紋眼線', '半永久'],
  ['點痣', '除痣'],
  ['換膚', '煥膚'],
  ['做臉', '做個臉'],
  ['植牙', '牙齒美白', '牙齒貼片', '陶瓷貼片', '瓷牙貼片', '牙齒矯正', '隱形矯正'],
  ['近視雷射', '近視手術', '老花雷射', '全飛秒'],
];

// 字面上包含療程詞、但講的是別的事,不算提到
const NOT_TREATMENT = [
  '微針孔', '微針眼', '微針扎', '微針刺', '微針感', '做臉部', '做個臉部',
  '換膚色', '換膚質', '換膚況', '雙眼皮貼', '超音波檢查', '雷射秀',
];

// 比對前先統一:全形半形、大小寫、看不見的字元
const clean = (s) => String(s || '').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '').toLowerCase();
const DISPLAY = new Map(GROUPS.flat().map((t) => [clean(t), t]));
const GROUP_KEYS = GROUPS.map((g) => g.map(clean));
const NEUTRAL = new Set(NOT_TREATMENT.map(clean));

// 「A+B」是組合療程:回傳各部分的名稱;不是組合回 null
function comboParts(name) {
  const parts = clean(name).replace(/\([^)]*\)/g, ' ').split(/[+&×]/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : null;
}

// 療程名稱拆成可以比對的字串:「喬雅露 Juvelook」→ 全名、喬雅露、juvelook;括號裡的別名也算;「水光肌組合」→ 水光肌組合、水光肌
function nameTokens(name) {
  const out = new Set();
  const add = (s) => {
    const t = s.trim();
    if (!/[\u3400-\u9fff]{2}/.test(t) && !/[a-z]{3}/.test(t)) return;   // 太短的不拿來比對,會誤判
    out.add(t);
    if (/組合$/.test(t) && t.length > 4) out.add(t.slice(0, -2));
  };
  const main = clean(name).replace(/\(([^)]*)\)/g, (_, alias) => { add(alias); return ' '; });
  add(main);
  if (!comboParts(name)) for (const seg of main.match(/[\u3400-\u9fff][\u3400-\u9fff\d]*|[a-z][a-z .-]*[a-z]/g) || []) add(seg);
  return [...out];
}

// 短的英文縮寫(PRP、IPL…)前後不能還接著英文字,免得在別的單字裡誤中
const isAbbr = (t) => /^[a-z0-9]{2,4}$/.test(t);
const isLatin = (c) => !!c && /[a-z0-9]/.test(c);
const hitsAt = (text, term, i) => text.startsWith(term, i)
  && !(isAbbr(term) && (isLatin(text[i - 1]) || isLatin(text[i + term.length])));
function positions(text, term) {
  const out = [];
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) if (hitsAt(text, term, i)) out.push(i);
  return out;
}
const has = (text, term) => positions(text, term).length > 0;

// 組合療程的兩個部分有沒有被「一起」提到,例如「電波+音波」「電波300發送海芙音波300發」。
// 「電波或音波」「電波、音波」是在列舉兩種療程,不算。
function saidTogether(text, partTerms) {
  const spans = partTerms.map((terms) => terms.flatMap((t) => positions(text, t).map((i) => [i, i + t.length])));
  for (let a = 0; a < spans.length; a++) for (let b = 0; b < spans.length; b++) {
    if (a === b) continue;
    for (const [, endA] of spans[a]) for (const [startB] of spans[b]) {
      if (startB < endA || startB - endA > 14) continue;
      const gap = text.slice(endA, startB);
      if (/[+加搭配送×]/.test(gap) && !/[。!?\n]/.test(gap)) return true;
    }
  }
  return false;
}

// 依品牌頁的療程清單做出檢查函式:check(文字) → 提到的「不能提的項目」[{ term, why }],沒有就是空陣列
export function makeProductCheck(products) {
  const open = openProducts(products);
  const closed = closedProducts(products);
  const singles = open.filter((p) => !comboParts(p.name));
  const combos = open.filter((p) => comboParts(p.name));
  const singleNames = singles.map((p) => clean(p.name));
  const closedNames = closed.map((p) => clean(p.name));

  // 名稱對得上的那幾行詞。只出現在「已關閉的療程名稱」裡的詞不算
  // (例:開放「肉毒」、關閉「德國天使肉毒」時,「天使肉毒」還是不能提)
  const onlyInClosed = (t) => closedNames.some((n) => n.includes(t)) && !singleNames.some((n) => n.includes(t));
  const groupTerms = (name) => GROUP_KEYS.filter((g) => g.some((t) => name.includes(t))).flat();

  const vocab = new Set([...GROUP_KEYS.flat(), ...closed.flatMap((p) => nameTokens(p.name))]);
  const always = new Set();
  for (const p of singles) {
    for (const t of nameTokens(p.name)) always.add(t);
    for (const t of groupTerms(clean(p.name))) if (!onlyInClosed(t)) always.add(t);
  }

  // 從左到右掃,同一個位置取最長的詞:「水光肌組合」不會被當成「水光肌」,「微針孔」不會被當成「微針」
  const byFirst = new Map();
  for (const t of new Set([...vocab, ...always, ...NEUTRAL])) {
    if (!byFirst.has(t[0])) byFirst.set(t[0], []);
    byFirst.get(t[0]).push(t);
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.length - a.length);
  function scan(text, allow) {
    const found = new Set();
    for (let i = 0; i < text.length;) {
      const t = (byFirst.get(text[i]) || []).find((x) => hitsAt(text, x, i));
      if (!t) { i += 1; continue; }
      if (!allow.has(t) && !NEUTRAL.has(t)) found.add(t);
      i += t.length;
    }
    return [...found];
  }

  // 有些詞只有在「寫到某個開放療程」時才能用:
  //   · 那個療程自己的說明裡本來就有的(聚光針的說明寫著「水光肌」、喬雅露的成分有「玻尿酸」)
  //   · 組合療程的各部分(「電波+音波」只開放一起做的組合時,不能單獨講電波或音波)
  const conditional = [];
  for (const p of singles) {
    const own = scan(clean([p.features, p.promo_offer, p.image_focus].filter(Boolean).join('\n')), always);
    const keys = [...nameTokens(p.name), ...groupTerms(clean(p.name)).filter((t) => t !== '雷射')];
    if (own.length) conditional.push({ when: (t) => keys.some((k) => has(t, k)), terms: own });
  }
  for (const p of combos) {
    const parts = comboParts(p.name);
    const partTerms = parts.map((n) => [n, ...groupTerms(n)]);
    const own = scan(clean([p.features, p.promo_offer, p.image_focus].filter(Boolean).join('\n')), always);
    const names = nameTokens(p.name);
    for (const t of names) always.add(t);
    conditional.push({
      when: (t) => names.some((k) => has(t, k)) || saidTogether(t, partTerms),
      terms: [...partTerms.flat(), ...own],
    });
  }
  // 組合的全名/別名是後來才加進 always 的,補進比對表
  for (const t of always) {
    if (!byFirst.has(t[0])) byFirst.set(t[0], []);
    const list = byFirst.get(t[0]);
    if (!list.includes(t)) { list.push(t); list.sort((a, b) => b.length - a.length); }
  }

  // 顯示用:還原成原本的大小寫(HIFU 不要印成 hifu)
  const display = (t) => {
    if (DISPLAY.has(t)) return DISPLAY.get(t);
    for (const p of closed) {
      const name = p.name.normalize('NFKC');
      const i = name.toLowerCase().indexOf(t);
      if (i >= 0) return name.slice(i, i + t.length);
    }
    return t;
  };
  const why = (t) => {
    const mine = GROUP_KEYS.filter((g) => g.includes(t)).flat();
    const p = closed.find((x) => nameTokens(x.name).includes(t))
      || closed.find((x) => clean(x.name).includes(t))
      || closed.find((x) => mine.some((k) => clean(x.name).includes(k)));
    return p ? `「${p.name}」目前沒開放` : '不在療程清單上';
  };

  return function check(text) {
    const t = clean(text);
    if (!t) return [];
    const allow = new Set(always);
    for (const c of conditional) if (c.when(t)) for (const x of c.terms) allow.add(x);
    return scan(t, allow).map((x) => ({ term: display(x), why: why(x) }));
  };
}

// 主題的「區分變數」只留可以提的值;整個維度都不能提就拿掉那個維度
export function openDims(dims, check) {
  return (dims || [])
    .map((d) => ({ ...d, values: (d.values || []).filter((v) => !check(v).length) }))
    .filter((d) => d.values.length);
}

// 主題目前取用的變數維度(舊資料只有 varLabel + variables)
export const dimsOf = (topic) => (topic?.activeDims?.length ? topic.activeDims
  : topic?.variables?.length ? [{ label: topic.varLabel || '對象', values: topic.variables }] : []);

// 主題設定裡寫到哪些沒開放的項目。
//   name:主題名稱(有的話這個主題寫不出文章)  prompt:提示詞  values:變數值(產文時會跳過,見 openDims)
export function topicIssues(topic, check) {
  const out = {
    name: check(topic?.name),
    prompt: check([topic?.prompt, topic?.imagePrompt].filter(Boolean).join('\n')),
    values: dimsOf(topic).flatMap((d) => (d.values || []).filter((v) => check(v).length)),
  };
  return { ...out, any: out.name.length + out.prompt.length + out.values.length > 0 };
}

// 這個維度列的是不是療程(一半以上的值都是療程名稱)
export function isTreatmentDim(dim, products, check) {
  const open = openProducts(products);
  const values = dim?.values || [];
  return values.length > 0 && values.filter((v) => check(v).length || open.some((p) => mentionsProduct(p, v))).length * 2 >= values.length;
}

// 清掉主題變數裡沒開放的值;列療程的維度,順便把還沒列到的開放療程補進去。回傳要存的欄位。
export function fixTopicVars(topic, products, check) {
  const fix = (d) => {
    const keep = (d.values || []).filter((v) => !check(v).length);
    if (!isTreatmentDim(d, products, check)) return { ...d, values: keep };
    const missing = openProducts(products).filter((p) => !keep.some((v) => mentionsProduct(p, v))).map((p) => p.name);
    return { ...d, values: [...keep, ...missing].slice(0, 20) };
  };
  const activeDims = dimsOf(topic).map(fix).filter((d) => d.values.length);
  return {
    activeDims,
    varOptions: (topic?.varOptions || []).map(fix).filter((d) => d.values.length),
    varLabel: activeDims[0]?.label || '',
    variables: activeDims[0]?.values || [],
  };
}

// 這個療程有沒有被這段文字提到(統計各療程的文章數用)
export function mentionsProduct(p, text) {
  const t = clean(text);
  const parts = comboParts(p.name);
  if (nameTokens(p.name).some((k) => has(t, k))) return true;
  const termsOf = (n) => [n, ...GROUP_KEYS.filter((g) => g.length > 1 && g.some((k) => n.includes(k))).flat()];
  if (parts) return saidTogether(t, parts.map(termsOf));
  return termsOf(clean(p.name)).some((k) => has(t, k));
}

// 給人看的說明:「提到沒開放的項目:隆鼻(不在療程清單上)、音波(「海芙音波三代 HIFU」目前沒開放)」
export const describeBlocked = (hits) => `提到沒開放的項目:${hits.map((h) => `${h.term}(${h.why})`).join('、')}`;

// 內容違反這條規則(e.blocked 有值)。跟「讀不到資料」分開:這種重試沒有用,要改內容或把療程打開
export class BlockedProductError extends Error {
  constructor(hits, text = '') {
    super(describeBlocked(hits));
    this.name = 'BlockedProductError';
    this.blocked = hits;
    this.text = text;
  }
}
