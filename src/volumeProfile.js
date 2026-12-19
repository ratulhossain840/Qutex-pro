// FILE: volumeProfile.js
// PATH: src/volumeProfile.js
//
// Fixed Range Volume Profile (FRVP) — অটোমেটিক রেঞ্জ সহ।
//
// আপনি ম্যানুয়ালি যা করেন: একটি ট্রেন্ড (ছোট/বড়) ধরে সেই রেঞ্জে প্রোফাইল বসান, তারপর দেখেন
// কোন দামে বায়ার/সেলার বেশি। এখানে একই কাজ অটো হয়:
//   1. ZigZag দিয়ে সাম্প্রতিক সুইং (ট্রেন্ড-লেগ) খোঁজা → রেঞ্জের শুরু (anchor)
//   2. সেই রেঞ্জের প্রতিটি দামের স্তরে বায়ার/সেলার ভলিউম হিসাব
//   3. POC, Value Area (VAH/VAL), বায়ার-জোন (সাপোর্ট) ও সেলার-জোন (রেজিস্ট্যান্স) বের করা
//   4. বর্তমান দাম কোথায় আছে তা থেকে ভোট (-1 … +1) ও ব্লক (সামনে শক্ত জোন)
//
// ⚠️ ভলিউম: ক্রিপ্টোতে (BTC/ETH) আসল ভলিউম আসে। ফরেক্স ডেটায় আসল ভলিউম থাকে না,
// তাই ক্যান্ডেল-রেঞ্জ থেকে আনুমানিক ভলিউম ধরা হয় (source: 'proxy') এবং ভোটের ওজন কমানো হয়।
// বায়ার/সেলার ভাগ দুই ক্ষেত্রেই ক্যান্ডেলের রঙ ও ক্লোজ-পজিশন থেকে অনুমান করা।

const clamp = (x, a, b) => Math.max(a, Math.min(b, x))

// ── ZigZag: কমপক্ষে `thr` দাম উল্টো গেলে সুইং নিশ্চিত ──────────────
export function zigzag(X, thr) {
  const piv = []
  if (!X.length) return piv
  let dir = 0
  let hi = { i: 0, p: X[0].h }
  let lo = { i: 0, p: X[0].l }
  for (let i = 1; i < X.length; i++) {
    const c = X[i]
    if (dir >= 0) {
      if (c.h > hi.p) hi = { i, p: c.h }
      if (hi.p - c.l >= thr) {
        piv.push({ i: hi.i, p: hi.p, type: 'H' })
        dir = -1
        lo = { i, p: c.l }
        continue
      }
    }
    if (dir <= 0) {
      if (c.l < lo.p) lo = { i, p: c.l }
      if (c.h - lo.p >= thr) {
        piv.push({ i: lo.i, p: lo.p, type: 'L' })
        dir = 1
        hi = { i, p: c.h }
        continue
      }
    }
  }
  return piv
}

// বর্তমান ট্রেন্ড-লেগের শুরু। লেগ খুব ছোট হলে আগের লেগ থেকে (বড় রেঞ্জ)।
function pickAnchor(X, atr) {
  const N = X.length
  const piv = zigzag(X, atr * 2.5)
  let anchor
  if (!piv.length) {
    anchor = N - 60
  } else {
    const lastP = piv[piv.length - 1]
    anchor = (N - 1 - lastP.i < 15 && piv.length >= 2) ? piv[piv.length - 2].i : lastP.i
  }
  anchor = Math.min(anchor, N - 20)
  anchor = Math.max(anchor, N - 150, 0)
  return anchor
}

// ── একটি রেঞ্জের প্রোফাইল তৈরি ────────────────────────────────────
function buildProfile(X, from, to, atr) {
  const seg = X.slice(from, to + 1)
  if (seg.length < 10 || !(atr > 0)) return null

  let lo = Infinity
  let hi = -Infinity
  for (const c of seg) {
    if (c.l < lo) lo = c.l
    if (c.h > hi) hi = c.h
  }
  if (!(hi > lo)) return null

  const rowsN = clamp(Math.ceil((hi - lo) / (atr * 0.25)), 14, 56)
  const h = (hi - lo) / rowsN
  const R = Array.from({ length: rowsN }, (_, k) => ({
    lo: lo + k * h, hi: lo + (k + 1) * h, buy: 0, sell: 0, total: 0,
  }))

  const real = seg.filter((c) => c.v > 0).length >= seg.length * 0.8

  for (const c of seg) {
    const range = c.h - c.l
    const body = Math.abs(c.c - c.o)
    const vol = real ? c.v : (range + 0.5 * body) / atr
    if (!(vol > 0)) continue

    // বায়ার ভাগ (অনুমান): বুলিশ → ০.৫–১, বেয়ারিশ → ০–০.৫, ডোজি → ক্লোজ-পজিশন
    const cp = range > 0 ? (c.c - c.l) / range : 0.5
    const buyFrac = body < range * 0.1 ? cp : (c.c > c.o ? 0.5 + 0.5 * cp : 0.5 * cp)

    if (range <= 0) {
      const k = clamp(Math.floor((c.c - lo) / h), 0, rowsN - 1)
      R[k].buy += vol * buyFrac
      R[k].sell += vol * (1 - buyFrac)
      continue
    }
    const k0 = clamp(Math.floor((c.l - lo) / h), 0, rowsN - 1)
    const k1 = clamp(Math.floor((c.h - lo) / h - 1e-9), 0, rowsN - 1)
    for (let k = k0; k <= k1; k++) {
      const ov = Math.min(R[k].hi, c.h) - Math.max(R[k].lo, c.l)
      if (ov <= 0) continue
      const share = (ov / range) * vol
      R[k].buy += share * buyFrac
      R[k].sell += share * (1 - buyFrac)
    }
  }

  let sum = 0
  let buySum = 0
  for (const r of R) {
    r.total = r.buy + r.sell
    sum += r.total
    buySum += r.buy
  }
  if (!(sum > 0)) return null

  const sm = R.map((r, k) => 0.25 * (R[k - 1]?.total || 0) + 0.5 * r.total + 0.25 * (R[k + 1]?.total || 0))
  let pocIdx = 0
  sm.forEach((v, k) => { if (v > sm[pocIdx]) pocIdx = k })

  // Value Area ৭০%
  let a = pocIdx
  let b = pocIdx
  let acc = R[pocIdx].total
  while (acc < sum * 0.7 && (a > 0 || b < rowsN - 1)) {
    const up = b < rowsN - 1 ? R[b + 1].total : -1
    const dn = a > 0 ? R[a - 1].total : -1
    if (up >= dn) { b++; acc += R[b].total } else { a--; acc += R[a].total }
  }

  const maxT = Math.max(...R.map((r) => r.total))
  const last = X[X.length - 1].c
  const mid = (r) => (r.lo + r.hi) / 2

  // বায়ার-জোন (সাপোর্ট, দামের নিচে/কাছে) ও সেলার-জোন (রেজিস্ট্যান্স, দামের উপরে/কাছে)
  let support = null
  let resistance = null
  for (const r of R) {
    if (r.total <= 0) continue
    const rel = r.total / maxT
    if (rel < 0.35) continue
    const bs = r.buy / r.total
    const m = mid(r)
    if (bs >= 0.58 && m <= last + 0.3 * atr) {
      const d = (last - m) / atr
      if (d <= 2.5 && (!support || d < support.distAtr)) {
        support = { price: m, distAtr: Math.max(0, d), strength: clamp(rel * (bs - 0.5) * 2 * 1.8, 0, 1) }
      }
    }
    if (1 - bs >= 0.58 && m >= last - 0.3 * atr) {
      const d = (m - last) / atr
      if (d <= 2.5 && (!resistance || d < resistance.distAtr)) {
        resistance = { price: m, distAtr: Math.max(0, d), strength: clamp(rel * (1 - bs - 0.5) * 2 * 1.8, 0, 1) }
      }
    }
  }

  // বর্তমান দামের নোডে (±১ সারি) বায়ার/সেলার
  const li = clamp(Math.floor((last - lo) / h), 0, rowsN - 1)
  let hb = 0
  let hs = 0
  for (let k = Math.max(0, li - 1); k <= Math.min(rowsN - 1, li + 1); k++) { hb += R[k].buy; hs += R[k].sell }
  const hereBias = hb + hs > 0 ? (hb - hs) / (hb + hs) : 0
  const hereRel = clamp(((hb + hs) / 3 / maxT) * 1.5, 0, 1)

  const buyPct = buySum / sum
  const reliability = real ? 1 : 0.55

  let zoneVote = 0
  if (support && support.distAtr <= 0.6) zoneVote += support.strength * (1 - support.distAtr / 0.9)
  if (resistance && resistance.distAtr <= 0.6) zoneVote -= resistance.strength * (1 - resistance.distAtr / 0.9)
  const overall = (buyPct - 0.5) * 2
  const vote = clamp((0.45 * hereBias * hereRel + 0.4 * zoneVote + 0.15 * overall) * reliability, -1, 1)

  const block = {
    call: !!(resistance && resistance.distAtr <= 0.35 && resistance.strength >= 0.45),
    put: !!(support && support.distAtr <= 0.35 && support.strength >= 0.45),
  }

  return {
    ok: true,
    source: real ? 'real' : 'proxy',
    from,
    to,
    rows: R.map((r) => ({ lo: r.lo, hi: r.hi, buy: r.buy, sell: r.sell, total: r.total })),
    poc: mid(R[pocIdx]),
    vah: R[b].hi,
    val: R[a].lo,
    buyPct,
    sellPct: 1 - buyPct,
    support,
    resistance,
    here: { bias: hereBias, rel: hereRel },
    vote,
    block,
    reliability,
  }
}

// ── মূল ফাংশন ───────────────────────────────────────────────────────
// X: [{o,h,l,c,v,t}] বন্ধ হওয়া ক্যান্ডেল (পুরোনো → নতুন), atr: ATR(14)
export function analyzeVolumeProfile(X, atr) {
  if (!X || X.length < 30 || !(atr > 0)) return null
  const N = X.length
  const anchor = pickAnchor(X, atr)
  const primary = buildProfile(X, anchor, N - 1, atr)
  if (!primary) return null
  const macro = buildProfile(X, Math.max(0, N - 100), N - 1, atr)

  const vote = clamp(primary.vote * 0.7 + (macro ? macro.vote : primary.vote) * 0.3, -1, 1)
  return {
    ...primary,
    anchorIdx: anchor,
    anchorTime: X[anchor].t,
    vote,
    macro: macro
      ? { poc: macro.poc, vah: macro.vah, val: macro.val, buyPct: macro.buyPct, vote: macro.vote }
      : null,
  }
}
