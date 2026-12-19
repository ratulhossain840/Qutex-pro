// FILE: api.js
// PATH: src/api.js
//
// নেটওয়ার্ক ক্লায়েন্ট:
//  • ব্যাকএন্ড (Render) কল — প্রতিটি রিকোয়েস্টে Telegram initData হেডার যায়,
//    সার্ভার HMAC দিয়ে যাচাই করে। (আগের মতো নকল ইউজার-আইডি আর নেই।)
//  • Twelve Data (ইউজারের নিজের key, ব্রাউজার থেকে সরাসরি)
//  • ডিভাইসে key সংরক্ষণ (localStorage, try/catch সহ)
//
// সব ফাংশন কখনো throw করে না; { ok:false, error:'…' } ফেরত দেয়।

const BACKEND = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '')

// ── Telegram ──────────────────────────────────────────────
export const tg = () => (typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined)
export const initData = () => tg()?.initData || ''
export const tgUserLang = () => String(tg()?.initDataUnsafe?.user?.language_code || '')
export const inTelegram = () => !!initData()

export function tgReady() {
  try {
    const w = tg()
    if (!w) return
    w.ready()
    w.expand()
    try { w.disableVerticalSwipes?.() } catch { /* পুরোনো ক্লায়েন্ট */ }
    try { w.setHeaderColor?.('#0a0e17'); w.setBackgroundColor?.('#0a0e17') } catch { /* ignore */ }
  } catch { /* ignore */ }
}

export const haptic = (kind = 'light') => {
  try {
    const h = tg()?.HapticFeedback
    if (!h) return
    if (kind === 'success' || kind === 'error' || kind === 'warning') h.notificationOccurred(kind)
    else h.impactOccurred(kind)
  } catch { /* ignore */ }
}

export const openLink = (url) => {
  try {
    const w = tg()
    if (w && /^https?:\/\/t\.me\//i.test(url) && w.openTelegramLink) return w.openTelegramLink(url)
    if (w?.openLink) return w.openLink(url)
  } catch { /* ignore */ }
  window.open(url, '_blank', 'noopener')
}

// ── লোকাল স্টোরেজ ────────────────────────────────────────
export const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem(k)
      return v === null ? d : JSON.parse(v)
    } catch { return d }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { return false }
  },
  del(k) { try { localStorage.removeItem(k) } catch { /* ignore */ } },
}

export const KEYS = { gemini: 'qx_gemini_keys', twelve: 'qx_twelve_key', lang: 'qx_lang', balance: 'qx_rules_v2' }

export const loadGeminiKeys = () => {
  const a = store.get(KEYS.gemini, [])
  return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 4) : []
}
export const saveGeminiKeys = (arr) => store.set(KEYS.gemini, (arr || []).map((s) => String(s).trim()).filter(Boolean).slice(0, 4))
export const loadTwelveKey = () => String(store.get(KEYS.twelve, '') || '')
export const saveTwelveKey = (k) => store.set(KEYS.twelve, String(k || '').trim())

// ── ব্যাকএন্ড কল ─────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function once(method, path, body, ms) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(BACKEND + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': initData() },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
      signal: ctrl.signal,
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    return { status: res.status, data }
  } catch (e) {
    return { status: 0, data: null, aborted: e?.name === 'AbortError' }
  } finally {
    clearTimeout(timer)
  }
}

// Render ফ্রি প্ল্যান ঘুমিয়ে থাকলে প্রথম কল ধীর (~১ মিনিট) → বড় টাইমআউট + ১ বার পুনরায় চেষ্টা
export async function call(path, body, { method = 'POST', timeout = 20000, retry = true } = {}) {
  if (!BACKEND) return { ok: false, error: 'no_backend', status: 0 }
  let r = await once(method, path, body, timeout)
  if (retry && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    await sleep(1500)
    r = await once(method, path, body, Math.max(timeout, 30000))
  }
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network', status: 0 }
  const d = r.data && typeof r.data === 'object' ? r.data : {}
  if (r.status >= 200 && r.status < 300 && d.ok !== false) return { ...d, ok: true, status: r.status }
  return { ...d, ok: false, status: r.status, error: d.error || (r.status === 401 ? 'unauthorized' : r.status === 429 ? 'rate_limited' : 'server_error') }
}

// ঘুমন্ত সার্ভার জাগানো (অ্যাপ খোলার সাথে সাথে ছেড়ে দিন)
export const wakeBackend = () => call('/health', null, { method: 'GET', timeout: 60000, retry: false })

// ── ইউজার ────────────────────────────────────────────────
export const getConfig = () => call('/api/config', null, { method: 'GET', timeout: 45000 })
export const getMe = (lang) => call('/api/me', { lang }, { timeout: 45000 })
export const setLangRemote = (lang) => call('/api/lang', { lang }, { timeout: 15000, retry: false })
export const consumeSignal = () => call('/api/usage/consume', {}, { timeout: 12000 })
export const checkPromo = (code) => call('/api/promo', { code }, { timeout: 12000 })
// { method:'bkash'|'nagad'|'usdt', senderNumber, txId, promoCode }
export const submitPayment = (p) => call('/api/payments', p, { timeout: 25000 })

// ── অ্যাডমিন ─────────────────────────────────────────────
export const adminDashboard = () => call('/api/admin/dashboard', {}, { timeout: 30000 })
export const adminPayments = (status = 'pending') => call('/api/admin/payments', { status })
export const adminDecide = (id, action) => call('/api/admin/decide', { id, action }, { retry: false })
export const adminUsers = (filter = 'all', q = '') => call('/api/admin/users', { filter, q })
export const adminDisconnect = (userId) => call('/api/admin/user/disconnect', { userId }, { retry: false })
export const adminGrant = (userId, days) => call('/api/admin/user/grant', { userId, days }, { retry: false })
export const adminBroadcast = (text, audience = 'all') => call('/api/admin/broadcast', { text, audience }, { retry: false })
export const adminBroadcastStatus = (id) => call('/api/admin/broadcast/status', { id })

// ── Twelve Data (ইউজারের নিজের key) ───────────────────────
const TD = 'https://api.twelvedata.com'

const tdError = (status, code, message = '') => {
  const m = String(message).toLowerCase()
  if (code === 401 || m.includes('apikey') || m.includes('api key')) return 'td_key'
  if (code === 429 || m.includes('run out of api credits') || m.includes('limit')) return 'td_rate'
  if (code === 400 && (m.includes('symbol') || m.includes('not found'))) return 'td_symbol'
  if (code === 404) return 'td_symbol'
  return status === 0 ? 'network' : 'td_error'
}

async function tdGet(path, ms = 6000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(TD + path, { signal: ctrl.signal })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, data }
  } catch (e) {
    return { status: 0, data: {}, aborted: e?.name === 'AbortError' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * ১ মিনিটের ক্যান্ডেল (পুরোনো → নতুন, UTC সময়)। শেষটি চলমান ক্যান্ডেল হতে পারে —
 * ইঞ্জিনের closedCandles() সেটা বাদ দেয়।
 */
export async function fetchCandles(symbol, apikey, { interval = '1min', size = 150 } = {}) {
  if (!apikey) return { ok: false, error: 'td_nokey' }
  const q = `/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=${size}&timezone=UTC&order=ASC&apikey=${encodeURIComponent(apikey)}`
  const r = await tdGet(q, 6000)
  const d = r.data || {}
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network' }
  if (d.status === 'error' || !Array.isArray(d.values)) return { ok: false, error: tdError(r.status, d.code, d.message), message: d.message || '' }
  const values = d.values.filter((v) => v && v.datetime && v.open != null)
  if (values.length > 1 && values[0].datetime > values[values.length - 1].datetime) values.reverse()
  return { ok: true, candles: values }
}

// সেটিংসের "টেস্ট" বাটন: ১টি ক্রেডিটও খরচ করে না
export async function testTwelveKey(apikey) {
  if (!apikey) return { ok: false, error: 'td_nokey' }
  const r = await tdGet(`/api_usage?apikey=${encodeURIComponent(apikey)}`, 7000)
  const d = r.data || {}
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network' }
  if (d.status === 'error' || d.code) return { ok: false, error: tdError(r.status, d.code, d.message) }
  // current_usage = এই মিনিটের; দৈনিক হিসাব শুধু কিছু প্ল্যানে আসে
  return {
    ok: true,
    minuteUsage: d.current_usage ?? null,
    minuteLimit: d.plan_limit ?? null,
    dailyUsage: d.daily_usage ?? null,
    dailyLimit: d.plan_daily_limit ?? null,
    plan: d.plan_category || d.plan || '',
  }
}// FILE: api.js
// PATH: src/api.js
//
// নেটওয়ার্ক ক্লায়েন্ট:
//  • ব্যাকএন্ড (Render) কল — প্রতিটি রিকোয়েস্টে Telegram initData হেডার যায়,
//    সার্ভার HMAC দিয়ে যাচাই করে। (আগের মতো নকল ইউজার-আইডি আর নেই।)
//  • Twelve Data (ইউজারের নিজের key, ব্রাউজার থেকে সরাসরি)
//  • ডিভাইসে key সংরক্ষণ (localStorage, try/catch সহ)
//
// সব ফাংশন কখনো throw করে না; { ok:false, error:'…' } ফেরত দেয়।

const BACKEND = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '')

// ── Telegram ──────────────────────────────────────────────
export const tg = () => (typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined)
export const initData = () => tg()?.initData || ''
export const tgUserLang = () => String(tg()?.initDataUnsafe?.user?.language_code || '')
export const inTelegram = () => !!initData()

export function tgReady() {
  try {
    const w = tg()
    if (!w) return
    w.ready()
    w.expand()
    try { w.disableVerticalSwipes?.() } catch { /* পুরোনো ক্লায়েন্ট */ }
    try { w.setHeaderColor?.('#0a0e17'); w.setBackgroundColor?.('#0a0e17') } catch { /* ignore */ }
  } catch { /* ignore */ }
}

export const haptic = (kind = 'light') => {
  try {
    const h = tg()?.HapticFeedback
    if (!h) return
    if (kind === 'success' || kind === 'error' || kind === 'warning') h.notificationOccurred(kind)
    else h.impactOccurred(kind)
  } catch { /* ignore */ }
}

export const openLink = (url) => {
  try {
    const w = tg()
    if (w && /^https?:\/\/t\.me\//i.test(url) && w.openTelegramLink) return w.openTelegramLink(url)
    if (w?.openLink) return w.openLink(url)
  } catch { /* ignore */ }
  window.open(url, '_blank', 'noopener')
}

// ── লোকাল স্টোরেজ ────────────────────────────────────────
export const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem(k)
      return v === null ? d : JSON.parse(v)
    } catch { return d }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { return false }
  },
  del(k) { try { localStorage.removeItem(k) } catch { /* ignore */ } },
}

export const KEYS = { gemini: 'qx_gemini_keys', twelve: 'qx_twelve_key', lang: 'qx_lang', balance: 'qx_rules_v2' }

export const loadGeminiKeys = () => {
  const a = store.get(KEYS.gemini, [])
  return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 4) : []
}
export const saveGeminiKeys = (arr) => store.set(KEYS.gemini, (arr || []).map((s) => String(s).trim()).filter(Boolean).slice(0, 4))
export const loadTwelveKey = () => String(store.get(KEYS.twelve, '') || '')
export const saveTwelveKey = (k) => store.set(KEYS.twelve, String(k || '').trim())

// ── ব্যাকএন্ড কল ─────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function once(method, path, body, ms) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(BACKEND + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': initData() },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
      signal: ctrl.signal,
    })
    let data = null
    try { data = await res.json() } catch { data = null }
    return { status: res.status, data }
  } catch (e) {
    return { status: 0, data: null, aborted: e?.name === 'AbortError' }
  } finally {
    clearTimeout(timer)
  }
}

// Render ফ্রি প্ল্যান ঘুমিয়ে থাকলে প্রথম কল ধীর (~১ মিনিট) → বড় টাইমআউট + ১ বার পুনরায় চেষ্টা
export async function call(path, body, { method = 'POST', timeout = 20000, retry = true } = {}) {
  if (!BACKEND) return { ok: false, error: 'no_backend', status: 0 }
  let r = await once(method, path, body, timeout)
  if (retry && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    await sleep(1500)
    r = await once(method, path, body, Math.max(timeout, 30000))
  }
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network', status: 0 }
  const d = r.data && typeof r.data === 'object' ? r.data : {}
  if (r.status >= 200 && r.status < 300 && d.ok !== false) return { ...d, ok: true, status: r.status }
  return { ...d, ok: false, status: r.status, error: d.error || (r.status === 401 ? 'unauthorized' : r.status === 429 ? 'rate_limited' : 'server_error') }
}

// ঘুমন্ত সার্ভার জাগানো (অ্যাপ খোলার সাথে সাথে ছেড়ে দিন)
export const wakeBackend = () => call('/health', null, { method: 'GET', timeout: 60000, retry: false })

// ── ইউজার ────────────────────────────────────────────────
export const getConfig = () => call('/api/config', null, { method: 'GET', timeout: 45000 })
export const getMe = (lang) => call('/api/me', { lang }, { timeout: 45000 })
export const setLangRemote = (lang) => call('/api/lang', { lang }, { timeout: 15000, retry: false })
export const consumeSignal = () => call('/api/usage/consume', {}, { timeout: 12000 })
export const checkPromo = (code) => call('/api/promo', { code }, { timeout: 12000 })
// { method:'bkash'|'nagad'|'usdt', senderNumber, txId, promoCode }
export const submitPayment = (p) => call('/api/payments', p, { timeout: 25000 })

// ── অ্যাডমিন ─────────────────────────────────────────────
export const adminDashboard = () => call('/api/admin/dashboard', {}, { timeout: 30000 })
export const adminPayments = (status = 'pending') => call('/api/admin/payments', { status })
export const adminDecide = (id, action) => call('/api/admin/decide', { id, action }, { retry: false })
export const adminUsers = (filter = 'all', q = '') => call('/api/admin/users', { filter, q })
export const adminDisconnect = (userId) => call('/api/admin/user/disconnect', { userId }, { retry: false })
export const adminGrant = (userId, days) => call('/api/admin/user/grant', { userId, days }, { retry: false })
export const adminBroadcast = (text, audience = 'all') => call('/api/admin/broadcast', { text, audience }, { retry: false })
export const adminBroadcastStatus = (id) => call('/api/admin/broadcast/status', { id })

// ── Twelve Data (ইউজারের নিজের key) ───────────────────────
const TD = 'https://api.twelvedata.com'

const tdError = (status, code, message = '') => {
  const m = String(message).toLowerCase()
  if (code === 401 || m.includes('apikey') || m.includes('api key')) return 'td_key'
  if (code === 429 || m.includes('run out of api credits') || m.includes('limit')) return 'td_rate'
  if (code === 400 && (m.includes('symbol') || m.includes('not found'))) return 'td_symbol'
  if (code === 404) return 'td_symbol'
  return status === 0 ? 'network' : 'td_error'
}

async function tdGet(path, ms = 6000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(TD + path, { signal: ctrl.signal })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, data }
  } catch (e) {
    return { status: 0, data: {}, aborted: e?.name === 'AbortError' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * ১ মিনিটের ক্যান্ডেল (পুরোনো → নতুন, UTC সময়)। শেষটি চলমান ক্যান্ডেল হতে পারে —
 * ইঞ্জিনের closedCandles() সেটা বাদ দেয়।
 */
export async function fetchCandles(symbol, apikey, { interval = '1min', size = 150 } = {}) {
  if (!apikey) return { ok: false, error: 'td_nokey' }
  const q = `/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=${size}&timezone=UTC&order=ASC&apikey=${encodeURIComponent(apikey)}`
  const r = await tdGet(q, 6000)
  const d = r.data || {}
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network' }
  if (d.status === 'error' || !Array.isArray(d.values)) return { ok: false, error: tdError(r.status, d.code, d.message), message: d.message || '' }
  const values = d.values.filter((v) => v && v.datetime && v.open != null)
  if (values.length > 1 && values[0].datetime > values[values.length - 1].datetime) values.reverse()
  return { ok: true, candles: values }
}

// সেটিংসের "টেস্ট" বাটন: ১টি ক্রেডিটও খরচ করে না
export async function testTwelveKey(apikey) {
  if (!apikey) return { ok: false, error: 'td_nokey' }
  const r = await tdGet(`/api_usage?apikey=${encodeURIComponent(apikey)}`, 7000)
  const d = r.data || {}
  if (r.status === 0) return { ok: false, error: r.aborted ? 'timeout' : 'network' }
  if (d.status === 'error' || d.code) return { ok: false, error: tdError(r.status, d.code, d.message) }
  // current_usage = এই মিনিটের; দৈনিক হিসাব শুধু কিছু প্ল্যানে আসে
  return {
    ok: true,
    minuteUsage: d.current_usage ?? null,
    minuteLimit: d.plan_limit ?? null,
    dailyUsage: d.daily_usage ?? null,
    dailyLimit: d.plan_daily_limit ?? null,
    plan: d.plan_category || d.plan || '',
  }
}
