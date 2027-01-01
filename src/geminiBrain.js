// FILE: geminiBrain.js
// PATH: src/geminiBrain.js
//
// সার্ভার-সাইড Gemini "ব্রেন": অটো-ট্রেডের আগে সেরা প্রার্থী সিগনাল যাচাই করে (TRADE / SKIP) এবং ট্রেড শেষে কারণ বলে।
// Key: Render Environment-এ GEMINI_KEYS = key1,key2,key3,key4 (কমা দিয়ে)। ব্রাউজারের key এখানে আসে না।
// গতি: ছোট প্রম্পট, JSON আউটপুট, thinking বন্ধ, hedged (দেরি হলে পরের key/মডেল সমান্তরালে), কঠোর সময়সীমা।
// নিয়ম: Gemini শুধু TRADE/SKIP বলতে পারে। উল্টো দিক বললে সেটাকে "মতভেদ = SKIP" ধরা হয় (দিক উল্টে ট্রেড নয়)।

const API = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta'
const env = process.env

export function geminiKeys() {
  const raw = [env.GEMINI_KEYS, env.GEMINI_API_KEY, env.GEMINI_API_KEY_1, env.GEMINI_API_KEY_2, env.GEMINI_API_KEY_3, env.GEMINI_API_KEY_4]
    .filter(Boolean).join(',')
  const out = []
  for (const k of raw.split(/[\s,;]+/)) if (k.length >= 20 && !out.includes(k)) out.push(k)
  return out.slice(0, 4)
}
// মডেল তালিকা: নিজে নিজে খুঁজে নেয় (পুরোনো মডেল বন্ধ হলেও সমস্যা নেই)। env GEMINI_MODELS দিলে সেটাই।
// ফলব্যাক (ডিসেম্বর ২০২৬-এ চালু): 3.5 Flash-Lite (সবচেয়ে দ্রুত), 3.6 Flash, 2.5 Flash-Lite
let MODELS = (env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.6-flash,gemini-2.5-flash-lite').split(',').map((s) => s.trim()).filter(Boolean)
let modelsAt = 0
const verOf = (n) => { const m = /gemini-(\d+)(?:\.(\d+))?/.exec(n); return m ? Number(m[1]) + Number(m[2] || 0) / 100 : 0 }
export async function discoverModels() {
  if (env.GEMINI_MODELS) return
  const k = geminiKeys()[0]
  if (!k || Date.now() - modelsAt < 6 * 3600e3) return
  modelsAt = Date.now()
  try {
    const r = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': k }, signal: AbortSignal.timeout(6000) })
    if (!r.ok) return
    const j = await r.json()
    const ok = (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((n) => /^gemini-\d/.test(n) && /flash/.test(n) && !/image|tts|live|audio|embedding|robot|computer|omni|native|preview|exp|thinking|\d{3}$|latest/.test(n))
    if (!ok.length) return
    // দ্রুত আগে: flash-lite, তারপর flash; একই শ্রেণিতে নতুন সংস্করণ আগে
    const rank = (n) => (/lite/.test(n) ? 0 : 1)
    ok.sort((a, b) => rank(a) - rank(b) || verOf(b) - verOf(a))
    const lite = ok.filter((n) => rank(n) === 0).slice(0, 3)
    const full = ok.filter((n) => rank(n) === 1).slice(0, 1)
    const pick = [...lite, ...full].filter(Boolean)
    if (pick.length) { MODELS = pick; console.log('Gemini মডেল:', pick.join(', ')) }
  } catch { /* ফলব্যাক তালিকাই চলবে */ }
}
export const modelList = () => MODELS.slice()
const HEDGE_MS = Number(env.GEMINI_HEDGE_MS) || 1800
export const BUDGET_MS = Number(env.GEMINI_BUDGET_MS) || 3000

const cool = new Map() // 'key|model' বা 'key' → মেয়াদ
const noThink = new Set()
const lat = new Map() // মডেল → গড় সাড়া (ms); ছোট = আগে
const noteLat = (m, ms) => lat.set(m, lat.has(m) ? Math.round(lat.get(m) * 0.7 + ms * 0.3) : ms)
const byLat = () => MODELS.slice().sort((a, b) => (lat.get(a) ?? 1500) - (lat.get(b) ?? 1500))
let rr = 0
const isCool = (id) => (cool.get(id) || 0) > Date.now()
const setCool = (id, ms) => cool.set(id, Date.now() + ms)
export const lastStat = { ok: 0, fail: 0, lastMs: 0, lastErr: '', model: '', detail: '' }

const SYSTEM = `তুমি একজন কঠোর বাইনারি-অপশন (১ মিনিট) ট্রেড-রিভিউয়ার। তোমাকে একটি প্রার্থী সিগনাল ও তার সব তথ্য দেওয়া হবে।
নিয়ম (ভাঙা যাবে না):
1. বড় (৫মি/১৫মি) ট্রেন্ডের উল্টো ট্রেড নয়, যদি না স্পষ্ট শক্তিশালী রিভার্সাল প্যাটার্ন + ক্লান্তি থাকে।
2. স্পাইক/ডেড/চপি মার্কেটে সন্দেহ থাকলে SKIP।
3. ইঞ্জিনের দিক আর প্যাটার্ন/ট্রেন্ড/ফুটপ্রিন্ট পরস্পর বিরোধী হলে SKIP।
4. শেষ ক্যান্ডেলের পরে পরের ক্যান্ডেলের শুরুতে এন্ট্রি — যুক্তি শুধু পরের ১ মিনিটের দিক নিয়ে।
5. স্থানীয় ফিল্টার (স্কোর) আগেই পাস করেছে। শুধু স্পষ্ট নিয়ম-ভঙ্গ বা স্পষ্ট বিরোধ থাকলে SKIP; "চপি", "নিশ্চিত নই" বা গ্রেড একা SKIP-এর কারণ নয়। কোনো বিরোধ না থাকলে TRADE।
শুধু JSON দাও: {"verdict":"TRADE"|"SKIP","direction":"CALL"|"PUT","confidence":0-100,"reason":"বাংলায় সর্বোচ্চ ২৫ শব্দ"}`

function parseJson(txt) {
  if (!txt) return null
  const s = String(txt).replace(/```json|```/g, '').trim()
  const a = s.indexOf('{'), b = s.lastIndexOf('}')
  if (a < 0 || b < 0) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch { return null }
}

async function callOnce(key, model, body, ms, outer) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  const on = () => ctrl.abort()
  outer?.addEventListener?.('abort', on, { once: true })
  try {
    const gc = { ...body.generationConfig }
    if (!noThink.has(model)) gc.thinkingConfig = { thinkingBudget: 0 }
    const r = await fetch(`${API}/models/${model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: body.systemInstruction, contents: body.contents, generationConfig: gc }), signal: ctrl.signal,
    })
    if (r.status === 400 && !noThink.has(model)) { noThink.add(model); return callOnce(key, model, body, ms, outer) }
    if (!r.ok) {
      const kid = key.slice(-6)
      let why = ''
      try { const ej = await r.json(); why = String(ej?.error?.message || ej?.error?.status || '').replace(/\s+/g, ' ').slice(0, 140) } catch { /* নেই */ }
      lastStat.detail = `${kid}·${model}: http${r.status} ${why}`.trim()
      const hard403 = /free tier|not available|billing|disabled|leaked|suspended/i.test(why)
      if (r.status === 429) setCool(`${kid}|${model}`, /quota|billing/i.test(why) ? 15 * 60e3 : 60e3) // কোটা শেষ হলে দীর্ঘ বিরতি, সাময়িক হলে ১ মিনিট
      else if (r.status === 401) setCool(kid, 30 * 60e3)
      else if (r.status === 403) setCool(hard403 ? kid : `${kid}|${model}`, hard403 ? 60 * 60e3 : 5 * 60e3) // প্রজেক্ট/key সমস্যা হলে পুরো key ১ ঘণ্টা বাদ
      else if (r.status === 404) setCool(`M|${model}`, 30 * 60e3)
      else if ((r.status === 503 || r.status === 500) && !body._retried) { // সাময়িক ব্যস্ততা — একবার ০.৩ সেকেন্ড পরে একই মডেলে
        await new Promise((x) => setTimeout(x, 300))
        return callOnce(key, model, { ...body, _retried: true }, ms, outer)
      }
      else if (r.status === 503) setCool(`${kid}|${model}`, 20e3)
      throw new Error('http' + r.status)
    }
    const j = await r.json()
    const txt = (j?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('')
    const o = parseJson(txt)
    if (!o) throw new Error('bad_json')
    return { o, model }
  } finally { clearTimeout(t); outer?.removeEventListener?.('abort', on) }
}

// hedged: ১ম কল HEDGE_MS-এ না ফিরলে পরেরটি সমান্তরালে; যে আগে বৈধ উত্তর দেয় সে-ই
async function hedged(body, budget = BUDGET_MS) {
  discoverModels()
  const keys = geminiKeys()
  if (!keys.length) return { err: 'no_keys' }
  const combos = []
  const order = byLat()
  const coolCombo = (k, m) => isCool(k.slice(-6)) || isCool(`${k.slice(-6)}|${m}`) || isCool(`M|${m}`)
  for (const m of order) for (let i = 0; i < keys.length; i++) {
    const k = keys[(i + rr) % keys.length]
    if (!coolCombo(k, m)) combos.push([k, m])
  }
  rr++
  if (!combos.length) return { err: 'all_cooldown' }
  const t0 = Date.now()
  const outer = new AbortController()
  return new Promise((resolve) => {
    let done = false, idx = 0, launched = 0, failed = 0, lastErr = ''
    const finish = (v) => { if (done) return; done = true; clearTimeout(hedge); clearTimeout(hard); outer.abort(); resolve(v) }
    const hard = setTimeout(() => finish({ err: 'timeout' }), budget)
    const nextCombo = () => { while (idx < combos.length && coolCombo(combos[idx][0], combos[idx][1])) idx++; return idx < combos.length ? combos[idx++] : null }
    const launch = () => {
      if (done) return
      if (launched >= 3) return
      const c = nextCombo()
      if (!c) { if (launched === 0 || failed >= launched) finish({ err: lastErr || 'all_cooldown' }); return }
      launched++
      const [k, m] = c
      callOnce(k, m, body, Math.max(400, budget - (Date.now() - t0)), outer.signal)
        .then((r) => { noteLat(r.model, Date.now() - t0); finish({ ...r, ms: Date.now() - t0 }) })
        .catch((e) => { lastErr = e?.message || 'err'; failed++; if (!done) { if (launched < 3) launch(); if (failed >= launched && (launched >= 3 || idx >= combos.length)) finish({ err: lastErr }) } })
      clearTimeout(hedge)
      hedge = setTimeout(launch, HEDGE_MS)
    }
    let hedge = null
    launch()
  })
}

export async function reviewSignal(ctx, budget = BUDGET_MS) {
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify(ctx) }] }],
    generationConfig: { maxOutputTokens: 260, responseMimeType: 'application/json' },
  }
  const r = await hedged(body, budget)
  if (r.err) { lastStat.fail++; lastStat.lastErr = r.err; return { ok: false, err: r.err } }
  lastStat.ok++; lastStat.lastMs = r.ms; lastStat.model = r.model; lastStat.lastErr = ''
  const o = r.o
  const verdict = String(o.verdict || '').toUpperCase() === 'TRADE' ? 'TRADE' : 'SKIP'
  const direction = String(o.direction || '').toUpperCase() === 'PUT' ? 'PUT' : String(o.direction || '').toUpperCase() === 'CALL' ? 'CALL' : null
  return { ok: true, verdict, direction, confidence: Math.round(Number(o.confidence) || 0), reason: String(o.reason || '').slice(0, 220), ms: r.ms, model: r.model }
}

// ট্রেড শেষে কারণ (সময়ের চাপ নেই — দীর্ঘ বাজেট)
export async function explainResult(ctx) {
  const body = {
    systemInstruction: { parts: [{ text: 'তুমি ট্রেড-বিশ্লেষক। একটি ১-মিনিটের ট্রেডের তথ্য ও ফল (win/loss) দেওয়া হবে। সম্ভাব্য কারণ বাংলায় ১–২ বাক্যে বলো (সর্বোচ্চ ৪০ শব্দ), যেমন ট্রেন্ডের বিপরীত, প্যাটার্ন ব্যর্থ, স্পাইক, ফুটপ্রিন্ট ভুল ইত্যাদি। এটা অনুমান — নিশ্চিত করে বোলো না। JSON: {"reason":"..."}' }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify(ctx) }] }],
    generationConfig: { maxOutputTokens: 200, responseMimeType: 'application/json' },
  }
  const r = await hedged(body, 8000)
  return r.err ? null : String(r.o.reason || '').slice(0, 300) || null
}

// সংযোগ গরম রাখা (TLS/DNS আগেই) — খরচ নেই
export function warm() {
  const k = geminiKeys()[0]
  if (!k) return
  discoverModels()
  fetch(`${API}/models?pageSize=1`, { headers: { 'x-goog-api-key': k }, signal: AbortSignal.timeout(4000) }).catch(() => {})
}

// বাটন থেকে টেস্ট: প্রতিটি key × মডেল আলাদা করে ছোট কল — কোনটা চলছে/কেন না চলছে দেখায়
export async function diag() {
  await discoverModels()
  const keys = geminiKeys()
  if (!keys.length) return ['⚠️ কোনো Gemini key পাওয়া যায়নি (Render env GEMINI_KEYS)']
  const out = []
  const body = { systemInstruction: { parts: [{ text: 'JSON দাও: {"ok":true}' }] }, contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 20, responseMimeType: 'application/json' } }
  await Promise.all(keys.flatMap((k, i) => MODELS.map(async (m) => {
    const t0 = Date.now()
    try {
      const r = await fetch(`${API}/models/${m}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': k }, body: JSON.stringify(body), signal: AbortSignal.timeout(7000) })
      if (r.ok) { const ms = Date.now() - t0; noteLat(m, ms); out.push([i, m, `✅ ${ms}ms`]); return }
      let why = ''
      try { const ej = await r.json(); why = String(ej?.error?.message || '').replace(/\s+/g, ' ').slice(0, 90) } catch { /* নেই */ }
      out.push([i, m, `❌ http${r.status} ${why}`])
    } catch (e) { out.push([i, m, '❌ ' + (e?.name === 'TimeoutError' ? 'সময় শেষ' : e?.message || 'ত্রুটি')]) }
  })))
  out.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
  return out.map(([i, m, t]) => `key${i + 1} · ${m}: ${t}`)
}
