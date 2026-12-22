// FILE: sessions.js
// PATH: src/sessions.js
//
// ফরেক্স সেশন (লন্ডন, নিউইয়র্ক, ওভারল্যাপ, টোকিও) — ফোনের ঘড়ি থেকে হিসাব, সার্ভার লাগে না।
// লন্ডন/নিউইয়র্কের গ্রীষ্ম-শীত (DST) Intl দিয়ে নিজে থেকেই মেনে চলে।
//  লন্ডন   ০৮:০০–১৭:০০ (লন্ডনের সময়)      নিউইয়র্ক ০৮:০০–১৭:০০ (নিউইয়র্কের সময়)
//  টোকিও  ০৯:০০–১৮:০০ (টোকিওর সময়)       ওভারল্যাপ = লন্ডন ও নিউইয়র্ক দুটোই খোলা
// সোম–শুক্র ছাড়া সব সেশন বন্ধ।

const fmtCache = {}
const parts = (ts, tz) => {
  const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' }))
  const o = {}
  for (const p of f.formatToParts(ts)) o[p.type] = p.value
  return { wd: o.weekday, min: (parseInt(o.hour, 10) % 24) * 60 + parseInt(o.minute, 10) }
}

const inWindow = (ts, tz, from, to) => {
  const { wd, min } = parts(ts, tz)
  if (wd === 'Sat' || wd === 'Sun') return false
  return min >= from * 60 && min < to * 60
}

export const SESSIONS = [
  { id: 'overlap', color: 'green', open: (ts) => inWindow(ts, 'Europe/London', 8, 17) && inWindow(ts, 'America/New_York', 8, 17) },
  { id: 'london', color: 'green', open: (ts) => inWindow(ts, 'Europe/London', 8, 17) },
  { id: 'ny', color: 'green', open: (ts) => inWindow(ts, 'America/New_York', 8, 17) },
  { id: 'tokyo', color: 'gold', open: (ts) => inWindow(ts, 'Asia/Tokyo', 9, 18) },
]

const STEP = 15 * 60 * 1000
// পরবর্তী অবস্থা-বদলের সময় (সীমানাগুলো সব পুরো ঘণ্টায়, তাই ১৫ মিনিটের ধাপে নির্ভুল)
export function nextChange(s, now) {
  const cur = s.open(now)
  let t = Math.floor(now / STEP) * STEP + STEP
  for (let i = 0; i < 700; i++, t += STEP) if (s.open(t) !== cur) return t
  return null
}

export function sessionStates(now = Date.now()) {
  return SESSIONS.map((s) => {
    const open = s.open(now)
    return { id: s.id, color: s.color, open, change: nextChange(s, now) }
  })
}
