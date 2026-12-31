// FILE: autoBrain.js
// PATH: src/autoBrain.js
//
// অটো-ট্রেডের "ব্রেন": সিগনাল ইঞ্জিনের পরে বসে ভুয়া সিগনাল ছাঁটাই করে।
//  • ডেটা-অখণ্ডতা (ক্যান্ডেল ধারাবাহিক ও তাজা কি না)
//  • ট্রেন্ড (১ মিনিট / ৫ মিনিট / ১৫ মিনিট — ১ মিনিট থেকে জোড়া লাগিয়ে)
//  • মার্কেট-রেজিম (ট্রেন্ড / রেঞ্জ / চপি / স্পাইক / ডেড)
//  • ~৪০টি ক্যান্ডেল প্যাটার্ন (রিভার্সাল, কন্টিনিউয়েশন, রঙের ক্রম, স্ট্রাকচার)
//  • মোমেন্টাম, ভোলাটিলিটি, স্থিতিশীলতা পরীক্ষা (চলমান ক্যান্ডেলের close একটু নড়লে সিগনাল উল্টায় কি না)
//  • স্কোর (০–১০০) + হার্ড-ভেটো। ট্রেড-জার্নাল থেকে শেখা: যে প্যাটার্ন/রেজিম বারবার হারায় তার ওজন কমে।
//
// সতর্কতা: এগুলো ভুয়া সিগনাল কমানোর নিয়ম — জেতার গ্যারান্টি নয়। আসল প্রমাণ আসে জার্নালের পরিসংখ্যান থেকে।

const num = (v) => (typeof v === 'number' ? v : parseFloat(v))
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0)
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))
const tOf = (c) => (typeof c.time === 'number' ? c.time : Math.floor(new Date(String(c.datetime || '').replace(' ', 'T') + 'Z').getTime() / 1000) || 0)

export function toArr(candles) {
  const o = [], h = [], l = [], c = [], t = []
  for (const k of candles) { o.push(num(k.open)); h.push(num(k.high)); l.push(num(k.low)); c.push(num(k.close)); t.push(tOf(k)) }
  return { o, h, l, c, t }
}

// ── গণিত ──────────────────────────────────────────
export function atrAt(h, l, c, p = 14, end = h.length) {
  const s = Math.max(1, end - p)
  let sum = 0, n = 0
  for (let i = s; i < end; i++) {
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]))
    sum += tr; n++
  }
  return n ? sum / n : 0
}
function emaLast(arr, p) {
  const k = 2 / (p + 1)
  let e = arr[0]
  for (let i = 1; i < arr.length; i++) e = arr[i] * k + e * (1 - k)
  return e
}
function rsiLast(c, p = 14) {
  if (c.length < p + 2) return 50
  let g = 0, ls = 0
  for (let i = c.length - p; i < c.length; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else ls -= d }
  if (g + ls === 0) return 50
  return (100 * g) / (g + ls)
}
// n বারের least-squares ঢাল → মোট প্রবাহ (ATR এককে)
function drift(c, n, atr) {
  n = Math.min(n, c.length)
  if (n < 4 || !(atr > 0)) return 0
  const s = c.slice(-n)
  const mx = (n - 1) / 2
  const my = s.reduce((a, b) => a + b, 0) / n
  let nu = 0, de = 0
  for (let i = 0; i < n; i++) { nu += (i - mx) * (s[i] - my); de += (i - mx) ** 2 }
  return ((nu / de) * (n - 1)) / atr
}

// ১ মিনিটের ক্যান্ডেল জোড়া লাগিয়ে k মিনিট (শুধু পূর্ণ গ্রুপ; শেষ অসম্পূর্ণ গ্রুপ বাদ)
export function aggregate(A, k) {
  const out = { o: [], h: [], l: [], c: [] }
  const n = A.t.length
  if (!n) return out
  const sz = 60 * k
  let i = 0
  while (i < n) {
    const b = Math.floor(A.t[i] / sz) * sz
    let j = i
    while (j < n && Math.floor(A.t[j] / sz) * sz === b) j++
    const cnt = j - i
    const lastBar = j === n
    // পূর্ণ গ্রুপ = k টি ক্যান্ডেল; শেষ গ্রুপ অপূর্ণ হলে বাদ
    if (cnt === k) {
      out.o.push(A.o[i]); out.c.push(A.c[j - 1])
      out.h.push(Math.max(...A.h.slice(i, j))); out.l.push(Math.min(...A.l.slice(i, j)))
    } else if (!lastBar && cnt >= Math.ceil(k * 0.8)) { // মাঝের গ্রুপে ২০% পর্যন্ত ফাঁক সহ্য
      out.o.push(A.o[i]); out.c.push(A.c[j - 1])
      out.h.push(Math.max(...A.h.slice(i, j))); out.l.push(Math.min(...A.l.slice(i, j)))
    }
    i = j
  }
  return out
}

// ── ডেটা অখণ্ডতা (Trade Validation / Candle Sync) ─────────────────
// closed = ইঞ্জিনে যাওয়া ক্যান্ডেল (শেষটি চলমান হতে পারে); curStart = এই মিনিটের শুরু (সেকেন্ড)
export function integrity(candles, curStart) {
  const n = candles.length
  if (n < 60) return { ok: false, why: 'few' }
  const A = toArr(candles)
  for (let i = Math.max(0, n - 40); i < n; i++) {
    if (!Number.isFinite(A.o[i] + A.h[i] + A.l[i] + A.c[i])) return { ok: false, why: 'bad_values' }
    if (A.h[i] < Math.max(A.o[i], A.c[i]) - 1e-12 || A.l[i] > Math.min(A.o[i], A.c[i]) + 1e-12) return { ok: false, why: 'bad_ohlc' }
    if (i > 0 && A.t[i] <= A.t[i - 1]) return { ok: false, why: 'order' }
    if (A.t[i] % 60 !== 0) return { ok: false, why: 'misaligned' }
  }
  let gaps = 0
  for (let i = n - 30; i < n; i++) if (A.t[i] - A.t[i - 1] > 60) gaps += Math.round((A.t[i] - A.t[i - 1]) / 60) - 1
  if (gaps > 3) return { ok: false, why: 'gaps' }
  const last = A.t[n - 1]
  if (last !== curStart && last !== curStart - 60) return { ok: false, why: 'not_fresh' }
  // সমতল ডেটা (দাম আটকে আছে) — শেষ ১০টির ৮টির বেশি একই close
  const tail = A.c.slice(-10)
  if (new Set(tail.map((x) => x.toFixed(8))).size <= 2) return { ok: false, why: 'frozen' }
  return { ok: true }
}

// ── ট্রেন্ড ও রেজিম ─────────────────────────────────
function tfTrend(X, n) {
  const a = atrAt(X.h, X.l, X.c, 14)
  if (X.c.length < 8 || !(a > 0)) return { dir: 0, str: 0, drift: 0 }
  const d = drift(X.c, n, a)
  // EMA সমর্থন: দ্রুত EMA ধীরের একই পাশে
  const f = emaLast(X.c.slice(-Math.min(X.c.length, 30)), Math.max(3, Math.round(n / 3)))
  const s = emaLast(X.c.slice(-Math.min(X.c.length, 40)), n)
  const emaDir = sgn(f - s)
  const dir = Math.abs(d) >= 0.7 && emaDir === sgn(d) ? sgn(d) : 0
  return { dir, str: dir ? clamp(Math.abs(d) / 3, 0.15, 1) : clamp(Math.abs(d) / 3, 0, 0.14), drift: d }
}

export function trends(A) {
  const t1 = tfTrend(A, 20)
  const m5 = aggregate(A, 5)
  const m15 = aggregate(A, 15)
  const t5 = tfTrend(m5, 10)
  const t15 = m15.c.length >= 8 ? tfTrend(m15, 8) : { dir: 0, str: 0, drift: 0 }
  return { t1, t5, t15 }
}

export function regimeOf(A) {
  const n = A.c.length
  const a14 = atrAt(A.h, A.l, A.c, 14)
  const a5 = atrAt(A.h, A.l, A.c, 5)
  const a60 = atrAt(A.h, A.l, A.c, 60)
  const w = Math.min(20, n - 1)
  let path = 0
  for (let i = n - w; i < n; i++) path += Math.abs(A.c[i] - A.c[i - 1])
  const er = path > 0 ? Math.abs(A.c[n - 1] - A.c[n - 1 - w]) / path : 0
  const ratio = a60 > 0 ? a5 / a60 : 1
  let type = 'range'
  if (ratio > 2.3) type = 'spike'
  else if (ratio < 0.4) type = 'dead'
  else if (er >= 0.34) type = 'trend'
  else if (er <= 0.16) type = 'chop'
  return { type, er: +er.toFixed(2), ratio: +ratio.toFixed(2), atr: a14 }
}

// ── ক্যান্ডেল প্যাটার্ন (~৪০) ─────────────────────────
// প্রতিটি: { n: নাম, d: +1 (CALL) / −1 (PUT), w: ওজন, g: গ্রুপ }
export const PATTERN_COUNT = 40
export function detectPatterns(A, ctx = {}) {
  const { o, h, l, c } = A
  const n = c.length
  const P = []
  const add = (name, d, w, g = 'rev') => P.push({ n: name, d, w, g })
  if (n < 30) return P
  const atr = ctx.atr || atrAt(h, l, c, 14)
  if (!(atr > 0)) return P
  const body = (i) => Math.abs(c[i] - o[i])
  const rng = (i) => h[i] - l[i]
  const up = (i) => c[i] > o[i]
  const dn = (i) => c[i] < o[i]
  const uw = (i) => h[i] - Math.max(o[i], c[i])
  const lw = (i) => Math.min(o[i], c[i]) - l[i]
  const col = (i) => (up(i) ? 1 : dn(i) ? -1 : 0)
  const small = (i) => body(i) <= 0.35 * atr
  const big = (i) => body(i) >= 0.9 * atr
  const i0 = n - 1, i1 = n - 2, i2 = n - 3, i3 = n - 4
  const pre = drift(c.slice(0, n - 1), 6, atr) // শেষ ক্যান্ডেলের আগের ছোট ট্রেন্ড
  const downBefore = pre < -0.8, upBefore = pre > 0.8
  const r0 = Math.max(rng(i0), 1e-12)

  // ── একক ক্যান্ডেল ──
  if (lw(i0) >= 2 * Math.max(body(i0), 0.05 * atr) && uw(i0) <= 0.35 * rng(i0) && rng(i0) >= 0.6 * atr) {
    if (downBefore) add('হ্যামার', 1, 1.1)
    else if (upBefore) add('হ্যাঙ্গিং ম্যান', -1, 0.7)
    add('পিন-বার (নিচে রিজেকশন)', 1, 0.8)
  }
  if (uw(i0) >= 2 * Math.max(body(i0), 0.05 * atr) && lw(i0) <= 0.35 * rng(i0) && rng(i0) >= 0.6 * atr) {
    if (upBefore) add('শুটিং স্টার', -1, 1.1)
    else if (downBefore) add('ইনভার্টেড হ্যামার', 1, 0.7)
    add('পিন-বার (উপরে রিজেকশন)', -1, 0.8)
  }
  if (body(i0) <= 0.08 * atr && rng(i0) >= 0.3 * atr) {
    if (lw(i0) > 2.5 * uw(i0) && downBefore) add('ড্রাগনফ্লাই ডোজি', 1, 0.8)
    else if (uw(i0) > 2.5 * lw(i0) && upBefore) add('গ্রেভস্টোন ডোজি', -1, 0.8)
  }
  if (body(i0) >= 0.85 * r0 && big(i0)) add(up(i0) ? 'বুলিশ মারুবোজু' : 'বেয়ারিশ মারুবোজু', col(i0), 0.8, 'cont')
  // ── দুই ক্যান্ডেল ──
  if (dn(i1) && up(i0) && c[i0] >= o[i1] && o[i0] <= c[i1] && body(i0) > body(i1) * 1.05 && body(i0) >= 0.4 * atr) add('বুলিশ এনগালফিং', 1, downBefore ? 1.5 : 0.9)
  if (up(i1) && dn(i0) && c[i0] <= o[i1] && o[i0] >= c[i1] && body(i0) > body(i1) * 1.05 && body(i0) >= 0.4 * atr) add('বেয়ারিশ এনগালফিং', -1, upBefore ? 1.5 : 0.9)
  if (dn(i1) && big(i1) && up(i0) && o[i0] < c[i1] && c[i0] > (o[i1] + c[i1]) / 2 && c[i0] < o[i1]) add('পিয়ার্সিং লাইন', 1, 1.0)
  if (up(i1) && big(i1) && dn(i0) && o[i0] > c[i1] && c[i0] < (o[i1] + c[i1]) / 2 && c[i0] > o[i1]) add('ডার্ক ক্লাউড কভার', -1, 1.0)
  if (dn(i1) && big(i1) && up(i0) && Math.max(o[i0], c[i0]) < Math.max(o[i1], c[i1]) && Math.min(o[i0], c[i0]) > Math.min(o[i1], c[i1]) && body(i0) < 0.6 * body(i1)) add('বুলিশ হারামি', 1, downBefore ? 0.9 : 0.5)
  if (up(i1) && big(i1) && dn(i0) && Math.max(o[i0], c[i0]) < Math.max(o[i1], c[i1]) && Math.min(o[i0], c[i0]) > Math.min(o[i1], c[i1]) && body(i0) < 0.6 * body(i1)) add('বেয়ারিশ হারামি', -1, upBefore ? 0.9 : 0.5)
  if (Math.abs(l[i0] - l[i1]) <= 0.08 * atr && dn(i1) && up(i0) && downBefore) add('টুইজার বটম', 1, 1.0)
  if (Math.abs(h[i0] - h[i1]) <= 0.08 * atr && up(i1) && dn(i0) && upBefore) add('টুইজার টপ', -1, 1.0)
  if (h[i0] > h[i1] && l[i0] < l[i1] && body(i0) >= 0.6 * atr) add(up(i0) ? 'বুলিশ আউটসাইড বার' : 'বেয়ারিশ আউটসাইড বার', col(i0), 0.7, 'cont')
  if (h[i0] < h[i1] && l[i0] > l[i1] && h[i1] - l[i1] >= 0.9 * atr) { // ইনসাইড বার — বাইরের দিকে ব্রেক আগের বারের দিকে ঝোঁক
    const tr = drift(c.slice(0, n - 1), 10, atr)
    if (Math.abs(tr) > 0.8) add('ইনসাইড বার (ট্রেন্ডে বিরতি)', sgn(tr), 0.6, 'cont')
  }
  if (dn(i1) && big(i1) && up(i0) && o[i0] > c[i1] && c[i0] > o[i1] && body(i0) >= 0.7 * atr) add('বুলিশ কিকার', 1, 1.2)
  if (up(i1) && big(i1) && dn(i0) && o[i0] < c[i1] && c[i0] < o[i1] && body(i0) >= 0.7 * atr) add('বেয়ারিশ কিকার', -1, 1.2)
  // ── তিন ক্যান্ডেল ──
  if (dn(i2) && big(i2) && small(i1) && up(i0) && c[i0] > (o[i2] + c[i2]) / 2) add('মর্নিং স্টার', 1, 1.5)
  if (up(i2) && big(i2) && small(i1) && dn(i0) && c[i0] < (o[i2] + c[i2]) / 2) add('ইভনিং স্টার', -1, 1.5)
  if (up(i0) && up(i1) && up(i2) && c[i0] > c[i1] && c[i1] > c[i2] && o[i0] > o[i1] && o[i1] > o[i2] && body(i0) >= 0.4 * atr && body(i1) >= 0.4 * atr && body(i2) >= 0.4 * atr && uw(i0) <= 0.4 * body(i0)) add('থ্রি হোয়াইট সোলজার্স', 1, 1.1, 'cont')
  if (dn(i0) && dn(i1) && dn(i2) && c[i0] < c[i1] && c[i1] < c[i2] && o[i0] < o[i1] && o[i1] < o[i2] && body(i0) >= 0.4 * atr && body(i1) >= 0.4 * atr && body(i2) >= 0.4 * atr && lw(i0) <= 0.4 * body(i0)) add('থ্রি ব্ল্যাক ক্রোজ', -1, 1.1, 'cont')
  if (dn(i2) && up(i1) && up(i0) && o[i1] > c[i2] && c[i1] < o[i2] && c[i0] > o[i2]) add('থ্রি ইনসাইড আপ', 1, 1.0)
  if (up(i2) && dn(i1) && dn(i0) && o[i1] < c[i2] && c[i1] > o[i2] && c[i0] < o[i2]) add('থ্রি ইনসাইড ডাউন', -1, 1.0)
  if (dn(i2) && up(i1) && c[i1] >= o[i2] && o[i1] <= c[i2] && up(i0) && c[i0] > c[i1]) add('থ্রি আউটসাইড আপ', 1, 1.1)
  if (up(i2) && dn(i1) && c[i1] <= o[i2] && o[i1] >= c[i2] && dn(i0) && c[i0] < c[i1]) add('থ্রি আউটসাইড ডাউন', -1, 1.1)
  // ৫ ক্যান্ডেল: রাইজিং/ফলিং থ্রি মেথডস
  if (n >= 6) {
    const i4 = n - 5
    if (up(i4) && big(i4) && dn(i3) && dn(i2) && dn(i1) && Math.min(l[i3], l[i2], l[i1]) > l[i4] && Math.max(h[i3], h[i2], h[i1]) < h[i4] + 0.2 * atr && up(i0) && c[i0] > c[i4]) add('রাইজিং থ্রি মেথডস', 1, 1.1, 'cont')
    if (dn(i4) && big(i4) && up(i3) && up(i2) && up(i1) && Math.max(h[i3], h[i2], h[i1]) < h[i4] && Math.min(l[i3], l[i2], l[i1]) > l[i4] - 0.2 * atr && dn(i0) && c[i0] < c[i4]) add('ফলিং থ্রি মেথডস', -1, 1.1, 'cont')
  }
  // ── রঙের ক্রম (কোটেক্সে OTC-তে দেখা প্যাটার্ন) ──
  const cols = []
  for (let i = n - 14; i < n; i++) cols.push(col(i))
  const K = cols.length
  // পর্যায়ক্রমিক: সবুজ-লাল-সবুজ-লাল... পরেরটি = ৩/৪/৬ ক্যান্ডেল আগের রঙ। দৈর্ঘ্য যত বেশি, ওজন তত বেশি
  for (const p of [2, 3, 4]) {
    const need = p === 2 ? 6 : p === 3 ? 9 : 12
    if (K < need) continue
    let ok = true
    for (let i = K - need; i < K; i++) if (i - p >= K - need && (cols[i] === 0 || cols[i] !== cols[i - p])) { ok = false; break }
    if (ok && cols[K - p] !== 0) {
      const d = cols[K - p]
      add(p === 2 ? 'রঙ ক্রম: সবুজ-লাল পর্যায়ক্রম' : `রঙ ক্রম: ${p} ক্যান্ডেলের চক্র`, d, p === 2 ? 0.7 : 0.9, 'seq')
      break
    }
  }
  // একই রঙের লাইন
  let run = 1
  for (let i = K - 2; i >= 0 && cols[i] === cols[K - 1] && cols[i] !== 0; i--) run++
  if (run >= 3 && cols[K - 1] !== 0) {
    const d = cols[K - 1]
    const rs = rsiLast(c)
    if (run >= 5 && ((d > 0 && rs >= 78) || (d < 0 && rs <= 22))) add(`${run} ক্যান্ডেল একরঙা — ক্লান্তি (RSI ${Math.round(rs)})`, -d, 1.0, 'rev')
    else add(`${run} ক্যান্ডেল একরঙা ধারা`, d, run >= 4 ? 0.5 : 0.7, 'cont')
  }
  // ── স্ট্রাকচার ──
  const look = 20
  const hh = Math.max(...h.slice(n - 1 - look, n - 1))
  const ll = Math.min(...l.slice(n - 1 - look, n - 1))
  if (c[i0] > hh && body(i0) >= 0.7 * atr && uw(i0) <= 0.3 * rng(i0)) add('২০-বার উচ্চ ব্রেকআউট (শক্ত বডি)', 1, 1.0, 'cont')
  if (c[i0] < ll && body(i0) >= 0.7 * atr && lw(i0) <= 0.3 * rng(i0)) add('২০-বার নিম্ন ব্রেকডাউন (শক্ত বডি)', -1, 1.0, 'cont')
  if (h[i0] > hh && c[i0] < hh && uw(i0) >= 0.5 * rng(i0)) add('ফেইলড ব্রেকআউট (ফাঁদ)', -1, 1.3)
  if (l[i0] < ll && c[i0] > ll && lw(i0) >= 0.5 * rng(i0)) add('ফেইলড ব্রেকডাউন (ফাঁদ)', 1, 1.3)
  // সুইং-স্তর রিজেকশন: গত ৪০ বারের সুইং হাই/লো, ≥২ বার ছুঁয়েছে
  const sw = swings(A, 40)
  const tol = 0.25 * atr
  const nearHi = sw.highs.filter((x) => Math.abs(h[i0] - x) <= tol)
  const nearLo = sw.lows.filter((x) => Math.abs(l[i0] - x) <= tol)
  if (nearHi.length >= 2 && c[i0] < h[i0] - 0.4 * rng(i0)) add('রেজিস্ট্যান্স রিজেকশন (≥২ বার ছোঁয়া)', -1, 1.2)
  if (nearLo.length >= 2 && c[i0] > l[i0] + 0.4 * rng(i0)) add('সাপোর্ট রিজেকশন (≥২ বার ছোঁয়া)', 1, 1.2)
  // ডাবল টপ / বটম
  if (sw.highs.length >= 2) {
    const a = sw.highs[sw.highs.length - 1], b = sw.highs[sw.highs.length - 2]
    if (Math.abs(a - b) <= 0.3 * atr && c[i0] < Math.min(o[i0], a) && h[i0] >= a - 0.4 * atr && dn(i0)) add('ডাবল টপ', -1, 1.1)
  }
  if (sw.lows.length >= 2) {
    const a = sw.lows[sw.lows.length - 1], b = sw.lows[sw.lows.length - 2]
    if (Math.abs(a - b) <= 0.3 * atr && c[i0] > Math.max(o[i0], a) && l[i0] <= a + 0.4 * atr && up(i0)) add('ডাবল বটম', 1, 1.1)
  }
  // ট্রেন্ডে পুলব্যাক: EMA২০ ছুঁয়ে ট্রেন্ডের দিকে ক্লোজ
  const e20 = emaLast(c.slice(-40), 20)
  const tr = drift(c, 20, atr)
  if (tr > 1.2 && l[i0] <= e20 + 0.15 * atr && c[i0] > e20 && up(i0)) add('আপট্রেন্ডে EMA২০ পুলব্যাক', 1, 1.2, 'cont')
  if (tr < -1.2 && h[i0] >= e20 - 0.15 * atr && c[i0] < e20 && dn(i0)) add('ডাউনট্রেন্ডে EMA২০ পুলব্যাক', -1, 1.2, 'cont')
  // মোমেন্টাম বার্স্ট
  if (body(i0) >= 1.6 * atr && Math.abs(tr) > 0.8 && col(i0) === sgn(tr)) add('মোমেন্টাম বার্স্ট (ট্রেন্ডের দিকে)', col(i0), 0.8, 'cont')
  // RSI ডাইভারজেন্স (দাম নতুন নিম্ন/উচ্চ, RSI নয়)
  if (n >= 30) {
    const mid = n - 8
    const lowRecent = Math.min(...l.slice(n - 4)), lowPrev = Math.min(...l.slice(mid - 8, mid))
    const hiRecent = Math.max(...h.slice(n - 4)), hiPrev = Math.max(...h.slice(mid - 8, mid))
    const rNow = rsiLast(c), rPrev = rsiLast(c.slice(0, mid))
    if (lowRecent < lowPrev - 0.1 * atr && rNow > rPrev + 4 && rNow < 45 && up(i0)) add('বুলিশ RSI ডাইভারজেন্স', 1, 1.0)
    if (hiRecent > hiPrev + 0.1 * atr && rNow < rPrev - 4 && rNow > 55 && dn(i0)) add('বেয়ারিশ RSI ডাইভারজেন্স', -1, 1.0)
  }
  // বলিঙ্গার প্রান্তে ক্লান্তি (২০ বার, ২.৩σ) + রিজেকশন উইক
  const w20 = c.slice(-20)
  const mean = w20.reduce((a, b) => a + b, 0) / 20
  const sd = Math.sqrt(w20.reduce((a, b) => a + (b - mean) ** 2, 0) / 20)
  if (sd > 0) {
    if (h[i0] > mean + 2.3 * sd && c[i0] < mean + 2.0 * sd && uw(i0) >= 0.4 * rng(i0)) add('বলিঙ্গার উপরের প্রান্তে রিজেকশন', -1, 0.9)
    if (l[i0] < mean - 2.3 * sd && c[i0] > mean - 2.0 * sd && lw(i0) >= 0.4 * rng(i0)) add('বলিঙ্গার নিচের প্রান্তে রিজেকশন', 1, 0.9)
  }
  return P
}

function swings(A, look = 40) {
  const { h, l } = A
  const n = h.length
  const highs = [], lows = []
  for (let i = Math.max(2, n - look); i < n - 2; i++) {
    if (h[i] > h[i - 1] && h[i] > h[i - 2] && h[i] >= h[i + 1] && h[i] >= h[i + 2]) highs.push(h[i])
    if (l[i] < l[i - 1] && l[i] < l[i - 2] && l[i] <= l[i + 1] && l[i] <= l[i + 2]) lows.push(l[i])
  }
  return { highs, lows }
}

// ── শেখা: জার্নাল থেকে প্যাটার্নভিত্তিক জিত-হার ────────────
// journal item: { pats:[names supporting dir], reg, res:'win'|'loss' } → { name: {w,l} }
export function learnFrom(journal) {
  const L = { pat: {}, reg: {} }
  for (const j of journal || []) {
    if (j.res !== 'win' && j.res !== 'loss') continue
    const k = j.res === 'win' ? 'w' : 'l'
    for (const p of j.pats || []) { (L.pat[p] ||= { w: 0, l: 0 })[k]++ }
    if (j.reg) (L.reg[j.reg] ||= { w: 0, l: 0 })[k]++
  }
  return L
}
const MIN_N = 25
function patFactor(L, name) {
  const s = L?.pat?.[name]
  if (!s || s.w + s.l < MIN_N) return 1
  const wr = s.w / (s.w + s.l)
  return wr < 0.42 ? 0 : wr < 0.5 ? 0.5 : wr > 0.62 ? 1.3 : 1
}


// ── ব্যবহারকারীর বই থেকে ৫০টি রঙ-ক্রম প্যাটার্ন (G=সবুজ, R=লাল; U=পরের ক্যান্ডেল UP/CALL, D=DOWN/PUT) ──
// নিয়ম: সবচেয়ে লম্বা মিলে যাওয়া ক্রম প্রাধান্য পায়; একই ক্রমে বিপরীত দিক (P09/P16) = দ্বন্দ্ব → কোনো ভোট নয়;
// একই ক্রম+দিকের পুনরাবৃত্তি (P07=P12, P27=P31, P03=P32, P05=P08, P18=P26) এক প্যাটার্ন ধরা হয়; ডোজি থাকলে মেলে না।
const BOOK_RAW = `P01 RRRGRG D|P02 GGRGRG U|P03 GRRR U|P04 RGGGR D|P05 RGGG D|P06 GGGRG D|P07 RGRR U|P08 RGGG D|P09 GGGR D|P10 GGRR U|P11 GGG D|P12 RGRR U|P13 RRR U|P14 RRGGGR D|P15 GRRGR U|P16 GGGR U|P17 RRGG U|P18 RRRRG U|P19 RRRR U|P20 RRRG D|P21 RGGGGR D big|P22 RRRGRR U|P23 GGRG D|P24 GGR U|P25 GRGGRR U|P26 RRRRG U|P27 RRGR U|P28 GRRRGR U|P29 RGGRRGRR U|P30 GRRGGR D|P31 RRGR U|P32 GRRR U|P33 GGGGR D|P34 RRRGG U|P35 GRGRG D|P36 RGRGR U|P37 GGGG U|P38 RRRRR U|P39 GRRGG U|P40 RGGRG D|P41 GRGGR D|P42 RRGRR U|P43 GGRRG D|P44 RGGGG U|P45 GGRGG U|P46 RRGGRR U|P47 GRRRR U|P48 RGRRG D|P49 GGGRR U|P50 RRRGR D`
export const BOOK = (() => {
  const m = new Map()
  for (const it of BOOK_RAW.split('|')) {
    const [id, seq, d, big] = it.split(' ')
    const k = seq + (big ? '*' : '')
    const e = m.get(k) || { seq, big: !!big, ids: [], dirs: new Set() }
    e.ids.push(id); e.dirs.add(d)
    m.set(k, e)
  }
  const list = [], conflicts = [], dups = []
  for (const e of m.values()) {
    if (e.dirs.size > 1) { conflicts.push(e); continue }
    if (e.ids.length > 1) dups.push(e)
    list.push({ seq: e.seq, big: e.big, dir: [...e.dirs][0] === 'U' ? 1 : -1, ids: e.ids })
  }
  return { list, conflicts, dups, confSeq: conflicts.map((e) => e.seq) }
})()

// ক্যান্ডেল-রঙ: সবুজ=G, লাল=R, ডোজি=D। forming=true হলে শেষ (চলমান) ক্যান্ডেল শুধু তখনই গণ্য যখন তার বডি যথেষ্ট বড়
// (≥০.৪ ATR — ±০.৩৫ ATR নড়লেও রঙ বদলায় না); নইলে শেষ ক্যান্ডেল বাদ দিয়ে ক্রম মেলানো হয় না (সংকেত দেওয়া হয় না)।
export function bookMatch(A, atr, forming, endIdx) {
  const n = endIdx ?? A.c.length
  const colAt = (i) => (A.c[i] > A.o[i] ? 'G' : A.c[i] < A.o[i] ? 'R' : 'D')
  let end = n
  if (forming) {
    if (!(atr > 0) || Math.abs(A.c[n - 1] - A.o[n - 1]) < 0.4 * atr) return { dir: 0, reason: 'forming_unclear' }
  }
  const K = Math.min(10, end)
  let s = ''
  for (let i = end - K; i < end; i++) s += colAt(i)
  const hits = []
  for (const b of BOOK.list) {
    if (!s.endsWith(b.seq)) continue
    if (b.big) { // P21: প্রথম ও শেষ ক্যান্ডেল বড়
      const L = b.seq.length
      const bd = (i) => Math.abs(A.c[i] - A.o[i])
      if (!(atr > 0) || bd(end - L) < 0.9 * atr || bd(end - 1) < 0.9 * atr) continue
    }
    hits.push(b)
  }
  // দ্বন্দ্বযুক্ত ক্রম (যেমন GGGR: P09 বনাম P16) মিললে সেই লাইনে কোনো ভোট নয়
  const confHit = BOOK.confSeq.filter((q) => s.endsWith(q)).sort((a, b) => b.length - a.length)[0]
  if (!hits.length) return { dir: 0, reason: confHit ? 'conflict' : 'none', tail: s }
  const maxL = Math.max(...hits.map((h) => h.seq.length))
  if (confHit && confHit.length >= maxL) return { dir: 0, reason: 'conflict', tail: s }
  const top = hits.filter((h) => h.seq.length === maxL)
  const dirs = new Set(top.map((h) => h.dir))
  if (dirs.size > 1) return { dir: 0, reason: 'conflict', tail: s }
  return { dir: top[0].dir, ids: top.flatMap((h) => h.ids), seq: top[0].seq, tail: s }
}

// ── প্যাটার্ন ল্যাব: আসল Quotex ডেটা থেকে প্রতিটি প্যাটার্নের আসল জিত-হার বের করা ──
// প্রতিটি বন্ধ ক্যান্ডেল-অবস্থানে দেখা হয় কোন বই-প্যাটার্ন মিলেছিল; পরের ক্যান্ডেল কী হলো তা গুনে রাখা হয়।
// ঘর = ক্রম | শেষ ক্যান্ডেলের সাইজ (S<0.5, M, L>1.2 ATR) + ট্রেন্ডের সাথে সম্পর্ক (W=একদিকে, A=বিপরীত, F=সমতল)
export function labFeatures(A, end, dir) {
  const atr = atrAt(A.h, A.l, A.c, 14, end)
  const b = atr > 0 ? Math.abs(A.c[end - 1] - A.o[end - 1]) / atr : 0
  const size = b < 0.5 ? 'S' : b < 1.2 ? 'M' : 'L'
  const d = atr > 0 ? drift(A.c.slice(0, end), 20, atr) : 0
  const tr = Math.abs(d) < 0.7 ? 'F' : sgn(d) === dir ? 'W' : 'A'
  return size + tr
}
export function labScan(A, lastT, cells) {
  const n = A.c.length
  let newLast = lastT || 0
  for (let e = 40; e < n; e++) {
    if (A.t[e] <= (lastT || 0)) continue
    newLast = Math.max(newLast, A.t[e])
    const atr = atrAt(A.h, A.l, A.c, 14, e)
    if (!(atr > 0)) continue
    const m = bookMatch(A, atr, false, e)
    if (!m.dir) continue
    const out = A.c[e] > A.o[e] ? 1 : A.c[e] < A.o[e] ? -1 : 0
    if (!out) continue
    const key = `${m.seq}|${labFeatures(A, e, m.dir)}`
    const c = (cells[key] ||= { w: 0, l: 0 })
    if (out === m.dir) c.w++; else c.l++
  }
  return newLast
}
export const LAB_MIN_N = 300
export function labVerdict(cell) {
  if (!cell || cell.w + cell.l < 30) return { st: 'new', w: 0.4, n: cell ? cell.w + cell.l : 0 }
  const n = cell.w + cell.l, wr = cell.w / n, z = (cell.w - n / 2) / (0.5 * Math.sqrt(n))
  if (n < LAB_MIN_N) return { st: 'weak', w: 0.4, n, wr, z }
  if (z >= 3 && wr >= 0.54) return { st: 'good', w: 1.4, n, wr, z }
  if (z <= -3) return { st: 'inverse', w: 0, n, wr, z }
  return { st: 'flat', w: 0.2, n, wr, z }
}

// ── মূল মূল্যায়ন ───────────────────────────────────
// res: ইঞ্জিনের ফল; sp: fpSupport; opts: { minScore, learn, stab: (candles)=>result, perturbed }
export function evaluate(candles, res, sp, opts = {}) {
  const dir = res.direction === 'CALL' ? 1 : -1
  const A = toArr(candles)
  const n = A.c.length
  const atr = atrAt(A.h, A.l, A.c, 14)
  const tr = trends(A)
  const rg = regimeOf(A)
  const pats = detectPatterns(A, { atr })
  // বইয়ের ৫০ প্যাটার্ন — শুধু সমর্থন/বিরোধী ভোট (একা ট্রেড তৈরি করে না)
  let book = null
  try {
    book = bookMatch(A, atr, !!opts.forming)
    if (book.dir) {
      const key = `${book.seq}|${labFeatures(A, n, book.dir)}`
      const v = labVerdict(opts.lab?.[key])
      book.lab = v
      if (v.w > 0) pats.push({ n: `বই ${book.ids[0]} (${book.seq.replace(/G/g, '🟢').replace(/R/g, '🔴')}→${book.dir > 0 ? 'UP' : 'DOWN'}) [${key.split('|')[1]}${v.st === 'good' ? ' ✔' : ''}]`, d: book.dir, w: v.w, g: 'book' })
    }
  } catch { book = null }
  const pts = []
  let score = 50
  const veto = []
  const add = (v, why) => { score += v; if (why) pts.push(`${v >= 0 ? '+' : ''}${Math.round(v)} ${why}`) }

  // ইঞ্জিন গ্রেড
  add(res.grade === 'A' ? 12 : res.grade === 'B' ? 6 : 0, `গ্রেড ${res.grade}`)
  add(clamp(((res.confidence || 60) - 65) * 0.25, -3, 6), '')

  // ট্রেন্ড
  const al = (t) => (t.dir === 0 ? 0 : t.dir === dir ? 1 : -1)
  const a1 = al(tr.t1), a5 = al(tr.t5), a15 = al(tr.t15)
  if (a5 === 1) add(10 * tr.t5.str, '৫মি ট্রেন্ড মিলেছে'); else if (a5 === -1) add(-18 * tr.t5.str, '৫মি ট্রেন্ডের উল্টো')
  if (a15 === 1) add(6 * tr.t15.str, '১৫মি ট্রেন্ড মিলেছে'); else if (a15 === -1) add(-10 * tr.t15.str, '১৫মি ট্রেন্ডের উল্টো')
  if (a1 === 1) add(4 * tr.t1.str, '১মি ট্রেন্ড মিলেছে'); else if (a1 === -1) add(-6 * tr.t1.str, '১মি ট্রেন্ডের উল্টো')
  const counterTrend = a5 === -1 && a15 === -1 && tr.t5.str >= 0.55 && tr.t15.str >= 0.4
  const strongCounter5 = a5 === -1 && tr.t5.str >= 0.8 && rg.type === 'trend'

  // প্যাটার্ন (জার্নাল থেকে শেখা ওজন সহ)
  let sup = 0, opp = 0
  const supNames = [], oppNames = []
  for (const p of pats) {
    const w = p.w * patFactor(opts.learn, p.n)
    if (w <= 0) continue
    if (p.d === dir) { sup += w; supNames.push(p.n) } else { opp += w; oppNames.push(p.n) }
  }
  if (sup > 0) add(Math.min(15, 6 * sup), `প্যাটার্ন সমর্থন (${supNames.slice(0, 3).join(', ')})`)
  if (opp > 0) add(-Math.min(18, 7 * opp), `প্যাটার্ন বিরোধী (${oppNames.slice(0, 3).join(', ')})`)

  // ফুটপ্রিন্ট
  if (sp && sp.n) {
    const r = sp.hit / sp.n
    if (r >= 1) add(8, `ফুটপ্রিন্ট ${sp.hit}/${sp.n}`); else if (r >= 0.74) add(4, `ফুটপ্রিন্ট ${sp.hit}/${sp.n}`)
  }

  // মোমেন্টাম: শেষ ৩ ক্যান্ডেলের নেট চলন (ATR এককে)
  const mom = n >= 4 ? (A.c[n - 1] - A.o[n - 3]) / (atr || 1) : 0
  const revSetup = sup > 0 && supNames.some((x) => /হ্যামার|এনগালফিং|স্টার|পিয়ার্সিং|ক্লাউড|রিজেকশন|ফাঁদ|ডাইভারজেন্স|টুইজার|ডাবল|ক্লান্তি|কিকার/.test(x))
  if (sgn(mom) === dir && Math.abs(mom) >= 0.6) add(4, 'মোমেন্টাম মিলেছে')
  else if (sgn(mom) === -dir && Math.abs(mom) >= 1.2 && !revSetup) add(-6, 'মোমেন্টাম উল্টো (রিভার্সাল সংকেত ছাড়া)')

  // রেজিম
  const rf = patFactor({ pat: opts.learn?.reg || {} }, rg.type) // একই কাঠামো ব্যবহার
  if (rg.type === 'chop' && !revSetup) add(-8, 'চপি মার্কেট')
  if (rg.type === 'trend' && ((a5 === 1) || (a5 === 0 && a1 === 1))) add(4, 'ট্রেন্ডিং মার্কেটে ট্রেন্ডের দিক')
  if (rf === 0) veto.push('regime_bad')
  const rsi = rsiLast(A.c)
  if ((dir > 0 && rsi >= 80) || (dir < 0 && rsi <= 20)) add(-8, `RSI চরম (${Math.round(rsi)}) — প্রান্তে ঢোকা`)

  // হার্ড-ভেটো
  if (rg.type === 'spike') veto.push('spike')
  if (rg.type === 'dead') veto.push('dead')
  if (counterTrend || strongCounter5) veto.push('counter_trend')

  // স্থিতিশীলতা: চলমান ক্যান্ডেলের close ±০.৩৫ ATR নড়লে সিগনাল উল্টায় কি?
  let stab = null
  if (typeof opts.stab === 'function' && atr > 0) {
    stab = { flip: false, lost: 0 }
    for (const sgnK of [1, -1]) {
      const cs = candles.slice()
      const last = { ...cs[cs.length - 1] }
      const nc = num(last.close) + sgnK * 0.35 * atr
      last.close = nc
      last.high = Math.max(num(last.high), nc)
      last.low = Math.min(num(last.low), nc)
      cs[cs.length - 1] = last
      let r2 = null
      try { r2 = opts.stab(cs) } catch { r2 = null }
      if (r2?.direction && r2.direction !== res.direction) stab.flip = true
      else if (!r2?.direction) stab.lost++
    }
    if (stab.flip) veto.push('unstable')
    else if (stab.lost) add(-3 * stab.lost, 'সিগনাল নড়বড়ে (ক্লোজ একটু বদলালে হারায়)')
  }

  score = Math.round(clamp(score, 0, 100))
  const minScore = opts.minScore ?? 55
  const pass = veto.length === 0 && score >= minScore
  return {
    pass, score, minScore, veto, why: pts,
    trend: { m1: tr.t1.dir, m5: tr.t5.dir, m15: tr.t15.dir, s5: +tr.t5.str.toFixed(2), s15: +tr.t15.str.toFixed(2) },
    regime: rg.type, er: rg.er, atrRatio: rg.ratio, rsi: Math.round(rsi), mom: +mom.toFixed(2),
    pats: { support: supNames, oppose: oppNames }, stab,
    lastCandles: A.c.slice(-8).map((x, i) => [+(A.o[n - 8 + i]).toFixed(6), +(A.h[n - 8 + i]).toFixed(6), +(A.l[n - 8 + i]).toFixed(6), +x.toFixed(6)]),
    atr: +atr.toFixed(6), book: book ? { dir: book.dir, ids: book.ids || null, reason: book.reason || null } : null,
  }
}

export const VETO_BN = {
  spike: 'অস্বাভাবিক ভোলাটিলিটি (স্পাইক)',
  dead: 'মার্কেট প্রায় স্থির',
  counter_trend: 'বড় ট্রেন্ডের উল্টো',
  unstable: 'সিগনাল নড়বড়ে (চলমান ক্যান্ডেল বদলালে উল্টে যায়)',
  regime_bad: 'এই রেজিমে আমাদের রেকর্ড খারাপ',
  integrity: 'ক্যান্ডেল ডেটা নির্ভরযোগ্য নয়',
}
