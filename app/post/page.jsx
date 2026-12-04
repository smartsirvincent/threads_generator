'use client';

// 內容 / 發文:主題庫(3型別+提示詞+存檔) → 依主題批次產文(≤100)→ 勾選送排程 / 立即發。排程與連線各自獨立成頁。
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { medicalClinicProfile, CANONICAL_PROFILE_NAME } from '@/lib/verticals.js';
import { loadCanonicalProfile } from '@/lib/profile-store.js';
import { decorateImageUrl } from '@/lib/overlay.js';

const DEFAULT_PROFILE = medicalClinicProfile();
// 可插入提示詞的「特色」預設值(可在建立主題頁自行增刪,存雲端)。
// 醫美券只有二日套餐才有,所以預設就寫明前提,避免產出沒前提的講法。
const DEFAULT_INSERT_VARS = [
  '二日套餐每人送 THB 5,000 醫美券(限套餐)',
  '逐句翻譯零溝通障礙',
  '回台後 LINE 隨時問',
  '自有醫師不是租的',
  '曼谷景點順遊',
  '術後照護提醒',
];
const logoCloudCache = {}; // { 原始logoURL: cloudinaryURL }
// 找一個與 total 互質、約 0.618×total 的步長(黃金比例跳躍→交叉取樣分散、不連續重複)
function pickStride(total) {
  if (total <= 2) return 1;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const base = Math.max(2, Math.round(total * 0.6180339887));
  for (let k = 0; k < total; k++) {
    const up = base + k; if (up < total && gcd(up, total) === 1) return up;
    const dn = base - k; if (dn > 1 && gcd(dn, total) === 1) return dn;
  }
  return 1;
}
const WD_LABEL = { 0: '日', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六' };
function scheduleSummary(schedule) {
  const s = schedule || [];
  if (!s.length) return '未排程';
  return s.slice().sort((a, b) => a.weekday - b.weekday || a.time.localeCompare(b.time)).map((x) => `週${WD_LABEL[x.weekday]} ${x.time}`).join('、');
}
function firstLogo(profile) {
  const bl = profile?.brand_logos;
  if (Array.isArray(bl)) return bl[0] || '';
  if (typeof bl === 'string') return bl.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
  return '';
}
const TYPES = [
  { key: 'text', label: '純文字', emoji: '📝', len: '100-200字' },
  { key: 'long', label: '長文', emoji: '📄', len: '400-500字' },
  { key: 'image', label: '圖片', emoji: '🖼', len: '80-200字' },
];
const typeMeta = (k) => TYPES.find((t) => t.key === k) || TYPES[0];
const newId = () => `t-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export default function PostPage() {
  return <Suspense fallback={null}><PostPageInner /></Suspense>;
}

function PostPageInner() {
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const ctx = { brand: profile.brand, brand_persona: profile.brand_persona, audience: profile.audience };
  const clinic = profile.clinic || null;

  // 分頁改由網址決定(?tab=),讓上方第二層導覽可以直接連到各分頁
  const router = useRouter();
  const sp = useSearchParams();
  const tab = ['library', 'produce', 'weather'].includes(sp.get('tab')) ? sp.get('tab') : 'library';
  const setTab = (t) => router.replace(t === 'library' ? '/post' : `/post?tab=${t}`, { scroll: false });
  const [topics, setTopics] = useState([]);
  const [openTopics, setOpenTopics] = useState(new Set()); // 展開的主題(預設全收合)
  const [dirty, setDirty] = useState(false);
  const topicsRef = useRef([]); topicsRef.current = topics;
  const pendingRef = useRef({ ops: {}, news: new Set(), removes: new Set() }); // 待存:{ops:{id:[欄位]}, news:新主題id, removes:刪除id}
  function markChanged(id, keys) { const p = pendingRef.current; if (p.news.has(id)) return; p.ops[id] = [...new Set([...(p.ops[id] || []), ...keys])]; }
  function markNew(id) { pendingRef.current.news.add(id); return id; }
  const [saveMsg, setSaveMsg] = useState('');
  const [threadsConfigured, setThreadsConfigured] = useState(null);
  const [error, setError] = useState('');

  // brainstorm
  const [bsType, setBsType] = useState('text');
  const [bsKeyword, setBsKeyword] = useState('');
  const [bsCount, setBsCount] = useState(4);
  const [bsCulture, setBsCulture] = useState(false); // 純泰國文化模式
  const [suggestions, setSuggestions] = useState([]);
  const [bsBusy, setBsBusy] = useState(false);

  // produce
  const [selId, setSelId] = useState('');
  const [genImages, setGenImages] = useState(false); // 產文時一併產圖
  const [withPrice, setWithPrice] = useState(true); // 產文帶療程價格
  const genResultsRef = useRef([]); // 產文結果來源(編輯時同步,避免產圖完成蓋回原文)
  const [count, setCount] = useState(5);
  const [lightbox, setLightbox] = useState('');
  const [gens, setGens] = useState([]); // [{id,text,keep}]
  const [genBusy, setGenBusy] = useState(false);
  const [genProg, setGenProg] = useState({ done: 0, total: 0 });
  const [startDate, setStartDate] = useState(todayStr());
  const [qCursor, setQCursor] = useState(0); // 排程時段游標,單筆/批次送排程時往後遞延
  const [actMsg, setActMsg] = useState('');

  // 預約發文(天氣)
  const nowTime = () => { const d = new Date(); d.setHours(d.getHours() + 1); return `${String(d.getHours()).padStart(2, '0')}:00`; };
  const [wxBusy, setWxBusy] = useState(false);
  const [wx, setWx] = useState(null);        // {weather, weatherLine}
  const [wxText, setWxText] = useState('');
  const [wxDate, setWxDate] = useState(todayStr());
  const [wxTime, setWxTime] = useState(nowTime());
  const [wxMsg, setWxMsg] = useState('');
  // 可插入的「特色」:存雲端設定,可自行新增/刪除
  const [insertVars, setInsertVars] = useState(DEFAULT_INSERT_VARS);
  const [varsMsg, setVarsMsg] = useState('');
  const [newVar, setNewVar] = useState('');
  const [wxDailyOn, setWxDailyOn] = useState(false);
  const [wxDailyTime, setWxDailyTime] = useState('08:00');
  const [wxDailyMsg, setWxDailyMsg] = useState('');

  useEffect(() => {
    (async () => { const canon = await loadCanonicalProfile(CANONICAL_PROFILE_NAME); if (canon?.products?.length) setProfile({ ...DEFAULT_PROFILE, ...canon }); })();
    refreshTopics();
    (async () => { try { const r = await fetch('/api/threads/post', { cache: 'no-store' }); const d = await r.json(); setThreadsConfigured(!!d.configured); } catch (_) { setThreadsConfigured(false); } })();
    (async () => { try { const r = await fetch('/api/settings', { cache: 'no-store' }); const d = await r.json(); if (d.weatherDaily) { setWxDailyOn(!!d.weatherDaily.enabled); if (d.weatherDaily.time) setWxDailyTime(d.weatherDaily.time); } if (Array.isArray(d.insertVars) && d.insertVars.length) setInsertVars(d.insertVars); } catch (_) {} })();
  }, []);

  async function saveInsertVars(next) {
    setInsertVars(next); setVarsMsg('儲存中…');
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ insertVars: next }) });
      if (!r.ok) throw new Error((await r.json()).error || 'HTTP ' + r.status);
      setVarsMsg('✓ 已儲存'); setTimeout(() => setVarsMsg(''), 2000);
    } catch (e) { setVarsMsg('✗ ' + e.message); }
  }

  async function saveWeatherDaily(enabled, time) {
    setWxDailyOn(enabled); if (time) setWxDailyTime(time);
    setWxDailyMsg('儲存中…');
    try {
      const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ weatherDaily: { enabled, time: time || wxDailyTime } }) });
      if (!r.ok) throw new Error((await r.json()).error || 'HTTP ' + r.status);
      setWxDailyMsg(enabled ? `✓ 已設定每天 ${time || wxDailyTime} 自動發天氣提醒` : '✓ 已關閉每日天氣提醒'); setTimeout(() => setWxDailyMsg(''), 2500);
    } catch (e) { setWxDailyMsg('✗ ' + e.message); }
  }

  // ---- 主題庫 ----
  async function brainstorm() {
    setBsBusy(true); setError(''); setSuggestions([]);
    try {
      const r = await fetch('/api/post/topics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: bsType, count: bsCount, keyword: bsKeyword, culture: bsCulture, ...ctx, clinic }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setSuggestions((d.topics || []).map((t) => ({ ...t, _picked: true })));
    } catch (e) { setError('主題發想失敗:' + e.message); } finally { setBsBusy(false); }
  }
  function addPicked() {
    const picked = suggestions.filter((s) => s._picked);
    if (!picked.length) return;
    setTopics((arr) => [...arr, ...picked.map((s) => ({ id: markNew(newId()), type: s.type, name: s.name, prompt: s.prompt, culture: !!s.culture, varOptions: s.varOptions || [], varLabel: s.varLabel || '', variables: s.variables || [], activeDims: (s.variables?.length ? [{ label: s.varLabel || '對象', values: s.variables }] : []), enabled: true }))]);
    setSuggestions([]); setDirty(true); setSaveMsg('已加入,記得按「存檔到雲端」');
  }
  function updateTopic(id, patch) { markChanged(id, Object.keys(patch)); setTopics((arr) => arr.map((t) => t.id === id ? { ...t, ...patch } : t)); setDirty(true); }
  function deleteTopic(id) { const p = pendingRef.current; delete p.ops[id]; p.news.delete(id); p.removes.add(id); setTopics((arr) => arr.filter((t) => t.id !== id)); setDirty(true); }
  function addManualTopic() { const id = newId(); pendingRef.current.news.add(id); setTopics((arr) => [{ id, type: 'text', name: '', prompt: '', imagePrompt: '', useLogo: false, enabled: true }, ...arr]); setOpenTopics((s) => new Set(s).add(id)); setDirty(true); setSaveMsg('已新增空白主題,填好後按存檔'); }
  function toggleTopic(id) { setOpenTopics((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  // 由排程頁點主題名稱過來(?topic=<id>):自動展開並捲到該主題
  const focusTopic = sp.get('topic') || '';
  useEffect(() => {
    if (!focusTopic || !topics.some((t) => t.id === focusTopic)) return;
    setOpenTopics((s) => new Set(s).add(focusTopic));
    const el = document.getElementById(`topic-${focusTopic}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusTopic, topics]);
  function insertToPrompt(id, field, text) { markChanged(id, [field]); setTopics((arr) => arr.map((t) => t.id === id ? { ...t, [field]: ((t[field] || '').trim() ? (t[field].trim() + '，') : '') + text } : t)); setDirty(true); }
  // 只送「有改動的欄位」,伺服器合併到雲端最新版——排程頁/其他分頁的改動不會被這頁的舊資料蓋掉
  async function saveTopics() {
    const p = pendingRef.current;
    if (!Object.keys(p.ops).length && !p.news.size && !p.removes.size) { setDirty(false); return; }
    pendingRef.current = { ops: {}, news: new Set(), removes: new Set() };
    const cur = topicsRef.current;
    const ops = [];
    for (const id of p.news) { const t = cur.find((x) => x.id === id); if (t && (t.name || '').trim()) ops.push({ id, fields: t, isNew: true }); else if (t) pendingRef.current.news.add(id); }
    for (const [id, keys] of Object.entries(p.ops)) {
      if (p.news.has(id)) continue;
      const t = cur.find((x) => x.id === id); if (!t) continue;
      const fields = {}; for (const k of keys) fields[k] = t[k];
      ops.push({ id, fields });
    }
    setSaveMsg('儲存中…'); setError('');
    try {
      const r = await fetch('/api/topics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops, removes: [...p.removes] }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (Array.isArray(d.topics)) mergeServerTopics(d.topics);
      const left = pendingRef.current;
      setDirty(!!(Object.keys(left.ops).length || left.removes.size));
      setSaveMsg(`✓ 已存 ${d.count} 個主題`); setTimeout(() => setSaveMsg(''), 2500);
    } catch (e) {
      // 失敗:把改動放回待存清單
      const q = pendingRef.current;
      for (const [id, keys] of Object.entries(p.ops)) q.ops[id] = [...new Set([...(q.ops[id] || []), ...keys])];
      for (const id of p.news) q.news.add(id);
      for (const id of p.removes) q.removes.add(id);
      setSaveMsg(''); setError('存檔失敗:' + e.message);
    }
  }
  // 用雲端版本更新畫面,但保留這頁還沒存的改動
  function mergeServerTopics(server) {
    const q = pendingRef.current;
    setTopics((local) => {
      const out = server.filter((t) => !q.removes.has(t.id)).map((t) => {
        const l = local.find((x) => x.id === t.id);
        if (!l || !q.ops[t.id]) return t;
        const m = { ...t }; for (const k of q.ops[t.id]) m[k] = l[k]; return m;
      });
      const unsaved = local.filter((l) => q.news.has(l.id) && !out.some((t) => t.id === l.id));
      return [...unsaved, ...out];
    });
  }
  async function refreshTopics() {
    try { const r = await fetch('/api/topics', { cache: 'no-store' }); const d = await r.json(); if (Array.isArray(d.topics)) mergeServerTopics(d.topics); } catch (_) {}
  }
  // 切回這個分頁時重抓雲端(例如剛在排程頁改了時段)
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refreshTopics(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  // 自動存檔:主題有改動後 1.5 秒自動存雲端,避免忘記按存檔而遺失排程/變數設定
  useEffect(() => {
    if (!dirty) return;
    const id = setTimeout(() => { saveTopics(); }, 1500);
    return () => clearTimeout(id);
  }, [topics, dirty]);

  // 提示詞可插入的療程(帶價)、變數、方向靈感
  const treatments = (profile.products || []).filter((p) => p && p.name && p.include_in_image_gen !== false).map((p) => ({ name: p.name, price: p.promo_offer || '' }));
  const VARS = insertVars;
  const DIRECTIONS = ['破除迷思', '真實心得', '價格划算', '適合誰/不適合', '術後照護', '曼谷順遊', '閨蜜見證', '諮詢常見問答'];

  // 依主題綁定的療程排出「取用清單」:一般各 1 次;★ 加重(3 倍頻率)。同批不同篇輪替。
  function buildTreatmentPickList(topic) {
    const names = topic?.treatments || [];
    const starred = topic?.starred || [];
    // 只用「有啟用(納入生成)」的療程
    const prods = names.map((nm) => (profile.products || []).find((p) => p.name === nm)).filter((p) => p && p.include_in_image_gen !== false);
    if (!prods.length) return [];
    const list = [];
    for (const p of prods) { const w = starred.includes(p.name) ? 3 : 1; for (let k = 0; k < w; k++) list.push(p); }
    return list;
  }
  // 依「要帶入哪些變數」把該療程資訊組成文字(給文案/圖片提示詞用)
  function buildTreatmentContext(topic, p, includePrice = true) {
    if (!p) return '';
    const inj = topic.inject || {};
    const parts = [];
    if (inj.name !== false) parts.push(`療程名稱:${p.name}`);
    if (includePrice && inj.price !== false && p.promo_offer) parts.push(`價格優惠:${p.promo_offer}`);
    if (p.features) parts.push(`特點:${p.features}`);
    if (inj.imageFocus !== false && p.image_focus) parts.push(`強化圖片方向:${p.image_focus}`);
    return parts.join('\n');
  }

  const brandLogo = firstLogo(profile);
  // 把 LOGO 轉成 Cloudinary URL(外部 URL 疊圖會壞);解析一次、快取(module 級)
  async function resolveLogo() {
    if (!brandLogo) return '';
    if (/res\.cloudinary\.com\//.test(brandLogo)) return brandLogo;
    if (logoCloudCache[brandLogo]) return logoCloudCache[brandLogo];
    try {
      const r = await fetch('/api/logo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: brandLogo }) });
      const d = await r.json();
      if (r.ok && d.url) { logoCloudCache[brandLogo] = d.url; return d.url; }
    } catch (_) {}
    return ''; // 無法轉存就不疊 logo(至少圖能出來)
  }
  // 圖片型主題:先有文案,再依「文案內容 + 圖片提示詞 + 療程」產圖(submit→poll→finalize→疊LOGO)
  async function genImageForPost({ topic, caption, treatment, logoUrl, personSeed }) {
    const product = treatment || { name: topic.name, features: '', image_focus: topic.imagePrompt || '' };
    const inj = topic.inject || {};
    // 圖上文字:主標=療程名(若帶入名稱)、副標=優惠價(若帶入價格,取第一組較精簡)
    const title = (inj.name !== false ? (product.name || topic.name) : (topic.name || '')) || '';
    const priceLine = product.promo_offer ? String(product.promo_offer).split(/[｜|]/)[0].trim().slice(0, 30) : '';
    const subtitle = (inj.price !== false && priceLine) ? `優惠價 ${priceLine}` : '';
    const sub = await fetch('/api/material/gen-image/submit', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        product, title, subtitle, copy: caption, copyShort: (caption || '').slice(0, 120), copyLong: caption,
        brand: profile.brand, brand_persona: profile.brand_persona,
        useLogo: false, logoUrl: null, textMode: 'title_sub', includePerson: true, personDescription: '',
        personSeed: personSeed ?? Math.floor(Date.now() / 1000),  // 每則貼文換一個人,避免整批模特兒長得一樣
        compositionPrompt: topic.imagePrompt || '', clinic, materialType: 'promo', scenePrompt: '', ratio: '1:1',
      }),
    });
    const sd = await sub.json();
    if (!sub.ok || !sd.taskId) throw new Error(sd.error || `submit HTTP ${sub.status}`);
    let kieUrl = null;
    for (let k = 0; k < 80; k++) {
      await new Promise((r) => setTimeout(r, 4000));
      const pr = await fetch(`/api/gen-image/poll?taskId=${encodeURIComponent(sd.taskId)}`, { cache: 'no-store' });
      const pd = await pr.json();
      if (pd.state === 'success' && pd.kieUrl) { kieUrl = pd.kieUrl; break; }
      if (pd.state === 'fail') throw new Error(pd.error || 'KIE 生成失敗');
    }
    if (!kieUrl) throw new Error('生成逾時');
    const fin = await fetch('/api/gen-image/finalize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kieUrl, brand: profile.brand || 'material' }) });
    const fd = await fin.json();
    if (!fin.ok || !fd.url) throw new Error(fd.error || `finalize HTTP ${fin.status}`);
    return decorateImageUrl(fd.url, { cropAr: sd.cloudinaryAr, logoUrl: topic.useLogo ? (logoUrl || '') : '' });
  }

  // 區分變數:取用中的維度(可多個→交叉組合)
  function getActiveDims(topic) {
    if (topic?.activeDims?.length) return topic.activeDims;
    if (topic?.variables?.length) return [{ label: topic.varLabel || '對象', values: topic.variables }];
    return [];
  }
  function comboCount(dims) { return dims.reduce((a, d) => a * Math.max(1, (d.values || []).length), 1); }
  // 交叉組合:用「與總數互質的大步長」跳躍取樣,連續兩篇每個維度都跳開(不會連續同食物)
  function crossCombo(dims, idx) {
    if (!dims.length) return { label: '', value: '' };
    const total = comboCount(dims);
    const stride = pickStride(total);
    let rem = ((((idx * stride) % total) + total) % total);
    const labels = [], values = [];
    for (const d of dims) { const len = Math.max(1, (d.values || []).length); const vi = rem % len; rem = Math.floor(rem / len); labels.push(d.label); values.push((d.values || [])[vi]); }
    return { label: labels.join('×'), value: values.filter(Boolean).join(' · ') };
  }

  // ---- 批次產文 ----
  const selected = topics.find((t) => t.id === selId);
  async function generateBatch() {
    if (!selected) { setError('請先選一個主題'); return; }
    const n = Math.min(Math.max(Number(count) || 1, 1), 100);
    setGenBusy(true); setError(''); setActMsg(''); setGens([]); setGenProg({ done: 0, total: n });
    const results = genResultsRef.current = new Array(n).fill(null);
    const seedBase = Math.floor(Math.random() * 210); // 每批隨機起點,批間也不同(210=各軸長度 LCM)
    const wantImages = genImages || selected.type === 'image'; // 圖片型主題一定產圖
    const logoUrl = wantImages && selected.useLogo ? await resolveLogo() : '';
    // 綁定療程:依「輪流 / 指定比例」排出取用清單,產文時輪替帶入
    const pickList = buildTreatmentPickList(selected);
    let done = 0, cursor = 0;
    // 這批圖的人物起點:每則 +1 換一個人
    const imgSeedBase = Math.floor(Date.now() / 1000);
    const CONC = 3;
    async function worker() {
      while (cursor < n) {
        const i = cursor++;
        const tp = pickList.length ? pickList[(seedBase + i) % pickList.length] : null;
        const treatmentContext = buildTreatmentContext(selected, tp, withPrice);
        const combo = crossCombo(getActiveDims(selected), seedBase + i);
        const variableValue = combo.value;
        try {
          const r = await fetch('/api/post/write', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: selected.type, topicName: selected.name, prompt: selected.prompt, variant: seedBase + i, seriesIndex: i + 1, seriesTotal: n, treatmentContext, culture: !!selected.culture, varLabel: combo.label, variableValue, ...ctx, clinic }) });
          const d = await r.json();
          const text = r.ok ? (d.text || '') : `⚠ ${d.error || 'HTTP ' + r.status}`;
          results[i] = { id: `g-${i}-${Date.now()}`, text, keep: r.ok, imageUrl: '', imgBusy: wantImages && r.ok, imgErr: '', variableValue };
          done++; setGenProg({ done, total: n }); setGens(results.filter(Boolean));
          // 產文時一併產圖:先產文(上面)→ 再依文案內容產圖
          if (wantImages && r.ok && text && !text.startsWith('⚠')) {
            try {
              const url = await genImageForPost({ topic: selected, caption: text, treatment: tp, logoUrl, personSeed: imgSeedBase + i });
              results[i] = { ...results[i], imageUrl: url, imgBusy: false };
            } catch (e) { results[i] = { ...results[i], imgBusy: false, imgErr: String(e.message).slice(0, 120) }; }
            setGens(results.filter(Boolean));
          }
          continue;
        } catch (e) { results[i] = { id: `g-${i}`, text: `⚠ ${e.message}`, keep: false }; }
        done++; setGenProg({ done, total: n });
        setGens(results.filter(Boolean));
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONC, n) }, worker));
    setGens(results.filter(Boolean));
    setGenBusy(false);
  }
  function updateGen(id, patch) {
    const it = genResultsRef.current.find((x) => x && x.id === id); if (it) Object.assign(it, patch); // 同步回來源,避免被產圖完成覆寫
    setGens((arr) => arr.map((g) => g.id === id ? { ...g, ...patch } : g));
  }
  // 單則補產圖(不管上面開關,隨時針對這一則產圖)
  async function makeImage(g) {
    if (badGen(g)) { setError('這則內容無效,無法產圖'); return; }
    updateGen(g.id, { imgBusy: true, imgErr: '' });
    try {
      const tp = buildTreatmentPickList(selected)[0] || null;
      const logoUrl = selected.useLogo ? await resolveLogo() : '';
      const url = await genImageForPost({ topic: selected, caption: g.text, treatment: tp, logoUrl });
      updateGen(g.id, { imageUrl: url, imgBusy: false });
    } catch (e) { updateGen(g.id, { imgBusy: false, imgErr: String(e.message).slice(0, 140) }); }
  }
  function removeGen(id) { genResultsRef.current = genResultsRef.current.filter((x) => !x || x.id !== id); setGens((arr) => arr.filter((g) => g.id !== id)); }
  const kept = gens.filter((g) => g.keep && g.text.trim() && !g.text.startsWith('⚠'));

  // 排程時段一律取自「主題的每週時段」(單一來源,在排程頁週排程器設定)
  const topicSlots = (selected?.schedule || []).filter((s) => /^\d{2}:\d{2}$/.test(s.time || ''));
  // 一律只能排在主題的「指定時段」;沒設時段就不能送排程
  function timesForDay(dow) {
    return topicSlots.filter((s) => s.weekday === dow).map((s) => s.time).sort();
  }
  // 從起始日起,依主題的指定時段排出時段序列
  function buildSlotSeq(total) {
    const out = [];
    if (!topicSlots.length) return out;
    const cur = new Date(`${startDate}T00:00:00`);
    let guard = 0;
    while (out.length < total && guard < 800) {
      const todays = timesForDay(cur.getDay());
      for (const tm of todays) {
        const [hh, mm] = tm.split(':').map(Number);
        const dt = new Date(cur); dt.setHours(hh || 12, mm || 0, 0, 0);
        if (dt.getTime() >= Date.now() - 60000) out.push(dt.getTime());
        if (out.length >= total) break;
      }
      cur.setDate(cur.getDate() + 1);
      guard++;
    }
    return out;
  }
  // 依游標往後取 n 個時段(單筆/批次共用,避免撞同一時間);主題未排程則回空陣列
  function takeSlots(n) {
    const seq = buildSlotSeq(qCursor + n);
    const picked = seq.slice(qCursor, qCursor + n);
    setQCursor(qCursor + n);
    return picked.length ? picked : seq.slice(0, n);
  }
  const NO_SCHED_MSG = '此主題還沒有指定時段,不能排程。請先到「🗓 排程」頁的週排程器,把它排到週幾、幾點。';

  const gmeta = () => ({ topicId: selected?.id || '', topicName: selected?.name || '', type: selected?.type || '' });
  function badGen(g) { return !g.text.trim() || g.text.startsWith('⚠'); }

  // 單筆:存入排程(meta 可覆寫;scheduledTs 可指定,否則依時段游標)
  async function queueOne(g, meta, ts) {
    if (badGen(g)) { setError('這則內容無效,無法排程'); return false; }
    const when = ts || takeSlots(1)[0];
    if (!when) { setError(NO_SCHED_MSG); return false; }
    try {
      const r = await fetch('/api/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add', items: [{ text: g.text, imageUrl: g.imageUrl || '', ...(meta || gmeta()), scheduledTs: when }] }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      if (!meta) removeGen(g.id);
      const got = d.assigned?.[0] || when;
      setActMsg(`✓ 已排程 1 則(${new Date(got).toLocaleString('zh-TW')})${d.moved ? ' — 原時段已有同主題,自動往後排' : ''}`);
      return true;
    } catch (e) { setError('排程失敗:' + e.message); return false; }
  }
  // 單筆:立即發文(meta 可覆寫)
  async function postOne(g, meta) {
    if (badGen(g)) { setError('這則內容無效,無法發送'); return false; }
    if (!confirm('確定立即發送這則到 Threads?')) return false;
    setActMsg('發送中…');
    try {
      const r = await fetch('/api/threads/post', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: g.text, imageUrl: g.imageUrl || '', ...(meta || gmeta()) }) });
      if (!r.ok) throw new Error((await r.json()).error || `HTTP ${r.status}`);
      if (!meta) removeGen(g.id);
      setActMsg('✓ 已發送 1 則');
      return true;
    } catch (e) { setActMsg(''); setError('發送失敗:' + e.message); return false; }
  }
  // 批次:全部送排程
  async function sendToQueue() {
    if (!kept.length) { setError('沒有勾選要送的貼文'); return; }
    if (!topicSlots.length) { setError(NO_SCHED_MSG); return; }
    setActMsg('送排程中…'); setError('');
    try {
      const ts = takeSlots(kept.length);
      const items = kept.map((g, i) => ({ text: g.text, imageUrl: g.imageUrl || '', ...gmeta(), scheduledTs: ts[i] }));
      const r = await fetch('/api/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add', items }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setActMsg(`✓ 已送 ${d.added} 則到排程${d.moved ? `(其中 ${d.moved} 則因同主題同時段已有貼文,自動往後排)` : ''} — 到「🗓 排程」查看`);
      setGens((arr) => arr.filter((g) => !g.keep));
    } catch (e) { setActMsg(''); setError('送排程失敗:' + e.message); }
  }
  // ---- 預約發文(天氣) ----
  const WX_META = { topicId: '', topicName: '曼谷天氣提醒', type: 'text' };
  async function genWeatherPost() {
    setWxBusy(true); setWxMsg('抓曼谷天氣＋產文中…'); setError('');
    try {
      const r = await fetch('/api/post/weather', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ctx, clinic }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setWx({ weather: d.weather, weatherLine: d.weatherLine }); setWxText(d.text || ''); setWxMsg('');
    } catch (e) { setWxMsg(''); setError('天氣產文失敗:' + e.message); } finally { setWxBusy(false); }
  }
  async function postWeatherNow() {
    const ok = await postOne({ id: 'wx', text: wxText }, WX_META);
    if (ok) { setWxText(''); setWx(null); }
  }
  async function queueWeather() {
    if (!wxText.trim()) { setError('沒有可預約的內容'); return; }
    const ts = new Date(`${wxDate}T${wxTime}:00`).getTime();
    if (!ts || ts < Date.now()) { setError('預約時間需晚於現在'); return; }
    const ok = await queueOne({ id: 'wx', text: wxText }, WX_META, ts);
    if (ok) { setWxText(''); setWx(null); setWxMsg('✓ 已預約,到「🗓 排程」查看'); }
  }

  // 批次:全部立即發
  async function postAllNow() {
    if (!kept.length) { setError('沒有勾選要發的貼文'); return; }
    if (!confirm(`確定立即發送 ${kept.length} 則到 Threads?`)) return;
    setActMsg('立即發送中…'); setError('');
    let ok = 0;
    for (const g of kept) {
      try {
        const r = await fetch('/api/threads/post', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: g.text, imageUrl: g.imageUrl || '', ...gmeta() }) });
        if (r.ok) { ok++; removeGen(g.id); }
      } catch (_) {}
      setActMsg(`發送中… ${ok}/${kept.length}`);
    }
    setActMsg(`✓ 已發 ${ok} 則`);
  }

  return (
    <main className="space-y-6">
      {/* 分頁已移到上方第二層導覽,這裡只留本頁說明與連線狀態 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sand-200 pb-3">
        <div>
          <h1 className="font-display text-xl font-bold text-brand-600">
            {tab === 'library' ? '建立主題' : tab === 'produce' ? '主題產文' : '預約發文'}
          </h1>
          <p className="mt-1 text-[13px] text-sand-500">
            {tab === 'library' ? '維護主題、提示詞、變數與綁定療程;每週發文時段在「發文排程」設定。'
              : tab === 'produce' ? '選主題批次產文(最多 100 則),每則可立即發、存排程或刪除。'
              : '抓曼谷當天天氣產出提醒貼文;每日自動發在「發文排程」設定。'}
          </p>
        </div>
        <p className="text-xs">{threadsConfigured === null ? '　' : threadsConfigured ? <span className="text-down">✓ Threads 已連接</span> : <span className="text-gold-600">⚠ Threads 未連接 — 到「連線設定」設好 token 才能排程自動發</span>}</p>
      </div>

      {tab === 'library' && (
        <>
          <div className="card space-y-3">
            <h2 className="font-display text-sm font-semibold text-sand-800">1. AI 推薦主題</h2>
            <div className="flex flex-wrap items-end gap-3">
              <div><label className="label text-xs">型別</label>
                <div className="flex gap-1.5">{TYPES.map((t) => (<button key={t.key} type="button" onClick={() => setBsType(t.key)} className={`rounded-full border px-3 py-1 text-xs ${bsType === t.key ? 'border-brand-500 bg-brand-100 text-brand-800' : 'border-sand-200 bg-white text-sand-600 hover:bg-brand-50'}`}>{t.emoji} {t.label} <span className="text-sand-400">{t.len}</span></button>))}</div>
              </div>
              <div><label className="label text-xs">幾個</label><select className="input text-sm" value={bsCount} onChange={(e) => setBsCount(Number(e.target.value))}>{[3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
              <div className="flex-1 min-w-[180px]"><label className="label text-xs">方向/關鍵字(選填)</label><input className="input text-sm" value={bsKeyword} onChange={(e) => setBsKeyword(e.target.value)} placeholder={bsCulture ? '例:潑水節、路邊小吃、搭 BTS' : '例:海芙音波、通羅咖啡廳'} /></div>
              <button type="button" onClick={brainstorm} disabled={bsBusy} className="btn-primary text-sm disabled:opacity-50">{bsBusy ? '發想中…' : '💡 AI 推薦'}</button>
            </div>
            <label className="flex items-center gap-2 rounded-xl border border-sand-200 bg-sand-50 px-3 py-2 text-sm text-sand-700">
              <input type="checkbox" checked={bsCulture} onChange={(e) => setBsCulture(e.target.checked)} className="size-4 rounded border-sand-300 text-brand-600 focus:ring-brand-500" />
              🇹🇭 純泰國文化 / 旅遊(完全不談產品、品牌、療程、促銷)
            </label>
            {suggestions.length > 0 && (
              <div className="space-y-2 border-t border-sand-200 pt-3">
                {suggestions.map((s, i) => (
                  <div key={i} className={`rounded-2xl border p-3 ${s._picked ? 'border-brand-300 bg-brand-50/50' : 'border-sand-200'}`}>
                    <label className="flex items-center gap-2 text-sm font-medium text-sand-800"><input type="checkbox" checked={s._picked} onChange={(e) => setSuggestions((arr) => arr.map((x, j) => j === i ? { ...x, _picked: e.target.checked } : x))} className="size-4 rounded border-sand-300 text-brand-600" />{typeMeta(s.type).emoji} {s.name}</label>
                    <textarea className="input mt-1 min-h-[46px] text-xs" value={s.prompt} onChange={(e) => setSuggestions((arr) => arr.map((x, j) => j === i ? { ...x, prompt: e.target.value } : x))} />
                  </div>
                ))}
                <button type="button" onClick={addPicked} className="rounded-xl bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700">＋ 加入所選到主題庫</button>
              </div>
            )}
          </div>
          <div className="card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-sand-800">2. 我的主題庫 <span className="font-normal text-sand-500">({topics.length})</span></h2>
              <div className="flex items-center gap-2">
                {saveMsg ? <span className="text-xs text-emerald-600">{saveMsg}</span> : <span className="text-[11px] text-sand-400">{dirty ? '有改動,即將自動存…' : '✓ 已同步(改動自動存)'}</span>}
                <button type="button" onClick={addManualTopic} className="btn-secondary text-xs">＋ 手動新增主題</button>
                <button type="button" onClick={saveTopics} disabled={!dirty} className="btn-primary text-xs disabled:opacity-40">💾 立即存檔{dirty ? ' *' : ''}</button>
              </div>
            </div>
            <p className="rounded-xl bg-sand-50 px-3 py-2 text-[11px] leading-relaxed text-sand-500">
              提示詞方向靈感:{DIRECTIONS.join('、')}。提示詞寫成「方向＋多個可選角度」最好,不要寫死固定開場/結尾,系列才不會每篇都一樣。
            </p>
            {/* 可插入的「特色」:可刪除/新增,存雲端。寫的時候要把前提講完整(例如醫美券限二日套餐) */}
            <div className="rounded-xl border border-sand-200 bg-sand-50 p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-sand-700">可插入的特色</span>
                {varsMsg && <span className="text-[11px] text-down">{varsMsg}</span>}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {insertVars.map((v) => (
                  <span key={v} className="flex items-center gap-1 rounded-full border border-brand-200 bg-white px-2 py-0.5 text-[11px] text-brand-700">
                    {v}
                    <button type="button" title="刪除這個特色" onClick={() => saveInsertVars(insertVars.filter((x) => x !== v))} className="text-sand-400 hover:text-red-600">✕</button>
                  </span>
                ))}
                <input
                  value={newVar}
                  onChange={(e) => setNewVar(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && newVar.trim() && !insertVars.includes(newVar.trim())) { saveInsertVars([...insertVars, newVar.trim()]); setNewVar(''); } }}
                  placeholder="新增特色,按 Enter"
                  className="w-44 rounded-lg border border-sand-200 bg-white px-2 py-0.5 text-[11px]"
                />
              </div>
              <p className="mt-1 text-[11px] text-sand-400">
                這些是提示詞下方「＋」按鈕的選項,用不到就刪掉。寫的時候要把前提講完整——例如醫美券只有「變美旅遊二日套餐」才有,不能寫成人人都送。產文時系統也會再擋一次沒前提的講法。
              </p>
            </div>
            {topics.length === 0 && <p className="text-xs text-sand-400">還沒有主題,用上方「AI 推薦」或「手動新增主題」建立。</p>}
            <div className="space-y-2">
              {topics.map((t) => {
                const isOpen = openTopics.has(t.id);
                return (
                <div
                  key={t.id}
                  id={`topic-${t.id}`}
                  className={`rounded-2xl border ${t.id === focusTopic ? 'border-gold-500 ring-2 ring-gold-500/25' : 'border-sand-200'}`}
                >
                  {/* 收合列:型別 + 主題 + 發文時間 + 啟用(預設只看這些) */}
                  <div className="flex items-center gap-2 p-3">
                    <button type="button" onClick={() => toggleTopic(t.id)} className="shrink-0 text-sand-400 hover:text-brand-600">{isOpen ? '▾' : '▸'}</button>
                    <span className="shrink-0 rounded-full bg-gold-100 px-2 py-0.5 text-[11px] text-gold-700">{typeMeta(t.type).emoji} {typeMeta(t.type).label}</span>
                    <button type="button" onClick={() => toggleTopic(t.id)} className="min-w-0 flex-1 text-left">
                      <span className="text-sm font-medium text-sand-800">{t.name || '(未命名)'}</span>
                      {t.culture ? <span className="ml-1 text-[11px] text-blue-600">🇹🇭</span> : null}
                      <span className="ml-2 text-[11px] text-sand-400">🗓 {scheduleSummary(t.schedule)}</span>
                    </button>
                    <label className="flex shrink-0 items-center gap-1 text-[11px] text-sand-500"><input type="checkbox" checked={t.enabled !== false} onChange={(e) => updateTopic(t.id, { enabled: e.target.checked })} className="size-3.5 rounded border-sand-300 text-brand-600" />啟用</label>
                    <button type="button" onClick={() => deleteTopic(t.id)} className="shrink-0 rounded-lg px-1.5 py-1 text-xs text-red-600 hover:bg-red-50">🗑</button>
                  </div>

                  {/* 展開:完整編輯 */}
                  {isOpen && (
                  <div className="space-y-2 border-t border-sand-100 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <select className="input w-auto py-1.5 text-xs" value={t.type} onChange={(e) => updateTopic(t.id, { type: e.target.value })}>
                        {TYPES.map((ty) => <option key={ty.key} value={ty.key}>{ty.emoji} {ty.label}({ty.len})</option>)}
                      </select>
                      <input className="input flex-1 min-w-[140px] text-sm" value={t.name} placeholder="主題名稱(≤10字)" onChange={(e) => updateTopic(t.id, { name: e.target.value })} />
                      <label className="flex items-center gap-1 text-[11px] text-sand-500"><input type="checkbox" checked={!!t.culture} onChange={(e) => updateTopic(t.id, { culture: e.target.checked })} className="size-3.5 rounded border-sand-300 text-brand-600" />🇹🇭 純文化</label>
                    </div>
                    {t.culture && <p className="rounded-lg bg-blue-50 px-2 py-1 text-[11px] text-blue-700">🇹🇭 純泰國文化模式:產文只介紹泰國文化/旅遊,不談產品/品牌/療程/優惠(綁定療程不會生效)</p>}

                    <ScheduleEditor topic={t} onChange={(patch) => updateTopic(t.id, patch)} />
                    <VariableEditor topic={t} onChange={(patch) => updateTopic(t.id, patch)} />
                    {!t.culture && <TreatmentBinder allProducts={(profile.products || []).filter((p) => p.include_in_image_gen !== false)} topic={t} onChange={(patch) => updateTopic(t.id, patch)} />}

                    <div>
                      <label className="label text-[11px]">文案提示詞</label>
                      <textarea className="input min-h-[60px] text-xs" value={t.prompt} placeholder="給產文 AI 的方向與可選角度(不要寫死固定開場/結尾)" onChange={(e) => updateTopic(t.id, { prompt: e.target.value })} />
                      <InsertBar treatments={treatments} vars={VARS} dirs={DIRECTIONS} onInsert={(text) => insertToPrompt(t.id, 'prompt', text)} />
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="label text-[11px]">圖片提示詞(圖片型可用)</label>
                        <label className="flex items-center gap-1 text-[11px] text-sand-600"><input type="checkbox" checked={!!t.useLogo} onChange={(e) => updateTopic(t.id, { useLogo: e.target.checked })} className="size-3.5 rounded border-sand-300 text-brand-600" />🅛 圖片帶 LOGO</label>
                      </div>
                      <textarea className="input min-h-[48px] text-xs" value={t.imagePrompt || ''} placeholder="圖片畫面方向:美麗東方女性搭配療程名稱/特點/價格,不要出現產品或儀器" onChange={(e) => updateTopic(t.id, { imagePrompt: e.target.value })} />
                    </div>

                    {/* 個別主題存檔 */}
                    <div className="flex items-center justify-end gap-2 border-t border-sand-100 pt-2">
                      {saveMsg && <span className="text-[11px] text-emerald-600">{saveMsg}</span>}
                      <button type="button" onClick={saveTopics} className="btn-primary text-xs">💾 存檔此主題到雲端</button>
                    </div>
                  </div>
                  )}
                </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {tab === 'produce' && (
        <div className="card space-y-3">
          <h2 className="font-display text-sm font-semibold text-sand-800">依主題產文</h2>
          {topics.length === 0 ? <p className="text-xs text-sand-400">還沒有主題,請先到「🗂 建立主題」新增並存檔。</p> : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[200px]"><label className="label text-xs">選主題</label>
                  <select className="input text-sm" value={selId} onChange={(e) => { const id = e.target.value; setSelId(id); setGens([]); const t = topics.find((x) => x.id === id); setGenImages(!!(t && (t.type === 'image' || (t.imagePrompt || '').trim()))); setQCursor(0); }}>
                    <option value="">選一個主題…</option>
                    {TYPES.map((ty) => { const g = topics.filter((t) => t.type === ty.key && t.enabled !== false); return g.length ? <optgroup key={ty.key} label={`${ty.emoji} ${ty.label}`}>{g.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup> : null; })}
                  </select>
                </div>
                <div><label className="label text-xs">產幾則(≤100)</label><input type="number" min={1} max={100} className="input w-24 text-sm" value={count} onChange={(e) => setCount(e.target.value)} /></div>
                <button type="button" onClick={generateBatch} disabled={genBusy || !selected} className="btn-primary text-sm disabled:opacity-50">{genBusy ? `產文中 ${genProg.done}/${genProg.total}` : '✍️ 批次產文'}</button>
              </div>
              {(() => { const forced = selected?.type === 'image'; const on = forced || genImages; return (
                <label className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${on ? 'border-brand-300 bg-brand-50/60 text-sand-800' : 'border-sand-200 bg-sand-50 text-sand-600'} ${forced ? 'opacity-90' : ''}`}>
                  <input type="checkbox" checked={on} disabled={forced} onChange={(e) => setGenImages(e.target.checked)} className="size-4 rounded border-sand-300 text-brand-600 focus:ring-brand-500 disabled:opacity-60" />
                  🖼 產文時一併產圖(依文案內容,每張約 1 分鐘,產完就有圖)
                  {forced && <span className="rounded-full bg-brand-100 px-2 text-[11px] text-brand-700">圖片型主題必產圖</span>}
                  {brandLogo ? <span className="text-[11px] text-sand-400">· 主題勾 LOGO 會自動蓋上</span> : <span className="text-[11px] text-gold-600">· 未設 LOGO(到「品牌與療程」填)</span>}
                </label>
              ); })()}
              <label className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${withPrice ? 'border-brand-300 bg-brand-50/60 text-sand-800' : 'border-sand-200 bg-sand-50 text-sand-600'}`}>
                <input type="checkbox" checked={withPrice} onChange={(e) => setWithPrice(e.target.checked)} className="size-4 rounded border-sand-300 text-brand-600 focus:ring-brand-500" />
                💲 產文帶入療程價格(關掉則不寫價格,只講療程與感受)
              </label>
              {selected && <p className="text-[11px] text-sand-500">提示詞:{selected.prompt || '(無)'}</p>}

              {gens.length > 0 && (
                <div className="space-y-3 border-t border-sand-200 pt-3">
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-medium text-sand-700">共 {gens.length} 則,已勾 {kept.length} 則</span>
                    <button type="button" onClick={() => setGens((a) => a.map((g) => ({ ...g, keep: true })))} className="text-xs text-sand-500 hover:underline">全選</button>
                    <button type="button" onClick={() => setGens((a) => a.map((g) => ({ ...g, keep: false })))} className="text-xs text-sand-500 hover:underline">全不選</button>
                  </div>
                  {getActiveDims(selected).length > 0 && (() => { const dims = getActiveDims(selected); const cc = comboCount(dims); return (
                    <div className="rounded-xl bg-gold-50/60 px-3 py-2 text-[11px] text-sand-600">
                      🔀 本次變數:{dims.map((d) => `${d.label}(${d.values.length})`).join(' × ')} → <strong className="text-brand-700">{cc} 種組合</strong>,每篇取一種不同組合。
                    </div>
                  ); })()}
                  <div className="space-y-2">
                    {gens.map((g, i) => (
                      <div key={g.id} className={`rounded-2xl border p-3 ${g.keep ? 'border-brand-300 bg-brand-50/40' : 'border-sand-200 opacity-70'}`}>
                        <div className="mb-1 flex items-center justify-between">
                          <label className="flex items-center gap-2 text-xs text-sand-600"><input type="checkbox" checked={g.keep} onChange={(e) => updateGen(g.id, { keep: e.target.checked })} className="size-4 rounded border-sand-300 text-brand-600" />第 {i + 1} 則 {g.variableValue ? <span className="rounded-full bg-gold-100 px-1.5 text-[10px] text-gold-700">🔀 {g.variableValue}</span> : null} <span className={g.text.length > 500 ? 'text-red-600' : 'text-sand-400'}>({g.text.length}/500)</span></label>
                        </div>
                        <textarea className="input min-h-[90px] text-sm" value={g.text} onChange={(e) => updateGen(g.id, { text: e.target.value })} />
                        {g.imgBusy && <p className="mt-2 text-xs text-brand-600">🖼 依文案產圖中…(約 30-60 秒)</p>}
                        {g.imgErr && <p className="mt-2 text-xs text-red-600">圖片生成失敗:{g.imgErr}</p>}
                        {g.imageUrl && <img src={g.imageUrl} alt="" onClick={() => setLightbox(g.imageUrl)} className="mt-2 w-40 cursor-zoom-in rounded-xl border border-sand-200 transition hover:opacity-90" />}
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {!g.imageUrl && !g.imgBusy && <button type="button" onClick={() => makeImage(g)} disabled={badGen(g)} className="rounded-lg border border-brand-300 bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 hover:bg-brand-100 disabled:opacity-40">🖼 產圖</button>}
                          {g.imageUrl && <button type="button" onClick={() => makeImage(g)} className="rounded-lg border border-sand-200 px-2.5 py-1 text-xs text-sand-500 hover:bg-sand-50">🔄 重產圖</button>}
                          <button type="button" onClick={() => postOne(g)} disabled={badGen(g) || g.imgBusy} className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40">🧵 立即發文</button>
                          <button type="button" onClick={() => queueOne(g)} disabled={badGen(g) || g.imgBusy} className="rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-40">🗓 存入排程</button>
                          <button type="button" onClick={() => removeGen(g.id)} className="rounded-lg border border-sand-200 px-2.5 py-1 text-xs text-red-600 hover:bg-red-50">🗑 刪除</button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 排程:一律沿用主題的每週時段(單一來源,在排程頁週排程器設定) */}
                  <div className="rounded-2xl border border-sand-200 bg-sand-50 p-3 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-sand-700">🗓 依此主題的指定時段排入</p>
                        {topicSlots.length ? (
                          <p className="mt-0.5 text-[11px] text-brand-700">{scheduleSummary(topicSlots)}</p>
                        ) : (
                          <p className="mt-0.5 text-[11px] text-gold-700">⚠ 此主題還沒有指定時段,不能送排程。請先到排程頁排好週幾、幾點。</p>
                        )}
                      </div>
                      <a href="/schedule" className="rounded-full border border-brand-300 bg-white px-3 py-1 text-xs text-brand-700 hover:bg-brand-50">✏️ 到排程頁設定時段</a>
                    </div>
                    <div><label className="label text-xs">從哪天開始排</label><input type="date" className="input w-auto text-sm" value={startDate} onChange={(e) => { setStartDate(e.target.value); setQCursor(0); }} /></div>
                    <p className="text-[11px] text-sand-400">送排程時,依「已勾選」則數,從起始日起依主題的指定時段依序排入;指定時段以外一律不排。時段只在排程頁設定一次,這裡自動沿用。</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={sendToQueue} disabled={!kept.length || !topicSlots.length} className="btn-primary text-sm disabled:opacity-50">🗓 已勾選送排程({kept.length})</button>
                      <button type="button" onClick={postAllNow} disabled={!kept.length} className="btn-secondary text-sm disabled:opacity-50">🧵 已勾選立即發</button>
                      {actMsg && <span className="text-xs text-emerald-700">{actMsg}</span>}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'weather' && (
        <div className="card space-y-3">
          <h2 className="font-display text-sm font-semibold text-sand-800">🌤 預約發文 · 曼谷天氣提醒</h2>
          <p className="text-xs text-sand-500">串接曼谷當天天氣(氣溫／濕度／紫外線／降雨),自動產出「注意事項＋保養／術後照護」貼文。可立即發或預約時間發。</p>

          {/* 每日自動天氣已統一到排程頁設定(單一來源) */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-blue-200 bg-blue-50/50 px-3 py-2 text-xs text-sand-600">
            <span>🕗 每天自動發天氣:{wxDailyOn ? <strong className="text-blue-700">已開啟,每天 {wxDailyTime}</strong> : '未開啟'}(統一在排程頁設定)</span>
            <a href="/schedule" className="rounded-full border border-blue-300 bg-white px-3 py-1 text-xs text-blue-700 hover:bg-blue-50">到排程頁設定</a>
          </div>

          <p className="text-xs font-medium text-sand-600">手動產一則天氣提醒:</p>
          <button type="button" onClick={genWeatherPost} disabled={wxBusy} className="btn-primary text-sm disabled:opacity-50">{wxBusy ? '產生中…' : '🌤 抓天氣並產文'}</button>
          {wxMsg && <p className="text-xs text-emerald-700">{wxMsg}</p>}

          {wx?.weather && (
            <div className="flex flex-wrap gap-2 rounded-2xl border border-brand-200 bg-brand-50/40 p-3 text-xs text-sand-700">
              <span className="font-medium text-brand-700">曼谷今日</span>
              <span>{wx.weather.desc}</span>
              {wx.weather.tempMin != null && <span>🌡 {wx.weather.tempMin}–{wx.weather.tempMax}°C</span>}
              {wx.weather.humidity != null && <span>💧 濕度 {wx.weather.humidity}%</span>}
              {wx.weather.uvMax != null && <span>☀️ UV {wx.weather.uvMax}</span>}
              {wx.weather.precipProb != null && <span>🌧 降雨 {wx.weather.precipProb}%</span>}
            </div>
          )}

          {wxText && (
            <div className="space-y-3 border-t border-sand-200 pt-3">
              <div>
                <label className="label text-xs">貼文內容 <span className={wxText.length > 500 ? 'text-red-600' : 'text-sand-400'}>({wxText.length}/500)</span></label>
                <textarea className="input min-h-[120px] text-sm" value={wxText} onChange={(e) => setWxText(e.target.value)} />
              </div>
              <div className="rounded-2xl border border-sand-200 bg-sand-50 p-3 space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div><label className="label text-xs">預約日期</label><input type="date" className="input text-sm" value={wxDate} onChange={(e) => setWxDate(e.target.value)} /></div>
                  <div><label className="label text-xs">預約時間</label><input type="time" className="input text-sm" value={wxTime} onChange={(e) => setWxTime(e.target.value)} /></div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={postWeatherNow} disabled={!wxText.trim()} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40">🧵 立即發文</button>
                  <button type="button" onClick={queueWeather} disabled={!wxText.trim()} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-40">🗓 預約發文</button>
                  <button type="button" onClick={() => { setWxText(''); setWx(null); }} className="rounded-lg border border-sand-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50">🗑 刪除</button>
                  {actMsg && <span className="text-xs text-emerald-700">{actMsg}</span>}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">❌ {error}</div>}

      {lightbox && (
        <div onClick={() => setLightbox('')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <img src={lightbox} alt="" className="max-h-[90vh] max-w-[90vw] rounded-xl shadow-lift" />
          <button type="button" onClick={() => setLightbox('')} className="absolute right-4 top-4 rounded-full bg-white/90 px-3 py-1 text-sm text-sand-700">✕ 關閉</button>
        </div>
      )}
    </main>
  );
}

// 區分變數:AI 建議 2-3 個維度(varOptions)供勾選;選中的維度 → varLabel + variables,產文時輪值
function VariableEditor({ topic, onChange }) {
  const [busy, setBusy] = useState(false);
  const options = topic.varOptions || [];
  const dims = topic.activeDims?.length ? topic.activeDims : (topic.variables?.length ? [{ label: topic.varLabel || '對象', values: topic.variables }] : []);
  const combos = dims.reduce((a, d) => a * Math.max(1, (d.values || []).length), dims.length ? 1 : 0);
  function isActive(o) { return dims.some((d) => d.label === o.label); }
  function toggleDim(o) {
    const on = isActive(o);
    const next = on ? dims.filter((d) => d.label !== o.label) : [...dims, { label: o.label, values: [...(o.values || [])] }];
    onChange({ activeDims: next, varLabel: next[0]?.label || '', variables: next[0]?.values || [] });
  }
  function updateDimValues(label, values) {
    const next = dims.map((d) => d.label === label ? { ...d, values } : d);
    onChange({ activeDims: next, varLabel: next[0]?.label || '', variables: next[0]?.values || [] });
  }
  async function suggest() {
    setBusy(true);
    try {
      const r = await fetch('/api/post/variables', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: topic.name, prompt: topic.prompt, culture: !!topic.culture }) });
      const d = await r.json();
      if (d.varOptions?.length) { const first = d.varOptions[0]; onChange({ varOptions: d.varOptions, activeDims: [{ label: first.label, values: [...(first.values || [])] }], varLabel: first.label, variables: [...(first.values || [])] }); }
    } catch (_) {} finally { setBusy(false); }
  }
  return (
    <div className="rounded-xl border border-gold-200 bg-gold-50/40 p-2 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-sand-700">🔀 區分變數(可複選多個維度→交叉組合)</span>
        <button type="button" onClick={suggest} disabled={busy} className="rounded-lg border border-brand-300 bg-brand-50 px-2 py-0.5 text-[11px] text-brand-700 hover:bg-brand-100 disabled:opacity-50">{busy ? '產生中…' : '✨ 讓 AI 建議變數'}</button>
      </div>
      {options.length === 0 ? (
        <p className="text-[11px] text-sand-400">尚無變數維度。按「✨ 讓 AI 建議變數」產生 2-3 個維度。</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {options.map((o, i) => {
            const active = isActive(o);
            return (
              <button key={i} type="button" onClick={() => toggleDim(o)} title={(o.values || []).join('、')}
                className={`rounded-full border px-2 py-0.5 text-[11px] ${active ? 'border-brand-500 bg-brand-100 text-brand-800' : 'border-sand-200 bg-white text-sand-600 hover:bg-brand-50'}`}>
                {active ? '✓ ' : ''}{o.label}（{(o.values || []).length}）
              </button>
            );
          })}
        </div>
      )}
      {dims.length > 0 && (
        <>
          <p className="text-[11px] text-sand-500">
            已選 {dims.length} 個維度 → <strong className="text-brand-700">可交叉出 {combos} 種組合</strong>(建議「產幾則」填到 {combos})。下面可刪除/新增各維度的值。
          </p>
          <div className="space-y-1.5">
            {dims.map((d) => <DimValues key={d.label} dim={d} onUpdate={(vals) => updateDimValues(d.label, vals)} />)}
          </div>
        </>
      )}
    </div>
  );
}

// 單一維度的值:可刪除(✕)/ 新增
function DimValues({ dim, onUpdate }) {
  const [nv, setNv] = useState('');
  const values = dim.values || [];
  function add() { const v = nv.trim(); if (v && !values.includes(v)) onUpdate([...values, v]); setNv(''); }
  return (
    <div className="rounded-lg border border-sand-200 bg-white p-1.5">
      <div className="text-[11px] font-medium text-sand-700">{dim.label}（{values.length}）</div>
      <div className="mt-1 flex flex-wrap gap-1">
        {values.map((v) => (
          <span key={v} className="flex items-center gap-1 rounded-full border border-sand-200 bg-sand-50 px-1.5 py-0.5 text-[11px] text-sand-700">{v}<button type="button" onClick={() => onUpdate(values.filter((x) => x !== v))} className="text-sand-400 hover:text-red-600">✕</button></span>
        ))}
        {values.length === 0 && <span className="text-[11px] text-sand-400">(已清空,下方可加回)</span>}
      </div>
      <div className="mt-1 flex gap-1">
        <input className="input flex-1 py-0.5 text-[11px]" value={nv} placeholder="新增一個值,按 Enter" onChange={(e) => setNv(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <button type="button" onClick={add} className="btn-secondary px-2 text-[11px]">＋</button>
      </div>
    </div>
  );
}

// 每週發文時段(設在主題上):weekday + time,cron 每天照表自動產文排入佇列
function ScheduleEditor({ topic, onChange }) {
  const WD = [{ d: 1, l: '一' }, { d: 2, l: '二' }, { d: 3, l: '三' }, { d: 4, l: '四' }, { d: 5, l: '五' }, { d: 6, l: '六' }, { d: 0, l: '日' }];
  const sched = topic.schedule || [];
  const [time, setTime] = useState('13:00');
  const has = (d) => sched.some((s) => s.weekday === d && s.time === time);
  // 點星期 = 直接在「目前選的時間」加入/取消該時段(自動存檔,不用再按其他鈕)
  function toggleDay(d) {
    if (!/^\d{2}:\d{2}$/.test(time)) return;
    onChange({ schedule: has(d) ? sched.filter((s) => !(s.weekday === d && s.time === time)) : [...sched, { weekday: d, time }] });
  }
  function remove(s) { onChange({ schedule: sched.filter((x) => !(x.weekday === s.weekday && x.time === s.time)) }); }
  const lbl = (d) => (WD.find((w) => w.d === d) || {}).l || '?';
  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-2 space-y-2">
      <span className="text-[11px] font-medium text-sand-700">🗓 每週發文時段(和排程頁同步)</span>
      {sched.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {sched.slice().sort((a, b) => a.weekday - b.weekday || a.time.localeCompare(b.time)).map((s, i) => (
            <span key={i} className="flex items-center gap-1 rounded-full border border-brand-200 bg-white px-2 py-0.5 text-[11px] text-brand-700">週{lbl(s.weekday)} {s.time}<button type="button" onClick={() => remove(s)} className="text-sand-400 hover:text-red-600">✕</button></span>
          ))}
        </div>
      ) : <p className="text-[11px] text-gold-600">尚未排時段</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="rounded-lg border border-sand-200 px-1.5 py-0.5 text-[11px]" />
        {WD.map(({ d, l }) => <button key={d} type="button" onClick={() => toggleDay(d)} className={`rounded-full border px-2 py-0.5 text-[11px] ${has(d) ? 'border-brand-500 bg-brand-600 text-white' : 'border-sand-200 bg-white text-sand-500 hover:bg-brand-50'}`}>{l}</button>)}
      </div>
      <p className="text-[11px] text-sand-400">先選時間,再點星期:點一下加入(變實心)、再點一下取消。會自動存檔,也可到「🗓 排程」頁的週排程器調整。</p>
    </div>
  );
}

// 綁定療程(整篇文＋圖共用):點一下選(✓)、再點一下加重(★)、再點取消。★=強化比例(出現更頻繁)
function TreatmentBinder({ allProducts, topic, onChange }) {
  const [open, setOpen] = useState(false);
  const sel = topic.treatments || [];
  const starred = topic.starred || [];
  const inj = topic.inject || {};
  function cycle(name) {
    const inSel = sel.includes(name);
    const inStar = starred.includes(name);
    if (!inSel) onChange({ treatments: [...sel, name] });                 // 未選 → ✓
    else if (!inStar) onChange({ starred: [...starred, name] });          // ✓ → ★(加重)
    else onChange({ treatments: sel.filter((n) => n !== name), starred: starred.filter((n) => n !== name) }); // ★ → 取消
  }
  function setInject(k, v) { onChange({ inject: { name: inj.name !== false, price: inj.price !== false, imageFocus: inj.imageFocus !== false, [k]: v } }); }
  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between text-left text-[11px] font-medium text-sand-700">
        <span>💉 綁定療程(整篇文＋圖共用){sel.length ? ` · ${sel.length} 個${starred.length ? `,★${starred.length}` : ''}` : '(未綁定)'}</span>
        <span className="text-sand-400">{open ? '收合 ▾' : '展開 ▸'}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <p className="text-[11px] text-sand-500">點一下=選用 ✓,再點一下=加重 ★(出現更頻繁),再點=取消。同批不同篇會輪替帶不同療程。</p>
          <div className="flex flex-wrap gap-1">
            {allProducts.filter((p) => p && p.name).map((p) => {
              const on = sel.includes(p.name); const star = starred.includes(p.name);
              return (
                <button key={p.name} type="button" onClick={() => cycle(p.name)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] ${star ? 'border-gold-400 bg-gold-100 text-gold-800' : on ? 'border-brand-400 bg-brand-100 text-brand-800' : 'border-sand-200 bg-white text-sand-500 hover:bg-brand-50'}`}>
                  {star ? '★ ' : on ? '✓ ' : ''}{p.name}
                </button>
              );
            })}
            {allProducts.length === 0 && <span className="text-[11px] text-sand-400">品牌療程庫是空的(到「品牌與療程」新增)。</span>}
          </div>
          {sel.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-sand-600">
              <span>帶入變數:</span>
              <label className="flex items-center gap-1"><input type="checkbox" checked={inj.name !== false} onChange={(e) => setInject('name', e.target.checked)} />療程名稱</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={inj.price !== false} onChange={(e) => setInject('price', e.target.checked)} />價格優惠</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={inj.imageFocus !== false} onChange={(e) => setInject('imageFocus', e.target.checked)} />強化圖片方向</label>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// 提示詞插入列:點療程(帶價)/變數/方向,把文字接到對應提示詞
function InsertBar({ treatments, vars, dirs, onInsert }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {treatments.length > 0 && (
        <select className="rounded-lg border border-sand-200 bg-white px-1.5 py-1 text-[11px] text-sand-600" value="" onChange={(e) => { const p = treatments.find((x) => x.name === e.target.value); if (p) onInsert(p.price ? `「${p.name}」(參考價:${p.price})` : `「${p.name}」`); e.target.value = ''; }}>
          <option value="">＋療程/價格…</option>
          {treatments.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
      )}
      {(vars || []).map((v) => (
        <button key={v} type="button" onClick={() => onInsert(v)} className="rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] text-brand-700 hover:bg-brand-100">＋{v}</button>
      ))}
      {(dirs || []).map((d) => (
        <button key={d} type="button" onClick={() => onInsert(`可從「${d}」角度切入`)} className="rounded-full border border-sand-200 bg-white px-2 py-0.5 text-[11px] text-sand-500 hover:bg-sand-50">#{d}</button>
      ))}
    </div>
  );
}
