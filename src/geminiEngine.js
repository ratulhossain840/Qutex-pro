// FILE: geminiEngine.js
// PATH: src/geminiEngine.js
//
// GEMINI GHOST-CANDLE PREDICTOR — v4 (১–৪টি ইউজার-key, অটো-ফলব্যাক, ৩–৪ সেকেন্ড লক্ষ্য)
//
// কী বদলেছে:
//  1. ইউজার সেটিংসে ১–৪টি Gemini key দেয়। key গুলো ব্রাউজারেই থাকে, সার্ভারে যায় না।
//     একটি key-র কোটা শেষ/ভুল হলে নিজে পরের key-তে যায় (per-key + per-model cooldown)।
//  2. Hedged request: প্রথম কল HEDGE_MS-এর মধ্যে না ফিরলে পরের key/মডেল সমান্তরালে ছাড়ে;
//     যে আগে বৈধ উত্তর দেয় সেটিই নেয়, বাকিগুলো বাতিল (AbortController)।
//  3. মডেল তালিকা ব্যাকগ্রাউন্ডে আনা হয় (সিগনাল আটকায় না) + localStorage ক্যাশ।
//     সবচেয়ে নতুন flash (3.5+ সহ) আগে, তারপর flash-lite। ডেডিকেটেড ফলব্যাক: *-latest অ্যালিয়াস।
//  4. মোট সময় ~৩.২ সেকেন্ড। না পারলে ইঞ্জিন-ভিত্তিক ghost candle (ok:false) — সিগনাল কখনো আটকায় না।
//  5. Candle 2-এর open সবসময় Candle 1-এর close; অসম্ভব/উদ্ভট দাম (ATR-এর বহুগুণ) বাতিল।
//  6. ghost-এর দিক ইঞ্জিনের সিগনালের সাথে না মিললে agrees:false।

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

// তালিকা না পেলে (ভালো → সাধারণ)। 404 হলে মডেলটি ৩০ মিনিট বাদ।
const PREFERRED_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
]

// Ghost ক্যান্ডেল ব্যাকগ্রাউন্ডে আসে (সিগনাল আটকায় না), তাই Gemini-কে যুক্তিসঙ্গত সময় দেওয়া হয়।
// আগে ৩.২ সেকেন্ড ছিল — নতুন মডেল সাধারণত ২–৬ সেকেন্ড নেয়, তাই প্রতিবার timeout হতো।
const DEFAULT_BUDGET_MS = 9000
const PER_CALL_MS = 8000
const HEDGE_MS = 2500
const MAX_PAIRS = 6
const LIST_TTL = 6 * 60 * 60 * 1000
const LS_KEY = 'qx_gemini_models_v2'

const CD = { TEMP: 20e3, SLOW: 20e3, QUOTA: 90e3, DAY: 60 * 60e3, DEAD_KEY: 10 * 60e3, GONE: 30 * 60e3 }

const cooldown = new Map() // 'KM|kid|model' | 'K|kid' | 'M|model' → মেয়াদ (ms)
const noThink = new Set()
const noSchema = new Set() // যেসব মডেল responseSchema মানে না
let modelCache = { at: 0, list: null }
let listInflight = false
let rr = 0
let lastWorking = null

// ──────────────────────────────────────────────
// ছোট হেল্পার
// ──────────────────────────────────────────────
const lsGet = () => { try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null') } catch { return null } }
const lsSet = (v) => { try { localStorage.setItem(LS_KEY, JSON.stringify(v)) } catch { /* ignore */ } }

const kidOf = (k) => { let h = 5381; for (let i = 0; i < k.length; i++) h = ((h << 5) + h + k.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
const isCool = (id) => (cooldown.get(id) || 0) > Date.now()
const setCool = (id, ms) => cooldown.set(id, Date.now() + ms)

export function cleanKeys(keys) {
  const arr = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : []
  const out = []
  for (const k of arr) {
    const s = String(k || '').trim()
    // নতুন Google key ফরম্যাটে '.' থাকে (যেমন AQ.Ab8...), তাই '.' অনুমোদিত
    if (s.length >= 20 && s.length <= 200 && /^\S+$/.test(s) && !out.includes(s)) out.push(s)
    if (out.length === 4) break
  }
  return out
}

async function timedFetch(url, options, ms, outerSignal) {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, ms)
  const onAbort = () => ctrl.abort()
  if (outerSignal) {
    if (outerSignal.aborted) ctrl.abort()
    else outerSignal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal })
    const data = await res.json().catch(() => ({}))
    return { res, data }
  } catch (e) {
    e.timedOut = timedOut
    throw e
  } finally {
    clearTimeout(timer)
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort)
  }
}

// ──────────────────────────────────────────────
// মডেল তালিকা: কখনো সিগনাল আটকায় না
// ──────────────────────────────────────────────
const EXCLUDE = /image|tts|live|audio|thinking|exp|robotics|computer|embedding|learnlm|gemma|vision|aqa/i

function buildChain(list) {
  if (!Array.isArray(list) || !list.length) return PREFERRED_MODELS.slice()
  const items = list
    .map((name) => {
      const m = name.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?(-preview.*)?$/)
      if (!m || EXCLUDE.test(name)) return null
      return { name, ver: parseFloat(m[1]), lite: !!m[2], prev: !!m[3] }
    })
    .filter(Boolean)
    .sort((a, b) => b.ver - a.ver || Number(a.lite) - Number(b.lite) || Number(a.prev) - Number(b.prev))
  const full = items.filter((x) => !x.lite).map((x) => x.name)
  const lite = items.filter((x) => x.lite).map((x) => x.name)
  // দ্রুততার জন্য সবচেয়ে নতুন lite আগে (ghost ক্যান্ডেলে গতিই মুখ্য), তারপর সবচেয়ে নতুন flash, তারপর বাকি
  const ordered = []
  if (lite[0]) ordered.push(lite[0])
  if (full[0]) ordered.push(full[0])
  for (const n of [...full.slice(1), ...lite.slice(1)]) ordered.push(n)
  for (const n of ['gemini-flash-latest', 'gemini-flash-lite-latest']) if (list.includes(n) && !ordered.includes(n)) ordered.push(n)
  return ordered.length ? ordered : PREFERRED_MODELS.slice()
}

function currentChain() {
  if (!modelCache.list) {
    const s = lsGet()
    if (s && Array.isArray(s.list) && Date.now() - s.at < LIST_TTL) modelCache = s
  }
  return buildChain(modelCache.list)
}

// ব্যাকগ্রাউন্ডে তালিকা হালনাগাদ (await করা হয় না)
export function warmUp(keys) {
  const ks = cleanKeys(keys)
  if (!ks.length || listInflight) return
  if (modelCache.list && Date.now() - modelCache.at < LIST_TTL) return
  listInflight = true
  ;(async () => {
    try {
      for (const k of ks) {
        try {
          const { res, data } = await timedFetch(`${API_BASE}/models?pageSize=200&key=${encodeURIComponent(k)}`, {}, 4000)
          if (res.ok && Array.isArray(data.models)) {
            const list = data.models
              .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
              .map((m) => m.name.replace(/^models\//, ''))
            modelCache = { at: Date.now(), list }
            lsSet(modelCache)
            return
          }
        } catch { /* পরের key */ }
      }
    } finally {
      listInflight = false
    }
  })()
}

// সেটিংসের "টেস্ট" বাটন: ১) key বৈধ কিনা ২) সত্যিই generate করতে পারে কিনা (মডেল ও সময় সহ)
export async function testGeminiKey(key) {
  const k = String(key || '').trim()
  if (!k) return { ok: false, status: 'EMPTY' }
  let listed = null
  try {
    const { res, data } = await timedFetch(`${API_BASE}/models?pageSize=200&key=${encodeURIComponent(k)}`, {}, 8000)
    if (!res.ok) return { ok: false, status: res.status, message: data?.error?.message || '' }
    if (Array.isArray(data.models)) {
      listed = data.models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''))
      modelCache = { at: Date.now(), list: listed }
      lsSet(modelCache)
    }
  } catch (e) {
    return { ok: false, status: e?.timedOut ? 'TIMEOUT' : 'NETWORK' }
  }
  const chain = buildChain(listed || modelCache.list).slice(0, 3)
  let lastErr = null
  for (const model of chain) {
    const t0 = Date.now()
    const body = { contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: OK' }] }], generationConfig: { maxOutputTokens: 64, temperature: 0 } }
    if (/^gemini-(\d|flash|pro)/.test(model) && !/^gemini-2/.test(model)) body.generationConfig.thinkingConfig = { thinkingLevel: /lite/.test(model) ? 'minimal' : 'low' }
    try {
      const { res, data } = await timedFetch(`${API_BASE}/models/${model}:generateContent?key=${encodeURIComponent(k)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 9000)
      if (res.ok && !data.error) return { ok: true, status: 200, model, ms: Date.now() - t0 }
      lastErr = { status: res.status, message: data?.error?.message || '', model }
    } catch (e) {
      lastErr = { status: e?.timedOut ? 'TIMEOUT' : 'NETWORK', message: '', model }
    }
  }
  // key বৈধ, কিন্তু কোনো মডেলে generate হয়নি
  return { ok: false, status: lastErr?.status ?? 'UNKNOWN', message: lastErr?.message || '', model: lastErr?.model }
}

// ──────────────────────────────────────────────
// এরর → দ্বিভাষিক ব্যাখ্যা
// ──────────────────────────────────────────────
const EXPLAIN = {
  NO_KEY: { bn: 'Gemini API Key দেওয়া নেই (Settings-এ দিন)', en: 'No Gemini API key set (add one in Settings)' },
  KEY: { bn: 'Gemini API Key ভুল/বন্ধ বা অনুমতি নেই', en: 'Gemini API key is invalid, disabled or not permitted' },
  QUOTA: { bn: 'সব key-র কোটা/রেট-লিমিট শেষ', en: 'All keys hit their quota / rate limit' },
  SLOW: { bn: 'Gemini সময়মতো উত্তর দেয়নি', en: 'Gemini did not answer in time' },
  NET: { bn: 'Gemini সার্ভারে পৌঁছানো যায়নি (নেটওয়ার্ক)', en: 'Could not reach Gemini (network)' },
  BUSY: { bn: 'Google সার্ভারে এখন লোড বেশি', en: 'Google servers are busy right now' },
  FORMAT: { bn: 'Gemini-র উত্তরের ফরম্যাট ভুল ছিল', en: 'Gemini returned a malformed answer' },
  BLOCKED: { bn: 'Gemini নিরাপত্তা ফিল্টারে আটকেছে', en: 'Blocked by the Gemini safety filter' },
  REGION: { bn: 'আপনার অঞ্চল থেকে Gemini API ব্যবহার করা যাচ্ছে না', en: 'Gemini API is not available in your region' },
  MODEL: { bn: 'মডেল পাওয়া যায়নি (Google বন্ধ/নাম বদলেছে)', en: 'Model not found (retired or renamed)' },
  UNKNOWN: { bn: 'অজানা এরর', en: 'Unknown error' },
}

function classify(status, message = '') {
  const m = String(message).toLowerCase()
  if (status === 'TIMEOUT') return 'SLOW'
  if (status === 'NETWORK') return 'NET'
  if (status === 'BLOCKED') return 'BLOCKED'
  if (status === 'EMPTY' || status === 'BAD_FORMAT') return 'FORMAT'
  if (status === 400 && (m.includes('api key') || m.includes('api_key'))) return 'KEY'
  if (status === 400 && m.includes('location')) return 'REGION'
  if (status === 401 || status === 403) return 'KEY'
  if (status === 404) return 'MODEL'
  if (status === 429) return 'QUOTA'
  if (status === 500 || status === 503 || status === 504) return 'BUSY'
  return 'UNKNOWN'
}

// ──────────────────────────────────────────────
// উত্তর পার্স ও যাচাই
// ──────────────────────────────────────────────
const numOf = (v) => {
  const raw = String(v ?? '')
  const m = raw.slice(Math.max(raw.lastIndexOf('='), raw.lastIndexOf(':')) + 1).replace(/,/g, '.').match(/-?\d+(?:\.\d+)?/) // "O1=1.07" → 1.07
  return m ? parseFloat(m[0]) : NaN
}

// JSON (schema মোড) অথবা পাইপ-লাইন — দুটোই নেয়; মার্কডাউন/লেবেল/অতিরিক্ত লাইন সহ্য করে
function extractFields(text) {
  const t = text.replace(/```(?:json)?/gi, '').trim()
  const jm = t.match(/\{[\s\S]*\}/)
  if (jm) {
    try {
      const o = JSON.parse(jm[0])
      const g = (k) => numOf(o[k] ?? o[k.toUpperCase()])
      const f = ['o1', 'h1', 'l1', 'c1', 'h2', 'l2', 'c2'].map(g)
      if (f.every(Number.isFinite)) return { f, conf: g('confidence'), reason: String(o.reason ?? o.REASON ?? '').trim() }
    } catch { /* পাইপ-ফরম্যাটে যাও */ }
  }
  const lines = t.split('\n').filter((l) => l.includes('|'))
  lines.sort((a, b) => b.split('|').length - a.split('|').length)
  const line = lines[0]
  if (!line) return null
  const parts = line.replace(/\*\*|`/g, '').split('|').map((x) => x.trim())
  const f = parts.slice(0, 7).map(numOf)
  if (parts.length < 7 || !f.every(Number.isFinite)) return null
  return { f, conf: numOf(parts[7]), reason: parts.slice(8).join(' ').trim() }
}

function parsePrediction(data, decimals, lastClose, atr) {
  if (data?.promptFeedback?.blockReason) return { error: 'BLOCKED', message: data.promptFeedback.blockReason }
  const cand = data?.candidates?.[0]
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim()
  if (!text) return { error: 'EMPTY', message: cand?.finishReason || 'empty' }

  const snippet = text.replace(/\s+/g, ' ').slice(0, 70)
  const x = extractFields(text)
  if (!x) return { error: 'BAD_FORMAT', message: `unparsable :: ${snippet}` }

  let [, h1, l1, c1, h2, l2, c2] = x.f
  const o1 = lastClose // candle 1 সবসময় শেষ ক্লোজ থেকে
  const o2 = c1
  // ছোটখাটো OHLC অসঙ্গতি মেরামত (বাতিল নয়)
  h1 = Math.max(h1, o1, c1); l1 = Math.min(l1, o1, c1)
  h2 = Math.max(h2, o2, c2); l2 = Math.min(l2, o2, c2)

  // দাম অবাস্তব দূরে (ভুল স্কেল/দশমিক) হলে বাতিল
  const lim = atr > 0 ? atr * 6 : Infinity
  if (Math.abs(c1 - lastClose) > lim || Math.abs(c2 - lastClose) > lim * 1.5 || Math.abs(h1 - lastClose) > lim * 1.5 || Math.abs(l1 - lastClose) > lim * 1.5) {
    return { error: 'BAD_FORMAT', message: `unrealistic :: ${snippet}` }
  }

  const r = (n) => Number(n.toFixed(decimals))
  return {
    result: {
      candle1: { open: r(o1), high: r(h1), low: r(l1), close: r(c1) },
      candle2: { open: r(c1), high: r(h2), low: r(l2), close: r(c2) },
      confidence: Number.isFinite(x.conf) ? Math.min(100, Math.max(0, Math.round(x.conf))) : 50,
      reason: x.reason || '',
      ok: true,
    },
  }
}

// ──────────────────────────────────────────────
// প্রম্পট
// ──────────────────────────────────────────────
const fx = (v, d) => Number(v).toFixed(d)

const SYSTEM = `You are a strict 1-minute candle predictor for forex and crypto. You see recent closed 1-minute candles and an indicator/volume-profile reading.
Predict the NEXT TWO consecutive 1-minute candles. Candle 1 is the candle that opens right after the last closed candle (this is the entry candle that gets traded). Candle 2 follows it.
If a JSON response schema is enforced, fill its fields o1,h1,l1,c1,h2,l2,c2,confidence,reason. Otherwise output exactly ONE line and nothing else, in this exact format:
O1|H1|L1|C1|H2|L2|C2|CONFIDENCE|REASON
O1 must equal the last known close. H1>=max(O1,C1), L1<=min(O1,C1). Candle 2 opens at C1, so H2>=max(C1,C2) and L2<=min(C1,C2).
Use the same number of decimals as the input prices. Keep candle sizes realistic relative to the recent ranges.
CONFIDENCE is an integer 0-100 for candle 1.
Votes marked "weak" carry little weight. Volume-profile support = buyer-dominated zone below price, resistance = seller-dominated zone above price.
REASON: at most 18 words, no punctuation except commas. If indicators conflict or the setup is risky, say why; if they agree, say why you are confident.
No greetings, markdown, disclaimers or extra lines. Never refuse; always output definite candles.`

function buildPrompt({ market, candles, engine, decimals, lastClose, lang }) {
  const slice = candles.slice(-30)
  const dump = slice.map((c) => `${fx(c.open, decimals)},${fx(c.high, decimals)},${fx(c.low, decimals)},${fx(c.close, decimals)}`).join(';')
  const votes = Object.entries(engine?.breakdown || {}).map(([k, v]) => `${k}:${v}`).join(', ')
  const f = engine?.frvp
  const vp = f
    ? `FRVP(${f.source}): POC=${fx(f.poc, decimals)} VAH=${fx(f.vah, decimals)} VAL=${fx(f.val, decimals)} buyers=${Math.round(f.buyPct * 100)}% support=${f.support ? fx(f.support.price, decimals) : 'none'} resistance=${f.resistance ? fx(f.resistance.price, decimals) : 'none'} vote=${f.vote.toFixed(2)}`
    : 'FRVP: n/a'
  const rlang = lang === 'en' ? 'English' : 'Bengali (বাংলা)'
  return `Pair: ${market}
Closed 1m candles oldest→newest (o,h,l,c; separated by ;):
${dump}

Last known close (O1): ${fx(lastClose, decimals)}
Indicator votes: ${votes}
Regime: ${engine?.regime || 'n/a'}, strength=${engine?.strength ?? 50}/100, agreement=${engine?.confidence ?? 0}%, engine signal=${engine?.direction || 'none'}
${vp}

Write REASON in ${rlang}.
Respond with the prediction (JSON fields o1,h1,l1,c1,h2,l2,c2,confidence,reason — or, without a schema, exactly one line O1|H1|L1|C1|H2|L2|C2|CONFIDENCE|REASON).`
}

// ──────────────────────────────────────────────
// একটি (key, model) কল
// ──────────────────────────────────────────────
async function runOne({ kid, key, model, kIdx }, ctx, signal, ms) {
  const url = `${API_BASE}/models/${model}:generateContent?key=${encodeURIComponent(key)}`
  const attempt = async (think, schema = !noSchema.has(model)) => {
    const body = JSON.parse(JSON.stringify(ctx.baseBody))
    if (!schema) { delete body.generationConfig.responseMimeType; delete body.generationConfig.responseSchema }
    if (think) {
      // Gemini 3.x: thinkingLevel (lite → minimal, বড় flash → low; 3.8-flash-এ minimal এরর দেয়)
      if (/^gemini-(\d|flash|pro)/.test(model) && !/^gemini-2/.test(model)) body.generationConfig.thinkingConfig = { thinkingLevel: /lite/.test(model) ? 'minimal' : 'low' }
      else if (/^gemini-2\.5-flash/.test(model)) body.generationConfig.thinkingConfig = { thinkingBudget: 0 }
    }
    try {
      const { res, data } = await timedFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, ms, signal)
      if (res.ok && !data.error) return { ok: true, data }
      return { ok: false, status: res.status, message: data?.error?.message || `HTTP ${res.status}` }
    } catch (e) {
      if (signal?.aborted && !e.timedOut) return { ok: false, status: 'ABORT', message: 'cancelled' }
      return { ok: false, status: e?.timedOut ? 'TIMEOUT' : 'NETWORK', message: e?.message || '' }
    }
  }

  let r = await attempt(!noThink.has(model))
  if (!r.ok && r.status === 400 && /think/i.test(r.message)) {
    noThink.add(model)
    r = await attempt(false)
  }
  // মডেল JSON-schema না মানলে সাধারণ পাইপ-ফরম্যাটে আবার
  if (!r.ok && r.status === 400 && /schema|mime|response|json/i.test(r.message)) {
    noSchema.add(model)
    r = await attempt(!noThink.has(model), false)
  }
  if (r.status === 'ABORT') return { ok: false, status: 'ABORT', kIdx, model }

  if (r.ok) {
    const p = parsePrediction(r.data, ctx.decimals, ctx.lastClose, ctx.atr)
    if (p.result) return { ok: true, result: p.result, model, kIdx }
    if (p.error === 'BLOCKED' || p.error === 'EMPTY') setCool(`KM|${kid}|${model}`, CD.TEMP)
    return { ok: false, status: p.error, message: p.message, model, kIdx }
  }

  // কুলডাউন নীতি
  const msg = String(r.message || '').toLowerCase()
  const cls = classify(r.status, r.message)
  if (cls === 'KEY' || cls === 'REGION') setCool(`K|${kid}`, CD.DEAD_KEY)
  else if (cls === 'MODEL') setCool(`M|${model}`, CD.GONE)
  else if (cls === 'QUOTA') setCool(`KM|${kid}|${model}`, /per.?day|limit: 0|daily/.test(msg) ? CD.DAY : CD.QUOTA)
  else if (cls === 'SLOW') setCool(`KM|${kid}|${model}`, CD.SLOW)
  else if (cls === 'BUSY') setCool(`M|${model}`, CD.TEMP)
  return { ok: false, status: r.status, message: r.message, model, kIdx }
}

// প্রথম বৈধ উত্তর জেতে; HEDGE_MS-এ না ফিরলে পরের জোড়া সমান্তরালে
function raceAttempts(pairs, ctx, deadline) {
  return new Promise((resolve) => {
    let idx = 0
    let inflight = 0
    let done = false
    let hedge = null
    const ctrls = []
    const errors = []

    const finish = (val) => {
      if (done) return
      done = true
      clearTimeout(hedge)
      clearTimeout(killer)
      ctrls.forEach((c) => c.abort())
      resolve({ win: val, errors })
    }
    const killer = setTimeout(() => finish(null), Math.max(100, deadline - Date.now()))

    const launch = () => {
      // এর মধ্যে মৃত/কোটা-শেষ হওয়া key বা মডেল বাদ
      while (idx < pairs.length && !pairs[idx].force && (isCool(`K|${pairs[idx].kid}`) || isCool(`M|${pairs[idx].model}`) || isCool(`KM|${pairs[idx].kid}|${pairs[idx].model}`))) idx++
      if (done || idx >= pairs.length) return false
      const left = deadline - Date.now()
      if (left < 500) return false
      const pair = pairs[idx++]
      const ctrl = new AbortController()
      ctrls.push(ctrl)
      inflight++
      clearTimeout(hedge)
      hedge = setTimeout(() => { if (!done) launch() }, HEDGE_MS)
      runOne(pair, ctx, ctrl.signal, Math.min(PER_CALL_MS, left)).then((r) => {
        inflight--
        if (done) return
        if (r.ok) return finish(r)
        if (r.status !== 'ABORT') errors.push({ model: r.model, key: r.kIdx + 1, status: r.status, message: r.message })
        if (!launch() && inflight === 0) finish(null)
      })
      return true
    }
    if (!launch()) finish(null)
  })
}

// ──────────────────────────────────────────────
// ইঞ্জিন-ভিত্তিক ফলব্যাক ghost candle (ok:false)
// ──────────────────────────────────────────────
function engineGhost(candles, engine, decimals, reasonText, errCode, errors = []) {
  const lastClose = parseFloat(candles[candles.length - 1].close)
  const rs = candles.slice(-10).map((c) => parseFloat(c.high) - parseFloat(c.low))
  const avg = rs.reduce((a, b) => a + b, 0) / (rs.length || 1)
  const bullish = engine?.direction ? engine.direction === 'CALL' : (engine?.strength ?? 50) >= 50
  const move = avg * 0.4
  const r = (n) => Number(n.toFixed(decimals))
  const c1o = lastClose
  const c1c = bullish ? c1o + move : c1o - move
  const c2c = bullish ? c1c + move * 0.7 : c1c - move * 0.7
  return {
    candle1: { open: r(c1o), high: r(Math.max(c1o, c1c) + avg * 0.15), low: r(Math.min(c1o, c1c) - avg * 0.15), close: r(c1c) },
    candle2: { open: r(c1c), high: r(Math.max(c1c, c2c) + avg * 0.15), low: r(Math.min(c1c, c2c) - avg * 0.15), close: r(c2c) },
    confidence: 0, reason: reasonText, ok: false, model: null, errCode, errors, agrees: null,
  }
}

// ──────────────────────────────────────────────
// মূল ফাংশন
// keys: ১–৪টি key (অ্যারে বা একটি স্ট্রিং)
// opts: { lang:'bn'|'en', budgetMs }
// ──────────────────────────────────────────────
export async function predictNextCandles(keys, market, candles, engine, opts = {}) {
  const t0 = Date.now()
  const lang = opts.lang === 'en' ? 'en' : 'bn'
  const deadline = t0 + (opts.budgetMs || DEFAULT_BUDGET_MS)
  const last = candles[candles.length - 1]
  const lastClose = parseFloat(last.close)
  const decimals = Math.min(8, (String(last.close).split('.')[1] || '').length || 5)

  const ks = cleanKeys(keys)
  if (!ks.length) {
    return { ...engineGhost(candles, engine, decimals, EXPLAIN.NO_KEY[lang], 'NO_KEY'), ms: 0 }
  }
  warmUp(ks)

  const baseBody = {
    systemInstruction: { role: 'system', parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: buildPrompt({ market, candles, engine, decimals, lastClose, lang }) }] }],
    generationConfig: {
      temperature: 0.15, maxOutputTokens: 2048, candidateCount: 1,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          o1: { type: 'NUMBER' }, h1: { type: 'NUMBER' }, l1: { type: 'NUMBER' }, c1: { type: 'NUMBER' },
          h2: { type: 'NUMBER' }, l2: { type: 'NUMBER' }, c2: { type: 'NUMBER' },
          confidence: { type: 'INTEGER' }, reason: { type: 'STRING' },
        },
        required: ['o1', 'h1', 'l1', 'c1', 'h2', 'l2', 'c2', 'confidence', 'reason'],
      },
    },
  }
  const ctx = { baseBody, decimals, lastClose, atr: engine?.atr || 0 }

  // মডেল চেইন (শেষবার কাজ করা মডেল আগে)
  let chain = currentChain().filter((m) => !isCool(`M|${m}`))
  if (lastWorking && chain.includes(lastWorking)) chain = [lastWorking, ...chain.filter((m) => m !== lastWorking)]
  let forceAll = false
  if (!chain.length) { chain = currentChain().slice(0, 2); forceAll = true } // সব মডেল বিশ্রামে → তবু চেষ্টা
  chain = chain.slice(0, 3)

  // key ঘুরিয়ে ব্যবহার (rr) → লোড ভাগ হয়
  const start = rr++ % ks.length
  const order = ks.map((_, i) => (i + start) % ks.length)
  // মডেল ও key ঘুরিয়ে সাজানো: প্রথম hedge-ই অন্য মডেলে যায় (একটি মডেল ভারাক্রান্ত হলে সব key পুড়ে না)
  const pairs = []
  for (let r = 0; r < order.length; r++) {
    for (let j = 0; j < chain.length; j++) {
      const model = chain[j]
      const i = order[(j + r) % order.length]
      const key = ks[i]
      const kid = kidOf(key)
      if (pairs.some((q) => q.model === model && q.kIdx === i)) continue
      if (!forceAll && (isCool(`K|${kid}`) || isCool(`KM|${kid}|${model}`))) continue
      pairs.push({ kid, key, model, kIdx: i, force: forceAll })
    }
  }
  const use = pairs.slice(0, MAX_PAIRS)
  if (!use.length) {
    // সবাই বিশ্রামে → এক জোড়া জোর করে চেষ্টা
    const model = chain[0]
    const i = order[0]
    use.push({ kid: kidOf(ks[i]), key: ks[i], model, kIdx: i, force: true })
  }

  const { win, errors } = await raceAttempts(use, ctx, deadline)
  const ms = Date.now() - t0

  if (win) {
    lastWorking = win.model
    const c1Up = win.result.candle1.close >= win.result.candle1.open
    const agrees = engine?.direction ? (engine.direction === 'CALL') === c1Up : null
    return { ...win.result, model: win.model, keyIndex: win.kIdx + 1, errors, ms, agrees, errCode: null }
  }

  // ব্যর্থ: কারণ বাছাই (গুরুত্ব অনুযায়ী)
  const codes = errors.map((e) => classify(e.status, e.message))
  const pick = ['KEY', 'REGION', 'QUOTA', 'MODEL', 'BLOCKED', 'FORMAT', 'BUSY', 'SLOW', 'NET'].find((c) => codes.includes(c)) || (errors.length ? 'UNKNOWN' : 'SLOW')
  const allKeysBad = ks.every((k) => isCool(`K|${kidOf(k)}`))
  const code = allKeysBad ? 'KEY' : pick
  const tail = lang === 'en' ? 'Showing engine-based estimate.' : 'এখন ইঞ্জিন-ভিত্তিক অনুমান দেখানো হচ্ছে।'
  const out = engineGhost(candles, engine, decimals, `${EXPLAIN[code][lang]}. ${tail}`, code, errors)
  return { ...out, ms }
}
