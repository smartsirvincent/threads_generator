// 曼谷天氣抓取 + 天氣提醒貼文產生(給 /api/post/weather 與 cron 每日定時共用)
import { clinicContextText } from '@/lib/verticals.js';
import { writeChecked } from '@/lib/post-writer.js';
import { COUPON_RULE, openProductsRule, recentRule } from '@/lib/copy-rules.js';
import { makeProductCheck } from '@/lib/open-products.js';
import { readProducts } from '@/lib/threads.js';

const WMO = {
  0: '晴朗', 1: '大致晴朗', 2: '局部多雲', 3: '陰天', 45: '有霧', 48: '霧',
  51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '凍雨', 57: '凍雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '凍雨', 67: '凍雨',
  71: '下雪', 73: '下雪', 75: '大雪', 77: '雪珠',
  80: '陣雨', 81: '陣雨', 82: '強陣雨', 85: '陣雪', 86: '陣雪',
  95: '雷雨', 96: '雷雨夾冰雹', 99: '強雷雨',
};

export async function fetchBangkokWeather() {
  const url = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: '13.7563', longitude: '100.5018',
    current: 'temperature_2m,relative_humidity_2m,weather_code,precipitation',
    daily: 'temperature_2m_max,temperature_2m_min,uv_index_max,precipitation_probability_max,weather_code',
    timezone: 'Asia/Bangkok', forecast_days: '1',
  }).toString();
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('天氣 API 失敗 HTTP ' + r.status);
  const d = await r.json();
  const cur = d.current || {}; const day = d.daily || {};
  const code = (day.weather_code?.[0]) ?? cur.weather_code ?? 0;
  const num = (x) => (x === null || x === undefined ? null : Math.round(Number(x)));
  return {
    tempNow: num(cur.temperature_2m),
    humidity: num(cur.relative_humidity_2m),
    tempMax: num(day.temperature_2m_max?.[0]),
    tempMin: num(day.temperature_2m_min?.[0]),
    uvMax: day.uv_index_max?.[0] != null ? Math.round(Number(day.uv_index_max[0]) * 10) / 10 : null,
    precipProb: num(day.precipitation_probability_max?.[0]),
    desc: WMO[code] || '多雲',
  };
}

export function weatherLine(wx) {
  return [
    `天氣:${wx.desc}`,
    wx.tempNow != null ? `目前 ${wx.tempNow}°C` : '',
    (wx.tempMin != null && wx.tempMax != null) ? `今日 ${wx.tempMin}–${wx.tempMax}°C` : '',
    wx.humidity != null ? `濕度 ${wx.humidity}%` : '',
    wx.uvMax != null ? `紫外線最高 UV ${wx.uvMax}` : '',
    wx.precipProb != null ? `降雨機率 ${wx.precipProb}%` : '',
  ].filter(Boolean).join('、');
}

const SYSTEM = `你是醫美診所「泰國醫美 Best Friend」的社群文案,口吻像親暱真誠的閨蜜(用「妳」稱呼)。
請依「曼谷當天天氣」寫一則貼文,重點是**依天氣給出實用的注意事項與保養/術後照護建議**,並自然扣回診所(來曼谷變美順便玩;要點名療程只限下方「療程硬規則」的開放清單)。
天氣對應要點(依實際數據挑重點,不要全塞):
- 紫外線 UV 高(≥8):剛做完療程的人要嚴格防曬、補擦、撐傘遮陽、避免正午曝曬。
- 高溫(≥34):補水保濕、避免曝曬中暑、剛做完療程避免高溫悶熱。
- 高濕度(≥75)或有雨:悶熱易出油/悶痘、注意清潔與清爽保濕、外出攜傘。
- 涼爽乾爽:適合安排療程、把握好天氣出遊拍照。
規則:繁體中文、口語、有溫度;醫療合規(不用保證見效/永久/最便宜/第一);開頭有 hook,結尾一句軟性 CTA + 1-2 hashtag(含 #曼谷天氣 之類)。
**字數硬規則(最優先)**:整篇含標點、換行、hashtag 合計 100-200 字,絕對不可超過 200 字;只講今天最該提醒的一件事,不要把所有情境都寫進去。
${COUPON_RULE}
用詞硬規則:提到地陪/翻譯/隨行/客服一律中性、不寫性別(不出現男/女/帥哥/美女/他/她);診所下午 1 點後才營業,不要寫上午/一早去做醫美或療程(要提時間寫下午或傍晚)。
格式:Threads 是純文字,禁止使用任何 markdown 符號(不要 ** 粗體、__、# 標題、> 引用、\`\`\`);要強調用文字或 emoji。
輸出 JSON(嚴格):{"text":"完整貼文(含換行與 hashtag)"}`;

const WX_MAX = 200;

// 每天自動發的那則輪流講這幾件事。曼谷連續幾天天氣都差不多,讓 AI 自己挑重點的話,會每天提醒同一件事
const DAILY_FOCUS = [
  '防曬:雲量和紫外線、什麼時候補擦、哪些地方最容易漏擦',
  '出門帶什麼:傘、帽子、薄外套、水壺,依今天的天氣挑一兩樣',
  '補水保濕:喝水、乾爽的風和冷氣、保養品怎麼擦才鎖得住',
  '今天怎麼排行程:哪個時段在戶外舒服、哪個時段適合待在室內',
  '清潔:流汗出油、防曬要卸乾淨、剛做完療程洗臉要輕',
  '冷氣房和室外的溫差:商場、捷運、車上進進出出時皮膚怎麼顧',
];

// 抓天氣 + 產文,回 { weather, weatherLine, text }
//   recent:最近幾天寫過的開頭;turn:第幾天,決定今天講哪個重點(不給就讓 AI 依天氣自己挑)
export async function makeWeatherPost({ brand, brand_persona, audience, clinic, recent = [], turn = null } = {}) {
  const wx = await fetchBangkokWeather();
  const wl = weatherLine(wx);
  const clinicText = clinicContextText(clinic);
  const focus = turn === null ? '' : `**今天只講這一件事**: ${DAILY_FOCUS[turn % DAILY_FOCUS.length]}(內容要對得上今天的天氣數據)\n`;
  const user = `**曼谷今日天氣**: ${wl}
${focus}**診所**: ${brand || '泰國醫美 Best Friend'}
**口吻**: ${brand_persona || '閨蜜、真誠、務實'}
**受眾**: ${audience || '20-45 歲、想到曼谷旅遊順便變美的台灣女性'}
${clinicText ? `**診所資訊**:\n${clinicText}` : ''}
${recentRule(recent, '今天的開頭和提醒都要換新的')}
請依上面的天氣寫一則「天氣提醒 + 保養/術後照護」貼文,直接回 JSON。`;
  // 只能提有開放的療程(跟主題貼文同一套規則與檢查)
  const products = await readProducts();
  const text = await writeChecked({
    system: `${SYSTEM}\n\n${openProductsRule(products)}`, user, max: WX_MAX, check: makeProductCheck(products), maxTokens: 3000,
  });
  return { weather: wx, weatherLine: wl, text };
}
