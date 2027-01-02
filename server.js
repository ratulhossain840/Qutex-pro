// FILE: server.js
// PATH: server.js (প্রজেক্টের রুটে)
// ══════════════════════════════════════════════════════════════════
//  QUTEX PRO — BACKEND v3
//  • টেলিগ্রাম initData যাচাই (HMAC) — ফেক ইউজার/অ্যাডমিন আটকায়
//  • পেমেন্ট: বিকাশ / নগদ / USDT (BEP20) — সব তথ্য Render ENV থেকে
//  • অ্যাডমিন অ্যাপ্রুভ/রিজেক্ট (বট বাটন + অ্যাডমিন মিনি অ্যাপ)
//  • মেয়াদ শেষের আগে ও পরে অটো নোটিফিকেশন (৩ দিন, ১ দিন, শেষ)
//  • অ্যাডমিন ড্যাশবোর্ড API + সবাইকে ব্রডকাস্ট
//  • ফ্রি ইউজারের দৈনিক লিমিট সার্ভারে গণনা
// ══════════════════════════════════════════════════════════════════
import express from 'express'
import cors from 'cors'
import crypto from 'node:crypto'
import dns from 'node:dns'
import net from 'node:net'
import { initializeApp, cert } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'

// Render-এ api.telegram.org-এ "fetch failed" (IPv6/ধীর কানেকশন) এড়াতে: IPv4 আগে + দ্রুত ফলব্যাক
try { dns.setDefaultResultOrder('ipv4first') } catch { /* পুরোনো Node */ }
try { net.setDefaultAutoSelectFamilyAttemptTimeout?.(1500) } catch { /* ignore */ }

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e))

// ── ENV helpers ───────────────────────────────────────────────────
const env = process.env
const need = (k) => {
  const v = (env[k] || '').trim()
  if (!v) { console.error(`❌ Render ENV missing: ${k}`); process.exit(1) }
  return v
}
const num = (v, d) => {
  if (v === undefined || String(v).trim() === '') return d
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const BOT_TOKEN = need('BOT_TOKEN')
// ঐচ্ছিক: আলাদা অ্যাডমিন বট। দিলে পেমেন্ট নোটিফিকেশন, /admin ও অ্যাডমিন মিনি অ্যাপ ওই বট দিয়ে চলে
const ADMIN_BOT_TOKEN = (env.ADMIN_BOT_TOKEN || '').trim()
const SEP = !!ADMIN_BOT_TOKEN && ADMIN_BOT_TOKEN !== BOT_TOKEN
const ADMIN_TOKEN = SEP ? ADMIN_BOT_TOKEN : BOT_TOKEN
const ADMIN_IDS = need('ADMIN_TELEGRAM_ID').split(',').map((s) => s.trim()).filter(Boolean)

let serviceAccount
try {
  serviceAccount = JSON.parse(Buffer.from(need('FIREBASE_SERVICE_ACCOUNT_B64'), 'base64').toString('utf8'))
} catch {
  console.error('❌ FIREBASE_SERVICE_ACCOUNT_B64 ঠিক নেই (base64 করা service-account JSON দিতে হবে)')
  process.exit(1)
}
initializeApp({ credential: cert(serviceAccount) })
const db = getFirestore()

const ORIGINS = (env.FRONTEND_URL || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)
const BASE_URL = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '')

const CFG = {
  subDays: num(env.SUB_DAYS, 30),
  priceBdt: num(env.PRICE_BDT, 1500),
  promoPriceBdt: num(env.PROMO_PRICE_BDT, 1000),
  promoCode: (env.PROMO_CODE || '').trim().toUpperCase(),
  priceUsdt: num(env.PRICE_USDT, 0),
  promoPriceUsdt: num(env.PROMO_PRICE_USDT, 0),
  bkash: (env.BKASH_NUMBER || '').trim(),
  nagad: (env.NAGAD_NUMBER || '').trim(),
  usdtAddress: (env.USDT_BEP20_ADDRESS || '').trim(),
  freeDaily: num(env.FREE_DAILY_SIGNALS, 3),
  channel: (env.CHANNEL_LINK || '').trim(),
  group: (env.GROUP_LINK || '').trim(),
  chat: (env.CHAT_LINK || '').trim(),
  frontendUrl: ORIGINS[0] || '',
  bscRpc: (env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org/').trim(),
}
if (CFG.usdtAddress && !/^0x[a-fA-F0-9]{40}$/.test(CFG.usdtAddress)) {
  console.warn('⚠️ USDT_BEP20_ADDRESS সঠিক নয় (0x + ৪০ হেক্স) — USDT বন্ধ থাকবে')
  CFG.usdtAddress = ''
}
const USDT_BSC_CONTRACT = '0x55d398326f99059ff775485246999027b3197955'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

// webhook secret: ডিফল্ট/দুর্বল হলে টোকেন থেকে নিরাপদ সিক্রেট বানানো হয়
const WH_SECRET = (() => {
  const s = (env.WEBHOOK_SECRET || '').trim()
  if (/^[A-Za-z0-9_-]{16,256}$/.test(s) && s !== 'masterai2024') return s
  if (s) console.warn('⚠️ WEBHOOK_SECRET দুর্বল/অবৈধ (১৬+ অক্ষর; A-Z a-z 0-9 _ - ) — টোকেন থেকে নিরাপদ সিক্রেট বানানো হলো')
  return crypto.createHash('sha256').update('wh:' + BOT_TOKEN).digest('hex').slice(0, 48)
})()

const methodsEnabled = () => [
  CFG.bkash && 'bkash',
  CFG.nagad && 'nagad',
  CFG.usdtAddress && CFG.priceUsdt > 0 && 'usdt',
].filter(Boolean)

const METHOD_LABEL = { bkash: 'বিকাশ', nagad: 'নগদ', usdt: 'USDT (BEP20)' }

const priceFor = (method, promoOk) => method === 'usdt'
  ? { amount: promoOk && CFG.promoPriceUsdt > 0 ? CFG.promoPriceUsdt : CFG.priceUsdt, currency: 'USDT' }
  : { amount: promoOk ? CFG.promoPriceBdt : CFG.priceBdt, currency: 'BDT' }

// ── সময়/তারিখ ────────────────────────────────────────────────────
const dhakaDate = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10)
const fmtDate = (d, lang) => new Date(d).toLocaleDateString(lang === 'en' ? 'en-GB' : 'bn-BD', {
  timeZone: 'Asia/Dhaka', day: 'numeric', month: 'long', year: 'numeric',
})
const toDate = (v) => (v && typeof v.toDate === 'function') ? v.toDate() : (v instanceof Date ? v : null)
const iso = (v) => { const d = toDate(v); return d ? d.toISOString() : null }
const DAY = 86400000

// ── ইউজারকে পাঠানো বার্তা (বাংলা / English) ─────────────────────
const M = {
  bn: {
    approved: (d) => `✅ <b>পেমেন্ট কনফার্ম!</b>\n\nআপনার প্রিমিয়াম সক্রিয় হয়েছে 🎉\nমেয়াদ: <b>${d}</b> পর্যন্ত`,
    granted: (d) => `🎁 <b>প্রিমিয়াম সক্রিয় হয়েছে</b>\n\nমেয়াদ: <b>${d}</b> পর্যন্ত`,
    rejected: () => `❌ <b>পেমেন্ট রিজেক্ট</b>\n\nআপনার পেমেন্ট যাচাই হয়নি। সঠিক তথ্য দিয়ে আবার পেমেন্ট করুন।`,
    remind3: (d) => `⏰ <b>প্রিমিয়াম শেষ হতে ৩ দিনের কম বাকি</b>\n\nমেয়াদ শেষ: <b>${d}</b>\nএখন রিনিউ করলে বাকি দিনগুলোও যোগ হবে।`,
    remind1: (d) => `⚠️ <b>প্রিমিয়াম কাল শেষ হচ্ছে</b>\n\nমেয়াদ শেষ: <b>${d}</b>\nসিগনাল চালু রাখতে আজই রিনিউ করুন।`,
    expired: () => `⌛ <b>প্রিমিয়াম মেয়াদ শেষ</b>\n\nআপনাকে ফ্রি টায়ারে ফিরিয়ে আনা হয়েছে। আবার পেমেন্ট করলে প্রিমিয়াম ফিরে পাবেন।`,
    disconnected: () => `⚠️ <b>প্রিমিয়াম অ্যাক্সেস বন্ধ</b>\n\nআপনার প্রিমিয়াম অ্যাক্সেস বন্ধ করা হয়েছে। আবার পেমেন্ট করলে ফিরে পাবেন।`,
    welcome: () => `👋 <b>স্বাগতম!</b>\n\nনিচের বাটনে চেপে অ্যাপ খুলুন।`,
    open: '🚀 অ্যাপ খুলুন',
  },
  en: {
    approved: (d) => `✅ <b>Payment confirmed!</b>\n\nYour premium is now active 🎉\nValid until: <b>${d}</b>`,
    granted: (d) => `🎁 <b>Premium activated</b>\n\nValid until: <b>${d}</b>`,
    rejected: () => `❌ <b>Payment rejected</b>\n\nWe could not verify your payment. Please pay again with correct details.`,
    remind3: (d) => `⏰ <b>Your premium ends in less than 3 days</b>\n\nExpires: <b>${d}</b>\nRenew now — remaining days will be added.`,
    remind1: (d) => `⚠️ <b>Your premium ends tomorrow</b>\n\nExpires: <b>${d}</b>\nRenew today to keep your signals running.`,
    expired: () => `⌛ <b>Premium expired</b>\n\nYou are back on the free tier. Pay again to get premium back.`,
    disconnected: () => `⚠️ <b>Premium access removed</b>\n\nYour premium access was removed. Pay again to restore it.`,
    welcome: () => `👋 <b>Welcome!</b>\n\nTap the button below to open the app.`,
    open: '🚀 Open app',
  },
}
const tr = (lang, key, ...a) => {
  const v = (M[lang] || M.bn)[key]
  return typeof v === 'function' ? v(...a) : v
}

// ── Telegram initData যাচাই (HMAC-SHA256) ────────────────────────
// <initdata>
function verifyInitData(initData, maxAgeSec = 86400) {
  try {
    if (!initData || typeof initData !== 'string' || initData.length > 8192) return null
    const params = new URLSearchParams(initData)
    const hash = params.get('hash')
    if (!hash) return null
    params.delete('hash')
    const dcs = [...params.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')
    const tokens = [BOT_TOKEN]
    if (typeof ADMIN_BOT_TOKEN === 'string' && ADMIN_BOT_TOKEN) tokens.push(ADMIN_BOT_TOKEN)
    const b = Buffer.from(hash, 'hex')
    const okSig = tokens.some((tk) => {
      const secret = crypto.createHmac('sha256', 'WebAppData').update(tk).digest()
      const a = Buffer.from(crypto.createHmac('sha256', secret).update(dcs).digest('hex'), 'hex')
      return a.length === b.length && crypto.timingSafeEqual(a, b)
    })
    if (!okSig) return null
    const authDate = Number(params.get('auth_date'))
    if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null
    const user = JSON.parse(params.get('user') || 'null')
    if (!user || !user.id) return null
    return user
  } catch {
    return null
  }
}
// </initdata>

// ── Telegram API ──────────────────────────────────────────────────
async function tg(method, body, token = BOT_TOKEN) {
  let last = null
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      })
      return await res.json()
    } catch (e) {
      // নেটওয়ার্ক ব্যর্থতা — ৩ বার চেষ্টা (কারণসহ লগ)
      last = { ok: false, error_code: 0, description: `${e?.message || e}${e?.cause?.code ? ` [${e.cause.code}]` : ''}` }
      if (i < 2) await new Promise((r) => setTimeout(r, 600 * (i + 1)))
    }
  }
  return last
}

async function send(chatId, text, extra = {}, token = BOT_TOKEN) {
  const payload = { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra }
  let r = await tg('sendMessage', payload, token)
  if (!r.ok && r.error_code === 429) {
    await sleep(((r.parameters && r.parameters.retry_after) || 1) * 1000 + 200)
    r = await tg('sendMessage', payload, token)
  }
  if (!r.ok) console.warn(`sendMessage → ${chatId} ব্যর্থ:`, r.description)
  return r
}

const tgA = (method, body) => tg(method, body, ADMIN_TOKEN)
const sendA = (chatId, text, extra = {}) => send(chatId, text, extra, ADMIN_TOKEN)

const userRef = (uid) => db.collection('users').doc(String(uid))

function effectiveStatus(u, now = new Date()) {
  if (!u) return 'free'
  const exp = toDate(u.expiresAt)
  const s = u.status || 'free'
  if (s === 'approved') return exp && exp > now ? 'approved' : 'expired'
  if (s === 'expired' || s === 'disconnected') return 'expired'
  if (u.pendingPaymentId) return 'pending'
  if (s === 'rejected') return 'rejected'
  return 'free'
}

// ── Rate limiter (ছোট, নিজস্ব) ───────────────────────────────────
function makeLimiter({ windowMs, max, keyFn }) {
  const hits = new Map()
  setInterval(() => {
    const now = Date.now()
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k)
  }, windowMs).unref()
  return (req, res, next) => {
    const key = keyFn(req)
    const now = Date.now()
    let h = hits.get(key)
    if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h) }
    if (++h.n > max) return res.status(429).json({ ok: false, error: 'rate_limited' })
    next()
  }
}
const ipLimiter = makeLimiter({ windowMs: 60000, max: 600, keyFn: (req) => 'ip:' + req.ip })
const payLimiter = makeLimiter({ windowMs: 600000, max: 8, keyFn: (req) => 'pay:' + req.uid })

// ── Express ───────────────────────────────────────────────────────
const app = express()
app.set('trust proxy', 1)
app.use(cors({
  origin: ORIGINS.length ? (origin, cb) => cb(null, !origin || ORIGINS.includes(origin)) : true,
}))
app.use(express.json({ limit: '50kb' }))
app.use((err, req, res, next) => {
  if (err) return res.status(400).json({ ok: false, error: 'bad_json' })
  next()
})
if (!ORIGINS.length) console.warn('⚠️ FRONTEND_URL সেট নেই — CORS সবার জন্য খোলা এবং টেলিগ্রামের অ্যাপ-বাটন কাজ করবে না')

const ah = (fn) => (req, res, next) => fn(req, res, next).catch((e) => {
  console.error(`${req.method} ${req.path} error:`, e)
  if (!res.headersSent) res.status(500).json({ ok: false, error: 'server_error' })
})

const auth = (req, res, next) => {
  const user = verifyInitData(req.get('x-telegram-init-data'))
  if (!user) return res.status(401).json({ ok: false, error: 'unauthorized' })
  req.tgUser = user
  req.uid = String(user.id)
  next()
}
const adminOnly = (req, res, next) =>
  ADMIN_IDS.includes(req.uid) ? next() : res.status(403).json({ ok: false, error: 'forbidden' })

app.get('/', (req, res) => res.send('Qutex Pro Backend Online ✅'))
app.get('/health', (req, res) => res.json({ ok: true, t: Date.now() }))

// ── পাবলিক কনফিগ (পেমেন্ট নম্বর ইত্যাদি Render ENV থেকে) ─────────
app.get('/api/config', ipLimiter, (req, res) => {
  res.json({
    ok: true,
    methods: methodsEnabled(),
    bkash: CFG.bkash,
    nagad: CFG.nagad,
    usdtAddress: CFG.usdtAddress,
    usdtNetwork: 'BEP20',
    priceBdt: CFG.priceBdt,
    promoPriceBdt: CFG.promoPriceBdt,
    priceUsdt: CFG.priceUsdt,
    promoPriceUsdt: CFG.promoPriceUsdt > 0 ? CFG.promoPriceUsdt : CFG.priceUsdt,
    promoEnabled: !!CFG.promoCode,
    subDays: CFG.subDays,
    freeDaily: CFG.freeDaily,
    links: { channel: CFG.channel, group: CFG.group, chat: CFG.chat },
    otcWorker: workerOn(),
  })
})

// ── ইউজার: নিজের অবস্থা ──────────────────────────────────────────
async function freeLeftFor(uid) {
  const s = await db.collection('usage').doc(`${uid}_${dhakaDate()}`).get()
  const used = s.exists ? (s.data().count || 0) : 0
  return Math.max(0, CFG.freeDaily - used)
}

app.post('/api/me', ipLimiter, auth, ah(async (req, res) => {
  const { uid, tgUser } = req
  const ref = userRef(uid)
  const snap = await ref.get()
  const u = snap.exists ? snap.data() : null
  const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ')
  const username = tgUser.username || ''
  const reqLang = ['bn', 'en'].includes(req.body?.lang) ? req.body.lang : null
  const lang = reqLang || u?.lang || (String(tgUser.language_code || '').startsWith('bn') ? 'bn' : 'en')

  const lastSeen = toDate(u?.lastSeen)
  const stale = !lastSeen || Date.now() - lastSeen.getTime() > 30 * 60 * 1000
  if (!u || u.name !== name || (u.username || '') !== username || u.lang !== lang || stale) {
    const patch = { name, username, lang, lastSeen: FieldValue.serverTimestamp() }
    if (!u) { patch.firstSeen = FieldValue.serverTimestamp(); patch.status = 'free' }
    await ref.set(patch, { merge: true })
  }

  const now = new Date()
  const status = effectiveStatus(u, now)
  const exp = toDate(u?.expiresAt)
  res.json({
    ok: true,
    status,
    expiresAt: status === 'approved' && exp ? exp.toISOString() : null,
    daysLeft: status === 'approved' && exp ? Math.max(0, Math.ceil((exp - now) / DAY)) : 0,
    pendingPayment: !!u?.pendingPaymentId,
    lang,
    isAdmin: ADMIN_IDS.includes(uid),
    freeLeft: status === 'approved' ? null : await freeLeftFor(uid),
    freeLimit: CFG.freeDaily,
  })
}))

app.post('/api/lang', ipLimiter, auth, ah(async (req, res) => {
  const lang = req.body?.lang
  if (!['bn', 'en'].includes(lang)) return res.status(400).json({ ok: false, error: 'invalid_lang' })
  await userRef(req.uid).set({ lang }, { merge: true })
  res.json({ ok: true })
}))

// ফ্রি ইউজারের একটি সিগনাল গণনা (প্রিমিয়াম হলে আনলিমিটেড)
app.post('/api/usage/consume', ipLimiter, auth, ah(async (req, res) => {
  const us = await userRef(req.uid).get()
  if (effectiveStatus(us.exists ? us.data() : null) === 'approved') return res.json({ ok: true, unlimited: true })
  const date = dhakaDate()
  const ref = db.collection('usage').doc(`${req.uid}_${date}`)
  const out = await db.runTransaction(async (t) => {
    const s = await t.get(ref)
    const c = s.exists ? (s.data().count || 0) : 0
    if (c >= CFG.freeDaily) return { ok: false, left: 0 }
    t.set(ref, { uid: req.uid, date, count: c + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    return { ok: true, left: CFG.freeDaily - c - 1 }
  })
  res.json({ ...out, limit: CFG.freeDaily })
}))

// ── প্রমো কোড যাচাই ──────────────────────────────────────────────
app.post('/api/promo', ipLimiter, auth, (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase()
  const valid = !!CFG.promoCode && code === CFG.promoCode
  res.json({
    ok: true,
    valid,
    priceBdt: valid ? CFG.promoPriceBdt : CFG.priceBdt,
    priceUsdt: valid && CFG.promoPriceUsdt > 0 ? CFG.promoPriceUsdt : CFG.priceUsdt,
  })
})

// ── OTC ডেটা প্রক্সি (otcharts.com — Quotex OTC) ──────────────────
// ইউজারের নিজের otcharts key প্রতিটি রিকোয়েস্টের হেডারে (x-otc-key) আসে।
// key সার্ভারে সেভ বা লগ হয় না; শুধু otcharts-এ পাঠিয়ে ফেলা হয়।
// ── OTC ওয়ার্কার (একই কন্টেইনারের ভেতর, 127.0.0.1) ─────────────────
// OTC_WORKER_URL + WORKER_SECRET থাকলে ইউজারের key লাগে না — সবাই ওয়ার্কারের Quotex সংযোগ থেকে ডেটা পায়।
const WORKER_URL = (env.OTC_WORKER_URL || '').replace(/\/+$/, '')
const WORKER_SECRET = (env.WORKER_SECRET || '').trim()
function workerOn() { return !!WORKER_URL && !!WORKER_SECRET }
async function workerCall(path, method = 'GET', body = null, ms = 30000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const r = await fetch(WORKER_URL + path, {
      method,
      headers: { 'x-worker-secret': WORKER_SECRET, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    const d = await r.json().catch(() => null)
    if (!d || typeof d !== 'object') return { ok: false, error: 'otc_down', message: `worker http ${r.status}` }
    return d
  } catch (e) {
    return { ok: false, error: 'otc_down', message: e?.name === 'AbortError' ? 'timeout' : 'unreachable' }
  } finally {
    clearTimeout(timer)
  }
}

const OTC_BASE = (env.OTC_BASE_URL || 'https://otcharts.com').replace(/\/+$/, '')
const OTC_VENUE = 'quotex'
const otcLimiter = makeLimiter({ windowMs: 60000, max: 240, keyFn: (req) => 'otc:' + req.uid })
// লাইভ স্ট্রিম: প্রতি সেকেন্ডে ১ কল (+ফাঁকা) → আলাদা, বড় সীমা (ইউজার-ভিত্তিক; IP-ভিত্তিক নয় — মোবাইল নেটে অনেকে একই IP শেয়ার করে)
const streamLimiter = makeLimiter({ windowMs: 60000, max: 400, keyFn: (req) => 'st:' + req.uid })
const otcCache = new Map() // keyHash|path → { t, data }
setInterval(() => {
  const n = Date.now()
  for (const [k, v] of otcCache) if (n - v.t > 120000) otcCache.delete(k)
}, 60000).unref()

const otcKeyOf = (req) => {
  const k = String(req.get('x-otc-key') || '').trim()
  return /^[A-Za-z0-9_\-]{16,200}$/.test(k) ? k : ''
}
const otcErr = (status) => {
  if (status === 401) return 'otc_key'
  if (status === 402 || status === 403) return 'otc_plan'
  if (status === 404 || status === 400 || status === 422) return 'otc_symbol'
  if (status === 429) return 'otc_quota'
  if (status === 503) return 'otc_busy'
  return 'otc_error'
}
async function otcGet(key, path, params, ttlMs) {
  const qs = new URLSearchParams(params || {}).toString()
  const url = `${OTC_BASE}${path}${qs ? '?' + qs : ''}`
  const ck = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16) + '|' + url
  const hit = ttlMs > 0 ? otcCache.get(ck) : null
  if (hit && Date.now() - hit.t < ttlMs) return { ok: true, data: hit.data, cached: true }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 9000)
  try {
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': 'qutex-pro/3' },
      signal: ctrl.signal,
    })
    const txt = await r.text().catch(() => '')
    let data = null
    try { data = JSON.parse(txt) } catch { data = null }
    if (!r.ok) {
      // কারণ দেখানোর জন্য: JSON error, নাহলে পেজের লেখা (HTML ট্যাগ বাদে)
      const why = String(data?.error || data?.message || txt.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 180)
      const open = Array.isArray(data?.open) ? data.open.slice(0, 8).join(', ') : ''
      return { ok: false, error: otcErr(r.status), httpStatus: r.status, message: open ? `${why} [${open}]` : why }
    }
    if (ttlMs > 0) otcCache.set(ck, { t: Date.now(), data })
    return { ok: true, data }
  } catch (e) {
    return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}
const num2 = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null }

// key যাচাই — usage কল ফ্রি (কোটা খরচ হয় না)
app.post('/api/otc/test', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  if (workerOn()) {
    const st = await workerCall('/status', 'GET', null, 10000)
    if (st.status === 'connected') return res.json({ ok: true, plan: 'Quotex OTC (সার্ভার)', quota: null, pairs: st.openPairs })
    return res.json({ ok: false, error: 'otc_down', message: `${st.status || 'unreachable'} ${st.error || st.message || ''}`.trim() })
  }
  const key = otcKeyOf(req)
  if (!key) return res.json({ ok: false, error: 'otc_nokey' })
  const r = await otcGet(key, '/v1/usage', null, 0)
  if (!r.ok) return res.json(r)
  const d = r.data || {}
  const rq = d.requests || {}
  res.json({
    ok: true,
    plan: String(d.planName || d.plan || ''),
    used: num2(rq.used), quota: num2(rq.quota), remaining: num2(rq.remaining),
    per: String(rq.per || 'day'),
  })
}))

// OTC পেয়ার তালিকা (নাম অটো)
app.post('/api/otc/symbols', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  if (workerOn()) {
    const w = await workerCall('/symbols', 'GET', null, 15000)
    if (!w.ok) return res.json({ ok: false, error: w.error || 'otc_down', message: w.status || w.message || '' })
    return res.json({
      ok: true,
      symbols: (w.symbols || []).map((i) => ({ symbol: i.symbol, name: i.name, payout: num2(i.payout) > 0 ? num2(i.payout) : null, open: !!i.open, isOtc: i.otc !== false })),
    })
  }
  const key = otcKeyOf(req)
  if (!key) return res.json({ ok: false, error: 'otc_nokey' })
  const r = await otcGet(key, '/v1/symbols', { venue: OTC_VENUE }, 5 * 60000)
  if (!r.ok) return res.json(r)
  const list = (Array.isArray(r.data?.symbols) ? r.data.symbols : [])
    .filter((i) => i && i.symbol)
    .map((i) => ({
      symbol: String(i.symbol).slice(0, 40),
      name: String(i.name || i.symbol).slice(0, 40),
      payout: num2(i.payout),
      open: i.open === false ? false : true,
      isOtc: i.isOtc === false ? false : true,
    }))
  res.json({ ok: true, symbols: list })
}))

// OTC ক্যান্ডেল (পুরোনো → নতুন, UTC সেকেন্ড)
app.post('/api/otc/candles', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  const symbol = String(req.body?.symbol || '').trim()
  if (!/^[A-Za-z0-9_#./\-]{2,32}$/.test(symbol)) return res.json({ ok: false, error: 'otc_symbol' })
  const limit = Math.min(500, Math.max(1, Math.floor(num2(req.body?.limit) || 150)))
  if (workerOn()) {
    const w = await workerCall(`/candles?symbol=${encodeURIComponent(symbol)}&limit=${limit}${req.body?.fresh ? '&fresh=1' : ''}`, 'GET', null, 45000)
    if (!w.ok) return res.json({ ok: false, error: w.error || 'otc_down', message: w.status || w.message || '' })
    return res.json({ ok: true, candles: w.candles || [] })
  }
  const key = otcKeyOf(req)
  if (!key) return res.json({ ok: false, error: 'otc_nokey' })
  // ছোট ক্যাশ: একই ক্যান্ডেল দ্বিতীয়বার চাইলে কোটা খরচ হয় না
  const r = await otcGet(key, '/v1/candles', { venue: OTC_VENUE, symbol, tf: 60, limit }, 4000)
  if (!r.ok) return res.json(r)
  const raw = Array.isArray(r.data?.candles) ? r.data.candles : []
  const candles = []
  for (const c of raw) {
    let t = num2(c?.time)
    const o = num2(c?.open), h = num2(c?.high), l = num2(c?.low), cl = num2(c?.close)
    if (t === null || o === null || h === null || l === null || cl === null) continue
    if (t > 1e12) t = Math.floor(t / 1000) // মিলিসেকেন্ড হলে সেকেন্ড
    candles.push({ time: Math.floor(t), open: o, high: h, low: l, close: cl })
  }
  candles.sort((a, b) => a.time - b.time)
  res.json({ ok: true, candles })
}))

const otcLiveCache = new Map()
// চলমান (forming) ১-মিনিট OTC ক্যান্ডেল — শুধু ওয়ার্কার মোডে
app.post('/api/otc/live', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  const symbol = String(req.body?.symbol || '').trim()
  if (!/^[A-Za-z0-9_#./\-]{2,32}$/.test(symbol)) return res.json({ ok: false, error: 'otc_symbol' })
  if (!workerOn()) return res.json({ ok: false, error: 'otc_nolive' })
  // একই পেয়ারের একাধিক ইউজারের ১ সেকেন্ডের কল এক করা (ওয়ার্কারে CPU বাঁচে)
  let ent = otcLiveCache.get(symbol)
  if (!ent || Date.now() - ent.at > 700) {
    ent = { at: Date.now(), p: workerCall(`/live?symbol=${encodeURIComponent(symbol)}`, 'GET', null, 8000) }
    otcLiveCache.set(symbol, ent)
    if (otcLiveCache.size > 80) otcLiveCache.delete(otcLiveCache.keys().next().value)
  }
  const w = await ent.p
  if (!w.ok) return res.json({ ok: false, error: w.error || 'otc_down', message: w.status || w.message || '' })
  res.json({ ok: true, candle: w.candle || null, prev: w.prev || null, price: w.price ?? null })
}))


// লাইভ ক্যান্ডেল + ফুটপ্রিন্ট এক কলে (OTC ও Quotex রিয়েল মার্কেট)। একই পেয়ারের সবার কল ৩৫০ms-এ এক করা হয়।
const otcStreamCache = new Map()
app.post('/api/otc/stream', auth, streamLimiter, ah(async (req, res) => {
  const symbol = String(req.body?.symbol || '').trim()
  if (!/^[A-Za-z0-9_#./\-]{2,32}$/.test(symbol)) return res.json({ ok: false, error: 'otc_symbol' })
  if (!workerOn()) return res.json({ ok: false, error: 'otc_nolive' })
  const wantFp = !!req.body?.fp
  const n = Math.min(40, Math.max(6, Math.floor(num2(req.body?.n) || 30)))
  const key = `${symbol}|${wantFp ? n : 0}`
  let ent = otcStreamCache.get(key)
  if (!ent || Date.now() - ent.at > 350) {
    ent = { at: Date.now(), p: workerCall(`/stream?symbol=${encodeURIComponent(symbol)}&fp=${wantFp ? 1 : 0}&n=${n}`, 'GET', null, 14000) }
    otcStreamCache.set(key, ent)
    if (otcStreamCache.size > 150) otcStreamCache.delete(otcStreamCache.keys().next().value)
  }
  const w = await ent.p
  if (!w.ok) return res.json({ ok: false, error: w.error || 'otc_down', message: w.status || w.message || '' })
  res.json({ ok: true, candle: w.candle || null, prev: w.prev || null, price: w.price ?? null, age: w.age ?? null, fp: w.fp || null })
}))

// ── ফুটপ্রিন্ট: OTC (ওয়ার্কারের টিক) ও ক্রিপ্টো (Binance/Kraken আসল ট্রেড) ──────────────────
const otcFpCache = new Map()
app.post('/api/otc/footprint', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  const symbol = String(req.body?.symbol || '').trim()
  if (!/^[A-Za-z0-9_#./\-]{2,32}$/.test(symbol)) return res.json({ ok: false, error: 'otc_symbol' })
  if (!workerOn()) return res.json({ ok: false, error: 'otc_nolive' })
  let ent = otcFpCache.get(symbol)
  if (!ent || Date.now() - ent.at > 900) {
    ent = { at: Date.now(), p: workerCall(`/fp?symbol=${encodeURIComponent(symbol)}&n=12`, 'GET', null, 12000) }
    otcFpCache.set(symbol, ent)
    if (otcFpCache.size > 60) otcFpCache.delete(otcFpCache.keys().next().value)
  }
  const w = await ent.p
  if (!w.ok) return res.json({ ok: false, error: w.error || 'otc_down' })
  res.json({ ok: true, source: 'ticks', step: w.step, sentNow: w.sentNow ?? null, candles: w.candles })
}))

// Binance (keyless, শুধু পাবলিক মার্কেট ডেটা). প্রতি পেয়ারে একটাই শেয়ার্ড স্টেট; কেউ না দেখলে ২ মিনিটে মুছে যায়।
const BN_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com']
const BN_SYMS = new Set(['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'LTC', 'DOGE'])
const bnStates = new Map()
const BN_WINDOW_MIN = 12

async function bnGet(path) {
  let err = null
  for (const h of BN_HOSTS) {
    try {
      const r = await fetch(h + path, { signal: AbortSignal.timeout(8000) })
      if (r.ok) return await r.json()
      err = new Error(`binance ${r.status}`)
    } catch (e) { err = e }
  }
  throw err || new Error('binance failed')
}

function niceStep(x) {
  if (!(x > 0)) return 0.01
  const k = Math.floor(Math.log10(x))
  const b = x / 10 ** k
  const n = b <= 1.5 ? 1 : b <= 3.5 ? 2 : b <= 7.5 ? 5 : 10
  return +(n * 10 ** k).toPrecision(6)
}

async function bnRefresh(st) {
  const sym = st.sym
  const kl = await bnGet(`/api/v3/klines?symbol=${sym}&interval=1m&limit=${BN_WINDOW_MIN + 2}`)
  st.klines = kl.map((k) => ({
    time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4],
    vol: +k[5], takerBuy: +k[9],
  }))
  if (!st.step) {
    const rs = st.klines.map((k) => k.high - k.low).filter((x) => x > 0).sort((a, b) => a - b)
    st.step = niceStep((rs[Math.floor(rs.length / 2)] || st.klines.at(-1).close * 0.0005) / 8)
  }
  const add = (t) => {
    const m = Math.floor(t.T / 60000) * 60
    const idx = Math.floor(+t.p / st.step)
    const rec = st.min.get(m) || new Map()
    st.min.set(m, rec)
    const cell = rec.get(idx) || [0, 0]
    rec.set(idx, cell)
    // m=true → ক্রেতা মেকার = টেকার বিক্রি (সেলার আক্রমণকারী); m=false → টেকার ক্রয়
    if (t.m) cell[1] += +t.q
    else cell[0] += +t.q
    st.lastId = Math.max(st.lastId, t.a)
  }
  if (!st.lastId) {
    // প্রথমবার: সর্বশেষ ট্রেড থেকে পেছনে হেঁটে উইন্ডোর শুরু পর্যন্ত (সর্বোচ্চ ১২ রিকোয়েস্ট)
    const since = (Math.floor(Date.now() / 60000) - BN_WINDOW_MIN + 1) * 60000
    let page = await bnGet(`/api/v3/aggTrades?symbol=${sym}&limit=1000`)
    const all = [...page]
    for (let i = 0; i < 11 && page.length && page[0].T > since; i++) {
      const from = Math.max(0, page[0].a - 1000)
      page = await bnGet(`/api/v3/aggTrades?symbol=${sym}&fromId=${from}&limit=${Math.min(1000, page[0].a - from)}`)
      if (!page.length) break
      all.unshift(...page)
    }
    st.firstMin = Math.floor(all[0].T / 60000) * 60 // এই মিনিট আংশিক
    for (const t of all) if (t.T >= since) add(t)
    st.firstMin = Math.max(st.firstMin, Math.floor(since / 1000))
  } else {
    for (let i = 0; i < 6; i++) {
      const page = await bnGet(`/api/v3/aggTrades?symbol=${sym}&fromId=${st.lastId + 1}&limit=1000`)
      for (const t of page) add(t)
      if (page.length < 1000) break
    }
  }
  const cutoff = Math.floor(Date.now() / 1000) - (BN_WINDOW_MIN + 2) * 60
  for (const k of st.min.keys()) if (k < cutoff) st.min.delete(k)
  st.at = Date.now()
}

// Kraken (keyless, পাবলিক ট্রেড): Binance আপনার সার্ভারের অঞ্চলে বন্ধ থাকলে এটাই ফলব্যাক। ট্রেডের দিক (b/s) আসল।
const KR_PAIRS = { BTC: 'XBTUSD', ETH: 'ETHUSD', LTC: 'LTCUSD', XRP: 'XRPUSD', DOGE: 'XDGUSD', SOL: 'SOLUSD' }
async function krGet(pair, since) {
  const r = await fetch(`https://api.kraken.com/0/public/Trades?pair=${pair}&since=${since}&count=1000`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`kraken ${r.status}`)
  const j = await r.json()
  if (j.error && j.error.length) throw new Error(`kraken ${String(j.error[0]).slice(0, 40)}`)
  const key = Object.keys(j.result || {}).find((k) => k !== 'last')
  return { trades: (key && j.result[key]) || [], last: String(j.result?.last || '') }
}
async function krRefresh(st) {
  const pair = KR_PAIRS[st.base]
  if (!pair) throw new Error('kraken: pair নেই')
  const first = !st.krLast
  const winStart = Date.now() - BN_WINDOW_MIN * 60000
  let since = st.krLast || String(BigInt(winStart) * 1000000n)
  const raw = []
  for (let i = 0; i < 8; i++) {
    const p = await krGet(pair, since)
    for (const t of p.trades) raw.push([+t[0], +t[1], Math.floor(+t[2]), t[3] === 'b'])
    if (p.last) since = p.last
    if (p.trades.length < 1000) break
  }
  st.krLast = since
  st.kl = st.kl || new Map()
  for (const [px, q, tm, buy] of raw) {
    const m = Math.floor(tm / 60) * 60
    const k = st.kl.get(m) || { time: m, open: px, high: px, low: px, close: px, vol: 0, takerBuy: 0 }
    st.kl.set(m, k)
    k.high = Math.max(k.high, px); k.low = Math.min(k.low, px); k.close = px
    k.vol += q
    if (buy) k.takerBuy += q
  }
  if (!st.step) {
    const rs = [...st.kl.values()].map((k) => k.high - k.low).filter((x) => x > 0).sort((a, b) => a - b)
    const last = raw.length ? raw[raw.length - 1][0] : 1
    st.step = niceStep((rs[Math.floor(rs.length / 2)] || last * 0.0005) / 8)
  }
  for (const [px, q, tm, buy] of raw) {
    const m = Math.floor(tm / 60) * 60
    const rec = st.min.get(m) || new Map()
    st.min.set(m, rec)
    const idx = Math.floor(px / st.step)
    const cell = rec.get(idx) || [0, 0]
    rec.set(idx, cell)
    if (buy) cell[0] += q; else cell[1] += q
  }
  if (first) st.firstMin = Math.floor(winStart / 60000) * 60
  const cutoff = Math.floor(Date.now() / 1000) - (BN_WINDOW_MIN + 2) * 60
  for (const k of [...st.kl.keys()]) if (k < cutoff) st.kl.delete(k)
  for (const k of [...st.min.keys()]) if (k < cutoff) st.min.delete(k)
  st.klines = [...st.kl.values()].sort((a, b) => a.time - b.time)
  if (!st.klines.length) throw new Error('kraken: ডেটা নেই')
  st.at = Date.now()
}
// আগে Binance; কখনো সফল না হলে Kraken (একবার Kraken ধরলে এই স্টেটে সেটাই)
async function fpRefresh(st) {
  if (st.src !== 'kr') {
    try { await bnRefresh(st); st.src = 'bn'; return } catch (e) {
      if (st.src === 'bn') throw e
      st.bnErr = String(e?.message || e).slice(0, 60)
    }
  }
  await krRefresh(st)
  st.src = 'kr'
}

app.post('/api/fp/crypto', auth, streamLimiter, ah(async (req, res) => {
  const base = String(req.body?.symbol || '').toUpperCase().split('/')[0]
  if (!BN_SYMS.has(base)) return res.json({ ok: false, error: 'fp_symbol' })
  const sym = `${base}USDT`
  let st = bnStates.get(sym)
  if (!st) {
    if (bnStates.size >= 15) bnStates.delete(bnStates.keys().next().value)
    st = { sym, base, min: new Map(), lastId: 0, step: 0, klines: [], at: 0, busy: null, used: Date.now(), firstMin: 0, src: '' }
    bnStates.set(sym, st)
  }
  st.used = Date.now()
  try {
    if (Date.now() - st.at > 1000) {
      st.busy = st.busy || fpRefresh(st).finally(() => { st.busy = null })
      await st.busy
    } else if (st.busy) await st.busy
  } catch (e) {
    return res.json({ ok: false, error: 'fp_down', message: `${st.bnErr ? st.bnErr + ' | ' : ''}${String(e?.message || e)}`.slice(0, 120) })
  }
  const candles = st.klines.slice(-BN_WINDOW_MIN).map((k) => {
    const rec = st.min.get(k.time)
    const partial = k.time <= st.firstMin
    const levels = rec ? [...rec.entries()].sort((a, b) => a[0] - b[0]).map(([i, v]) => [+(i * st.step).toPrecision(10), +v[0].toFixed(4), +v[1].toFixed(4)]) : []
    const buy = k.takerBuy
    const sell = Math.max(0, k.vol - k.takerBuy)
    return { time: k.time, open: k.open, high: k.high, low: k.low, close: k.close, est: false, partial: partial || !levels.length, step: st.step, levels, buy: +buy.toFixed(4), sell: +sell.toFixed(4), sent: null }
  })
  res.json({ ok: true, source: st.src === 'kr' ? 'kraken' : 'binance', step: st.step, sentNow: null, candles })
}))
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of bnStates) if (now - v.used > 120000) bnStates.delete(k)
}, 60000).unref?.()

// অ্যাপের ব্যাজের জন্য: OTC সংযোগ চালু কি না
app.post('/api/otc/status', ipLimiter, auth, otcLimiter, ah(async (req, res) => {
  if (!workerOn()) return res.json({ ok: true, worker: false })
  const st = await workerCall('/status', 'GET', null, 8000)
  const healthy = st.status === 'connected' && st.healthy !== false
  res.json({ ok: true, worker: true, status: st.status || 'unreachable', healthy, openPairs: st.openPairs ?? null, realOpen: st.realOpen ?? null, since: st.since ?? null })
}))

// ── Quotex সেশন সংরক্ষণ (Firestore, এনক্রিপ্টেড) ────────────────────
// Render ফ্রি ডিস্ক রিস্টার্টে মুছে যায়; সেশন (টোকেন+কুকি) Firestore-এ রাখলে বারবার লগইন/PIN লাগে না।
const sessKey = () => crypto.createHash('sha256').update('otc-session|' + WORKER_SECRET).digest()
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex')
function sealSession(text) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', sessKey(), iv)
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')
}
function openSession(b64) {
  const b = Buffer.from(String(b64), 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', sessKey(), b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}
const otcSessRef = () => db.collection('system').doc('otc_session')
let otcSessHash = ''
async function otcRestoreSession() {
  for (let i = 0; i < 25; i++) { // ওয়ার্কার HTTP চালু হওয়া পর্যন্ত অপেক্ষা
    const st = await workerCall('/status', 'GET', null, 4000)
    if (st.status) break
    await sleep(2000)
  }
  let data = ''
  try {
    const d = await otcSessRef().get()
    if (d.exists && d.data().blob) data = openSession(d.data().blob)
  } catch (e) { console.error('otc session restore error:', e?.message) }
  const r = await workerCall('/session', 'POST', { data }, 10000)
  otcSessHash = sha(data)
  console.log('OTC session restore:', data ? (r.ok ? 'ফেরত দেওয়া হয়েছে' : 'ব্যর্থ') : 'কিছু সংরক্ষিত ছিল না')
}
async function otcSaveSession() {
  const w = await workerCall('/session', 'GET', null, 8000)
  if (!w.ok || !w.data) return
  const h = sha(w.data)
  if (h === otcSessHash) return
  await otcSessRef().set({ blob: sealSession(w.data), at: FieldValue.serverTimestamp() })
  otcSessHash = h
}

// ── অ্যাডমিনকে জানানো: সংযোগ হলে / কাটলে / PIN লাগলে ──────────────
let otcDownSince = 0
let otcAsked = false
let otcAskedAt = 0
let otcLast = ''
let otcFails = 0
let otcConnSince = 0
async function otcMonitorTick() {
  if (!workerOn()) return
  const r = await workerCall('/status', 'GET', null, 8000)
  let cur
  if (!r.status) { if (++otcFails < 3) return; cur = 'unreachable' } else { otcFails = 0; cur = r.status }
  if (cur === 'connecting' || cur === 'starting') { // অনেকক্ষণ আটকে থাকলে সেটাও সমস্যা
    if (!otcConnSince) otcConnSince = Date.now()
    if (Date.now() - otcConnSince < 4 * 60000) return
  } else otcConnSince = 0
  const healthy = cur === 'connected' && r.healthy === true
  if (healthy) otcSaveSession().catch((e) => console.error('otc session save error:', e?.message))
  // সংযোগ "connected" দেখালেও ডেটা না এলে (জম্বি সেশন) সেটাও বন্ধ ধরা হয়
  const tokBad = /token_rejected=1|auth_ok=False/.test(`${r.error || ''} ${r.probeErr || ''}`)
  const bad = cur === 'disconnected' || cur === 'connecting' || cur === 'starting' || cur === 'no_credentials' || (cur === 'connected' && r.healthy === false && (r.probeFails || 0) >= 1)
  if (healthy) { otcDownSince = 0; otcAsked = false; otcAskedAt = 0; otcConnSince = 0 }
  else if (bad) {
    if (!otcDownSince) otcDownSince = Date.now()
    const due = !otcAsked ? Date.now() - otcDownSince > (tokBad ? 40000 : 2 * 60000) : Date.now() - otcAskedAt > 30 * 60000
    if (due) {
      otcAsked = true
      otcAskedAt = Date.now()
      const why = r.error ? `\nকারণ: ${esc(r.error)}` : (r.probeErr ? `\nকারণ: ${esc(r.probeErr)}` : '')
      const ask = `🔑 <b>OTC-র জন্য নতুন SSID লাগবে</b>\nQuotex ডেটা দিচ্ছে না — SSID-র মেয়াদ শেষ/বাতিল হয়েছে।${why}\n১) ফোনের Chrome-এ Quotex ডেমো (/en/demo-trade) খুলে লগইন থাকুন\n২) "Quotex SSID" বুকমার্ক চালান → টোকেন কপি\n৩) কপি হলে Quotex ট্যাবটা <b>বন্ধ করুন</b> (লগআউট নয়)\n৪) এখানে পাঠান:\n<code>/otcssid টোকেন</code>\n(OTC ও Quotex-রিয়েল ডেটা বন্ধ; Twelve Data-র রিয়েল মার্কেট চলছে)`
      for (const a of ADMIN_IDS) await sendA(a, ask, { reply_markup: { inline_keyboard: [[{ text: '🔑 SSID দিন', callback_data: 'ot:ssid' }]] } }).catch(() => {})
      if (AUTO.enabled) { AUTO.enabled = false; autoSave(); await autoTell('⏸ OTC/Quotex ডেটা নেই বলে অটো-ট্রেড বন্ধ রাখা হলো। নতুন SSID দিয়ে ▶️ চালু করুন।').catch(() => {}) }
    }
  }
  if (cur === 'connected' && !healthy) { if (r.healthy === false && (r.probeFails || 0) >= 1) return; if (otcLast !== 'connected') return }
  if (cur === otcLast) return
  otcLast = cur
  const msgs = {
    connected: `✅ <b>OTC লাইভ</b> (ডেটা আসা যাচাই হয়েছে)\nQuotex (${esc(r.email)}) সংযুক্ত। খোলা OTC পেয়ার: ${esc(r.openPairs)} · রিয়েল (Quotex): ${esc(r.realOpen ?? 0)}`,
    pin_required: `🔐 <b>Quotex PIN লাগবে</b>\n${esc(r.pinPrompt || 'ইমেইলে একটি কোড গেছে')}\nকোডটি এভাবে পাঠান:\n<code>/otcpin 123456</code>`,
    disconnected: `⚠️ <b>OTC বন্ধ</b> — Quotex সংযোগ/ডেটা বন্ধ, নিজে আবার চেষ্টা করছে।\nকারণ: ${esc(r.error || '—')}\n(রিয়েল মার্কেটের সিগনাল চলছে, প্রভাব নেই)`,
    no_credentials: /ডিসকানেক্ট/.test(r.error || '')
      ? '🔌 <b>OTC ডিসকানেক্ট করা আছে।</b> ইমেইল ঠিকই আছে, শুধু নতুন SSID লাগবে।\n১) Quotex ডেমো খুলে লগইন থাকুন ২) "Quotex SSID" বুকমার্ক চালিয়ে টোকেন কপি ৩) Quotex ট্যাব বন্ধ করুন (লগআউট নয়) ৪) পাঠান:\n<code>/otcssid টোকেন</code>'
      : '⚠️ <b>OTC:</b> Quotex লগইন তথ্য নেই।\n<code>/otclogin email password</code> পাঠান।',
    unreachable: '⚠️ <b>OTC ওয়ার্কার</b> সাড়া দিচ্ছে না (রিয়েল মার্কেট ঠিকঠাক চলছে)।',
  }
  if (!msgs[cur]) return
  for (const a of ADMIN_IDS) await sendA(a, msgs[cur]).catch(() => {})
}


// ══ অটো-ট্রেড অটোপাইলট (ডেমো/রিয়েল সুইচ, মার্টিংগেল ২–৫ ধাপ, কম্পাউন্ডিং প্ল্যান, সব-মার্কেট স্ক্যান) ══════════
// অ্যাডমিন মিনি অ্যাপ/বট থেকে "চালু" করলে সার্ভার নিজেই প্রতি মিনিটে (৫৪–৫৭ সেকেন্ডে) সিগনাল ইঞ্জিন + ফুটপ্রিন্ট চালিয়ে
// সেরা সিগনালে ১টি ট্রেড খোলে। একটা ট্রেড চলাকালীন নতুন ট্রেড নয়।
let ENG = null
let FPM = null
let ABR = null // ফিল্টার/প্যাটার্ন/রেজিম ব্রেন
let GBR = null // Gemini ব্রেন
Promise.all([import('./src/signalEngine.js'), import('./src/footprint.js'), import('./src/autoBrain.js'), import('./src/geminiBrain.js')])
  .then(([a, b, c, d]) => { ENG = a; FPM = b; ABR = c; GBR = d; console.log('autopilot engine loaded · brain loaded · gemini keys:', d.geminiKeys().length) })
  .catch((e) => console.error('autopilot engine NOT loaded (src/ ফাইল Dockerfile-এ COPY হয়েছে?):', e?.message))

const PLAN = { start: 10000, risk: 1, target: 10, stop: 10 } // রুলস ট্যাবের নিয়ম (শুরুর ব্যালেন্স ৳১০,০০০; ট্রেড = দিনের শুরুর ১%; দৈনিক টার্গেট/স্টপ ১০%)
const autoRef = () => db.collection('system').doc('auto_trade')
const AUTO_DEF = {
  enabled: false, mode: 'demo', tid: 0, scanAll: false, symbol: '', name: '',
  cur: 'USD', rate: 130, base: 1, step: 0, maxSteps: 5, mult: 2,
  grades: ['A', 'B', 'C'], minPayout: 88, plan: false, vb: {}, pl: {},
  lab: false, brain: true, ai: 'veto', minScore: 62, // ব্রেন-ফিল্টার চালু; Gemini: off | veto (দেরি/ব্যর্থ হলে স্কোর দেখে চলবে) | strict (দেরি/ব্যর্থ হলে ট্রেড নয়)
  fails: 0, wins: 0, losses: 0, busted: 0, net: 0, trades: 0,
}
let AUTO = { ...AUTO_DEF }
let autoJournal = [] // ট্রেড-জার্নাল (শেষ ৩০০): প্যাটার্ন/রেজিম/গ্রেড/জেমিনি অনুযায়ী জিত-হার শেখার জন্য
let autoLearn = { pat: {}, reg: {} }
const journalRef = () => db.collection('system').doc('auto_journal')
async function journalLoad() {
  try { const d = await journalRef().get(); if (d.exists) autoJournal = (d.data().items || []).slice(-300) } catch (e) { console.error('journal load', e?.message) }
  setTimeout(() => { if (ABR) autoLearn = ABR.learnFrom(autoJournal) }, 3000)
}
const journalSave = () => journalRef().set({ items: autoJournal.slice(-300), at: FieldValue.serverTimestamp() }).catch((e) => console.error('journal save', e?.message))
function statsText() {
  const J = autoJournal.filter((j) => j.res === 'win' || j.res === 'loss')
  if (!J.length) return '📊 জার্নালে এখনো ফল নেই।'
  const grp = (f) => { const m = {}; for (const j of J) { const k = f(j); if (k == null) continue; const e = (m[k] ||= { w: 0, l: 0 }); e[j.res === 'win' ? 'w' : 'l']++ } return m }
  const line = (m, min = 1) => Object.entries(m).filter(([, v]) => v.w + v.l >= min).sort((a, b) => b[1].w + b[1].l - (a[1].w + a[1].l)).slice(0, 8).map(([k, v]) => `${k}: ${v.w}জিত/${v.l}হার (${Math.round((100 * v.w) / (v.w + v.l))}%)`).join('\n')
  const w = J.filter((j) => j.res === 'win').length
  const pats = {}
  for (const j of J) for (const p of j.pats || []) { const e = (pats[p] ||= { w: 0, l: 0 }); e[j.res === 'win' ? 'w' : 'l']++ }
  return `📊 <b>জার্নাল (${J.length} ট্রেড) — জিত ${Math.round((100 * w) / J.length)}%</b>\n\n<b>গ্রেড</b>\n${esc(line(grp((j) => j.grade)))}\n\n<b>রেজিম</b>\n${esc(line(grp((j) => j.reg)))}\n\n<b>স্কোর</b>\n${esc(line(grp((j) => (j.score == null ? null : j.score >= 75 ? '৭৫+' : j.score >= 68 ? '৬৮–৭৪' : '৬২–৬৭'))))}\n\n<b>Gemini</b>\n${esc(line(grp((j) => (j.gem ? (j.gem === 'TRADE' ? 'একমত' : 'দেরি/অন্য') : 'ছিল না'))))}\n\n<b>প্যাটার্ন (≥৩ বার)</b>\n${esc(line(pats, 3) || '—')}\n\n<i>২৫+ ট্রেডের পর যে প্যাটার্নের জিত ৪২%-এর নিচে, ব্রেন তাকে নিজে বাদ দেয়।</i>`
}
// ── প্যাটার্ন ল্যাব: ৫০ বই-প্যাটার্নের আসল জিত-হার আসল Quotex ক্যান্ডেল থেকে গোনা ──
let LAB = { cells: {}, lastT: {} }
let labDirty = false
const labRef = () => db.collection('system').doc('pattern_lab')
async function labLoad() { try { const d = await labRef().get(); if (d.exists) LAB = { cells: d.data().cells || {}, lastT: d.data().lastT || {} } } catch (e) { console.error('lab load', e?.message) } }
const labSave = () => { if (!labDirty) return; labDirty = false; labRef().set({ cells: LAB.cells, lastT: LAB.lastT, at: FieldValue.serverTimestamp() }).catch((e) => console.error('lab save', e?.message)) }
setInterval(labSave, 5 * 60 * 1000).unref?.()
function labFeed(items) {
  if (!ABR || !ENG) return
  const curStart = Math.floor(Date.now() / 60000) * 60
  let added = 0
  for (const it of items || []) {
    try {
      const cs = (it.candles || []).filter((c) => ENG.candleTime(c) < curStart)
      if (cs.length < 60) continue
      const A = ABR.toArr(cs)
      const before = LAB.lastT[it.symbol] || 0
      const nl = ABR.labScan(A, before, LAB.cells)
      if (nl > before) { LAB.lastT[it.symbol] = nl; added++ }
    } catch (e) { console.error('labFeed', it.symbol, e?.message) }
  }
  if (added) labDirty = true
}
function labText() {
  const rows = Object.entries(LAB.cells).map(([k, v]) => ({ k, ...v, n: v.w + v.l })).filter((r) => r.n >= 30)
  const tot = Object.values(LAB.cells).reduce((a, v) => a + v.w + v.l, 0)
  if (!rows.length) return `📈 <b>প্যাটার্ন ল্যাব</b>\nএখনো যথেষ্ট ডেটা নেই (মোট ${tot} নমুনা)। অটো-ট্রেড চালু রাখলে প্রতি মিনিটে ডেটা জমে।`
  const V = (r) => ABR.labVerdict(r)
  const fmt = (r) => { const v = V(r); const [seq, f] = r.k.split('|'); return `${seq.replace(/G/g, '🟢').replace(/R/g, '🔴')} ${f}: ${r.w}/${r.n} = ${Math.round((100 * r.w) / r.n)}%${v.z != null ? ` (z ${v.z.toFixed(1)})` : ''}` }
  const good = rows.filter((r) => V(r).st === 'good').sort((a, b) => V(b).z - V(a).z).slice(0, 8)
  const inv = rows.filter((r) => V(r).st === 'inverse').sort((a, b) => V(a).z - V(b).z).slice(0, 5)
  const big = rows.filter((r) => r.n >= 100).sort((a, b) => b.n - a.n).slice(0, 5)
  return `📈 <b>প্যাটার্ন ল্যাব</b> — মোট ${tot} নমুনা, ${rows.length}টি ঘরে ≥৩০\n(জিত = পরের ক্যান্ডেল প্যাটার্নের দিকে গেল)\n\n<b>✔ প্রমাণিত (n≥${ABR.LAB_MIN_N}, z≥3, ≥৫৪%)</b>\n${esc(good.map(fmt).join('\n') || 'এখনো কোনোটি নয়')}\n\n<b>⚠️ উল্টো কাজ করছে (z≤−3) — ব্রেন বাদ দেয়</b>\n${esc(inv.map(fmt).join('\n') || 'নেই')}\n\n<b>সবচেয়ে বেশি নমুনা</b>\n${esc(big.map(fmt).join('\n') || '—')}\n\n<i>আকার: S ছোট/M মাঝারি/L বড় বডি · ট্রেন্ড: W একদিকে/A উল্টো/F সমতল। অনেক ঘর পরীক্ষা হয়, তাই কেবল z≥৩ ধরা হয়।</i>`
}
let autoOpen = null // { tid, step, amt, cur, dir, symbol, name, grade, at, mode, plan, payout }
let autoLoaded = false
const autoLog = []
const alog = (msg) => { autoLog.push({ t: Date.now(), msg: String(msg).slice(0, 200) }); if (autoLog.length > 40) autoLog.shift() }
const r2 = (n) => Math.round(n * 100) / 100
const dhakaDay = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10)

// কম্পাউন্ডিং এখন Quotex-এর আসল ব্যালেন্সের উপর চলে (ডেমো/রিয়েল/টুর্নামেন্ট — যে মোডে আছেন সেটার)।
// হিসাব মোড-ভিত্তিক আলাদা রাখা: দিনের শুরুর ব্যালেন্স, আজকের প্ল্যান-ট্রেডের লাভ/লস, লক।
// কম্পাউন্ডিং বন্ধ/চালু বা সাধারণ মোডে ট্রেড করলে এটা রিসেট হয় না; শুধু "হিসাব রিসেট (প্ল্যান)" চাপলে নতুন।
const realBalOf = (mode) => (lastBal[mode] != null && Number.isFinite(Number(lastBal[mode])) ? Number(lastBal[mode]) : null)
function vbGet(mode = AUTO.mode) {
  if (!AUTO.pl) AUTO.pl = {}
  const today = dhakaDay(), bal = realBalOf(mode)
  let p = AUTO.pl[mode]
  if (p && p.cur !== AUTO.cur) { delete AUTO.pl[mode]; p = null } // অন্য মুদ্রার অ্যাকাউন্ট = নতুন হিসাব
  if (!p) {
    if (bal == null) return { unknown: true, ref: 1, dayStart: 0, pnl: 0, wins: 0, losses: 0, lockDate: '' }
    p = AUTO.pl[mode] = { ref: bal, dayStart: bal, date: today, lockDate: '', pnl: 0, wins: 0, losses: 0, cur: AUTO.cur }
  }
  if (p.date !== today && bal != null) { p.dayStart = bal; p.date = today; p.pnl = 0; p.wins = 0; p.losses = 0 } // নতুন দিন: আজকের শুরু = Quotex-এর এখনকার ব্যালেন্স; লক নিজে থেকে খুলে যায়
  return p
}
async function planRefresh(mode = AUTO.mode, force = false) {
  const p = AUTO.pl?.[mode]
  const stale = !p || p.date !== dhakaDay()
  if (!force && lastBal[mode] != null && !stale) return
  const r = await workerCall('/balances', 'GET', null, 6000)
  if (!r.ok) return
  let v = mode === 'demo' ? r.demo : mode === 'real' ? r.real : null
  if (mode === 'tournament') {
    const t = r.tournaments || {}
    const id = AUTO.tid || Math.max(0, ...Object.keys(t).map(Number))
    v = t[String(id)]
  }
  if (v != null && Number.isFinite(Number(v))) lastBal[mode] = Number(v)
}
const planLocked = () => AUTO.plan && vbGet().lockDate === dhakaDay()
// এখনকার ট্রেডের অঙ্ক = নির্বাচিত শুরুর অঙ্ক × ২^ধাপ (১→২→৪→৮→১৬) — ডলার বা টাকায়, যেটা সিলেক্ট করা। কম্পাউন্ডিং চালু থাকলে শুরুর অঙ্ক
// দিনের শুরুর প্ল্যান-ব্যালেন্সের সাথে বাড়ে (প্রথম দিন হুবহু নির্বাচিত অঙ্ক)। Quotex ডলারে চলে, তাই টাকাকে ডলারে রূপান্তর (দাম নিজে ঠিক করা)।
let autoOpenFails = 0, autoOpenFailTold = 0
let vetoCount = 0, vetoTold = Date.now(), vetoLast = ''
function stakeNow() {
  let nominal = AUTO.base * Math.pow(AUTO.mult, AUTO.step)
  if (AUTO.plan) { const p = vbGet(); if (!p.unknown && p.ref > 0) nominal *= p.dayStart / p.ref }
  const bdt = AUTO.cur === 'BDT'
  let amt = bdt ? Math.round(nominal) : r2(nominal)
  const min = bdt ? 100 : 1
  let clamped = false
  if (amt < min) { amt = min; clamped = true }
  return { amt, clamped }
}
// ══ সীমা (ডেমো/টুর্নামেন্ট/রিয়েল একই নিয়মে) ══
const REAL_BASE_MAX = Number(process.env.REAL_BASE_MAX) || 4 // রিয়েলে শুরুর অঙ্ক সর্বোচ্চ ($; BDT হলে ×১৩০)
const REAL_TRADE_MAX = Number(process.env.REAL_TRADE_MAX) || 50 // রিয়েলে একটি ট্রেডের সর্বোচ্চ ($)
const FREE_TRADE_MAX = Number(process.env.TRADE_MAX_AMOUNT) || 1000 // ডেমো/টুর্নামেন্টে একটি ট্রেডের সর্বোচ্চ ($)
const capMax = (mode = AUTO.mode, cur = AUTO.cur) => (mode === 'real' ? REAL_TRADE_MAX : FREE_TRADE_MAX) * (cur === 'BDT' ? 130 : 1)
const baseMaxFor = (mode = AUTO.mode, cur = AUTO.cur) => (mode === 'real' ? REAL_BASE_MAX : FREE_TRADE_MAX) * (cur === 'BDT' ? 130 : 1)
// শেষ ধাপের অঙ্ক সীমার মধ্যে কি না (কম্পাউন্ডিং ছাড়া)
function capErr(base, steps, mode = AUTO.mode, cur = AUTO.cur) {
  const sym = cur === 'BDT' ? '৳' : '$'
  const last = base * Math.pow(AUTO.mult || 2, steps - 1)
  const cap = capMax(mode, cur)
  if (last > cap) {
    let okBase = base
    while (okBase > 1 && okBase * Math.pow(AUTO.mult || 2, steps - 1) > cap) okBase = Math.floor(okBase / 2)
    return `${steps} ধাপে শেষ ট্রেড ${sym}${Math.round(last)} হয়ে যায় — সীমা ${sym}${Math.round(cap)}। শুরুর অঙ্ক সর্বোচ্চ ${sym}${Math.max(okBase, 1)} দিন অথবা ধাপ কমান`
  }
  return null
}
const modeLabel = (m = AUTO.mode) => (m === 'real' ? '💰 রিয়েল' : m === 'tournament' ? '🏆 টুর্নামেন্ট' : '🧪 ডেমো')
const curSym = (c = AUTO.cur) => (c === 'BDT' ? '৳' : '$')
const fmtAmt = (n, c = AUTO.cur) => (c === 'BDT' ? String(Math.round(n)) : String(r2(n)))
const toBdt = (x, c) => (c === 'BDT' ? x : x * AUTO.rate) // কম্পাউন্ডিং ভার্চুয়াল ব্যাংক টাকায়
const amtText = (amt, c = AUTO.cur) => `${curSym(c)}${fmtAmt(amt, c)}`

async function autoLoad() {
  if (autoLoaded) return
  autoLoaded = true
  journalLoad()
  labLoad()
  try {
    const d = await autoRef().get()
    if (d.exists) {
      const { at, minGrade, ...rest } = d.data()
      AUTO = { ...AUTO_DEF, ...rest, enabled: false, mode: 'demo' } // রিস্টার্টে সবসময় বন্ধ + ডেমো
      if (AUTO.rate === 122) AUTO.rate = 130
      if (!Array.isArray(AUTO.grades) || !AUTO.grades.length) AUTO.grades = ['A', 'B', 'C']
      if (rest.mode === 'real') AUTO = { ...AUTO, step: 0, wins: 0, losses: 0, busted: 0, net: 0, trades: 0, fails: 0 }
    }
  } catch (e) { console.error('auto load error:', e?.message) }
}
const autoSave = () => autoRef().set({ ...AUTO, at: FieldValue.serverTimestamp() }).catch((e) => console.error('auto save error:', e?.message))
const autoTell = async (t, extra = {}) => { for (const a of ADMIN_IDS) await sendA(a, t, extra).catch(() => {}) }
const autoKbLazy = () => ({ reply_markup: autoKb() })
const WL_REAL = 'EURUSD AUDJPY EURJPY EURAUD EURGBP GBPUSD AUDUSD GBPJPY USDCAD USDJPY CADJPY EURCAD GBPAUD GBPCAD USDCHF AUDCAD AUDCHF CHFJPY EURCHF GBPCHF'.split(' ')
const WL_OTC = 'GBPNZD NZDUSD AUDNZD USDNGN USDIDR USDPKR USDBDT NZDCAD NZDJPY USDBRL CADCHF EURNZD NZDCHF USDARS USDCOP USDDZD USDEGP USDINR USDMXN USDPHP USDZAR'.split(' ')
const WL = new Set([...WL_REAL, ...WL_OTC.map((k) => k + '_OTC')])
const CRYPTO_NAMES = new Set(['BITCOINCASH', 'BITCOIN', 'ETHEREUMCLASSIC', 'CHAINLINK', 'SOLANA', 'TONCOIN', 'RIPPLE', 'AVALANCHE', 'POLKADOT', 'LITECOIN', 'ETHEREUM', 'DASH', 'COSMOS'])
const cryptoOk = (name, otc) => !!otc && CRYPTO_NAMES.has(String(name || '').replace(/\(.*?\)/g, '').replace(/[^A-Za-z]/g, '').toUpperCase())
const wlOk = (symbol, otc, name) => cryptoOk(name, otc) || WL.has(String(symbol || '').replace(/_otc$/i, '').replace(/[^A-Za-z]/g, '').toUpperCase() + (otc ? '_OTC' : ''))
const gradeRank = { A: 3, B: 2, C: 1 }
let scanInfo = { ready: 0, want: 0 }
const lastBal = { demo: null, real: null, tournament: null } // Quotex-এর শেষ জানা ব্যালেন্স ($)
const autoState = () => {
  const st = stakeNow()
  const v = AUTO.plan ? vbGet() : null
  if (AUTO.plan && v.unknown) planRefresh().catch(() => {})
  return {
    ok: true, enabled: AUTO.enabled, mode: AUTO.mode, tid: AUTO.tid, scanAll: AUTO.scanAll, symbol: AUTO.symbol, name: AUTO.name,
    cur: AUTO.cur, rate: AUTO.rate, base: AUTO.base, grades: AUTO.grades, minPayout: AUTO.minPayout, plan: AUTO.plan,
    nextAmt: st.amt, clamped: st.clamped, step: AUTO.step + 1, maxSteps: AUTO.maxSteps,
    open: autoOpen ? { dir: autoOpen.dir, amt: autoOpen.amt, cur: autoOpen.cur, symbol: autoOpen.name || autoOpen.symbol, mode: autoOpen.mode } : null,
    wins: AUTO.wins, losses: AUTO.losses, busted: AUTO.busted, net: AUTO.net, trades: AUTO.trades, engine: !!ENG,
    vb: v && !v.unknown ? { balance: realBalOf(AUTO.mode), dayStart: r2(v.dayStart), profit: r2(v.pnl), target: r2((v.dayStart * PLAN.target) / 100), locked: v.lockDate === dhakaDay(), cur: AUTO.cur } : null,
    lab: AUTO.lab, brain: AUTO.brain, ai: AUTO.ai, minScore: AUTO.minScore, gemKeys: GBR ? GBR.geminiKeys().length : 0, gemStat: GBR ? GBR.lastStat : null, journal: autoJournal.length,
    scan: scanInfo, bal: lastBal,
    log: autoLog.slice(-12).reverse(),
  }
}

// ইঞ্জিনের মতোই: ইতিহাসের শেষ ক্যান্ডেলে লাইভ ক্যান্ডেল মেশানো (একক-মার্কেট মোড)
function mergeLiveSrv(arr, c) {
  if (!c || !arr || !arr.length) return arr
  const last = arr[arr.length - 1]
  const lt = ENG.candleTime(last)
  const mk = (o) => ({ time: c.time, ...o })
  if (lt === c.time) return [...arr.slice(0, -1), mk({ open: last.open, high: Math.max(+last.high, c.high), low: Math.min(+last.low, c.low), close: c.close })]
  if (lt === c.time - 60) return [...arr, mk({ open: c.open, high: c.high, low: c.low, close: c.close })]
  return arr
}

// একটা মার্কেট বিশ্লেষণ → প্রার্থী (বা বাদ পড়ার কারণ)
function evalItem(it, nowS) {
  if (!wlOk(it.symbol, it.otc, it.name)) return { skip: 'wl' }
  if (it.age == null || it.age > 12) return { skip: 'stale' }
  if (it.payout == null || it.payout < AUTO.minPayout) return { skip: 'payout' }
  const candles = it.candles || []
  const curStart = Math.floor(nowS / 60) * 60
  const usePre = nowS % 60 >= 50 && candles.length && ENG.candleTime(candles[candles.length - 1]) === curStart
  const closed = usePre ? candles : ENG.closedCandles(candles)
  if (closed.length < ENG.MIN_CANDLES) return { skip: 'few' }
  const lowest = ['C', 'B', 'A'].find((g) => AUTO.grades.includes(g)) || 'C'
  const res = ENG.runSignalEngine(closed, { minGrade: lowest, raw: usePre })
  if (!res.direction && res.reason === 'stale') return { skip: 'stale' }
  // তাজা-ডেটা পাহারা: সিগনাল অবশ্যই ঠিক পরের মিনিটের ক্যান্ডেলের জন্য হতে হবে (ডেটা পিছিয়ে থাকলে ট্রেড নয়)
  if (res.direction && Math.abs(res.entryTime - (curStart + 60)) > 1) return { skip: 'stale' }
  if (!res.direction) return { skip: 'nosig', reason: res.reason }
  const grade = res.grade || 'C'
  if (!AUTO.grades.includes(grade)) return { skip: 'grade', dir: res.direction, grade }
  const fp = it.fp
  const an = fp?.candles?.length ? FPM.analyzeFootprint({ source: 'ticks', align: true, step: fp.step, candles: fp.candles }, { nowMs: Date.now() }) : null
  const sp = FPM.fpSupport(an, res.direction)
  if (!sp.ok) return { skip: 'fp', dir: res.direction, grade, why: sp.why }
  let br = null
  if (AUTO.brain && ABR) {
    const ig = ABR.integrity(closed, curStart)
    if (!ig.ok) return { skip: 'brain', why: 'integrity:' + ig.why }
    br = ABR.evaluate(closed, res, sp, { minScore: AUTO.minScore, learn: autoLearn, lab: LAB.cells, forming: usePre, stab: (cs) => ENG.runSignalEngine(cs, { minGrade: lowest, raw: usePre }) })
    if (!br.pass) return { skip: 'brain', why: br.veto.length ? br.veto.join(',') : `score ${br.score}<${br.minScore}`, dir: res.direction }
  }
  return { ok: true, it, res, grade, sp, br, conf: res.confidence || 0, usePre, curStart, closedLast: closed[closed.length - 1] }
}

let apLastMin = 0
const gemCtx = (cand) => {
  const br = cand.br
  return {
    market: cand.it.name || cand.it.symbol, otc: !!cand.it.otc, payout: cand.it.payout,
    engine_direction: cand.res.direction, engine_confidence: cand.conf,
    filter: br ? { score: br.score, regime: br.regime, trend_1m_5m_15m: [br.trend.m1, br.trend.m5, br.trend.m15], rsi: br.rsi, momentum: br.mom, patterns_support: br.pats.support.slice(0, 5), patterns_oppose: br.pats.oppose.slice(0, 5), stable_if_close_moves: br.stab ? !br.stab.flip : null } : null,
    footprint: `${cand.sp.hit}/${cand.sp.n}`,
    last8_ohlc: br?.lastCandles || null,
  }
}
let preGem = null // { min, sym, dir, p: Promise }
let preMin = 0
// ৫০ সেকেন্ডেই সেরা প্রার্থীকে Gemini-র কাছে পাঠানো — ৫৪ সেকেন্ডে সিদ্ধান্তের সময় উত্তর তৈরি থাকে (কোনো অপেক্ষা নয়)
async function autoPre(minStart) {
  try {
    const col = await autoCollect(true)
    if (!col || !col.cands.length) return
    const c = col.cands[0]
    preGem = { min: minStart, sym: c.it.symbol, dir: c.res.direction, p: GBR.reviewSignal(gemCtx(c), 3800) }
  } catch (e) { console.error('autoPre', e?.message) }
}

let autoDownCount = 0, autoDownTold = 0
// অটো চালু কিন্তু ডেটা আসছে না (SSID শেষ/ওয়ার্কার বন্ধ) — লগে চুপ না থেকে টেলিগ্রামে জানাও (৩০ মিনিটে একবার)
function autoDownNote(err) {
  if (!AUTO.enabled) return
  autoDownCount++
  if (autoDownCount >= 3 && Date.now() - autoDownTold > 30 * 60000) {
    autoDownTold = Date.now()
    const ssid = /otc_down|not_connected|disconnected|no_cred/.test(String(err))
    for (const a of ADMIN_IDS) sendA(a, `⚠️ <b>অটো-ট্রেড চালু, কিন্তু ${autoDownCount} মিনিট ধরে Quotex ডেটা আসছে না</b> (${esc(err)})\nট্রেড হচ্ছে না।${ssid ? '\nSSID-র মেয়াদ শেষ বা ওয়ার্কার বন্ধ হতে পারে — নতুন SSID দিন।' : ''}`, { reply_markup: { inline_keyboard: [[{ text: '🔑 SSID দিন', callback_data: 'ot:ssid' }, { text: '📡 OTC স্ট্যাটাস', callback_data: 'ot:st' }]] } }).catch(() => {})
  }
}
async function autoCollect(quiet) {
  const L = quiet ? () => {} : alog
  let items = []
  if (AUTO.scanAll) {
    const sw = await workerCall(`/scan?n=150&fp=12`, 'GET', null, 9000)
    if (!sw.ok) { L(`স্ক্যান ব্যর্থ (${sw.error || 'otc_down'})`); autoDownNote(sw.error || 'otc_down'); return null }
    autoDownCount = 0
    scanInfo = { ready: sw.ready, want: sw.want }
    items = sw.items || []
    if (!items.length) { L(`স্ক্যানার গরম হচ্ছে (${sw.ready}/${sw.want}) — ৫–৬ মিনিট লাগতে পারে`); return null }
  } else {
    const sym = AUTO.symbol
    const [cw, sw, yw] = await Promise.all([
      workerCall(`/candles?symbol=${encodeURIComponent(sym)}&limit=150&fresh=1`, 'GET', null, 9000),
      workerCall(`/stream?symbol=${encodeURIComponent(sym)}&fp=1&n=12`, 'GET', null, 9000),
      workerCall('/symbols', 'GET', null, 6000),
    ])
    if (!cw.ok || !cw.candles?.length) { L(`ক্যান্ডেল আনা যায়নি (${cw.error || 'otc_down'})`); autoDownNote(cw.error || 'otc_down'); return null }
    autoDownCount = 0
    const meta = (yw.symbols || []).find((x) => x.symbol === sym) || {}
    items = [{ symbol: sym, name: AUTO.name || sym, payout: meta.payout ?? null, otc: sym.endsWith('_otc'), age: sw.ok ? sw.age : null, candles: sw.ok && sw.candle ? mergeLiveSrv(cw.candles, sw.candle) : cw.candles, fp: sw.ok ? sw.fp : null }]
  }
  const t0 = Date.now()
  if (!quiet) setTimeout(() => labFeed(items), 0) // ল্যাব ডেটা জমানো — প্রার্থী থাকুক বা না থাকুক
  const cnt = { wl: 0, stale: 0, payout: 0, few: 0, nosig: 0, grade: 0, fp: 0, brain: 0 }
  const brainWhy = {}
  const cands = []
  for (const it of items) {
    let e
    try { e = evalItem(it, Date.now() / 1000) } catch (err) { e = { skip: 'few' }; console.error('evalItem', it.symbol, err?.message) }
    if (e.ok) cands.push(e)
    else { cnt[e.skip] = (cnt[e.skip] || 0) + 1; if (e.skip === 'brain') { const k = String(e.why || '').split(':')[0].split(' ')[0]; brainWhy[k] = (brainWhy[k] || 0) + 1 } }
  }
  const nOtc = items.filter((x) => x.otc).length
  const summary = `${items.length}${AUTO.scanAll && scanInfo.want ? "/" + scanInfo.want : ""} মার্কেট (রিয়েল ${items.length - nOtc} · OTC ${nOtc}) · সিগনাল ${cands.length + cnt.grade + cnt.fp + cnt.brain} · ফুটপ্রিন্ট মিলল ${cands.length + cnt.brain}${AUTO.brain ? ` · ফিল্টার পাশ ${cands.length}${cnt.brain ? ' (বাদ ' + cnt.brain + ': ' + Object.entries(brainWhy).map(([k, v]) => k + v).join(' ') + ')' : ''}` : ''}${cnt.payout ? ` · পেআউট<${AUTO.minPayout}%: ${cnt.payout}` : ''}${cnt.stale ? ` · ডেটা পুরোনো: ${cnt.stale}` : ''}`
  if (!cands.length) {
    const one = items.length === 1 ? items[0] : null
    L(`${summary} → ট্রেড নয়${one ? ' (' + (one.payout != null && one.payout < AUTO.minPayout ? `পেআউট ${one.payout}% < ${AUTO.minPayout}%` : 'সিগনাল/ফুটপ্রিন্ট মেলেনি') + ')' : ''}`)
    return null
  }
  // সবচেয়ে শক্তিশালী: ব্রেন-স্কোর → গ্রেড → কনফিডেন্স → ফুটপ্রিন্ট মিল → পেআউট
  cands.sort((x, y) => (y.br?.score || 0) - (x.br?.score || 0) || gradeRank[y.grade] - gradeRank[x.grade] || y.conf - x.conf || y.sp.hit - x.sp.hit || (y.it.payout || 0) - (x.it.payout || 0))
  return { cands, summary, t0, items }
}

async function autoPilot() {
  if (!AUTO.enabled || !workerOn()) return
  const nowS = Date.now() / 1000
  const sec = nowS % 60
  const minStart = Math.floor(nowS / 60) * 60
  if (sec >= 50.2 && sec < 53.5 && preMin !== minStart && AUTO.ai !== 'off' && GBR && GBR.geminiKeys().length && !autoOpen && ENG && FPM && !planLocked() && (AUTO.scanAll || AUTO.symbol)) { preMin = minStart; autoPre(minStart); return }
  if (sec < 54 || sec >= 57.5 || apLastMin === minStart) return
  apLastMin = minStart
  if (!ENG || !FPM) { alog('ইঞ্জিন লোড হয়নি — Dockerfile আপডেট করুন'); return }
  if (autoOpen) { alog('আগের ট্রেড চলছে — এই মিনিট বাদ'); return }
  if (AUTO.plan) { await planRefresh().catch(() => {}); if (vbGet().unknown) { alog('Quotex ব্যালেন্স পড়া যায়নি — কম্পাউন্ডিং ট্রেড বাদ'); return } }
  if (planLocked()) { alog('🔒 আজকের লক — কাল (ঢাকার সময়) খুলবে'); return }
  if (!AUTO.scanAll && !AUTO.symbol) { alog('মার্কেট বাছা নেই'); return }

  const col = await autoCollect(false)
  if (!col) return
  const { cands, summary, t0 } = col
  const useAi = AUTO.ai !== 'off' && GBR && GBR.geminiKeys().length > 0
  let best = null, gem = null, gemNote = ''
  for (const cand of cands.slice(0, 2)) { // সর্বোচ্চ ২টি প্রার্থী Gemini-কে দেখানো (সময় থাকলে)
    if (!useAi) { best = cand; break }
    const secNow = (Date.now() / 1000) % 60
    if (secNow >= 57.2 || secNow < 50) { gemNote = 'Gemini-র সময় নেই'; if (AUTO.ai === 'strict') continue; best = cand; break }
    const left = Math.max(900, Math.min(GBR.BUDGET_MS, (58.2 - secNow) * 1000))
    let gp
    if (preGem && preGem.min === minStart && preGem.sym === cand.it.symbol && preGem.dir === cand.res.direction) gp = preGem.p // আগেই চেয়ে রাখা উত্তর
    else gp = GBR.reviewSignal(gemCtx(cand), left)
    const g = await Promise.race([gp, new Promise((r) => setTimeout(() => r({ ok: false, err: 'timeout' }), left))])
    if (!g.ok) {
      gemNote = `Gemini ${g.err === 'timeout' ? 'দেরি করেছে' : g.err === 'no_keys' ? 'key নেই' : 'ব্যর্থ (' + g.err + ')'}`
      if (AUTO.ai === 'strict') { alog(`${gemNote} — কড়া মোড, ট্রেড নয়`); continue }
      best = cand; break // veto মোড: Gemini না পেলে স্থানীয় ফিল্টারের স্কোরেই
    }
    const agree = g.verdict === 'TRADE' && (!g.direction || g.direction === cand.res.direction)
    cand.gem = g
    if (agree || AUTO.ai === 'note') { best = cand; gem = g; break } // note মোড: Gemini শুধু মতামত দেয়, ট্রেড আটকায় না
    alog(`🧠 Gemini আপত্তি: ${cand.it.name} ${cand.res.direction} — ${g.direction && g.direction !== cand.res.direction ? 'উল্টো দিক বলেছে' : 'SKIP'} (${g.reason})`)
    gem = g // শেষ আপত্তিটা মনে রাখা
  }
  if (!best) { alog(`${summary} → ট্রেড নয় (${gemNote || 'Gemini সম্মত হয়নি'})`); if (gem) { vetoCount++; vetoLast = `${cands[0].it.name} ${cands[0].res.direction} — ${gem.reason || '—'}`; if (Date.now() - vetoTold > 60 * 60000) { const n = vetoCount; vetoCount = 0; vetoTold = Date.now(); await autoTell(`🧠 <b>Gemini গত ঘণ্টায় ${n}টি ট্রেড আটকেছে</b> (প্রতিটির আলাদা মেসেজ বন্ধ)\nশেষটি: ${esc(vetoLast)}\nবেশি আটকালে 🧠 Gemini বাটনে ‘পরামর্শ’ মোড দিন।`).catch(() => {}) } }; return }
  const it = best.it
  const dir = best.res.direction === 'CALL' ? 'call' : 'put'
  const stake = stakeNow(it.payout)
  const knownBal = lastBal[AUTO.mode]
  if ((AUTO.mode === 'tournament' || AUTO.mode === 'real') && knownBal != null && stake.amt > knownBal) { alog(`ব্যালেন্স কম: ${amtText(stake.amt)} > ${amtText(knownBal)} — ট্রেড বাদ`); return }
  if (stake.amt > capMax()) { // সব মোডে একই নিয়ম: সীমা ছাড়ালে চুপচাপ আটকে না থেকে অটো বন্ধ + জানানো
    AUTO.enabled = false; autoSave?.()
    alog(`সীমা: ${amtText(stake.amt)} > ${amtText(capMax())} — অটো বন্ধ`)
    autoTell(`🛑 <b>অটো বন্ধ হয়েছে</b>\nপরের ট্রেড ${amtText(stake.amt)} (ধাপ ${AUTO.step + 1}/${AUTO.maxSteps}) — ${modeLabel()} মোডের সীমা ${amtText(capMax())} ছাড়িয়ে গেছে।\nশুরুর অঙ্ক কমান বা ধাপ কমান, তারপর ▶️ চালু করুন।`).catch(() => {})
    return
  }
  const entry = minStart + 60 // সবসময় ঠিক পরের ক্যান্ডেলের শুরু (দেরি/আগে নয়)
  const secAfter = (Date.now() / 1000) % 60
  if (secAfter >= 58.8 && secAfter < 59.99) { alog('সিদ্ধান্তে দেরি হয়ে গেছে — এন্ট্রি মিস, ট্রেড নয়'); return }
  const tid = 'a' + Date.now().toString(36)
  const sigAt = Date.now() / 1000
  const r = await workerCall('/trade', 'POST', { tid, symbol: it.symbol, dir, amount: stake.amt, cur: AUTO.cur, entry, mode: AUTO.mode, tournamentId: AUTO.tid, minPayout: AUTO.minPayout }, 10000)
  if (!r.ok) {
    const er = r.error || 'worker_err'
    alog(`ট্রেড খোলা যায়নি: ${er}`)
    if (er === 'bad_amount') { // সীমা/অঙ্ক সমস্যা আবার চেষ্টা করলে ঠিক হবে না — থামিয়ে জানাও
      AUTO.enabled = false; autoSave?.()
      autoTell(`🛑 <b>অটো বন্ধ</b> — ওয়ার্কার ${amtText(stake.amt)} অঙ্ক নেয়নি (bad_amount)।\nRender-এ ওয়ার্কারের TRADE_MAX_AMOUNT / REAL_TRADE_MAX দেখুন অথবা শুরুর অঙ্ক কমান।`).catch(() => {})
    } else {
      autoOpenFails = (autoOpenFails || 0) + 1
      if (autoOpenFails >= 3 && Date.now() - (autoOpenFailTold || 0) > 30 * 60000) {
        autoOpenFailTold = Date.now()
        autoTell(`⚠️ <b>ট্রেড খোলা যাচ্ছে না</b> (${autoOpenFails} বার পরপর): ${esc(er)}\nঅটো চালু আছে, চেষ্টা চলছে। বারবার হলে OTC স্ট্যাটাস/SSID দেখুন।`).catch(() => {})
      }
    }
    return
  }
  autoOpenFails = 0
  const cl = best.closedLast || {}
  const br = best.br
  autoOpen = {
    tid, step: AUTO.step, amt: stake.amt, cur: AUTO.cur, dir, symbol: it.symbol, name: it.name, grade: best.grade, at: Date.now(), mode: AUTO.mode, plan: AUTO.plan, payout: it.payout,
    jr: { // জার্নাল + টাইমিং রেকর্ড
      sym: it.symbol, name: it.name, otc: !!it.otc, dir: best.res.direction, grade: best.grade, score: br?.score ?? null, reg: br?.regime || null,
      pats: br?.pats?.support || [], opp: br?.pats?.oppose || [], tr: br ? [br.trend.m1, br.trend.m5, br.trend.m15] : null, fp: `${best.sp.hit}/${best.sp.n}`,
      gem: best.gem?.ok ? best.gem.verdict : null, gemDir: best.gem?.direction || null, gemReason: best.gem?.reason || null,
      step: AUTO.step + 1, amt: stake.amt, cur: AUTO.cur, mode: AUTO.mode,
      sigAt: Math.round(sigAt * 1000) / 1000, entryExp: entry, candleOpenT: cl.time ?? null, candleO: cl.open ?? null, candleC: cl.close ?? null, usedForming: !!best.usePre,
      lastCandles: br?.lastCandles || null,
    },
  }
  const dt = Date.now() - t0
  alog(`${summary} → ${it.name} ${best.res.direction} ${best.grade}+ (ফুটপ্রিন্ট ${best.sp.hit}/${best.sp.n}${br ? ', স্কোর ' + br.score : ''}, পেআউট ${it.payout}%) · ${amtText(stake.amt)} · বিশ্লেষণ ${dt}ms`)
  const TRB = { 1: '▲', '-1': '▼', 0: '—' }
  autoTell(`🤖 <b>${modeLabel()} ট্রেড</b>${AUTO.scanAll ? ' · সেরা সিগনাল' : ''}\n${esc(it.name)} · ${dir === 'call' ? '▲ CALL' : '▼ PUT'} · গ্রেড ${esc(best.grade)}+ · ফুটপ্রিন্ট ${best.sp.hit}/${best.sp.n} ✅ · পেআউট ${esc(it.payout)}%\nঅঙ্ক: ${esc(amtText(stake.amt))}${stake.clamped ? ' (ন্যূনতম)' : ''} (ধাপ ${AUTO.step + 1}/${AUTO.maxSteps})${br ? `\n🛡 স্কোর ${br.score}/১০০ · ${esc(br.regime)} · ট্রেন্ড ১মি${TRB[br.trend.m1]} ৫মি${TRB[br.trend.m5]} ১৫মি${TRB[br.trend.m15]}${br.pats.support.length ? '\n📐 ' + esc(br.pats.support.slice(0, 3).join(', ')) : ''}` : ''}${best.gem?.ok ? `\n🧠 Gemini: ${best.gem.verdict === 'TRADE' ? '✅ একমত' : '⚠️'} (${best.gem.confidence}%) — ${esc(best.gem.reason)}` : gemNote ? `\n🧠 ${esc(gemNote)} — ${AUTO.ai === 'strict' ? '' : 'স্থানীয় ফিল্টারে চলল'}` : ''}${AUTO.scanAll ? `\n${esc(summary)}` : ''}`)
}
setInterval(() => { if (AUTO.enabled && GBR && AUTO.ai !== 'off') GBR.warm() }, 150000).unref?.()
let labLastMin = 0
// শুধু-ডেটা মোড: ট্রেড ছাড়াই প্রতি মিনিটে সব মার্কেটের ক্যান্ডেল থেকে প্যাটার্ন-ল্যাব জমানো
async function labPilot() {
  if (!AUTO.lab || AUTO.enabled || !workerOn() || !ABR || !ENG) return
  const nowS = Date.now() / 1000, sec = nowS % 60, minStart = Math.floor(nowS / 60) * 60
  if (sec < 5 || sec >= 20 || labLastMin === minStart) return
  labLastMin = minStart
  workerCall('/scan_cfg', 'POST', { on: true, min: AUTO.minPayout }, 6000).then((r) => { if (r.ok) scanInfo = { ready: r.ready, want: r.want } }).catch(() => {})
  const sw = await workerCall('/scan?n=150&fp=12', 'GET', null, 9000)
  if (sw.ok) labFeed(sw.items || [])
}
setInterval(() => labPilot().catch((e) => console.error('labPilot', e?.message)), 1000).unref?.()
setInterval(() => autoPilot().catch((e) => console.error('autopilot error:', e?.message)), 500).unref?.()
// ওয়ার্কারের স্ক্যানার জাগিয়ে রাখা (৩ মিনিট সাড়া না পেলে ও নিজে বন্ধ হয়)
setInterval(() => {
  if (!workerOn()) return
  const on = AUTO.enabled && AUTO.scanAll
  if (on || scanInfo.want) workerCall('/scan_cfg', 'POST', { on, min: AUTO.minPayout }, 6000).then((r) => { if (r.ok) scanInfo = { ready: r.ready, want: r.want } }).catch(() => {})
}, 15000).unref?.()

async function autoApply(b) {
  await autoLoad()
  if (b.symbol !== undefined) {
    const sy = String(b.symbol || '').trim()
    if (sy && !/^[A-Za-z0-9_#./\-]{2,32}$/.test(sy)) return { err: 'মার্কেট ঠিক নেই' }
    if (sy && !wlOk(sy, /_otc$/i.test(sy), b.name)) return { err: 'এই মার্কেট অটো-ট্রেড তালিকায় নেই (৪১ ফরেক্স + ১৫ ক্রিপ্টো OTC)' }
    if (sy && sy !== AUTO.symbol) { AUTO.symbol = sy; AUTO.name = String(b.name || sy).slice(0, 40) } // মার্টিংগেল ধাপ মার্কেট বদলালেও থাকে
  }
  if (b.cur !== undefined) {
    const c = b.cur === 'BDT' ? 'BDT' : 'USD'
    if (c !== AUTO.cur) {
      if (autoOpen) return { err: 'ট্রেড চলছে — শেষ হলে বদলান' }
      AUTO.cur = c
      AUTO.base = c === 'BDT' ? 100 : 1
      AUTO = { ...AUTO, wins: 0, losses: 0, busted: 0, net: 0, trades: 0, fails: 0 }; lastBal.demo = null; lastBal.real = null; lastBal.tournament = null // মুদ্রা বদলালে হিসাব নতুন
      AUTO.step = 0
    }
  }
  if (b.rate !== undefined) {
    const n = Number(b.rate)
    if (!(n >= 80 && n <= 200)) return { err: 'ডলারের দাম ৮০–২০০ টাকার মধ্যে দিন' }
    AUTO.rate = Math.round(n * 100) / 100
  }
  if (b.base !== undefined) {
    const n = Number(b.base)
    const minB = AUTO.cur === 'BDT' && AUTO.mode !== 'tournament' ? 100 : 1
    if (!Number.isFinite(n) || n < minB) return { err: `শুরুর অঙ্ক কমপক্ষে ${AUTO.cur === 'BDT' && AUTO.mode !== 'tournament' ? '৳১০০' : '$১'}` }
    if (AUTO.mode === 'real' && n > baseMaxFor('real')) return { err: `রিয়েল মোডে শুরুর অঙ্ক সর্বোচ্চ ${AUTO.cur === 'BDT' ? '৳' + Math.round(baseMaxFor('real')) : '$' + baseMaxFor('real')}` }
    const ce = capErr(n, AUTO.maxSteps, AUTO.mode, AUTO.cur)
    if (ce) return { err: ce }
    AUTO.base = Math.round(n * 100) / 100; AUTO.step = 0
  }
  if (b.steps !== undefined) {
    const n = Number(b.steps)
    if (!(n >= 2 && n <= 5)) return { err: 'ধাপ ২ থেকে ৫' }
    const ce = capErr(AUTO.base, n)
    if (ce) return { err: ce }
    AUTO.maxSteps = n
    if (AUTO.step >= n) AUTO.step = 0
  }
  if (b.minPayout !== undefined) {
    const n = Number(b.minPayout)
    if (!(n >= 70 && n <= 99)) return { err: 'পেআউট ৭০–৯৯%' }
    AUTO.minPayout = n
  }
  if (b.scanAll !== undefined) AUTO.scanAll = !!b.scanAll
  if (b.brain !== undefined) AUTO.brain = !!b.brain
  if (b.lab !== undefined) { AUTO.lab = !!b.lab; if (AUTO.lab && !AUTO.enabled) workerCall('/scan_cfg', 'POST', { on: true, min: AUTO.minPayout }, 6000).catch(() => {}) }
  if (b.ai !== undefined) { if (!['off', 'note', 'veto', 'strict'].includes(b.ai)) return { err: 'ai: off/note/veto/strict' }; AUTO.ai = b.ai }
  if (b.minScore !== undefined) { const n = Number(b.minScore); if (!(n >= 40 && n <= 90)) return { err: 'স্কোর ৪০–৯০' }; AUTO.minScore = Math.round(n) }
  if (b.plan !== undefined) {
    if (autoOpen && !!b.plan !== AUTO.plan) return { err: 'ট্রেড চলছে — শেষ হলে বদলান' }
    if (!!b.plan !== AUTO.plan) { AUTO.plan = !!b.plan; AUTO.step = 0; if (AUTO.plan) planRefresh().catch(() => {}); alog(AUTO.plan ? '📈 কম্পাউন্ডিং প্ল্যান চালু' : 'কম্পাউন্ডিং বন্ধ — সাধারণ মার্টিংগেল') }
  }
  if (b.planReset) { if (AUTO.pl) delete AUTO.pl[AUTO.mode]; await planRefresh(AUTO.mode, true).catch(() => {}); vbGet(); AUTO.step = 0; alog('♻️ কম্পাউন্ডিং প্ল্যান নতুন — Quotex-এর এখনকার ব্যালেন্স থেকে শুরু') }
  if (b.grade !== undefined) { // টগল: A/B/C চাপলে বাছাইয়ে যোগ/বাদ; 'ALL' = তিনটিই
    const g = String(b.grade).toUpperCase()
    if (g === 'ALL') AUTO.grades = ['A', 'B', 'C']
    else if (['A', 'B', 'C'].includes(g)) {
      const set = new Set(AUTO.grades)
      if (set.has(g)) { if (set.size === 1) return { err: 'অন্তত একটি গ্রেড চালু রাখুন' }; set.delete(g) } else set.add(g)
      AUTO.grades = ['A', 'B', 'C'].filter((x) => set.has(x))
    } else return { err: 'গ্রেড A/B/C' }
  }
  if (b.tid !== undefined) {
    const n = Math.floor(Number(String(b.tid).replace(/\D/g, '')))
    if (String(b.tid) === '') AUTO.tid = 0 // অটো (ওয়ার্কার সবচেয়ে নতুন ID নেয়)
    else if (!(n > 0 && n < 1e10)) return { err: 'টুর্নামেন্ট ID ঠিক নেই (শুধু সংখ্যা)' }
    else AUTO.tid = n
  }
  if (b.mode !== undefined) {
    const nm = b.mode === 'real' ? 'real' : b.mode === 'tournament' ? 'tournament' : 'demo'
    if (nm !== AUTO.mode) {
      if (autoOpen) return { err: 'ট্রেড চলছে — শেষ হলে মোড বদলান' }
      if (nm === 'tournament') {
        AUTO.cur = 'USD' // টুর্নামেন্ট ব্যালেন্স ডলার-ভিত্তিক (₮১০০)
      }
      if (nm === 'real') {
        if (b.confirmReal !== true) return { err: 'রিয়েল মোডে নিশ্চিতকরণ লাগবে' }
        if (AUTO.base > baseMaxFor('real')) AUTO.base = AUTO.cur === 'BDT' ? 100 : 1
      }
      { // নতুন মোডে শেষ ধাপ সীমা ছাড়ালে শুরুর অঙ্ক কমিয়ে দেওয়া
        let g = 0
        while (capErr(AUTO.base, AUTO.maxSteps, nm, AUTO.cur) && AUTO.base > 1 && g++ < 20) AUTO.base = Math.max(AUTO.cur === 'BDT' && nm !== 'tournament' ? 100 : 1, Math.floor(AUTO.base / 2))
      }
      AUTO.mode = nm
      AUTO.enabled = false // মোড বদলালে অটো বন্ধ — আবার নিজে চালু করতে হবে
      AUTO = { ...AUTO, step: 0, wins: 0, losses: 0, busted: 0, net: 0, trades: 0, fails: 0 }
      autoLog.length = 0
      alog(nm === 'real' ? '💰 রিয়েল মোড চালু — অটো বন্ধ আছে, নিজে চালু করুন' : nm === 'tournament' ? '🏆 টুর্নামেন্ট মোড — অটো বন্ধ আছে, নিজে চালু করুন' : '🧪 ডেমো মোড')
    }
  }
  if (b.reset) { AUTO = { ...AUTO, step: 0, wins: 0, losses: 0, busted: 0, net: 0, trades: 0, fails: 0 }; autoOpen = null; autoLog.length = 0 }
  if (b.enabled === true) {
    if (!AUTO.scanAll && !AUTO.symbol) return { err: 'আগে মার্কেট বাছুন বা "সব মার্কেট স্ক্যান" চালু করুন' }
    if (!workerOn()) return { err: 'OTC ওয়ার্কার চালু নেই' }
    const st = await workerCall('/status', 'GET', null, 8000)
    if (st.status !== 'connected' || st.healthy !== true) return { err: 'Quotex থেকে ডেটা আসছে না — আগে OTC ঠিক করুন' }
    if (AUTO.plan) await planRefresh().catch(() => {})
    if (AUTO.plan && planLocked()) return { err: 'আজকের দৈনিক টার্গেট/স্টপ পূরণ — প্ল্যান কাল খুলবে। (প্ল্যান বন্ধ করে সাধারণ মোডে চালাতে পারেন)' }
    AUTO.enabled = true
    if (AUTO.scanAll) workerCall('/scan_cfg', 'POST', { on: true, min: AUTO.minPayout }, 6000).then((r) => { if (r.ok) scanInfo = { ready: r.ready, want: r.want } }).catch(() => {})
    alog(`চালু · ${modeLabel()} · ${AUTO.scanAll ? 'সব মার্কেট স্ক্যান' : AUTO.name || AUTO.symbol} · ${AUTO.plan ? 'কম্পাউন্ডিং' : amtText(stakeNow().amt)} · গ্রেড ${AUTO.grades.join('')} · পেআউট ≥${AUTO.minPayout}%`)
  } else if (b.enabled === false) { AUTO.enabled = false; alog('বন্ধ করা হয়েছে'); workerCall('/scan_cfg', 'POST', { on: false, min: AUTO.minPayout }, 6000).catch(() => {}) }
  await autoSave()
  return { err: '' }
}

let mkCache = { at: 0, list: [] }
async function autoMarkets() { // Quotex-এর আসল তালিকা থেকে অটো-ট্রেডের মার্কেট (সিম্বল সঠিক থাকে) — ৬০ সেকেন্ড ক্যাশ
  if (Date.now() - mkCache.at < 60000) return mkCache.list
  const r = await workerCall('/symbols', 'GET', null, 6000)
  if (!r.ok) return mkCache.list
  mkCache = { at: Date.now(), list: (r.symbols || []).filter((p) => wlOk(p.symbol, p.otc, p.name)).map((p) => ({ v: p.symbol, n: p.name, open: !!p.open, payout: p.payout })).sort((a, b) => a.n.localeCompare(b.n)) }
  return mkCache.list
}
app.post('/api/auto/state', ipLimiter, auth, adminOnly, ah(async (req, res) => { await autoLoad(); res.json({ ...autoState(), markets: await autoMarkets().catch(() => []) }) }))
app.post('/api/auto/config', ipLimiter, auth, adminOnly, ah(async (req, res) => {
  const r = await autoApply(req.body || {})
  res.json({ ...autoState(), ok: !r.err, error: r.err || undefined })
}))

async function autoTick() {
  if (!autoOpen || !workerOn()) return
  const o = autoOpen
  const r = await workerCall('/trades', 'GET', null, 8000)
  if (!r.ok) return
  const t = (r.trades || []).find((x) => x.tid === o.tid)
  if (!t) { if (Date.now() - o.at > 150000) { autoOpen = null; alog('ট্রেডের তথ্য হারিয়ে গেছে (ওয়ার্কার রিস্টার্ট?)'); await autoTell('⚠️ ওয়ার্কার রিস্টার্ট হওয়ায় চলমান ট্রেডের ফল হারিয়েছে — Quotex-এ নিজে দেখে নিন। ধাপ আগের মতোই থাকল।') } return }
  if (t.state === 'pending' || t.state === 'open') { if (Date.now() - o.at > 6 * 60000) { autoOpen = null; alog('ফল পাওয়া যায়নি'); await autoTell('⚠️ অটো-ট্রেডের ফল পাওয়া যায়নি, ধাপ আগের মতোই থাকল।') } return }
  autoOpen = null
  AUTO.trades += 1
  const tag = o.mode === 'real' ? '💰 ' : o.mode === 'tournament' ? '🏆 ' : ''
  if (t.balAfter != null) lastBal[o.mode] = Number(t.balAfter)
  const balTxt = t.balEst ? '≈' : ''
  const timing = t.delay != null ? `\n⏱ এন্ট্রি ${t.delay >= 0 ? '+' : ''}${t.delay}s (লক্ষ্যের তুলনায)${t.rtt != null ? ` · অর্ডার সাড়া ${t.rtt}s` : ''}` : ''
  if (o.jr && (t.state === 'win' || t.state === 'loss')) {
    const jr = { ...o.jr, t: Date.now(), res: t.state, profit: t.profit ?? null, openedAt: t.openedAt ?? null, delay: t.delay ?? null, qOpenTs: t.qOpenTs ?? null, qCloseTs: t.qCloseTs ?? null, qOpenPrice: t.qOpenPrice ?? null }
    autoJournal.push(jr); if (autoJournal.length > 300) autoJournal.shift()
    if (ABR) autoLearn = ABR.learnFrom(autoJournal)
    journalSave()
    if (GBR && AUTO.ai !== 'off' && GBR.geminiKeys().length) {
      GBR.explainResult({ result: t.state === 'win' ? 'জিত' : 'হার', market: o.name, dir: jr.dir, grade: jr.grade, score: jr.score, regime: jr.reg, trend_1m_5m_15m: jr.tr, patterns: jr.pats, opposing_patterns: jr.opp, footprint: jr.fp, gemini: jr.gemReason, last8_ohlc: jr.lastCandles, entry_delay_s: jr.delay })
        .then((r) => r && autoTell(`🧠 <b>${t.state === 'win' ? 'জিতের' : 'হারের'} সম্ভাব্য কারণ</b> (অনুমান): ${esc(r)}`)).catch(() => {})
    }
  }
  const bal = (t.balAfter != null ? `\n${o.mode === 'real' ? 'রিয়েল' : o.mode === 'tournament' ? 'টুর্নামেন্ট' : 'ডেমো'} ব্যালেন্স: ${balTxt}${curSym(o.cur)}${fmtAmt(Number(t.balAfter), o.cur)}` : '') + timing
  let v = o.plan ? vbGet(o.mode) : null
  if (v?.unknown) v = null
  const dayCheck = async () => {
    if (!v) return
    const prof = v.pnl
    const cs = curSym(o.cur), fa = (n) => fmtAmt(n, o.cur)
    const tgt = (v.dayStart * PLAN.target) / 100
    const stp = (v.dayStart * PLAN.stop) / 100
    if (prof >= tgt || -prof >= stp) {
      v.lockDate = dhakaDay()
      alog(prof >= tgt ? '🎯 দৈনিক টার্গেট পূরণ — অটো লক, কাল খুলবে' : '🛑 দৈনিক স্টপ-লস ছুঁয়েছে — অটো লক, কাল খুলবে')
      await autoTell(prof >= tgt
        ? `🎯 <b>দৈনিক টার্গেট পূরণ!</b> আজ +${cs}${fa(prof)} (টার্গেট ${cs}${fa(tgt)})\nঅটো-ট্রেড আজকের জন্য লক। কাল (ঢাকার সময়) নিজে খুলবে।\nকাল আবার Quotex-এর তখনকার ব্যালেন্স থেকে চলবে। (সাধারণ মোডে চাইলে ট্রেড নিতে পারেন)`
        : `🛑 <b>দৈনিক স্টপ-লস</b> আজ −${cs}${fa(-prof)} (সীমা ${cs}${fa(stp)})\nঅটো-ট্রেড আজকের জন্য লক, কাল খুলবে।\nকাল আবার Quotex-এর তখনকার ব্যালেন্স থেকে চলবে। (সাধারণ মোডে চাইলে ট্রেড নিতে পারেন)`)
    }
  }
  if (t.state === 'win') {
    AUTO.wins += 1
    const est = t.profitEst === true || !(t.profit > 0)
    const pu = t.profit > 0 ? Number(t.profit) : r2(o.amt * ((o.payout || 80) / 100))
    // লাভ/ব্যালেন্স অনুমান হলে এখানেও '≈'
    AUTO.net = r2(AUTO.net + pu)
    AUTO.step = 0
    if (v) { v.pnl = r2(v.pnl + pu); v.wins += 1 }
    const pt = `${est ? '≈' : ''}+${curSym(o.cur)}${fmtAmt(pu, o.cur)}${est ? ' (অনুমান)' : ''}`
    alog(`✅ জিত ${pt}`)
    await autoTell(`${tag}✅ <b>জিত</b> ${esc(o.name || o.symbol)} ${pt}${bal}${v ? `\nপ্ল্যান আজ: ${v.pnl >= 0 ? '+' : ''}${curSym(o.cur)}${fmtAmt(v.pnl, o.cur)} (দিনের শুরু ${curSym(o.cur)}${fmtAmt(v.dayStart, o.cur)})` : ''}\nপরের ট্রেড: ${esc(amtText(stakeNow().amt))} (ধাপ ১/${AUTO.maxSteps})`)
    await dayCheck()
  } else if (t.state === 'loss') {
    AUTO.losses += 1
    AUTO.net = r2(AUTO.net - o.amt)
    AUTO.step += 1
    if (v) { v.pnl = r2(v.pnl - o.amt); v.losses += 1 }
    if (AUTO.step >= AUTO.maxSteps) {
      AUTO.busted += 1
      AUTO.step = 0
      AUTO.enabled = false
      alog(`❌ হার −${amtText(o.amt, o.cur)} · ${AUTO.maxSteps} ধাপ শেষ, অটো বন্ধ`)
      await autoTell(`🛑 <b>${AUTO.maxSteps} ধাপ পরপর হার</b> — অটো-ট্রেড নিজে বন্ধ হলো।${bal}`, autoKbLazy())
    } else {
      alog(`❌ হার −${amtText(o.amt, o.cur)}`)
      await autoTell(`${tag}❌ <b>হার</b> ${esc(o.name || o.symbol)} −${amtText(o.amt, o.cur)}${bal}${v ? `\nপ্ল্যান আজ: ${v.pnl >= 0 ? '+' : ''}${curSym(o.cur)}${fmtAmt(v.pnl, o.cur)} (দিনের শুরু ${curSym(o.cur)}${fmtAmt(v.dayStart, o.cur)})` : ''}\nপরের ট্রেড: ${esc(amtText(stakeNow().amt))} (ধাপ ${AUTO.step + 1}/${AUTO.maxSteps})`)
    }
    await dayCheck()
  } else if (t.state === 'draw') {
    // ড্র: স্টেক ফেরত পেয়েছে — জিতও না, হারও না; ধাপ/হিসাব বদলায় না
    AUTO.trades -= 1
    alog('⚪ ড্র — স্টেক ফেরত')
    await autoTell(`${tag}⚪ <b>ড্র</b> ${esc(o.name || o.symbol)} — স্টেক ফেরত, লাভ/লোকসান নেই${bal}\nপরের ট্রেড: ${esc(amtText(stakeNow().amt))} (ধাপ ${AUTO.step + 1}/${AUTO.maxSteps}, বদলায়নি)`)
  } else {
    AUTO.trades -= 1
    AUTO.fails = (AUTO.fails || 0) + 1
    const benign = t.state === 'skipped' && /^(payout_low|late|market_closed)/.test(t.error || '')
    alog(`ট্রেড হয়নি: ${t.state}${t.error ? ' ' + t.error : ''}`)
    if (benign) AUTO.fails = Math.max(0, AUTO.fails - 1) // পেআউট কমে যাওয়া/দেরি — সিস্টেমের ত্রুটি নয়
    if (AUTO.fails >= 3) {
      AUTO.enabled = false
      AUTO.fails = 0
      alog('পরপর ৩ বার ট্রেড হয়নি — অটো বন্ধ')
      await autoTell(`🛑 পরপর ৩ বার ট্রেড খোলা যায়নি — অটো-ট্রেড নিজে বন্ধ হলো।\nশেষ কারণ: ${esc(t.state)}${t.error ? ': ' + esc(t.error) : ''}`, autoKbLazy())
    } else {
      const openedNoResult = t.state === 'unknown' && t.oid
      await autoTell(openedNoResult
        ? `⚠️ ট্রেড <b>খুলেছিল</b> কিন্তু ফল ধরা যায়নি — Quotex-এ নিজে দেখে নিন। ধাপ বদলায়নি।\n(${esc(t.error || '')})`
        : `⚠️ ট্রেড হয়নি (${esc(t.state)}${t.error ? ': ' + esc(t.error) : ''})। ধাপ বদলায়নি।`)
    }
    autoSave()
    return
  }
  AUTO.fails = 0
  autoSave()
}
setInterval(() => autoTick().catch((e) => console.error('auto tick error:', e?.message)), 1500).unref?.()

// ── অ্যাডমিন বটের বাটন-মেনু ──────────────────────────────────────
const SSID_HELP = '🔑 <b>নতুন SSID দেওয়ার নিয়ম</b>\n১) ফোনের Chrome-এ Quotex ডেমো (/en/demo-trade) খুলে লগইন থাকুন\n২) "Quotex SSID" বুকমার্ক চালান → টোকেন কপি\n৩) কপি হলে Quotex ট্যাবটা <b>বন্ধ করুন</b> (লগআউট নয়)\n৪) টোকেনটা এই চ্যাটে শুধু পেস্ট করে পাঠান — কোনো কমান্ড টাইপ করতে হবে না (পরের মেসেজটাই SSID ধরা হবে)'
function autoText() {
  const wr = AUTO.wins + AUTO.losses ? Math.round((AUTO.wins * 100) / (AUTO.wins + AUTO.losses)) : 0
  const st = stakeNow()
  const v = AUTO.plan ? vbGet() : null
  return `🤖 <b>অটো-ট্রেড</b> · মোড: ${AUTO.mode === 'real' ? '💰 <b>রিয়েল</b>' : modeLabel()}${AUTO.mode === 'tournament' ? ' (ID ' + AUTO.tid + ')' : ''} · ${AUTO.enabled ? '🟢 চালু' : '🔴 বন্ধ'}\nমার্কেট: ${AUTO.scanAll ? '🌐 সব মার্কেট স্ক্যান (OTC + রিয়েল)' : esc(AUTO.name || AUTO.symbol || '— মিনি অ্যাপ থেকে বাছুন')}\nপরের অঙ্ক: ${esc(amtText(st.amt))} (ধাপ ${AUTO.step + 1}/${AUTO.maxSteps}) · মুদ্রা ${AUTO.cur === 'BDT' ? '৳ BDT' : '$ USD'}\nগ্রেড ${AUTO.grades.join(' ')} · ন্যূনতম পেআউট ${AUTO.minPayout}%\n🛡 ফিল্টার ${AUTO.brain ? 'ON · স্কোর ≥' + AUTO.minScore : 'OFF'} · 🧠 Gemini ${AUTO.ai === 'off' ? 'বন্ধ' : (AUTO.ai === 'veto' ? 'ভেটো' : 'কড়া') + (GBR && GBR.geminiKeys().length ? ' (' + GBR.geminiKeys().length + ' key)' : ' (⚠️ key নেই)')}${AUTO.plan ? '\n📈 কম্পাউন্ডিং ON' + (v && !v.unknown ? ` · Quotex ${curSym()}${fmtAmt(realBalOf(AUTO.mode) ?? 0)} · আজ ${v.pnl >= 0 ? '+' : ''}${curSym()}${fmtAmt(v.pnl)} / টার্গেট ${curSym()}${fmtAmt((v.dayStart * PLAN.target) / 100)}${v.lockDate === dhakaDay() ? ' · 🔒 লক' : ''}` : '') : ''}${autoOpen ? '\n⏳ ট্রেড চলছে: ' + (autoOpen.dir === 'call' ? '▲' : '▼') + ' ' + esc(autoOpen.name || autoOpen.symbol) : ''}\nট্রেড ${AUTO.trades} · জিত ${AUTO.wins} · হার ${AUTO.losses} (${wr}%) · ব্যর্থ-চক্র ${AUTO.busted} · নেট ${AUTO.net >= 0 ? '+' : ''}${curSym()}${fmtAmt(AUTO.net)}${autoLog.length ? '\nশেষ: ' + esc(autoLog[autoLog.length - 1].msg) : ''}`
}
function capMaxBase() { return Math.floor(Math.min(baseMaxFor(), capMax() / Math.pow(AUTO.mult || 2, AUTO.maxSteps - 1))) }
function autoKb() {
  const on = AUTO.enabled
  const tick = (c, t) => (c ? '✅ ' : '') + t
  const baseChips = AUTO.mode === 'tournament' ? [1, 2, 3, 4, 5, 10, 20, 30] : AUTO.cur === 'BDT' ? [100, 200, 300, 400, 500] : [1, 2, 3, 4, 5]
  return { inline_keyboard: [
    [{ text: on ? '⏹ বন্ধ করুন' : '▶️ চালু করুন', callback_data: on ? 'au:off' : 'au:on' }, { text: '🔄 রিফ্রেশ', callback_data: 'au:st' }],
    [{ text: '➖', callback_data: 'au:bm' }, { text: '✏️ শুরুর অঙ্ক: ' + (AUTO.cur === 'BDT' ? '৳' : '$') + AUTO.base + ' (নিজে লিখুন)', callback_data: 'au:bw' }, { text: '➕', callback_data: 'au:bp' }],
    ...(baseChips.length > 5 ? [baseChips.slice(0, 4), baseChips.slice(4)] : [baseChips]).map((row) => row.map((n) => ({ text: tick(AUTO.base === n, (AUTO.cur === 'BDT' ? '৳' : '$') + n), callback_data: 'au:b' + n }))),
    [{ text: tick(AUTO.cur === 'USD', '$ USD'), callback_data: 'au:cUSD' }, { text: tick(AUTO.cur === 'BDT', '৳ BDT'), callback_data: 'au:cBDT' }],
    [2, 3, 4, 5].map((n) => ({ text: tick(AUTO.maxSteps === n, n + ' ধাপ'), callback_data: 'au:s' + n })),
    [...['A', 'B', 'C'].map((g) => ({ text: (AUTO.grades.includes(g) ? '✅ ' : '⬜ ') + g, callback_data: 'au:g' + g })), { text: 'সব', callback_data: 'au:gALL' }],
    [85, 88, 90, 92].map((n) => ({ text: tick(AUTO.minPayout === n, 'পেআউট ' + n + '%'), callback_data: 'au:p' + n })),
    [{ text: (AUTO.scanAll ? '✅ ' : '⬜ ') + '🌐 সব মার্কেট স্ক্যান', callback_data: 'au:sc' }, { text: (AUTO.plan ? '✅ ' : '⬜ ') + '📈 কম্পাউন্ডিং', callback_data: 'au:pl' }],
    [{ text: (AUTO.brain ? '✅ ' : '⬜ ') + '🛡 ফিল্টার', callback_data: 'au:br' }, { text: '🧠 Gemini: ' + (AUTO.ai === 'off' ? 'বন্ধ' : AUTO.ai === 'note' ? 'পরামর্শ' : AUTO.ai === 'veto' ? 'ভেটো' : 'কড়া'), callback_data: 'au:ai' }],
    [55, 62, 68, 72].map((n) => ({ text: tick(AUTO.minScore === n, 'স্কোর ' + n), callback_data: 'au:ms' + n })),
    [{ text: '📊 পরিসংখ্যান', callback_data: 'au:stats' }, { text: '📈 প্যাটার্ন ল্যাব', callback_data: 'au:lab' }],
    [{ text: '🧠 Gemini টেস্ট', callback_data: 'au:gtest' }],
    [{ text: (AUTO.lab ? '✅ ' : '⬜ ') + '🧪 শুধু ডেটা জমাও (ট্রেড ছাড়া)', callback_data: 'au:labon' }],
    [{ text: '🏆 টুর্নামেন্ট বাছুন', callback_data: 'au:tdbg' }, { text: '🏠 মেইন মেনু', callback_data: 'au:home' }],
    [{ text: tick(AUTO.mode === 'demo', '🧪 ডেমো'), callback_data: 'au:mdemo' }, { text: tick(AUTO.mode === 'real', '💰 রিয়েল'), callback_data: 'au:mreal' }, { text: tick(AUTO.mode === 'tournament', '🏆 টুর্নামেন্ট'), callback_data: 'au:mtour' }],
    [{ text: '♻️ হিসাব রিসেট', callback_data: 'au:rs' }, { text: '📡 OTC স্ট্যাটাস', callback_data: 'ot:st' }, { text: '🔌 ডিসকানেক্ট', callback_data: 'ot:dc' }],
  ] }
}
const mainKb = () => ({ inline_keyboard: [
  [{ text: '🤖 অটো-ট্রেড', callback_data: 'au:st' }, { text: '📡 OTC স্ট্যাটাস', callback_data: 'ot:st' }],
  [{ text: '🔄 OTC পুনঃসংযোগ', callback_data: 'ot:rc' }, { text: '🔑 নতুন SSID', callback_data: 'ot:ssid' }],
  [{ text: '📊 পরিসংখ্যান', callback_data: 'au:stats' }, { text: '📈 প্যাটার্ন ল্যাব', callback_data: 'au:lab' }],
  [{ text: '🏆 টুর্নামেন্ট বাছুন', callback_data: 'au:tdbg' }, { text: '🧠 Gemini টেস্ট', callback_data: 'au:gtest' }],
  [{ text: '🔌 ডিসকানেক্ট (পুরোনো SSID শেষ)', callback_data: 'ot:dc' }],
  ...(CFG.frontendUrl ? [[{ text: '📊 অ্যাডমিন/মিনি অ্যাপ', web_app: { url: CFG.frontendUrl } }]] : []),
] })
const menuBtnAt = new Map() // chatId → শেষ কখন বাটন পাঠানো
const MENU_KB = { keyboard: [[{ text: '📋 মেনু' }]], resize_keyboard: true, is_persistent: true }
// নিচে সবসময় থাকা "📋 মেনু" বাটন — চাপলেই প্যানেল আসে, কিছু টাইপ করতে হয় না।
// টেলিগ্রাম মাঝেমধ্যে কিবোর্ড লুকিয়ে ফেলে, তাই প্রতি ১০ মিনিটে চুপচাপ আবার বসাই (মেসেজ পাঠিয়েই মুছে দেই)।
async function ensureMenuBtn(chatId, force = false) {
  const last = menuBtnAt.get(chatId) || 0
  if (!force && Date.now() - last < 10 * 60000) return
  menuBtnAt.set(chatId, Date.now())
  if (!last || force) { await sendA(chatId, '⬇️ নিচে <b>📋 মেনু</b> বাটন সবসময় থাকবে — চাপলেই সব বাটন আসবে।', { reply_markup: MENU_KB }).catch(() => {}); return }
  const r = await sendA(chatId, '⌨️', { reply_markup: MENU_KB }).catch(() => null)
  if (r?.ok && r.result?.message_id) setTimeout(() => tgA('deleteMessage', { chat_id: chatId, message_id: r.result.message_id }).catch(() => {}), 1500)
}
async function autoCommand(m) {
  await ensureMenuBtn(m.chat.id, true)
  await autoLoad()
  await sendA(m.chat.id, autoText(), { reply_markup: autoKb() })
}
async function otcStatusText() {
  const st = await workerCall('/status', 'GET', null, 8000)
  if (!st.status) return '⚠️ ওয়ার্কার সাড়া দিচ্ছে না।'
  const ok = st.status === 'connected' && st.healthy === true
  const icon = ok ? '🟢' : st.status === 'pin_required' ? '🔐' : st.status === 'connected' ? '🟠' : '🔴'
  const verdict = ok ? 'ডেটা আসছে ✅' : st.status === 'connected' ? 'সকেট খোলা কিন্তু ডেটা আসছে না ❌ (SSID বাতিল হতে পারে)' : 'সংযোগ নেই ❌'
  const ago = (v) => (v == null ? '—' : v + 's আগে')
  return `${icon} <b>OTC</b>: ${esc(st.status)} — ${verdict}\nঅ্যাকাউন্ট: ${esc(st.email || '—')} (${esc(st.mode)})\nখোলা OTC পেয়ার: ${esc(st.openPairs)}/${esc(st.pairs)} · রিয়েল (Quotex) খোলা: ${esc(st.realOpen ?? 0)}\nশেষ লাইভ টিক: ${ago(st.lastTickAgo)}\nশেষ সফল ডেটা-পরীক্ষা: ${ago(st.probeOkAgo)} (ব্যর্থ: ${esc(st.probeFails || 0)})${st.probeErr ? '\nপরীক্ষার ত্রুটি: ' + esc(st.probeErr) : ''}${st.error ? '\nসমস্যা: ' + esc(st.error) : ''}${st.scan?.on ? `\n🌐 স্ক্যানার: ${esc(st.scan.ready)}/${esc(st.scan.want)} মার্কেট গরম (পেআউট ≥${esc(st.scan.min)}%)` : ''}`
}
let awaitAmount = null // ✏️ বাটন চাপার পর পরের সংখ্যা-মেসেজ শুরুর অঙ্ক
const baseStep = (n, cur = AUTO.cur) => (cur === 'BDT' && AUTO.mode !== 'tournament' ? (n < 1000 ? 100 : 500) : n < 10 ? 1 : n < 100 ? 5 : 10)
let awaitSsid = null // বাটন চাপার পর পরের মেসেজ SSID ধরা হবে
let pinBuf = ''
const pinText = () => `🔐 <b>PIN কোড</b>\n${pinBuf ? '●'.repeat(pinBuf.length) + '  (' + pinBuf.length + ' ঘর)' : 'নিচের বাটন চেপে কোড দিন'}`
const pinKb = () => ({ inline_keyboard: [
  [1, 2, 3].map((n) => ({ text: String(n), callback_data: 'pk:' + n })),
  [4, 5, 6].map((n) => ({ text: String(n), callback_data: 'pk:' + n })),
  [7, 8, 9].map((n) => ({ text: String(n), callback_data: 'pk:' + n })),
  [{ text: '⌫', callback_data: 'pk:b' }, { text: '0', callback_data: 'pk:0' }, { text: '🗑', callback_data: 'pk:c' }],
  [{ text: '✅ পাঠান', callback_data: 'pk:ok' }],
] })
// বাটন চাপ (callback): au:* ও ot:*
async function menuCallback(cb, data) {
  if (cb.message?.chat?.id) ensureMenuBtn(cb.message.chat.id).catch(() => {}) // নিচের 📋 মেনু বাটন না থাকলে এখনই দেখাও
  const ack = (text) => tgA('answerCallbackQuery', { callback_query_id: cb.id, text })
  const msg = cb.message
  const edit = (text, kb) => msg && tgA('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text, parse_mode: 'HTML', reply_markup: kb }).catch(() => {})
  if (data.startsWith('au:')) {
    await autoLoad()
    const k = data.slice(3)
    let r = { err: '' }
    if (k === 'on') r = await autoApply({ enabled: true })
    else if (k === 'off') r = await autoApply({ enabled: false })
    else if (k === 'rs') r = await autoApply({ reset: true })
    else if (k === 'mdemo') r = await autoApply({ mode: 'demo' })
    else if (k === 'mtour') r = await autoApply({ mode: 'tournament' })
    else if (k === 'sc') r = await autoApply({ scanAll: !AUTO.scanAll })
    else if (k === 'br') r = await autoApply({ brain: !AUTO.brain })
    else if (k === 'ai') r = await autoApply({ ai: AUTO.ai === 'off' ? 'note' : AUTO.ai === 'note' ? 'veto' : AUTO.ai === 'veto' ? 'strict' : 'off' })
    else if (/^ms\d+$/.test(k)) r = await autoApply({ minScore: Number(k.slice(2)) })
    else if (k === 'tdbg') {
      await ack('🏆')
      const t = await workerCall('/tdebug', 'GET', null, 10000)
      if (!t.ok) { await sendA(msg?.chat?.id || cb.from.id, '⚠️ ওয়ার্কার সংযুক্ত নেই (' + esc(t.error || '') + ')'); return }
      const list = t.tournaments || []
      if (!list.length) { await sendA(msg?.chat?.id || cb.from.id, '🏆 কোনো টুর্নামেন্ট ব্যালেন্স পাওয়া যায়নি।'); return }
      const rows = list.slice(0, 8).map(([id, bal]) => [{ text: `${String(AUTO.tid) === String(id) ? '✅ ' : '🏆 '}ID ${id} · $${bal ?? '?'}`, callback_data: 'au:tid' + id }])
      rows.push([{ text: `🔁 অটো (সবচেয়ে নতুন: ${list[0][0]})`, callback_data: 'au:tid0' }])
      await sendA(msg?.chat?.id || cb.from.id, `🏆 <b>টুর্নামেন্ট বাছুন</b>\nসবচেয়ে নতুন ID সাধারণত চলতি শুক্রবারের। এখন বাছা: ${AUTO.tid || 'অটো'}\n(বাছার পর অটো-মেনুতে 🏆 টুর্নামেন্ট চাপুন)`, { reply_markup: { inline_keyboard: rows } })
      return
    }
    else if (/^tid\d+$/.test(k)) { const r2 = await autoApply({ tid: k.slice(3) === '0' ? '' : k.slice(3) }); await ack(r2.err ? '⚠️ ' + r2.err : '✅ ' + (AUTO.tid ? 'ID ' + AUTO.tid : 'অটো')); return }
    else if (k === 'home') { await ack('🏠'); await edit('📊 <b>অ্যাডমিন প্যানেল</b>\nনিচের বাটন চাপুন — কমান্ড টাইপ করা লাগবে না।', mainKb()); return }
    else if (k === 'labon') { r = await autoApply({ lab: !AUTO.lab }); await ack(AUTO.lab ? '📈 ডেটা জমানো চালু' : '⏹ বন্ধ'); await edit(autoText(), autoKb()); return }
    else if (k === 'lab') { await ack('📈'); await sendA(msg?.chat?.id || cb.from.id, labText()); return }
    else if (k === 'stats') { await ack('📊'); await sendA(msg?.chat?.id || cb.from.id, statsText()); return }
    else if (k === 'gtest') {
      await ack('🧠 টেস্ট হচ্ছে…')
      const chat = msg?.chat?.id || cb.from.id
      if (!GBR) { await sendA(chat, '⚠️ Gemini মডিউল লোড হয়নি।'); return }
      const lines = await GBR.diag()
      const st = GBR.lastStat
      await sendA(chat, `🧠 <b>Gemini টেস্ট</b>
<code>${esc(lines.join('\n')).slice(0, 3000)}</code>

সফল ${st.ok} · ব্যর্থ ${st.fail}${st.detail ? '\nশেষ ত্রুটি: ' + esc(st.detail) : ''}

❌ http403/400 মানে key ভুল/বাতিল/এই মডেলে অনুমতি নেই — <a href="https://aistudio.google.com/apikey">AI Studio</a>-তে নতুন key বানিয়ে Render-এর GEMINI_KEYS বদলান।`, { disable_web_page_preview: true })
      return
    }
    else if (k === 'pl') r = await autoApply({ plan: !AUTO.plan })
    else if (/^c(USD|BDT)$/.test(k)) r = await autoApply({ cur: k.slice(1) })
    else if (/^s[2-5]$/.test(k)) r = await autoApply({ steps: Number(k.slice(1)) })
    else if (/^p\d+$/.test(k)) r = await autoApply({ minPayout: Number(k.slice(1)) })
    else if (/^b\d+$/.test(k)) r = await autoApply({ base: Number(k.slice(1)) })
    else if (k === 'bm' || k === 'bp') {
      const st = baseStep(AUTO.base), lo = AUTO.cur === 'BDT' && AUTO.mode !== 'tournament' ? 100 : 1
      r = await autoApply({ base: Math.max(lo, AUTO.base + (k === 'bp' ? st : -st)) })
    }
    else if (k === 'bw') {
      await ack('✏️ সংখ্যা লিখুন')
      awaitAmount = { chat: msg?.chat?.id || cb.from.id, until: Date.now() + 5 * 60e3 }
      await sendA(awaitAmount.chat, `✏️ <b>শুরুর অঙ্ক লিখুন</b> (শুধু সংখ্যা, যেমন <code>7</code> বা <code>12.5</code>)\nএখন: ${amtText(AUTO.base)} · সর্বোচ্চ শুরুর অঙ্ক এই ধাপে/মোডে: ${amtText(Math.max(1, capMaxBase()))}`)
      return
    }
    else if (/^g(A|B|C|ALL)$/.test(k)) r = await autoApply({ grade: k.slice(1) })
    else if (k === 'mreal') {
      await ack('⚠️ নিশ্চিত করুন')
      await edit('💰 <b>রিয়েল ব্যালেন্সে অটো-ট্রেড?</b>\nএখানে আসল টাকা ঝুঁকিতে। হারলে টাকা চলে যাবে, মার্টিংগেলে সব ধাপ পরপর হারলে শুরুর অঙ্কের কয়েকগুণ পর্যন্ত লোকসান।\nমোড বদলালে অটো বন্ধ থাকবে, নিজে চালু করতে হবে। শুরুর অঙ্ক সর্বোচ্চ $৪।', { inline_keyboard: [[{ text: '✅ হ্যাঁ, রিয়েল', callback_data: 'au:mrealok' }, { text: '❌ না', callback_data: 'au:st' }]] })
      return
    }
    else if (k === 'mrealok') r = await autoApply({ mode: 'real', confirmReal: true })
    await ack(r.err ? '⚠️ ' + r.err : k === 'on' ? '🟢 চালু' : k === 'off' ? '🔴 বন্ধ' : '✅')
    await edit(autoText() + (r.err ? `\n\n⚠️ ${esc(r.err)}` : ''), autoKb())
    return
  }
  if (data === 'ot:st') { await ack('...'); await sendA(msg?.chat?.id || cb.from.id, await otcStatusText()); return }
  if (data === 'ot:rc') { const r = await workerCall('/reconnect', 'POST', {}, 8000); await ack(r.ok ? '🔄 চেষ্টা শুরু' : '⚠️ ব্যর্থ'); return }
  if (data === 'ot:dc') {
    await ack('⚠️ নিশ্চিত করুন')
    await sendA(msg?.chat?.id || cb.from.id, '🔌 <b>ডিসকানেক্ট করবেন?</b>\nপুরোনো SSID/সংযোগ মুছে যাবে, অটো-ট্রেড বন্ধ হবে, OTC ও Quotex ডেটা বন্ধ থাকবে যতক্ষণ নতুন SSID না দেন।', { reply_markup: { inline_keyboard: [[{ text: '✅ হ্যাঁ, ডিসকানেক্ট', callback_data: 'ot:dcok' }, { text: '❌ না', callback_data: 'au:st' }]] } })
    return
  }
  if (data === 'ot:dcok') {
    const r = await workerCall('/disconnect', 'POST', {}, 8000)
    if (r.ok) {
      AUTO.enabled = false
      alog('🔌 ডিসকানেক্ট — অটো বন্ধ')
      autoSave()
      try { await otcSessRef().delete() } catch (e) { console.error('otc session delete:', e?.message) }
      otcSessHash = ''
    }
    await ack(r.ok ? '🔌 ডিসকানেক্ট হয়েছে' : '⚠️ ব্যর্থ')
    await sendA(msg?.chat?.id || cb.from.id, r.ok ? '🔌 <b>ডিসকানেক্ট হয়েছে।</b> পুরোনো SSID শেষ, অটো-ট্রেড বন্ধ।\n\n' + SSID_HELP : '⚠️ ডিসকানেক্ট করা যায়নি — ওয়ার্কার সাড়া দিচ্ছে না।')
    return
  }
  if (data === 'ot:ssid') { await ack('ok'); awaitSsid = { chat: msg?.chat?.id || cb.from.id, until: Date.now() + 15 * 60e3 }; await sendA(awaitSsid.chat, SSID_HELP); return }
  if (data === 'ot:pin') {
    await ack('ok'); pinBuf = ''
    await sendA(msg?.chat?.id || cb.from.id, pinText(), { reply_markup: pinKb() })
    return
  }
  if (data.startsWith('pk:')) {
    const k = data.slice(3)
    if (/^\d$/.test(k) && pinBuf.length < 8) pinBuf += k
    else if (k === 'b') pinBuf = pinBuf.slice(0, -1)
    else if (k === 'c') pinBuf = ''
    else if (k === 'ok') {
      if (pinBuf.length < 4) { await ack('⚠️ কোড অসম্পূর্ণ'); return }
      const r = await workerCall('/pin', 'POST', { code: pinBuf }, 8000)
      pinBuf = ''
      await ack(r.ok ? '✅ পাঠানো হয়েছে' : '⚠️ ' + (r.error === 'no_pin_needed' ? 'এখন PIN লাগছে না' : 'ব্যর্থ'))
      await edit(r.ok ? '✅ PIN পাঠানো হয়েছে, সংযোগ হলে জানাব।' : r.error === 'no_pin_needed' ? 'ℹ️ এখন PIN লাগছে না।' : '⚠️ PIN নেওয়া যায়নি (' + esc(r.error || 'ওয়ার্কার সাড়া দেয়নি') + ')', undefined)
      return
    }
    await ack('·')
    await edit(pinText(), pinKb())
    return
  }
  await ack('ok')
}

// অ্যাডমিন কমান্ড: /otcstatus /otcpin /otclogin /otcssid /otcreconnect
async function otcCommand(m, text, viaAdmin) {
  const say = (t) => (viaAdmin ? sendA : send)(m.chat.id, t)
  const wipe = () => Promise.resolve((viaAdmin ? tgA : tg)('deleteMessage', { chat_id: m.chat.id, message_id: m.message_id })).catch(() => {})
  if (!workerOn()) { await say('⚠️ OTC ওয়ার্কার চালু নেই (WORKER_SECRET / QUOTEX_EMAIL ENV দেখুন)।'); return }
  const [cmdRaw, ...rest] = text.split(/\s+/)
  const cmd = cmdRaw.replace(/@\w+$/, '').toLowerCase()
  if (cmd === '/otcstatus') {
    const st = await workerCall('/status', 'GET', null, 8000)
    if (!st.status) { await say('⚠️ ওয়ার্কার সাড়া দিচ্ছে না।'); return }
    const ok = st.status === 'connected' && st.healthy === true
    const icon = ok ? '🟢' : st.status === 'pin_required' ? '🔐' : st.status === 'connected' ? '🟠' : '🔴'
    const verdict = ok ? 'ডেটা আসছে ✅' : st.status === 'connected' ? 'সকেট খোলা কিন্তু ডেটা আসছে না ❌ (SSID বাতিল হতে পারে)' : 'সংযোগ নেই ❌'
    const ago = (v) => (v == null ? '—' : v + 's আগে')
    await say(`${icon} <b>OTC</b>: ${esc(st.status)} — ${verdict}\nঅ্যাকাউন্ট: ${esc(st.email || '—')} (${esc(st.mode)})\nখোলা OTC পেয়ার: ${esc(st.openPairs)}/${esc(st.pairs)} · রিয়েল (Quotex) খোলা: ${esc(st.realOpen ?? 0)}\nশেষ লাইভ টিক: ${ago(st.lastTickAgo)}\nশেষ সফল ডেটা-পরীক্ষা: ${ago(st.probeOkAgo)} (ব্যর্থ: ${esc(st.probeFails || 0)})${st.probeErr ? '\nপরীক্ষার ত্রুটি: ' + esc(st.probeErr) : ''}${st.error ? '\nসমস্যা: ' + esc(st.error) : ''}`)
    return
  }
  if (cmd === '/otcreconnect') { const r = await workerCall('/reconnect', 'POST', {}, 8000); await say(r.ok ? '🔄 আবার সংযোগের চেষ্টা শুরু হলো।' : '⚠️ ব্যর্থ'); return }
  if (cmd === '/otcpin') {
    const r = await workerCall('/pin', 'POST', { code: rest[0] || '' }, 8000)
    await wipe()
    await say(r.ok ? '✅ PIN পাঠানো হয়েছে, সংযোগ হলে জানাব।' : r.error === 'no_pin_needed' ? 'ℹ️ এখন PIN লাগছে না।' : '⚠️ কোড ঠিক নেই (শুধু সংখ্যা, ৪–৮ ডিজিট)।')
    return
  }
  if (cmd === '/otclogin') {
    const email = rest[0] || ''
    const password = rest.slice(1).join(' ')
    const r = await workerCall('/login', 'POST', { email, password }, 8000)
    await wipe() // পাসওয়ার্ডসহ মেসেজ চ্যাট থেকে মুছে ফেলা হয়
    await say(r.ok ? '✅ লগইন তথ্য নেওয়া হয়েছে (মেসেজ মুছে দিয়েছি)। সংযোগের ফল জানাব।' : '⚠️ ফরম্যাট: /otclogin email password')
    return
  }
  if (cmd === '/otcssid') {
    const r = await workerCall('/ssid', 'POST', { ssid: rest.join('') }, 8000)
    await wipe()
    await say(r.ok ? '✅ SSID নেওয়া হয়েছে (মেসেজ মুছে দিয়েছি)। এখন Quotex ট্যাবটা বন্ধ করুন (লগআউট নয়) — খোলা থাকলে Quotex টোকেন বাতিল করে। ১–২ মিনিটে ফল জানাব।' : '⚠️ আগে /otclogin দিয়ে ইমেইল দিন, তারপর /otcssid টোকেন।')
  }
}

// ── USDT অন-চেইন যাচাই (BSC) ─────────────────────────────────────
async function verifyUsdt(txHash, expectUsdt) {
  try {
    const r = await fetch(CFG.bscRpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }),
      signal: AbortSignal.timeout(9000),
    })
    const j = await r.json()
    const rc = j.result
    if (!rc) return { state: 'notfound' }
    if (rc.status !== '0x1') return { state: 'failed' }
    const me = CFG.usdtAddress.toLowerCase().slice(2)
    let got = 0n
    for (const l of rc.logs || []) {
      if (String(l.address).toLowerCase() !== USDT_BSC_CONTRACT) continue
      const tp = l.topics || []
      if (String(tp[0]).toLowerCase() !== TRANSFER_TOPIC || tp.length < 3) continue
      if (String(tp[2]).toLowerCase().endsWith(me)) got += BigInt(l.data)
    }
    if (got === 0n) return { state: 'no_transfer' }
    const amount = Number(got / 10n ** 14n) / 10000 // BSC USDT = 18 decimals
    return { state: amount + 0.0001 >= expectUsdt ? 'ok' : 'low', amount }
  } catch {
    return { state: 'error' }
  }
}

const chainLine = (c, p) => {
  if (!c) return null
  const map = {
    ok: `🔗 অন-চেইন: ✅ ${c.amount} USDT পাওয়া গেছে`,
    low: `🔗 অন-চেইন: ⚠️ মাত্র ${c.amount} USDT (দরকার ${p.amount})`,
    notfound: '🔗 অন-চেইন: ⏳ ট্রানজেকশন পাওয়া যায়নি (এখনো কনফার্ম হয়নি বা ভুল হ্যাশ)',
    failed: '🔗 অন-চেইন: ❌ ট্রানজেকশন ব্যর্থ',
    no_transfer: '🔗 অন-চেইন: ⚠️ আপনার ঠিকানায় USDT ট্রান্সফার নেই',
    error: '🔗 অন-চেইন: যাচাই করা যায়নি',
  }
  return map[c.state] || null
}

// ── পেমেন্ট ───────────────────────────────────────────────────────
const payId = (tx) => crypto.createHash('sha256').update(String(tx).trim().toLowerCase()).digest('hex').slice(0, 20)

const pubPayment = (id, p) => ({
  id,
  userId: p.userId,
  name: p.name,
  username: p.username || '',
  method: p.method,
  sender: p.sender || '',
  txId: p.txId,
  amount: p.amount,
  currency: p.currency,
  promoCode: p.promoCode || '',
  status: p.status,
  createdAt: iso(p.createdAt),
  decidedAt: iso(p.decidedAt),
  chain: p.chain || null,
})

function adminPaymentText(p) {
  return [
    `💳 <b>নতুন পেমেন্ট রিকোয়েস্ট</b>`,
    ``,
    `👤 নাম: <b>${esc(p.name)}</b>`,
    `🆔 TG ID: <code>${esc(p.userId)}</code>`,
    p.username ? `📎 @${esc(p.username)}` : null,
    `💰 পরিমাণ: <b>${esc(p.amount)} ${esc(p.currency)}</b>`,
    `📱 মেথড: <b>${METHOD_LABEL[p.method] || esc(p.method)}</b>`,
    p.sender ? `☎️ প্রেরক: <code>${esc(p.sender)}</code>` : null,
    `🔑 TrxID: <code>${esc(p.txId)}</code>`,
    p.promoCode ? `🎟️ প্রমো: <code>${esc(p.promoCode)}</code>` : `🎟️ প্রমো: নেই`,
    chainLine(p.chain, p),
  ].filter((x) => x !== null).join('\n')
}

const panelButton = () => CFG.frontendUrl
  ? [{ text: '📊 অ্যাডমিন প্যানেল', web_app: { url: `${CFG.frontendUrl}/admin.html` } }]
  : null

async function notifyNewPayment(id) {
  const ref = db.collection('payments').doc(id)
  const s = await ref.get()
  if (!s.exists) return
  const p = s.data()
  if (p.status !== 'pending') return
  let chain = p.chain || null
  if (p.method === 'usdt' && (!chain || chain.state === 'notfound' || chain.state === 'error')) {
    chain = await verifyUsdt(p.txId, p.amount)
    await ref.update({ chain })
  }
  const kb = [[
    { text: '✅ কনফার্ম', callback_data: `ap:${id}` },
    { text: '❌ রিজেক্ট', callback_data: `rj:${id}` },
  ]]
  const pb = panelButton()
  if (pb) kb.push(pb)
  const msgs = []
  for (const a of ADMIN_IDS) {
    const r = await sendA(a, adminPaymentText({ ...p, chain }), { reply_markup: { inline_keyboard: kb } })
    if (r.ok) msgs.push({ chatId: a, messageId: r.result.message_id })
  }
  await ref.update({ notified: msgs.length > 0, adminMsgs: msgs, notifyTries: FieldValue.increment(1) })
  // টেলিগ্রামে পাঠানো না গেলে ২০ মিনিট অপেক্ষা না করে দ্রুত আবার চেষ্টা (সর্বোচ্চ ৬ বার)
  if (!msgs.length && (p.notifyTries || 0) < 6) setTimeout(() => notifyNewPayment(id).catch(() => {}), 15000)
}

async function markAdminMessages(p, label) {
  for (const m of p.adminMsgs || []) {
    await tgA('editMessageReplyMarkup', {
      chat_id: m.chatId,
      message_id: m.messageId,
      reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'noop' }]] },
    })
  }
}

app.post('/api/payments', ipLimiter, auth, payLimiter, ah(async (req, res) => {
  const { uid, tgUser } = req
  const { method, senderNumber, txId, promoCode } = req.body || {}
  if (!methodsEnabled().includes(method)) return res.status(400).json({ ok: false, error: 'invalid_method' })

  const tx = String(txId || '').trim()
  if (method === 'usdt' ? !/^0x[a-fA-F0-9]{64}$/.test(tx) : !/^[A-Za-z0-9]{6,24}$/.test(tx)) {
    return res.status(400).json({ ok: false, error: 'invalid_txid' })
  }

  let sender = String(senderNumber || '').replace(/[\s-]/g, '')
  if (method === 'usdt') {
    if (sender && !/^0x[a-fA-F0-9]{40}$/.test(sender)) return res.status(400).json({ ok: false, error: 'invalid_sender' })
  } else {
    sender = sender.replace(/^\+?88/, '')
    if (!/^01[3-9]\d{8}$/.test(sender)) return res.status(400).json({ ok: false, error: 'invalid_sender' })
  }

  const promoOk = !!CFG.promoCode && String(promoCode || '').trim().toUpperCase() === CFG.promoCode
  const { amount, currency } = priceFor(method, promoOk)
  const id = payId(tx)
  const pref = db.collection('payments').doc(id)
  const uref = userRef(uid)
  const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ')
  const username = tgUser.username || ''

  const out = await db.runTransaction(async (t) => {
    const ps = await t.get(pref)
    if (ps.exists) return { dup: true, mine: ps.data().userId === uid, status: ps.data().status }
    const us = await t.get(uref)
    const u = us.exists ? us.data() : {}
    if (u.pendingPaymentId) {
      const pp = await t.get(db.collection('payments').doc(u.pendingPaymentId))
      if (pp.exists && pp.data().status === 'pending') return { blocked: true }
    }
    t.set(pref, {
      userId: uid, name, username, method, sender, txId: tx, amount, currency,
      promoCode: promoOk ? CFG.promoCode : '', status: 'pending',
      notified: false, notifyTries: 0, adminMsgs: [], chain: null,
      createdAt: FieldValue.serverTimestamp(),
    })
    t.set(uref, { pendingPaymentId: id, name, username }, { merge: true })
    return { created: true }
  })

  if (out.dup) {
    if (out.mine) return res.json({ ok: true, duplicate: true, status: out.status })
    return res.status(409).json({ ok: false, error: 'txid_used' })
  }
  if (out.blocked) return res.status(409).json({ ok: false, error: 'already_pending' })

  res.json({ ok: true })
  notifyNewPayment(id).catch((e) => console.error('notifyNewPayment:', e))
}))

// অ্যাপ্রুভ / রিজেক্ট — বট-বাটন ও অ্যাডমিন অ্যাপ দুটোই এটা ব্যবহার করে
async function decidePayment(id, action, deciderId) {
  const pref = db.collection('payments').doc(id)
  const out = await db.runTransaction(async (t) => {
    const ps = await t.get(pref)
    if (!ps.exists) return { error: 'not_found' }
    const p = ps.data()
    if (p.status !== 'pending') return { error: 'already', status: p.status, p }
    const uref = userRef(p.userId)
    const us = await t.get(uref)
    const u = us.exists ? us.data() : {}
    const now = new Date()
    const lang = u.lang || 'bn'

    if (action === 'approve') {
      const cur = effectiveStatus(u, now) === 'approved' ? toDate(u.expiresAt) : null
      const base = cur && cur > now ? cur : now
      const expiresAt = new Date(base.getTime() + CFG.subDays * DAY)
      t.update(pref, { status: 'approved', decidedAt: FieldValue.serverTimestamp(), decidedBy: String(deciderId) })
      t.set(uref, {
        status: 'approved', expiresAt, approvedAt: FieldValue.serverTimestamp(),
        lastPaymentId: id, name: p.name, username: p.username || '',
        pendingPaymentId: FieldValue.delete(),
        remind3Sent: false, remind1Sent: false, expiredNotified: false,
      }, { merge: true })
      return { ok: true, p, lang, expiresAt }
    }

    t.update(pref, { status: 'rejected', decidedAt: FieldValue.serverTimestamp(), decidedBy: String(deciderId) })
    const patch = { pendingPaymentId: FieldValue.delete() }
    const eff = effectiveStatus({ ...u, pendingPaymentId: null }, now)
    if (eff === 'free' || eff === 'rejected') patch.status = 'rejected'
    t.set(uref, patch, { merge: true })
    return { ok: true, p, lang }
  })

  if (out.error) return out
  const r = await send(
    out.p.userId,
    action === 'approve' ? tr(out.lang, 'approved', fmtDate(out.expiresAt, out.lang)) : tr(out.lang, 'rejected'),
  )
  out.userNotified = !!r.ok
  await markAdminMessages(out.p, action === 'approve' ? '✅ কনফার্ম হয়েছে' : '❌ রিজেক্ট হয়েছে')
  return out
}

// ══════════════════════════════════════════════════════════════════
//  অ্যাডমিন API (শুধু ADMIN_TELEGRAM_ID)
// ══════════════════════════════════════════════════════════════════
const adminChain = [ipLimiter, auth, adminOnly]

app.post('/api/admin/dashboard', ...adminChain, ah(async (req, res) => {
  const now = new Date()
  const d30 = new Date(now.getTime() - 30 * DAY)

  const countOf = async (q) => {
    try { return (await q.count().get()).data().count } catch { return (await q.get()).size }
  }
  const [total, approvedSnap, expiredN, discN, pendSnap, paidSnap, recentSnap] = await Promise.all([
    countOf(db.collection('users')),
    db.collection('users').where('status', '==', 'approved').get(),
    countOf(db.collection('users').where('status', '==', 'expired')),
    countOf(db.collection('users').where('status', '==', 'disconnected')),
    db.collection('payments').where('status', '==', 'pending').limit(50).get(),
    db.collection('payments').where('status', '==', 'approved').limit(5000).get(),
    db.collection('payments').orderBy('createdAt', 'desc').limit(10).get(),
  ])

  let active = 0, lapsed = 0
  const soon = []
  approvedSnap.forEach((d) => {
    const u = d.data()
    const exp = toDate(u.expiresAt)
    if (exp && exp > now) {
      active++
      if (exp - now <= 7 * DAY) soon.push({ id: d.id, name: u.name || '', username: u.username || '', expiresAt: exp.toISOString() })
    } else lapsed++
  })
  soon.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))

  const rev = { bdt: 0, usdt: 0, bdt30: 0, usdt30: 0 }
  paidSnap.forEach((d) => {
    const p = d.data()
    const key = p.currency === 'USDT' ? 'usdt' : 'bdt'
    rev[key] += p.amount || 0
    const at = toDate(p.decidedAt)
    if (at && at >= d30) rev[key + '30'] += p.amount || 0
  })

  const pending = pendSnap.docs.map((d) => pubPayment(d.id, d.data()))
  pending.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))

  res.json({
    ok: true,
    totals: {
      users: total,
      active,
      expired: expiredN + discN + lapsed,
      free: Math.max(0, total - active - expiredN - discN - lapsed),
      pendingPayments: pending.length,
    },
    revenue: rev,
    expiringSoon: soon.slice(0, 15),
    pending,
    recent: recentSnap.docs.map((d) => pubPayment(d.id, d.data())),
    subDays: CFG.subDays,
  })
}))

app.post('/api/admin/payments', ...adminChain, ah(async (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.body?.status) ? req.body.status : 'all'
  const q = status === 'all'
    ? db.collection('payments').orderBy('createdAt', 'desc').limit(150)
    : db.collection('payments').where('status', '==', status).limit(150)
  const snap = await q.get()
  const list = snap.docs.map((d) => pubPayment(d.id, d.data()))
  list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  res.json({ ok: true, payments: list })
}))

app.post('/api/admin/decide', ...adminChain, ah(async (req, res) => {
  const id = String(req.body?.id || '')
  const action = req.body?.action
  if (!/^[a-f0-9]{20}$/.test(id) || !['approve', 'reject'].includes(action)) {
    return res.status(400).json({ ok: false, error: 'bad_request' })
  }
  const r = await decidePayment(id, action, req.uid)
  if (r.error === 'not_found') return res.status(404).json({ ok: false, error: 'not_found' })
  if (r.error === 'already') return res.status(409).json({ ok: false, error: 'already', status: r.status })
  res.json({ ok: true, userNotified: !!r.userNotified })
}))

app.post('/api/admin/users', ...adminChain, ah(async (req, res) => {
  const filter = ['active', 'expired', 'pending', 'free', 'all'].includes(req.body?.filter) ? req.body.filter : 'all'
  const search = String(req.body?.q || '').trim().toLowerCase()
  const snap = await db.collection('users').limit(1500).get()
  const now = new Date()
  let list = snap.docs.map((d) => {
    const u = d.data()
    return {
      id: d.id,
      name: u.name || '',
      username: u.username || '',
      status: effectiveStatus(u, now),
      expiresAt: iso(u.expiresAt),
      lang: u.lang || 'bn',
      lastSeen: iso(u.lastSeen),
    }
  })
  if (filter === 'active') list = list.filter((u) => u.status === 'approved')
  else if (filter === 'expired') list = list.filter((u) => u.status === 'expired')
  else if (filter === 'pending') list = list.filter((u) => u.status === 'pending')
  else if (filter === 'free') list = list.filter((u) => u.status === 'free' || u.status === 'rejected')
  if (search) list = list.filter((u) => `${u.id} ${u.name} ${u.username}`.toLowerCase().includes(search))
  list.sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')))
  res.json({ ok: true, users: list.slice(0, 300), total: list.length })
}))

app.post('/api/admin/user/disconnect', ...adminChain, ah(async (req, res) => {
  const uid = String(req.body?.userId || '')
  if (!/^\d{3,15}$/.test(uid)) return res.status(400).json({ ok: false, error: 'bad_request' })
  const s = await userRef(uid).get()
  if (!s.exists) return res.status(404).json({ ok: false, error: 'not_found' })
  const lang = s.data().lang || 'bn'
  await userRef(uid).set({ status: 'disconnected', expiresAt: new Date(0), expiredNotified: true }, { merge: true })
  const r = await send(uid, tr(lang, 'disconnected'))
  res.json({ ok: true, userNotified: !!r.ok })
}))

app.post('/api/admin/user/grant', ...adminChain, ah(async (req, res) => {
  const uid = String(req.body?.userId || '')
  const days = Math.floor(num(req.body?.days, 0))
  if (!/^\d{3,15}$/.test(uid) || days < 1 || days > 365) return res.status(400).json({ ok: false, error: 'bad_request' })
  const ref = userRef(uid)
  const out = await db.runTransaction(async (t) => {
    const s = await t.get(ref)
    const u = s.exists ? s.data() : {}
    const now = new Date()
    const cur = effectiveStatus(u, now) === 'approved' ? toDate(u.expiresAt) : null
    const base = cur && cur > now ? cur : now
    const expiresAt = new Date(base.getTime() + days * DAY)
    t.set(ref, {
      status: 'approved', expiresAt, approvedAt: FieldValue.serverTimestamp(),
      remind3Sent: false, remind1Sent: false, expiredNotified: false,
    }, { merge: true })
    return { expiresAt, lang: u.lang || 'bn' }
  })
  const r = await send(uid, tr(out.lang, 'granted', fmtDate(out.expiresAt, out.lang)))
  res.json({ ok: true, expiresAt: out.expiresAt.toISOString(), userNotified: !!r.ok })
}))

// ── ব্রডকাস্ট ─────────────────────────────────────────────────────
let broadcastRunning = false

app.post('/api/admin/broadcast', ...adminChain, ah(async (req, res) => {
  if (broadcastRunning) return res.status(409).json({ ok: false, error: 'busy' })
  const text = String(req.body?.text || '').trim()
  const audience = ['all', 'active', 'free', 'expired'].includes(req.body?.audience) ? req.body.audience : 'all'
  if (!text || text.length > 3500) return res.status(400).json({ ok: false, error: 'invalid_text' })

  const snap = await db.collection('users').get()
  const now = new Date()
  const ids = []
  snap.forEach((d) => {
    const s = effectiveStatus(d.data(), now)
    const hit = audience === 'all'
      || (audience === 'active' && s === 'approved')
      || (audience === 'expired' && s === 'expired')
      || (audience === 'free' && (s === 'free' || s === 'rejected' || s === 'pending'))
    if (hit) ids.push(d.id)
  })

  const ref = db.collection('broadcasts').doc()
  await ref.set({
    text, audience, total: ids.length, sent: 0, failed: 0, status: 'running',
    by: req.uid, createdAt: FieldValue.serverTimestamp(),
  })
  broadcastRunning = true
  res.json({ ok: true, id: ref.id, total: ids.length })

  ;(async () => {
    let sent = 0, failed = 0
    try {
      for (let i = 0; i < ids.length; i++) {
        const r = await send(ids[i], text, { parse_mode: undefined })
        if (r.ok) sent++; else failed++
        if ((i + 1) % 20 === 0) await ref.update({ sent, failed })
        await sleep(45) // ~২২ মেসেজ/সেকেন্ড (টেলিগ্রাম লিমিটের নিচে)
      }
    } finally {
      await ref.update({ sent, failed, status: 'done', finishedAt: FieldValue.serverTimestamp() }).catch(() => {})
      broadcastRunning = false
      await send(req.uid, `📣 ব্রডকাস্ট শেষ\n\n✅ পৌঁছেছে: <b>${sent}</b>\n❌ ব্যর্থ: <b>${failed}</b> (বট Start করেননি/ব্লক)`)
    }
  })().catch((e) => { console.error('broadcast error:', e); broadcastRunning = false })
}))

app.post('/api/admin/broadcast/status', ...adminChain, ah(async (req, res) => {
  const id = String(req.body?.id || '')
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) return res.status(400).json({ ok: false, error: 'bad_request' })
  const s = await db.collection('broadcasts').doc(id).get()
  if (!s.exists) return res.status(404).json({ ok: false, error: 'not_found' })
  const b = s.data()
  res.json({ ok: true, status: b.status, total: b.total, sent: b.sent, failed: b.failed })
}))

// ══════════════════════════════════════════════════════════════════
//  টেলিগ্রাম webhook (বট)
// ══════════════════════════════════════════════════════════════════
const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''))
  const y = Buffer.from(String(b || ''))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

app.post(`/webhook/${WH_SECRET}`, (req, res) => {
  if (!safeEq(req.get('x-telegram-bot-api-secret-token'), WH_SECRET)) return res.sendStatus(403)
  res.sendStatus(200)
  handleUpdate(req.body).catch((e) => console.error('update error:', e))
})

async function handleUpdate(u, viaAdmin = false) {
  if (u?.callback_query) return onCallback(u.callback_query)
  if (u?.message?.text) return onMessage(u.message, viaAdmin)
}

// আলাদা অ্যাডমিন বটের webhook
if (SEP) {
  app.post(`/webhook-admin/${WH_SECRET}`, (req, res) => {
    if (!safeEq(req.get('x-telegram-bot-api-secret-token'), WH_SECRET)) return res.sendStatus(403)
    res.sendStatus(200)
    handleUpdate(req.body, true).catch((e) => console.error('admin update error:', e))
  })
}

async function onMessage(m, viaAdmin = false) {
  if (m.chat?.type !== 'private' || !m.from) return
  const from = String(m.from.id)
  const text = String(m.text || '').trim()
  const isAdmin = ADMIN_IDS.includes(from)

  if (isAdmin && viaAdmin && awaitAmount && awaitAmount.chat === m.chat.id && Date.now() < awaitAmount.until && text && !text.startsWith('/')) {
    const n = Number(String(text).replace(/[^\d.]/g, ''))
    if (String(text).trim().length <= 10 && Number.isFinite(n) && n > 0) {
      awaitAmount = null
      await autoLoad()
      const r = await autoApply({ base: n })
      await sendA(m.chat.id, autoText() + (r.err ? `\n\n⚠️ ${esc(r.err)}` : '\n\n✅ শুরুর অঙ্ক বদলানো হয়েছে'), { reply_markup: autoKb() })
      return
    }
  }
  if (isAdmin && viaAdmin && awaitSsid && awaitSsid.chat === m.chat.id && Date.now() < awaitSsid.until && text && !text.startsWith('/') && text.replace(/\s+/g, '').length >= 20) {
    awaitSsid = null
    await otcCommand(m, '/otcssid ' + text.trim(), true) // বাটন চেপে পাঠানো — কমান্ড টাইপ লাগেনি
    return
  }
  if (isAdmin && /^\/otc(status|pin|login|ssid|reconnect)(@\w+)?(\s|$)/i.test(text)) { await otcCommand(m, text, viaAdmin); return }
  if (isAdmin && viaAdmin && /^\/auto(@\w+)?(\s|$)/i.test(text)) { await autoCommand(m); return }
  if (isAdmin && viaAdmin && /^\/stats(@\w+)?(\s|$)/i.test(text)) { await autoLoad(); await sendA(m.chat.id, statsText()); return }
  if (isAdmin && viaAdmin && /^\/tdebug(@\w+)?(\s|$)/i.test(text)) {
    const r = await workerCall('/tdebug', 'GET', null, 10000)
    if (!r.ok) { await sendA(m.chat.id, '⚠️ ওয়ার্কার সংযুক্ত নেই (' + esc(r.error || '') + ')'); return }
    const lines = (r.found || []).map((x) => esc(x[0]) + ' = ' + esc(x[1])).join('\n') || '— টুর্নামেন্ট সংক্রান্ত কিছু পাওয়া যায়নি —'
    await sendA(m.chat.id, `🏆 <b>টুর্নামেন্ট ডিবাগ</b>\nঅটো-পাওয়া ID: ${esc(r.autoId || 'নেই')}\nব্যালেন্স কী: ${esc(Object.keys(r.balances || {}).join(', ') || '—')}\nমেথড: ${esc((r.methods || []).join(', '))}\n\n<code>${lines.slice(0, 2500)}</code>`)
    return
  }
  if (isAdmin && viaAdmin && /^\/tid(@\w+)?(\s|$)/i.test(text)) {
    await autoLoad()
    const r = await autoApply({ tid: text.split(/\s+/)[1] || '' })
    await sendA(m.chat.id, r.err ? '⚠️ ' + r.err + '\nফরম্যাট: /tid 12345' : `🏆 টুর্নামেন্ট ID সেট: ${AUTO.tid}\nএবার অটো-মেনুতে 🏆 টুর্নামেন্ট চাপুন।`)
    return
  }

  // অ্যাডমিন বট: শুধু অ্যাডমিন প্যানেল
  if (viaAdmin) {
    if (!isAdmin) { await sendA(m.chat.id, '⛔ এই বট শুধু অ্যাডমিনের জন্য।'); return }
    await ensureMenuBtn(m.chat.id, /^\/start/i.test(text) || text === '📋 মেনু')
    await sendA(m.chat.id, '📊 <b>অ্যাডমিন প্যানেল</b>\nনিচের বাটন চাপুন — কমান্ড টাইপ করা লাগবে না।', { reply_markup: mainKb() })
    return
  }

  if (/^\/start(@\w+)?(\s|$)/.test(text)) {
    const s = await userRef(from).get()
    const lang = s.exists && s.data().lang ? s.data().lang : (String(m.from.language_code || '').startsWith('bn') ? 'bn' : 'en')
    await userRef(from).set({
      botStarted: true,
      name: [m.from.first_name, m.from.last_name].filter(Boolean).join(' '),
      username: m.from.username || '',
      lang,
      ...(s.exists ? {} : { status: 'free', firstSeen: FieldValue.serverTimestamp() }),
    }, { merge: true })
    const extra = CFG.frontendUrl
      ? { reply_markup: { inline_keyboard: [[{ text: tr(lang, 'open'), web_app: { url: CFG.frontendUrl } }]] } }
      : {}
    await send(m.chat.id, tr(lang, 'welcome'), extra)
    return
  }

  if (isAdmin && /^\/(admin|panel)(@\w+)?(\s|$)/.test(text)) {
    const pb = panelButton()
    await send(
      m.chat.id,
      pb ? '📊 <b>অ্যাডমিন প্যানেল</b>' : '⚠️ FRONTEND_URL সেট নেই — Render ENV-এ দিন।',
      pb ? { reply_markup: { inline_keyboard: [pb] } } : {},
    )
  }
}

async function onCallback(cb) {
  const ack = (text, alert = false) => tgA('answerCallbackQuery', { callback_query_id: cb.id, text, show_alert: alert })
  const fromId = String(cb.from?.id)
  if (!ADMIN_IDS.includes(fromId)) return ack('⛔ অনুমতি নেই', true)

  const data = String(cb.data || '')
  if (/^(au|ot|pk):/.test(data)) return menuCallback(cb, data)
  const m = /^(ap|rj):([a-f0-9]{20})$/.exec(data)
  if (!m) return ack('ok')

  const action = m[1] === 'ap' ? 'approve' : 'reject'
  const r = await decidePayment(m[2], action, fromId)

  if (r.error === 'not_found') return ack('❌ পেমেন্ট পাওয়া যায়নি', true)
  if (r.error === 'already') {
    await ack(`ℹ️ আগেই প্রসেস হয়েছে (${r.status})`)
    if (cb.message) {
      await tgA('editMessageReplyMarkup', {
        chat_id: cb.message.chat.id,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [[{ text: r.status === 'approved' ? '✅ কনফার্ম হয়েছে' : '❌ রিজেক্ট হয়েছে', callback_data: 'noop' }]] },
      })
    }
    return
  }
  await ack(action === 'approve' ? '✅ কনফার্ম সফল' : '❌ রিজেক্ট করা হয়েছে')
  if (!r.userNotified) {
    await sendA(
      fromId,
      `⚠️ ইউজার <code>${esc(r.p.userId)}</code> (${esc(r.p.name)})-কে বার্তা পাঠানো যায়নি — সম্ভবত বট Start করেননি বা ব্লক করেছেন।\nঅ্যাপে তার স্ট্যাটাস ঠিকই আপডেট হয়েছে।`,
    )
  }
}

// ══════════════════════════════════════════════════════════════════
//  ব্যাকগ্রাউন্ড কাজ: মেয়াদ নোটিফিকেশন + আটকে থাকা পেমেন্ট নোটিফিকেশন
// ══════════════════════════════════════════════════════════════════
let jobRunning = false
async function expiryJob() {
  if (jobRunning) return
  jobRunning = true
  try {
    const now = new Date()
    const snap = await db.collection('users').where('status', '==', 'approved').get()
    for (const d of snap.docs) {
      const u = d.data()
      const exp = toDate(u.expiresAt)
      if (!exp) continue
      const left = exp.getTime() - now.getTime()
      const lang = u.lang || 'bn'

      if (left <= 0) {
        if (!u.expiredNotified) {
          await d.ref.set({ status: 'expired', expiredNotified: true }, { merge: true })
          await send(d.id, tr(lang, 'expired'))
        } else {
          await d.ref.set({ status: 'expired' }, { merge: true })
        }
      } else if (left <= DAY) {
        if (!u.remind1Sent) {
          await d.ref.set({ remind1Sent: true, remind3Sent: true }, { merge: true })
          await send(d.id, tr(lang, 'remind1', fmtDate(exp, lang)))
        }
      } else if (left <= 3 * DAY) {
        if (!u.remind3Sent) {
          await d.ref.set({ remind3Sent: true }, { merge: true })
          await send(d.id, tr(lang, 'remind3', fmtDate(exp, lang)))
        }
      }
      await sleep(60)
    }

    // অ্যাডমিনকে নোটিফিকেশন যায়নি এমন পেন্ডিং পেমেন্ট আবার চেষ্টা
    const pend = await db.collection('payments').where('status', '==', 'pending').limit(50).get()
    for (const d of pend.docs) {
      const p = d.data()
      if (p.notified === false && (p.notifyTries || 0) < 10) await notifyNewPayment(d.id)
    }
  } catch (e) {
    console.error('expiryJob error:', e)
  } finally {
    jobRunning = false
  }
}

// ── Start ─────────────────────────────────────────────────────────
const PORT = num(env.PORT, 5000)
app.listen(PORT, async () => {
  console.log(`✅ Server running on port ${PORT}`)

  if (BASE_URL.startsWith('https://')) {
    const r = await tg('setWebhook', {
      url: `${BASE_URL}/webhook/${WH_SECRET}`,
      secret_token: WH_SECRET,
      allowed_updates: ['message', 'callback_query'],
    })
    console.log('Webhook:', r.ok ? 'OK' : r.description)

    if (SEP) {
      const ra = await tgA('setWebhook', {
        url: `${BASE_URL}/webhook-admin/${WH_SECRET}`,
        secret_token: WH_SECRET,
        allowed_updates: ['message', 'callback_query'],
      })
      console.log('Admin webhook:', ra.ok ? 'OK' : ra.description)
      await tgA('setMyCommands', { commands: [{ command: 'start', description: '📋 মেনু খুলুন' }, { command: 'auto', description: '🤖 অটো-ট্রেড প্যানেল' }, { command: 'stats', description: '📊 পরিসংখ্যান' }, { command: 'tdebug', description: '🏆 টুর্নামেন্ট তালিকা' }] }).catch(() => {})
      for (const a of ADMIN_IDS) ensureMenuBtn(a, true).catch(() => {}) // প্রতিবার ডিপ্লয়ে মেনু বাটন আবার বসে
      if (CFG.frontendUrl) {
        await tgA('setChatMenuButton', {
          menu_button: { type: 'web_app', text: '📊 Admin', web_app: { url: `${CFG.frontendUrl}/admin.html` } },
        })
      }
    }

    if (CFG.frontendUrl) {
      await tg('setChatMenuButton', {
        menu_button: { type: 'web_app', text: 'Open App', web_app: { url: CFG.frontendUrl } },
      })
      for (const a of SEP ? [] : ADMIN_IDS) {
        await tg('setChatMenuButton', {
          chat_id: a,
          menu_button: { type: 'web_app', text: '📊 Admin', web_app: { url: `${CFG.frontendUrl}/admin.html` } },
        })
      }
    }
  } else {
    console.warn('⚠️ PUBLIC_URL/RENDER_EXTERNAL_URL (https) নেই — webhook সেট হয়নি, অ্যাডমিন বাটন কাজ করবে না')
  }

  // webhook স্বয়ংক্রিয় মেরামত: অন্য কোনো সার্ভার (পুরোনো সার্ভিস) বটের webhook নিয়ে নিলে ফিরিয়ে আনে
  if (BASE_URL.startsWith('https://')) {
    const heal = async () => {
      try {
        const want = [[tg, `${BASE_URL}/webhook/${WH_SECRET}`, 'main']]
        if (SEP) want.push([tgA, `${BASE_URL}/webhook-admin/${WH_SECRET}`, 'admin'])
        for (const [fn, url, name] of want) {
          const info = await fn('getWebhookInfo', {})
          const bad = info?.ok && (info.result?.url !== url || ((info.result?.pending_update_count || 0) > 3 && info.result?.last_error_message))
          if (bad) {
            const r = await fn('setWebhook', { url, secret_token: WH_SECRET, allowed_updates: ['message', 'callback_query'] })
            console.log(`Webhook heal (${name}):`, r.ok ? 'reset' : r.description)
          }
        }
      } catch (e) { console.error('webhook heal error:', e?.message) }
    }
    setTimeout(heal, 20000)
    setInterval(heal, 3 * 60 * 1000).unref?.()
  }

  if (workerOn()) {
    otcRestoreSession().catch((e) => console.error('otc restore error:', e?.message))
    setTimeout(otcMonitorTick, 25000)
    setInterval(otcMonitorTick, 60000).unref?.()
  }
  setTimeout(expiryJob, 15000)
  setInterval(expiryJob, 5 * 60 * 1000)

  // Render ফ্রি সার্ভার ১৫ মিনিট নিষ্ক্রিয় থাকলে ঘুমিয়ে যায় — নিজেকে জাগিয়ে রাখি
  if (BASE_URL.startsWith('https://') && env.KEEP_ALIVE !== 'false') {
    setInterval(() => { fetch(`${BASE_URL}/health`).catch(() => {}) }, 9 * 60 * 1000).unref?.()
  }
})
