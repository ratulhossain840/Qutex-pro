// FILE: signalEngine.js
// PATH: src/signalEngine.js
//
// MASTER AI — SIGNAL ENGINE v3 (ইন্ডিকেটর + Fixed Range Volume Profile)
//
// v3 ফিক্স (পুরোনো ইঞ্জিনের সমস্যা → সমাধান):
//  1. এন্ট্রি ক্যান্ডেল: সিগনাল এখন "সর্বশেষ বন্ধ ক্যান্ডেলের পরের ক্যান্ডেল"-এর জন্য (entryTime দেওয়া হয়)।
//     চলমান (অসম্পূর্ণ) ক্যান্ডেল বাদ দেওয়া হয় (closedCandles)।
//  2. ট্রেন্ড ও রিভার্সাল ইন্ডিকেটর আর একসাথে ভোট করে না: ADX দিয়ে রেজিমে (trend/range/mixed) ভাগ করে
//     গ্রুপের ওজন বদলায়। ট্রেন্ডে RSI/BB/Stoch-এর "ওভারবট → সেল" ভোট প্রায় বন্ধ, রেঞ্জে ট্রেন্ড-ভোট কম।
//  3. সম-সম্পর্কিত ভোট এক করা: EMA 8/21 ও 21/50 এখন একটি "EMA stack" ভোট।
//  4. Ichimoku মেঘ ২৬ ক্যান্ডেল সামনে সরানো (আগে ভুলভাবে বর্তমান মেঘ ধরা হতো)।
//  5. EMA/MACD গ্যাপ ATR দিয়ে নর্মালাইজড (আগে % দিয়ে — পেয়ার ভেদে ভিন্ন আচরণ)।
//  6. ফ্ল্যাট/বন্ধ বাজার ও পুরোনো ডেটা (stale) হলে সিগনাল নয়।
//  7. স্বাধীন গ্রুপের কনফার্মেশন (trend / reversal / price-action / volume-profile) ও বিরোধ-চেক।
//  8. FRVP ভোট + সামনে শক্ত জোন থাকলে ব্লক (CALL-এর সামনে সেলার-জোন, PUT-এর সামনে বায়ার-জোন)।
//  9. backtestEngine(): নিজের ডেটায় আসল উইন-রেট মাপার জন্য। কোনো উইন-রেটের গ্যারান্টি নেই।

import { analyzeVolumeProfile } from './volumeProfile.js'

const mk = (pairs, cat) =>
  pairs.map((p) => ({ name: p, td: p, tv: 'FX:' + p.replace('/', ''), cat }))

export const forexMarkets = [
  ...mk(['EUR/USD', 'GBP/USD', 'USD/JPY', 'USD/CHF', 'USD/CAD', 'AUD/USD', 'NZD/USD'], 'Major'),
  ...mk([
    'EUR/GBP', 'EUR/JPY', 'EUR/CHF', 'EUR/CAD', 'EUR/AUD', 'EUR/NZD',
    'GBP/JPY', 'GBP/CHF', 'GBP/CAD', 'GBP/AUD', 'GBP/NZD',
    'AUD/JPY', 'AUD/CHF', 'AUD/CAD', 'AUD/NZD',
    'NZD/JPY', 'NZD/CHF', 'NZD/CAD',
    'CAD/JPY', 'CAD/CHF', 'CHF/JPY',
  ], 'Cross'),
  ...mk([
    'USD/SGD', 'USD/HKD', 'USD/SEK', 'USD/NOK', 'USD/DKK', 'USD/MXN', 'USD/ZAR',
    'USD/TRY', 'USD/PLN', 'USD/HUF', 'USD/CZK', 'EUR/SEK', 'EUR/NOK', 'EUR/PLN',
    'EUR/TRY', 'GBP/SEK', 'GBP/NOK', 'SGD/JPY', 'USD/INR', 'USD/THB', 'USD/CNH',
  ], 'Exotic'),
]

// ক্রিপ্টোতে আসল ভলিউম আসে → FRVP সবচেয়ে ভালো কাজ করে। ২৪/৭ খোলা।
export const cryptoMarkets = ['BTC/USD', 'ETH/USD', 'BNB/USD', 'SOL/USD', 'XRP/USD', 'LTC/USD', 'DOGE/USD']
  .map((p) => ({ name: p, td: p, tv: 'BINANCE:' + p.replace('/USD', 'USDT'), cat: 'Crypto' }))

export const allMarkets = [...forexMarkets, ...cryptoMarkets]

// Ichimoku (৫২ + ২৬ শিফট) → ৮০
export const MIN_CANDLES = 80
const MAX_USE = 220

// ══════════════════════════════════════════════════════════
//   ক্যান্ডেল হেল্পার
// ══════════════════════════════════════════════════════════
const num = (v) => (typeof v === 'number' ? v : parseFloat(v))

// TwelveData "YYYY-MM-DD HH:mm:ss" (UTC অনুরোধ করা হয়) → ইউনিক্স সেকেন্ড
export const candleTime = (c) => {
  if (!c) return 0
  if (typeof c.time === 'number') return c.time
  if (!c.datetime) return 0
  const t = new Date(String(c.datetime).replace(' ', 'T') + 'Z').getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0
}

// চলমান (এখনো বন্ধ হয়নি) ক্যান্ডেল বাদ দেয়
export function closedCandles(candles, nowMs = Date.now()) {
  if (!candles || !candles.length) return []
  const t = candleTime(candles[candles.length - 1])
  return t && t * 1000 + 60000 > nowMs ? candles.slice(0, -1) : candles
}

// শেষ বন্ধ ক্যান্ডেল শেষ হওয়ার পর কত সেকেন্ড গেছে। বেশি হলে ডেটা পুরোনো/বাজার বন্ধ।
export function dataAgeSec(closed, nowMs = Date.now()) {
  if (!closed.length) return Infinity
  const t = candleTime(closed[closed.length - 1])
  return t ? (nowMs - (t + 60) * 1000) / 1000 : Infinity
}

const toX = (candles) =>
  candles.slice(-MAX_USE).map((c) => ({
    o: num(c.open), h: num(c.high), l: num(c.low), c: num(c.close),
    v: Number.isFinite(num(c.volume)) ? num(c.volume) : 0,
    t: candleTime(c),
  }))

// ══════════════════════════════════════════════════════════
//   গণিত
// ══════════════════════════════════════════════════════════
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))

const emaSeries = (arr, p) => {
  if (arr.length < p) return []
  const k = 2 / (p + 1)
  let val = arr.slice(0, p).reduce((a, b) => a + b, 0) / p
  const out = [val]
  for (let i = p; i < arr.length; i++) {
    val = arr[i] * k + val * (1 - k)
    out.push(val)
  }
  return out
}
const ema = (arr, p) => {
  const s = emaSeries(arr, p)
  return s.length ? s[s.length - 1] : null
}

const trueRanges = (H, L, C) => {
  const tr = []
  for (let i = 1; i < C.length; i++) {
    tr.push(Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1])))
  }
  return tr // tr[i-1] ↔ ক্যান্ডেল i
}

const atrSeries = (H, L, C, p = 14) => {
  const tr = trueRanges(H, L, C)
  if (tr.length < p) return []
  let v = tr.slice(0, p).reduce((a, b) => a + b, 0) / p
  const out = [v] // out[0] ↔ ক্যান্ডেল p
  for (let i = p; i < tr.length; i++) {
    v = (v * (p - 1) + tr[i]) / p
    out.push(v)
  }
  return out
}

// Wilder RSI
const rsiW = (c, p = 14) => {
  if (c.length < p + 1) return null
  let ag = 0
  let al = 0
  for (let i = 1; i <= p; i++) {
    const d = c[i] - c[i - 1]
    if (d > 0) ag += d
    else al -= d
  }
  ag /= p
  al /= p
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1]
    ag = (ag * (p - 1) + (d > 0 ? d : 0)) / p
    al = (al * (p - 1) + (d < 0 ? -d : 0)) / p
  }
  if (al === 0) return ag === 0 ? 50 : 100
  return 100 - 100 / (1 + ag / al)
}

const bollinger = (c, p = 20) => {
  if (c.length < p) return null
  const sl = c.slice(-p)
  const mid = sl.reduce((a, b) => a + b, 0) / p
  const sd = Math.sqrt(sl.reduce((a, b) => a + (b - mid) ** 2, 0) / p)
  return { upper: mid + 2 * sd, mid, lower: mid - 2 * sd }
}

const macdFull = (c) => {
  if (c.length < 40) return null
  const e12 = emaSeries(c, 12)
  const e26 = emaSeries(c, 26)
  const line = []
  for (let i = 25; i < c.length; i++) line.push(e12[i - 11] - e26[i - 25])
  const sig = emaSeries(line, 9)
  if (!sig.length) return null
  const l = line[line.length - 1]
  const s = sig[sig.length - 1]
  return { line: l, signal: s, hist: l - s }
}

// Stochastic %K(14), ৩-ক্যান্ডেল স্মুদ
const stochK = (H, L, C, p = 14) => {
  if (C.length < p + 2) return null
  const ks = []
  for (let e = C.length - 3; e < C.length; e++) {
    const hh = Math.max(...H.slice(e - p + 1, e + 1))
    const ll = Math.min(...L.slice(e - p + 1, e + 1))
    ks.push(hh === ll ? 50 : ((C[e] - ll) / (hh - ll)) * 100)
  }
  return ks.reduce((a, b) => a + b, 0) / ks.length
}

const calcADX = (H, L, C, p = 14) => {
  if (C.length < p * 2 + 2) return null
  const pdm = []
  const mdm = []
  for (let i = 1; i < C.length; i++) {
    const up = H[i] - H[i - 1]
    const dn = L[i - 1] - L[i]
    pdm.push(up > dn && up > 0 ? up : 0)
    mdm.push(dn > up && dn > 0 ? dn : 0)
  }
  const tr = trueRanges(H, L, C)
  const wilder = (arr) => {
    const out = [arr.slice(0, p).reduce((a, b) => a + b, 0)]
    for (let i = p; i < arr.length; i++) out.push(out[out.length - 1] - out[out.length - 1] / p + arr[i])
    return out
  }
  const sTR = wilder(tr)
  const sP = wilder(pdm)
  const sM = wilder(mdm)
  const pDI = sP.map((v, i) => (100 * v) / (sTR[i] || 1))
  const mDI = sM.map((v, i) => (100 * v) / (sTR[i] || 1))
  const dx = pDI.map((v, i) => (100 * Math.abs(v - mDI[i])) / (v + mDI[i] || 1))
  if (dx.length < p) return null
  let adx = dx.slice(0, p).reduce((a, b) => a + b, 0) / p
  for (let i = p; i < dx.length; i++) adx = (adx * (p - 1) + dx[i]) / p
  return { adx, plusDI: pDI[pDI.length - 1], minusDI: mDI[mDI.length - 1] }
}

const calcSupertrend = (H, L, C, period = 10, mult = 3) => {
  const at = atrSeries(H, L, C, period)
  if (at.length < 2) return null
  let trend = 1
  let fu = 0
  let fl = 0
  for (let i = 0; i < at.length; i++) {
    const idx = i + period
    const hl2 = (H[idx] + L[idx]) / 2
    const bu = hl2 + mult * at[i]
    const bl = hl2 - mult * at[i]
    if (i === 0) { fu = bu; fl = bl; continue }
    const pc = C[idx - 1]
    fu = bu < fu || pc > fu ? bu : fu
    fl = bl > fl || pc < fl ? bl : fl
    if (trend === 1 && C[idx] < fl) trend = -1
    else if (trend === -1 && C[idx] > fu) trend = 1
  }
  return { trend }
}

const periodMid = (H, L, end, p) => {
  const h = H.slice(Math.max(0, end - p + 1), end + 1)
  const l = L.slice(Math.max(0, end - p + 1), end + 1)
  return (Math.max(...h) + Math.min(...l)) / 2
}

// Ichimoku — মেঘ ২৬ ক্যান্ডেল সামনে সরানো, তাই "আজকের মেঘ" = ২৬ ক্যান্ডেল আগের হিসাব
const calcIchimoku = (H, L, C) => {
  const N = C.length
  if (N < 78) return null
  const e = N - 1
  const tenkan = periodMid(H, L, e, 9)
  const kijun = periodMid(H, L, e, 26)
  const ce = e - 26
  const spanA = (periodMid(H, L, ce, 9) + periodMid(H, L, ce, 26)) / 2
  const spanB = periodMid(H, L, ce, 52)
  const top = Math.max(spanA, spanB)
  const bot = Math.min(spanA, spanB)
  const close = C[e]
  return { tenkan, kijun, top, bot, above: close > top, below: close < bot, tk: Math.sign(tenkan - kijun) }
}

// Williams Fractal (n=2): শুধু নিশ্চিত পিভট
const calcFractal = (H, L, n = 2) => {
  const idx = H.length - 1 - n
  if (idx < n) return null
  let isH = true
  let isL = true
  for (let i = 1; i <= n; i++) {
    if (!(H[idx] > H[idx - i] && H[idx] > H[idx + i])) isH = false
    if (!(L[idx] < L[idx - i] && L[idx] < L[idx + i])) isL = false
  }
  return isH ? 'high' : isL ? 'low' : null
}

// ক্যান্ডেল প্যাটার্ন: +২/−২ শক্ত, +১/−১ দুর্বল
const patternScore = (X) => {
  if (X.length < 3) return 0
  const [c2, c1, c0] = X.slice(-3).map((c) => ({
    o: c.o, cl: c.c, h: c.h, l: c.l, body: Math.abs(c.c - c.o), bull: c.c > c.o,
  }))
  const lw = Math.min(c0.o, c0.cl) - c0.l
  const uw = c0.h - Math.max(c0.o, c0.cl)
  if (c0.bull && !c1.bull && c0.o <= c1.cl && c0.cl >= c1.o && c0.body > c1.body) return 2
  if (!c0.bull && c1.bull && c0.o >= c1.cl && c0.cl <= c1.o && c0.body > c1.body) return -2
  if (!c2.bull && c1.body < c2.body * 0.3 && c0.bull && c0.cl > (c2.o + c2.cl) / 2) return 2
  if (c2.bull && c1.body < c2.body * 0.3 && !c0.bull && c0.cl < (c2.o + c2.cl) / 2) return -2
  if (c0.body > 0 && lw > c0.body * 2 && uw < c0.body * 0.3) return 1
  if (c0.body > 0 && uw > c0.body * 2 && lw < c0.body * 0.3) return -1
  return 0
}

// ══════════════════════════════════════════════════════════
//   মাস্টার ইঞ্জিন
// ══════════════════════════════════════════════════════════
const BASE_W = {
  ADX: 14, Supertrend: 12, Ichimoku: 12, EMA: 14, MACD: 8, // trend
  RSI: 12, Bollinger: 10, Stoch: 8, // reversal
  Fractal: 8, Pattern: 8, // price action
  FRVP: 20, // volume profile
}
const GROUP_OF = {
  ADX: 'trend', Supertrend: 'trend', Ichimoku: 'trend', EMA: 'trend', MACD: 'trend',
  RSI: 'rev', Bollinger: 'rev', Stoch: 'rev',
  Fractal: 'act', Pattern: 'act',
  FRVP: 'vp',
}
const REGIME_MULT = {
  trend: { trend: 1.0, rev: 0.35, act: 1.0, vp: 1.0 },
  range: { trend: 0.45, rev: 1.2, act: 1.0, vp: 1.2 },
  mixed: { trend: 0.9, rev: 0.8, act: 1.0, vp: 1.0 },
}

const emptyResult = (reason, extra = {}) => ({
  direction: null, strength: 50, confidence: 0, bulls: 0, bears: 0,
  breakdown: {}, votes: [], groups: {}, regime: null, reason, frvp: null, blocked: false,
  ...extra,
})

/**
 * @param candles  পুরোনো→নতুন [{open,high,low,close,datetime,volume?}]
 * @param opts     { nowMs, raw:true (চলমান ক্যান্ডেল ছাঁটাই করবে না), useFrvp:true }
 */
export const runSignalEngine = (candles, opts = {}) => {
  const nowMs = opts.nowMs ?? Date.now()
  const closed = opts.raw ? candles || [] : closedCandles(candles, nowMs)
  if (!closed || closed.length < MIN_CANDLES) return emptyResult('few')

  if (!opts.raw) {
    const age = dataAgeSec(closed, nowMs)
    if (age > 100) return emptyResult('stale', { ageSec: Math.round(age) }) // একটি ক্যান্ডেল ছুটে গেলেই (≈১১৫s) পুরোনো ডেটা ধরা পড়ে
  }

  const X = toX(closed)
  if (X.some((c) => !Number.isFinite(c.o + c.h + c.l + c.c))) return emptyResult('bad_data')
  const O = X.map((c) => c.o)
  const H = X.map((c) => c.h)
  const L = X.map((c) => c.l)
  const C = X.map((c) => c.c)
  const last = C[C.length - 1]

  const at = atrSeries(H, L, C, 14)
  const atr = at.length ? at[at.length - 1] : 0
  const rng20 = Math.max(...H.slice(-20)) - Math.min(...L.slice(-20))
  if (!(atr > 0) || rng20 <= last * 1e-7) return emptyResult('flat')

  const lastT = X[X.length - 1].t
  const base = { atr, lastClose: last, lastTime: lastT, entryTime: lastT ? lastT + 60 : 0 }

  const votes = [] // {name,label,group,v,w}
  const neutralNames = []
  const add = (name, label, v, extra = {}) => votes.push({ name, label, group: GROUP_OF[name], v: clamp(v, -1, 1), w: BASE_W[name], ...extra })
  const neutral = (name) => neutralNames.push(name)

  // ── ট্রেন্ড গ্রুপ ──
  const ax = calcADX(H, L, C, 14)
  if (ax) {
    const mag = ax.adx >= 25 ? 1 : ax.adx >= 20 ? 0.5 : 0.25
    add('ADX', `ADX ${ax.adx.toFixed(0)}`, (ax.plusDI > ax.minusDI ? 1 : -1) * mag)
  } else neutral('ADX')

  const st = calcSupertrend(H, L, C, 10, 3)
  if (st) add('Supertrend', 'Supertrend', st.trend)
  else neutral('Supertrend')

  const ich = calcIchimoku(H, L, C)
  if (ich) {
    let v
    if (ich.above) v = ich.tk >= 0 ? 1 : 0.6
    else if (ich.below) v = ich.tk <= 0 ? -1 : -0.6
    else v = ich.tk * 0.25
    add('Ichimoku', 'Ichimoku', v)
  } else neutral('Ichimoku')

  const e8 = ema(C, 8)
  const e21 = ema(C, 21)
  const e50 = ema(C, 50)
  if (e8 && e21 && e50) {
    const v = 0.6 * Math.tanh(((e8 - e21) / atr) * 1.5) + 0.4 * Math.tanh(((e21 - e50) / atr) * 0.8)
    add('EMA', 'EMA 8/21/50', v)
  } else neutral('EMA')

  const mc = macdFull(C)
  if (mc) {
    const v = 0.6 * Math.tanh((mc.hist / atr) * 12) + 0.4 * (mc.line > 0 ? 1 : -1)
    add('MACD', 'MACD', v)
  } else neutral('MACD')

  // ── রিভার্সাল গ্রুপ ──
  const r = rsiW(C, 14)
  if (r !== null) {
    let v
    if (r < 25) v = 1
    else if (r < 35) v = 0.65
    else if (r < 45) v = 0.2
    else if (r > 75) v = -1
    else if (r > 65) v = -0.65
    else if (r > 55) v = -0.2
    else v = r >= 50 ? -0.05 : 0.05 // ৪৫–৫৫ প্রায় নিরপেক্ষ
    add('RSI', `RSI ${r.toFixed(0)}`, v)
  } else neutral('RSI')

  const b = bollinger(C, 20)
  if (b && b.upper > b.lower) {
    const pct = (last - b.lower) / (b.upper - b.lower)
    let v
    if (pct < 0.05) v = 1
    else if (pct < 0.2) v = 0.6
    else if (pct < 0.4) v = 0.25
    else if (pct > 0.95) v = -1
    else if (pct > 0.8) v = -0.6
    else if (pct > 0.6) v = -0.25
    else v = 0
    add('Bollinger', 'Bollinger', v)
  } else neutral('Bollinger')

  const sk = stochK(H, L, C, 14)
  if (sk !== null) {
    let v
    if (sk < 20) v = 1
    else if (sk < 35) v = 0.5
    else if (sk > 80) v = -1
    else if (sk > 65) v = -0.5
    else v = 0
    add('Stoch', `Stoch ${sk.toFixed(0)}`, v)
  } else neutral('Stoch')

  // ── প্রাইস অ্যাকশন (ইভেন্ট-ভিত্তিক; না ঘটলে নিরপেক্ষ, ওজন যোগ হয় না) ──
  const fr = calcFractal(H, L, 2)
  if (fr) add('Fractal', 'Fractal 2', fr === 'low' ? 1 : -1)
  else neutral('Fractal')

  const pat = patternScore(X)
  if (pat !== 0) add('Pattern', 'Pattern', pat / 2)
  else neutral('Pattern')

  // ── Fixed Range Volume Profile ──
  let frvp = null
  if (opts.useFrvp !== false) {
    try { frvp = analyzeVolumeProfile(X, atr) } catch { frvp = null }
  }
  if (frvp && Math.abs(frvp.vote) >= 0.05) {
    add('FRVP', 'FRVP', frvp.vote, { src: frvp.source })
  } else neutral('FRVP')

  if (!votes.length) return emptyResult('few', base)

  // ── রেজিম ──
  const regime = !ax ? 'mixed' : ax.adx >= 25 ? 'trend' : ax.adx < 18 ? 'range' : 'mixed'
  const mult = REGIME_MULT[regime]

  let S = 0
  let W = 0
  let sb = 0
  let se = 0
  const G = {} // গ্রুপ → {s,w}
  const outVotes = []
  const bd = {}
  for (const x of votes) {
    const m = mult[x.group]
    const w = x.w * m
    S += x.v * w
    W += w
    const g = (G[x.group] ||= { s: 0, w: 0, m })
    g.s += x.v * w
    g.w += w
    const strong = Math.abs(x.v) >= 0.5 && m >= 0.7
    if (strong) { if (x.v > 0) sb++; else se++ }
    const dir = x.v > 0.04 ? 'up' : x.v < -0.04 ? 'down' : 'flat'
    outVotes.push({ name: x.name, label: x.label, group: x.group, v: +x.v.toFixed(2), dir, strong })
    bd[x.label] = strong ? (x.v > 0 ? 'BULL' : 'BEAR') : dir === 'flat' ? 'NEUTRAL' : dir === 'up' ? 'weak ↑' : 'weak ↓'
  }
  for (const n of neutralNames) bd[n] = 'NEUTRAL'

  const strength = W > 0 ? Math.round(((S / W + 1) / 2) * 100) : 50
  const strongTotal = sb + se
  const confidence = strongTotal > 0 ? Math.round((Math.max(sb, se) / strongTotal) * 100) : 0

  const groups = {}
  for (const [k, g] of Object.entries(G)) groups[k] = { net: g.w > 0 ? +(g.s / g.w).toFixed(2) : 0, mult: g.m }

  const result = {
    ...base, direction: null, strength, confidence, bulls: sb, bears: se,
    breakdown: bd, votes: outVotes, groups, regime, reason: null,
    frvp, blocked: false, adx: ax ? +ax.adx.toFixed(1) : null,
  }

  // ── সিদ্ধান্ত ──
  // গ্রেড A (শক্ত): আগের কড়া নিয়ম। গ্রেড B (মাঝারি): কম শর্ত — বেশি সিগনাল, কিন্তু ঝুঁকিও বেশি।
  // B-তেও FRVP ব্লক, বিরোধী গ্রুপ ও রেজিম-চেক বহাল; শুধু ভোট-সংখ্যা ও কনফার্মেশন কিছুটা নরম।
  const side = S > 0 ? 1 : -1
  const strongSide = side > 0 ? sb : se
  const gs = Object.entries(groups)
  const net = (g) => (groups[g] ? groups[g].net * side : 0) // নিজের দিকে ধনাত্মক
  const confirm = gs.filter(([, g]) => Math.sign(g.net) === side && Math.abs(g.net) >= 0.25).length
  const oppose = gs.filter(([, g]) => Math.sign(g.net) === -side && Math.abs(g.net) >= 0.4 && g.mult >= 0.7).length
  const sideStrength = side > 0 ? strength : 100 - strength // ৫০–১০০
  const blockedByVp = !!(frvp && ((side > 0 && frvp.block.call) || (side < 0 && frvp.block.put)))

  // রেজিম-ভিত্তিক মূল সমর্থন
  const trendOk = (min) => net('trend') >= min
  const rangeOk = () => {
    const rv = outVotes.filter((x) => x.group === 'rev' && x.strong && Math.sign(x.v) === side).length
    return rv >= 1 || net('vp') >= 0.3
  }

  const gradeA = () => {
    if (strongSide < 4 || confidence < 70 || sideStrength < 65) return 'weak'
    if (confirm < 2) return 'no_confirm'
    if (oppose > 0) return 'conflict'
    if (regime === 'trend' && !trendOk(0.4)) return 'no_confirm'
    if (regime === 'range' && !rangeOk()) return 'no_confirm'
    if (blockedByVp) return 'blocked'
    return null
  }
  const gradeB = () => {
    if (strongSide < 4 || confidence < 70 || sideStrength < 62) return 'weak'
    if (oppose > 0) return 'conflict'
    if (regime === 'range') { if (!rangeOk()) return 'no_confirm' }
    else if (!trendOk(0.3)) return 'no_confirm'
    if (blockedByVp) return 'blocked'
    return null
  }

  // গ্রেড C (ঝুঁকিপূর্ণ): সবচেয়ে নরম — সবচেয়ে বেশি সিগনাল, সবচেয়ে কম ভরসা
  const opposeStrong = gs.filter(([, g]) => Math.sign(g.net) === -side && Math.abs(g.net) >= 0.55 && g.mult >= 0.7).length
  const gradeC = () => {
    if (strongSide < 3 || confidence < 60 || sideStrength < 58) return 'weak'
    if (opposeStrong > 0) return 'conflict'
    if (regime === 'range') { if (!rangeOk()) return 'no_confirm' }
    else if (!trendOk(0.2)) return 'no_confirm'
    if (blockedByVp) return 'blocked'
    return null
  }

  // minGrade: 'A' = শুধু A+, 'B' = A+ ও B+, 'C' = সব (ডিফল্ট)। পুরোনো strictOnly = 'A'
  const minGrade = opts.minGrade || (opts.strictOnly ? 'A' : 'C')
  const dirName = side > 0 ? 'CALL' : 'PUT'
  const failA = gradeA()
  if (!failA) return { ...result, direction: dirName, grade: 'A' }
  let fail = failA
  if (minGrade !== 'A') {
    const failB = gradeB()
    if (!failB) return { ...result, direction: dirName, grade: 'B' }
    fail = failB
    if (minGrade === 'C') {
      const failC = gradeC()
      if (!failC) return { ...result, direction: dirName, grade: 'C' }
      fail = failC
    }
  }
  return { ...result, reason: fail, blocked: fail === 'blocked' }
}

// ══════════════════════════════════════════════════════════
//   ব্যাকটেস্ট: ইঞ্জিন ইতিহাসে কেমন করত (এন্ট্রি = সিগনালের পরের ক্যান্ডেল)
//   ফলাফল শুধু ওই ডেটার জন্য — ভবিষ্যতের গ্যারান্টি নয়।
//   খরচ কম রাখতে maxScans সীমিত।
// ══════════════════════════════════════════════════════════
export function backtestEngine(candles, { maxScans = 400, step = 1, useFrvp = true } = {}) {
  const n = candles.length
  const startMin = MIN_CANDLES + 5
  const empty = () => ({ signals: 0, wins: 0, losses: 0, ties: 0, winRate: null })
  if (n < startMin + 5) return { scans: 0, ...empty(), byGrade: { A: empty(), B: empty(), C: empty() } }
  const from = Math.max(startMin, n - 1 - maxScans * step)
  const tot = empty()
  const byGrade = { A: empty(), B: empty(), C: empty() }
  let scans = 0
  for (let i = from; i < n - 1; i += step) {
    scans++
    const r = runSignalEngine(candles.slice(0, i + 1), { raw: true, useFrvp })
    if (!r.direction) continue
    const e = candles[i + 1]
    const o = num(e.open)
    const c = num(e.close)
    for (const b of [tot, byGrade[r.grade || 'A']]) {
      b.signals++
      if (c === o) b.ties++
      else if ((r.direction === 'CALL') === (c > o)) b.wins++
      else b.losses++
    }
  }
  const fin = (b) => ({ ...b, winRate: b.wins + b.losses ? b.wins / (b.wins + b.losses) : null })
  return { scans, ...fin(tot), byGrade: { A: fin(byGrade.A), B: fin(byGrade.B), C: fin(byGrade.C) } }
}
