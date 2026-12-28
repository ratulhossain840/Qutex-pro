// FILE: footprint.js
// PATH: src/footprint.js
//
// ফুটপ্রিন্ট বিশ্লেষণ (পিওর ফাংশন)। ডেটা-ফরম্যাট (ওয়ার্কার, Binance ও এখানের আনুমানিক — সব একই):
//   { time, open, high, low, close, est, partial, step, levels: [[price, buy, sell], …], buy, sell, sent }
// est=true মানে আনুমানিক (আসল ট্রেড/টিক নেই)। ফরেক্স ও OTC-তে আসল ক্রেতা-বিক্রেতা পাওয়া যায় না।

const clamp = (x, a, b) => Math.max(a, Math.min(b, x))

function niceStep(x) {
  if (!(x > 0)) return 0.0001
  const k = Math.floor(Math.log10(x))
  const b = x / 10 ** k
  const n = b <= 1.5 ? 1 : b <= 3.5 ? 2 : b <= 7.5 ? 5 : 10
  return +(n * 10 ** k).toPrecision(6)
}

const num = (x) => (Number.isFinite(+x) ? +x : 0)

// অ্যাপের ক্যান্ডেল {open,high,low,close,time} থেকে আনুমানিক ফুটপ্রিন্ট (ফরেক্স — নেটওয়ার্ক ছাড়াই)
export function estimateFootprint(candles, n = 12) {
  const cs = (candles || []).slice(-60)
  if (cs.length < 3) return null
  const rs = cs.map((c) => num(c.high) - num(c.low)).filter((x) => x > 0).sort((a, b) => a - b)
  const step = niceStep((rs[Math.floor(rs.length / 2)] || num(cs[cs.length - 1].close) * 0.0005) / 8)
  const out = cs.slice(-n).map((c) => {
    const o = num(c.open), h = num(c.high), l = num(c.low), cl = num(c.close)
    let st = step
    let k0 = Math.floor(l / st), k1 = Math.floor(h / st)
    let cnt = Math.max(1, k1 - k0 + 1)
    if (cnt > 60) { st = step * Math.ceil(cnt / 60); k0 = Math.floor(l / st); k1 = Math.floor(h / st); cnt = Math.max(1, k1 - k0 + 1) }
    const rng = h - l
    const body = Math.abs(cl - o)
    const cp = rng > 0 ? (cl - l) / rng : 0.5
    const bf = body < rng * 0.1 ? cp : cl > o ? 0.5 + 0.5 * cp : 0.5 * cp
    const per = 100 / cnt
    const levels = []
    for (let k = k0; k <= k1; k++) levels.push([+(k * st).toPrecision(10), +(per * bf).toFixed(2), +(per * (1 - bf)).toFixed(2)])
    const buy = levels.reduce((a, x) => a + x[1], 0)
    const sell = levels.reduce((a, x) => a + x[2], 0)
    return { time: c.time, open: o, high: h, low: l, close: cl, est: true, partial: false, step: st, levels, buy, sell, sent: null }
  })
  return { source: 'est', step, candles: out, sentNow: null }
}

// ── বিশ্লেষণ: ডেল্টা, CVD, POC, ইম্ব্যালান্স, স্ট্যাকড, অ্যাবজরপশন, ডাইভারজেন্স ──────────────
export function analyzeFootprint(fp, { nowMs = Date.now() } = {}) {
  if (!fp || !fp.candles || fp.candles.length < 2) return null
  const gstep = Math.max(...fp.candles.map((c) => c.step || fp.step || 0)) || fp.step || 0.0001
  let cvd = 0
  const avgVol = fp.candles.reduce((a, c) => a + c.buy + c.sell, 0) / fp.candles.length || 1
  const cols = fp.candles.map((c) => {
    const delta = c.buy - c.sell
    cvd += delta
    const cs = c.step || gstep
    const byIdx = new Map(c.levels.map((x) => [Math.round(x[0] / cs), x]))
    let poc = null
    let pocV = -1
    let cellMax = 0
    for (const x of c.levels) {
      const t = x[1] + x[2]
      if (t > pocV) { pocV = t; poc = x[0] }
      if (t > cellMax) cellMax = t
    }
    const minV = Math.max(cellMax * 0.12, 1e-9)
    const imb = {} // price → 'B' | 'S'
    const keys = [...byIdx.keys()].sort((a, b) => a - b)
    for (const k of keys) {
      const x = byIdx.get(k)
      const below = byIdx.get(k - 1)
      const above = byIdx.get(k + 1)
      if (below && x[1] >= minV && x[1] >= 3 * Math.max(below[2], 1e-9)) imb[x[0]] = 'B'
      else if (above && x[2] >= minV && x[2] >= 3 * Math.max(above[1], 1e-9)) imb[x[0]] = 'S'
    }
    // স্ট্যাকড ইম্ব্যালান্স: পরপর ৩+ স্তরে একই দিক
    let stackBuy = false
    let stackSell = false
    let runB = 0
    let runS = 0
    for (const k of keys) {
      const t = imb[byIdx.get(k)[0]]
      runB = t === 'B' ? runB + 1 : 0
      runS = t === 'S' ? runS + 1 : 0
      if (runB >= 3) stackBuy = true
      if (runS >= 3) stackSell = true
    }
    const rng = c.high - c.low
    const body = Math.abs(c.close - c.open)
    const tot = c.buy + c.sell
    // অ্যাবজরপশন: বেশি ভলিউম ও জোরালো ডেল্টা, কিন্তু দাম এগোয়নি (ছোট বডি)
    const absorb = tot >= avgVol * 1.4 && rng > 0 && body <= rng * 0.25 && Math.abs(delta) >= tot * 0.2
      ? (delta > 0 ? 'buy' : 'sell') : null
    return { ...c, delta, cvd, poc, imb, stackBuy, stackSell, absorb, total: tot }
  })

  // ── প্রতিটি ক্যান্ডেলে কে এগিয়ে + ক্রেতা/বিক্রেতার "জোর" (আগের ৫টির গড়ের তুলনায় + বা −) ──
  const nowM = Math.floor(nowMs / 60000) * 60
  const secIn = Math.max(10, nowMs / 1000 - nowM)
  const proj = (c) => (c.time === nowM ? 60 / secIn : 1) // চলমান ক্যান্ডেল অসম্পূর্ণ — পুরো মিনিটে অনুমান করে তুলনা
  cols.forEach((c, i) => {
    const tot = c.buy + c.sell
    c.forming = c.time === nowM
    c.buyPct = tot > 0 ? Math.round((c.buy * 100) / tot) : 50
    c.winner = tot <= 0 ? 0 : c.buyPct >= 53 ? 1 : c.buyPct <= 47 ? -1 : 0
    const gap = Math.abs(c.buyPct - 50)
    c.level = gap < 3 ? 0 : gap < 8 ? 1 : gap < 15 ? 2 : 3 // সমান / হালকা / মাঝারি / জোরালো
    const pv = cols.slice(Math.max(0, i - 5), i).filter((p) => !p.est)
    const ab = pv.length ? pv.reduce((a, p) => a + p.buy, 0) / pv.length : 0
    const as = pv.length ? pv.reduce((a, p) => a + p.sell, 0) / pv.length : 0
    const f = proj(c)
    const pw = (v, avg) => (avg > 0 ? clamp(Math.round(((v * f) / avg - 1) * 100), -999, 999) : null)
    c.buyPow = pw(c.buy, ab)
    c.sellPow = pw(c.sell, as)
  })

  // ডাইভারজেন্স: শেষ ৪টি বন্ধ ক্যান্ডেলে দাম বনাম CVD উল্টো দিকে
  const closed = cols.slice(0, -1).slice(-4)
  let divergence = null
  if (closed.length >= 4) {
    const dp = closed[closed.length - 1].close - closed[0].close
    const dc = closed[closed.length - 1].cvd - closed[0].cvd
    const rngAll = Math.max(...closed.map((c) => c.high)) - Math.min(...closed.map((c) => c.low))
    const sc = Math.max(...closed.map((c) => Math.abs(c.delta))) || 1
    if (rngAll > 0 && Math.abs(dp) > rngAll * 0.25 && Math.abs(dc) > sc * 0.6) {
      if (dp > 0 && dc < 0) divergence = 'bear'
      else if (dp < 0 && dc > 0) divergence = 'bull'
    }
  }
  const agg = (arr) => {
    const b = arr.reduce((a, c) => a + c.buy, 0)
    const sl = arr.reduce((a, c) => a + c.sell, 0)
    const tot = b + sl
    const pct = tot > 0 ? Math.round((b * 100) / tot) : 50
    const gap = Math.abs(pct - 50)
    return { buyPct: pct, winner: tot <= 0 ? 0 : pct >= 53 ? 1 : pct <= 47 ? -1 : 0, level: gap < 3 ? 0 : gap < 8 ? 1 : gap < 15 ? 2 : 3 }
  }
  const closedCols = cols.filter((c) => !c.forming)
  const summary = {
    now: cols[cols.length - 1].forming ? agg([cols[cols.length - 1]]) : null,
    last3: closedCols.length ? agg(closedCols.slice(-3)) : null,
  }
  const estShare = cols.filter((c) => c.est).length / cols.length
  const last = cols[cols.length - 1]
  const prev = cols[cols.length - 2]
  return {
    cols, step: gstep, divergence, estShare, summary,
    reliable: estShare < 0.5,
    last: { delta: last.delta, cvd: last.cvd, prevDelta: prev.delta },
  }
}

// ── সেশন/কম্পোজিট ভলিউম প্রোফাইল: POC, VAH, VAL, HVN, LVN ──────────────────────────
export function compositeProfile(candles, rows = 48) {
  const cs = (candles || []).slice(-150)
  if (cs.length < 20) return null
  let lo = Infinity
  let hi = -Infinity
  for (const c of cs) { lo = Math.min(lo, num(c.low)); hi = Math.max(hi, num(c.high)) }
  if (!(hi > lo)) return null
  const h = (hi - lo) / rows
  const R = new Array(rows).fill(0)
  for (const c of cs) {
    const l = num(c.low), hh = num(c.high), o = num(c.open), cl = num(c.close)
    const rng = hh - l
    const vol = num(c.volume) > 0 ? num(c.volume) : num(c.ticks) > 0 ? num(c.ticks) : (rng + 0.5 * Math.abs(cl - o)) || h
    if (rng <= 0) { R[clamp(Math.floor((cl - lo) / h), 0, rows - 1)] += vol; continue }
    const k0 = clamp(Math.floor((l - lo) / h), 0, rows - 1)
    const k1 = clamp(Math.floor((hh - lo) / h - 1e-9), 0, rows - 1)
    for (let k = k0; k <= k1; k++) {
      const ov = Math.min(lo + (k + 1) * h, hh) - Math.max(lo + k * h, l)
      if (ov > 0) R[k] += (ov / rng) * vol
    }
  }
  const sm = R.map((v, k) => 0.25 * (R[k - 1] || 0) + 0.5 * v + 0.25 * (R[k + 1] || 0))
  const total = sm.reduce((a, b) => a + b, 0)
  if (!(total > 0)) return null
  const mx = Math.max(...sm)
  let pi = sm.indexOf(mx)
  let a = pi
  let b = pi
  let acc = sm[pi]
  while (acc < total * 0.7 && (a > 0 || b < rows - 1)) {
    const up = b < rows - 1 ? sm[b + 1] : -1
    const dn = a > 0 ? sm[a - 1] : -1
    if (up >= dn) { b++; acc += sm[b] } else { a--; acc += sm[a] }
  }
  const mid = (k) => lo + (k + 0.5) * h
  const hvn = []
  const lvn = []
  for (let k = 2; k < rows - 2; k++) {
    const v = sm[k]
    if (v > sm[k - 1] && v >= sm[k + 1] && v >= sm[k - 2] && v >= sm[k + 2] && v >= mx * 0.6 && Math.abs(k - pi) > 2) hvn.push({ price: mid(k), v })
    if (v < sm[k - 1] && v <= sm[k + 1] && v <= sm[k - 2] && v <= sm[k + 2] && v <= mx * 0.4 && k > a && k < b) lvn.push({ price: mid(k), v })
  }
  hvn.sort((x, y) => y.v - x.v)
  lvn.sort((x, y) => x.v - y.v)
  const real = cs.filter((c) => num(c.volume) > 0 || num(c.ticks) > 0).length >= cs.length * 0.8
  return {
    poc: mid(pi), vah: lo + (b + 1) * h, val: lo + a * h,
    hvn: hvn.slice(0, 2).map((x) => x.price), lvn: lvn.slice(0, 2).map((x) => x.price),
    source: real ? 'real' : 'proxy', bars: cs.length,
  }
}

// অটো-ট্রেডের জন্য ফুটপ্রিন্ট সমর্থন: শেষ বন্ধ ক্যান্ডেল (জয়ী + Δ), শেষ ৩, চলমান ক্যান্ডেল — ৪টির ৩টি (বা ৩টির ২টি) সিগনালের দিকে + উল্টো ডাইভারজেন্স নেই
export function fpSupport(an, dir) {
  if (!an || !an.cols || an.cols.length < 3 || an.reliable === false) return { ok: false, why: 'ফুটপ্রিন্ট ডেটা নেই' }
  const d = dir === 'CALL' ? 1 : -1
  const closed = an.cols.filter((c) => !c.forming)
  const lc = closed[closed.length - 1]
  const pts = []
  if (lc) { pts.push(lc.winner); pts.push(Math.sign(lc.delta || 0)) }
  if (an.summary.last3) pts.push(an.summary.last3.winner)
  if (an.summary.now) pts.push(an.summary.now.winner)
  const hit = pts.filter((v) => v === d).length
  const need = pts.length >= 4 ? 3 : 2
  if (an.divergence && (an.divergence === 'bear') === (d === 1)) return { ok: false, why: 'ডাইভারজেন্স উল্টো', hit, n: pts.length }
  return { ok: hit >= need, why: hit >= need ? '' : `ফুটপ্রিন্ট সমর্থন করেনি (${hit}/${pts.length})`, hit, n: pts.length }
}
