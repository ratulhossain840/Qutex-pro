// FILE: App.jsx
// PATH: src/App.jsx
//
// ইউজার মিনি অ্যাপ (বাংলা/ইংরেজি)।
// মূল পরিবর্তন:
//  • Firebase ক্লায়েন্ট নেই — সব ব্যাকএন্ড API দিয়ে (initData যাচাই); নকল ইউজার-আইডি আর নেই।
//  • ফ্রি কোটা সার্ভারে গোনা হয় (ডিভাইসে ক্লিয়ার করে ঠকানো যায় না)।
//  • ইউজার নিজের ১–৪টি Gemini key ও Twelve Data key সেটিংসে দেয় (শুধু এই ডিভাইসে থাকে)।
//  • সিগনাল ইঞ্জিন তাৎক্ষণিক; Gemini ghost candle ব্যাকগ্রাউন্ডে (সর্বোচ্চ ~৩.২ সেকেন্ড), সিগনাল আটকায় না।
//  • এন্ট্রি = সর্বশেষ বন্ধ ক্যান্ডেলের পরের ক্যান্ডেল; দেরি হলে "এন্ট্রি নয়" দেখায়।
//  • ব্যালেন্স ৳10,000 থেকে কম্পাউন্ডিং ও রিকভারি ধাপ (Rules পেজের সাথে একই হিসাব)।
//  • FRVP ওভারলে চার্টে; Settings-এ নিজের ডেটায় ব্যাকটেস্ট।

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PaymentPage from './PaymentPage'
import RulesPage, { START_BALANCE, PAYOUT, STOP_PCT, APP_MAX_STEPS, baseTrade, recoveryTrade } from './RulesPage'
import GhostCandleChart from './GhostCandleChart'
import FootprintChart from './FootprintChart'
import { estimateFootprint, analyzeFootprint, compositeProfile } from './footprint'
import { allMarkets, runSignalEngine, closedCandles, backtestEngine, candleTime, MIN_CANDLES } from './signalEngine'
import { predictNextCandles, testGeminiKey, warmUp, cleanKeys } from './geminiEngine'
import {
  tgReady, tgUserLang, inTelegram, haptic, openLink, store, KEYS,
  loadGeminiKeys, saveGeminiKeys, loadTwelveKey, saveTwelveKey,
  loadOtcKey, saveOtcKey, loadOtcList, saveOtcList, clearOtcList, testOtcKey, fetchOtcMarkets, isOtcSymbol,
  loadOtcWorker, saveOtcWorker, fetchOtcStatus, fetchOtcStream, autoState, autoConfig, fetchCryptoFootprint, setQxReal, qxRealOf,
  getConfig, getMe, setLangRemote, consumeSignal, fetchCandles, testTwelveKey,
} from './api'
import { t, tErr, fmt, LANGS } from './i18n'
import { sessionStates } from './sessions'

const C = {
  bg: '#0b0e11', card: '#141820', panel: '#1a1f2e', border: '#2b3139',
  text: '#e0e0e0', muted: '#7a8190', green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', blue: '#60a5fa',
}
const APP_BUILD = 'b14-otc-worker-2026-12-26'
const toCandle = (c) => ({ time: c.time, datetime: new Date(c.time * 1000).toISOString().slice(0, 19).replace('T', ' '), open: c.open, high: c.high, low: c.low, close: c.close })
// বন্ধ হয়ে যাওয়া লাইভ ক্যান্ডেল যোগ করা (সার্ভারের ইতিহাসে আসতে দেরি হলেও চার্টে ক্যান্ডেল মিসিং হয় না)
const appendFinal = (arr, c) => {
  if (!c || !arr || !arr.length) return arr
  const lt = candleTime(arr[arr.length - 1])
  return c.time > lt && c.time - lt <= 300 ? [...arr, toCandle(c)] : arr
}


// ইতিহাসের শেষ ক্যান্ডেলের সাথে লাইভ (চলমান) ক্যান্ডেল মেশায়: একই মিনিট হলে বদলায়, পরের মিনিট হলে যোগ করে
function mergeLive(arr, lv) {
  if (!lv || !lv.ok || !lv.candle || !arr || !arr.length) return arr
  const c = lv.candle
  const last = arr[arr.length - 1]
  const lt = candleTime(last)
  const mk = (o) => ({ time: c.time, datetime: new Date(c.time * 1000).toISOString().slice(0, 19).replace('T', ' '), ...o })
  if (lt === c.time) {
    return [...arr.slice(0, -1), mk({ open: last.open, high: Math.max(+last.high, c.high), low: Math.min(+last.low, c.low), close: c.close })]
  }
  if (lt === c.time - 60) return [...arr, mk({ open: c.open, high: c.high, low: c.low, close: c.close })]
  return arr
}

const GEN_SEC = 50 // মিনিটের এই সেকেন্ডে বাটন চাপা/অটো চালু
const REVEAL_SEC = 54 // এই সেকেন্ডে তাজা ডেটা নিয়ে বিশ্লেষণ → ~৫৫ সেকেন্ডে সিগনাল দেখায়
const DAILY_TARGET_PCT = 10
const LATE_AFTER_SEC = 20 // এন্ট্রি ক্যান্ডেল শুরুর এত সেকেন্ড পরে সিগনাল পেলে "দেরি"

// ── দিনের তারিখ (ঢাকা সময়) ──
// ব্যবহারকারীর নিজের দেশের (ডিভাইসের) তারিখ — ভারত/পাকিস্তান/বাংলাদেশ যেখান থেকেই খুলুক, দিন তার নিজের সময়ে বদলাবে
const dhakaDate = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Etc/UTC' } catch { return 'Etc/UTC' } })()

// ── ব্যালেন্স/স্কোর (রুলস-এর সাথে একই হিসাব) ──
const freshBank = (balance = START_BALANCE) => ({
  date: dhakaDate(), dayStart: balance, balance, win: 0, loss: 0, level: 1, lockUntil: 0,
})
const loadBank = () => {
  const b = store.get(KEYS.balance, null)
  if (!b || !Number.isFinite(b.balance)) return freshBank()
  if (b.date !== dhakaDate()) return { ...freshBank(b.balance), level: b.level || 1, lockUntil: b.lockUntil || 0 }
  return b
}

const BN_D = '০১২৩৪৫৬৭৮৯'
const durText = (ms, lang) => {
  const m = Math.max(0, Math.round(ms / 60000)); const h = Math.floor(m / 60); const mm = m % 60
  const txt = lang === 'bn' ? `${h ? h + 'ঘ ' : ''}${mm}মি` : `${h ? h + 'h ' : ''}${mm}m`
  return lang === 'bn' ? txt.replace(/\d/g, (d) => BN_D[d]) : txt
}
const clockText = (ts, lang) => {
  const same = new Date(ts).toDateString() === new Date().toDateString()
  const o = { hour: 'numeric', minute: '2-digit', hour12: true }
  let x = new Date(ts).toLocaleTimeString(lang === 'bn' ? 'bn-BD' : 'en-US', o)
  if (!same) x = new Date(ts).toLocaleDateString(lang === 'bn' ? 'bn-BD' : 'en-US', { weekday: 'short' }) + ' ' + x
  return x
}

const Btn = ({ children, style, ...p }) => (
  <button {...p} style={{ border: 'none', cursor: p.disabled ? 'not-allowed' : 'pointer', ...style }}>{children}</button>
)

// ফুটপ্রিন্টের সারসংক্ষেপ-সারি: কে এগিয়ে + ক্রেতা/বিক্রেতার অনুপাত বার
function FpSum({ label, s, L }) {
  if (!s) return null
  const col = s.winner > 0 ? C.green : s.winner < 0 ? C.red : C.muted
  const word = s.winner > 0 ? L('fp.ahead.buy') : s.winner < 0 ? L('fp.ahead.sell') : L('fp.ahead.even')
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5, fontSize: 11 }}>
      <span style={{ flex: '0 0 92px', color: C.muted }}>{label}</span>
      <div style={{ flex: 1, height: 8, borderRadius: 4, background: C.red, overflow: 'hidden' }}><div style={{ width: `${s.buyPct}%`, height: '100%', background: C.green }} /></div>
      <span style={{ flex: '0 0 auto', color: col, fontWeight: 800, minWidth: 118, textAlign: 'right' }}>
        {s.buyPct}% | {100 - s.buyPct}% · {word}{s.level > 0 && s.winner !== 0 ? ` (${L(`fp.lvl.${s.level}`)})` : ''}
      </span>
    </div>
  )
}

// TradingView এমবেডে 'FX:' ফিড এখন অনেক সময় "Invalid symbol" দেয় — বিকল্প ফিড বাটনে বদলানো যায়
const AUTO_REAL = 'EURUSD AUDJPY EURJPY EURAUD EURGBP GBPUSD AUDUSD GBPJPY USDCAD USDJPY CADJPY EURCAD GBPAUD GBPCAD USDCHF AUDCAD AUDCHF CHFJPY EURCHF GBPCHF'.split(' ')
const AUTO_OTC = 'GBPNZD NZDUSD AUDNZD USDNGN USDIDR USDPKR USDBDT NZDCAD NZDJPY USDBRL CADCHF EURNZD NZDCHF USDARS USDCOP USDDZD USDEGP USDINR USDMXN USDPHP USDZAR'.split(' ')
const pairName = (k) => k.slice(0, 3) + '/' + k.slice(3)
const AUTO_LIST = [...AUTO_REAL.map((k) => ({ v: k, n: pairName(k) })), ...AUTO_OTC.map((k) => ({ v: k + '_otc', n: pairName(k) + ' (OTC)' }))] // অটো-ট্রেডের ৪১ মার্কেট

export default function App() {
  // অ্যাপ আবার খুললে/রিফ্রেশ হলে শেষ সিগনাল ও ghost ফিরিয়ে আনা (৩০ মিনিটের মধ্যে, একই পেয়ার)
  const restoredRef = useRef(null)
  if (restoredRef.current === null) {
    const sv = store.get('qx_state', null)
    restoredRef.current = sv && sv.market === store.get('qx_market', '') && Date.now() - (sv.at || 0) < 30 * 60000 ? sv : {}
  }
  const lastMarketRef = useRef(restoredRef.current.market || null)
  const [lang, setLangState] = useState(() => store.get(KEYS.lang, null) || (tgUserLang().startsWith('bn') ? 'bn' : tgUserLang() ? 'en' : 'bn'))
  const [boot, setBoot] = useState('loading') // loading | ok | error
  const [bootErr, setBootErr] = useState('')
  const [slow, setSlow] = useState(false)
  const [config, setConfig] = useState(null)
  const [me, setMe] = useState(null)

  const [tdKey, setTdKey] = useState(loadTwelveKey)
  const [otcKey, setOtcKey] = useState(loadOtcKey)
  const [draftOtc, setDraftOtc] = useState('')
  const [otcTest, setOtcTest] = useState(null)
  const [otcWorker, setOtcWorker] = useState(loadOtcWorker) // সার্ভারের নিজস্ব OTC সংযোগ থাকলে ইউজারের key লাগে না
  const [otcSt, setOtcSt] = useState(null)
  const [auto, setAuto] = useState(null) // অ্যাডমিন অটো-ট্রেড অবস্থা (সার্ভার থেকে)
  const [autoOpenP, setAutoOpenP] = useState(false)
  const [autoBusy, setAutoBusy] = useState(false)
  const [autoErr, setAutoErr] = useState('')
  const otcReady = otcWorker || !!otcKey
  const [otcMarkets, setOtcMarkets] = useState(() => (loadOtcKey() || loadOtcWorker() ? loadOtcList().list : []))
  // Quotex-এ খোলা রিয়েল পেয়ার (EUR/USD → EURUSD): থাকলে ক্যান্ডেল/লাইভ/ফুটপ্রিন্ট Quotex থেকে, না থাকলে Twelve Data
  const [qxReal, setQxRealState] = useState(() => { const m = loadOtcWorker() ? loadOtcList().real || {} : {}; setQxReal(m); return m })
  const marketsAll = useMemo(() => [...allMarkets, ...otcMarkets], [otcMarkets])
  // যে মার্কেটের জন্য যে key লাগে: OTC → otcharts key, বাকি → Twelve Data key
  const keyFor = (sym) => (isOtcSymbol(sym) ? (otcReady ? 'otc' : '') : tdKey || (qxRealOf(sym) ? 'otc' : ''))
  const [gKeys, setGKeys] = useState(loadGeminiKeys)
  const [draftG, setDraftG] = useState(() => { const k = loadGeminiKeys(); return [k[0] || '', k[1] || '', k[2] || '', k[3] || ''] })
  const [draftTd, setDraftTd] = useState('')
  const [gTest, setGTest] = useState({}) // index → {ok,status}
  const [tdTest, setTdTest] = useState(null)
  const [savedMsg, setSavedMsg] = useState(false)

  const [market, setMarket] = useState(() => {
    const saved = store.get('qx_market', '')
    const cachedOtc = loadOtcKey() || loadOtcWorker() ? loadOtcList().list : []
    return [...allMarkets, ...cachedOtc].find((m) => m.td === saved) || allMarkets[0]
  })
  const qxSym = otcWorker ? (market.otc ? market.td.replace(/^otc:/, '') : qxReal[market.td] || null) : null
  const activeKey = market.otc ? (otcReady ? 'otc' : '') : tdKey || (qxSym ? 'otc' : '')
  const [candSrc, setCandSrc] = useState(null) // 'qx' | 'td' — চার্টের ক্যান্ডেল কোথা থেকে এসেছে
  const liveOn = !!qxSym && (market.otc || candSrc === 'qx')
  const fpCrypto = market.cat === 'Crypto' // ক্রিপ্টোতে আসল ট্রেড (Binance/Kraken) ভালো
  const fpOpenRef = useRef(false)
  const lastOkRef = useRef(0)
  const failRef = useRef(0)
  const [tickAge, setTickAge] = useState(null)
  const [candles, setCandles] = useState([])
  const [live, setLive] = useState(null)
  const [fpOpen, setFpOpen] = useState(() => { try { return localStorage.getItem('qx_fp_open') === '1' } catch { return false } })
  const [fpData, setFpData] = useState(null)
  const [fpErr, setFpErr] = useState(false)
  const [showPick, setShowPick] = useState(false)
  const [pickTab, setPickTab] = useState('real')
  const [pickQ, setPickQ] = useState('')
  const [sig, setSig] = useState(() => (restoredRef.current && restoredRef.current.sig) || null)
  const [ghost, setGhost] = useState(() => (restoredRef.current && restoredRef.current.ghost) || null)
  const [ghostBusy, setGhostBusy] = useState(false)
  const [status, setStatus] = useState({ k: 'st.ready', extra: '' })
  const [scanning, setScanning] = useState(false)
  const [tookMs, setTookMs] = useState(() => (restoredRef.current && restoredRef.current.tookMs) || 0)
  const [late, setLate] = useState(false)

  const [bank, setBank] = useState(loadBank)
  const [trade, setTrade] = useState(() => store.get('qx_trade', null))
  const [now, setNow] = useState(Date.now())
  const [showSettings, setShowSettings] = useState(false)
  const [showPay, setShowPay] = useState(false)
  const [showRules, setShowRules] = useState(false)
  const [bt, setBt] = useState(null)
  const [needManual, setNeedManual] = useState(false)
  const [showSes, setShowSes] = useState(false)
  const [armed, setArmed] = useState(false)
  const [lastCall, setLastCall] = useState(() => store.get('qx_last_call', null))
  const [minGrade, setMinGrade] = useState(() => { const g = store.get('qx_mingrade', null); return g === 'A' || g === 'B' || g === 'C' ? g : store.get('qx_strict', false) === true ? 'A' : 'C' })

  const busyRef = useRef(false)
  const checkingRef = useRef(false)
  const lastCheckRef = useRef(0)
  const bankRef = useRef(bank)
  useEffect(() => { bankRef.current = bank; store.set(KEYS.balance, bank) }, [bank])
  useEffect(() => { store.set('qx_trade', trade) }, [trade])
  useEffect(() => { store.set('qx_last_call', lastCall) }, [lastCall])
  useEffect(() => { if (sig) store.set('qx_state', { at: Date.now(), market: market.td, sig, ghost, tookMs }) }, [sig, ghost]) // eslint-disable-line

  const isPremium = me?.status === 'approved'
  const L = (k, v) => t(lang, k, v)
  const sesStates = useMemo(() => sessionStates(Date.now()), [Math.floor(now / 60000)]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── ভাষা ──
  const setLang = (l) => {
    setLangState(l)
    store.set(KEYS.lang, l)
    if (inTelegram()) setLangRemote(l)
  }

  // ── বুট: Telegram + কনফিগ + me ──
  const loadMe = useCallback(async (l = lang) => {
    const r = await getMe(l)
    if (r.ok) { setMe(r); return true }
    setBootErr(r.error || 'network')
    return false
  }, [lang])

  useEffect(() => {
    tgReady()
    const slowT = setTimeout(() => setSlow(true), 4000)
    ;(async () => {
      if (!inTelegram()) { setBootErr('unauthorized'); setBoot('error'); return }
      const [cfg, okMe] = await Promise.all([getConfig(), loadMe()])
      if (cfg.ok) {
        setConfig(cfg)
        const w = !!cfg.otcWorker
        saveOtcWorker(w); setOtcWorker(w)
      }
      setBoot(okMe ? 'ok' : 'error')
    })()
    warmUp(loadGeminiKeys())
    return () => clearTimeout(slowT)
  }, []) // eslint-disable-line

  // অ্যাপে ফিরলে বা পেন্ডিং থাকলে স্ট্যাটাস রিফ্রেশ (অনুমোদনের পর অটো প্রিমিয়াম দেখাবে)
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && boot === 'ok') loadMe() }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onVis)
    // অনুমোদনের পর অ্যাপ খোলা থাকলেও প্রিমিয়াম নিজে চালু হবে (Telegram WebView-তে visibilitychange ভরসাযোগ্য নয়)
    const iv = setInterval(() => { if (boot === 'ok' && document.visibilityState === 'visible') loadMe() }, 15000)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', onVis); clearInterval(iv) }
  }, [boot, loadMe])

  // পেমেন্ট পেজ খুললে সাথে সাথে সর্বশেষ স্ট্যাটাস আনা; প্রিমিয়াম হলে পেজ বন্ধ
  useEffect(() => { if (showPay) loadMe() }, [showPay]) // eslint-disable-line
  useEffect(() => { if (me?.status === 'approved') { setShowPay(false) } }, [me?.status])

  // ── ঘড়ি ──
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [])

  // ── দিন বদলালে নতুন দিনের হিসাব ──
  useEffect(() => {
    if (bank.date !== dhakaDate()) setBank((b) => ({ ...freshBank(b.balance), level: b.level, lockUntil: b.lockUntil }))
  }, [now]) // eslint-disable-line

  // ── লক ──
  const locked = bank.lockUntil > now
  useEffect(() => {
    if (bank.lockUntil && bank.lockUntil <= now) setBank((b) => ({ ...b, lockUntil: 0 }))
  }, [now]) // eslint-disable-line

  // ── OTC পেয়ার তালিকা/পেআউট: সার্ভার-মোডে প্রতি ৬০ সেকেন্ডে তাজা (সব ডিভাইসে একই %); key-মোডে ৬ ঘণ্টা ──
  useEffect(() => {
    if (!otcReady || boot !== 'ok') return undefined
    const refresh = async () => {
      if (document.hidden || document.activeElement?.tagName === 'SELECT') return // ড্রপডাউন খোলা থাকলে বন্ধ করে দেবে না
      const r = await fetchOtcMarkets(otcKey)
      if (r.ok) { saveOtcList(r.list, r.real); setOtcMarkets(r.list); setQxReal(r.real); setQxRealState(r.real || {}) }
    }
    const c = loadOtcList()
    const ttl = otcWorker ? 45 * 1000 : 6 * 3600 * 1000
    if (!c.list.length || Date.now() - c.at >= ttl) refresh()
    if (!otcWorker) return undefined
    const h = setInterval(refresh, 60000)
    const vis = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(h); document.removeEventListener('visibilitychange', vis) }
  }, [otcReady, otcWorker, otcKey, boot])

  // ── OTC উপলব্ধ না থাকলে (key নেই, সার্ভারেও নেই) রিয়েল মার্কেটে ফিরে যায় ──
  useEffect(() => {
    if (boot === 'ok' && market.otc && !otcReady) setMarket(allMarkets[0])
  }, [otcReady, boot]) // eslint-disable-line

  // ── OTC সার্ভার সংযোগের অবস্থা (OTC মার্কেট বা সেটিংস খোলা থাকলে প্রতি মিনিটে) ──
  const loadOtcSt = async () => {
    const r = await fetchOtcStatus()
    if (r.ok && r.worker) setOtcSt({ status: r.status, healthy: r.healthy !== false, openPairs: r.openPairs })
  }
  useEffect(() => {
    if (!otcWorker || boot !== 'ok' || !(market.otc || showSettings)) return undefined
    loadOtcSt()
    const h = setInterval(loadOtcSt, 60000)
    return () => clearInterval(h)
  }, [otcWorker, boot, market.otc, showSettings]) // eslint-disable-line

  // ── ফুটপ্রিন্ট: বাছাই করা মার্কেটের একদম তাজা ডেটা (প্যানেল খোলা থাকলেই; কিছু জমানো হয় না) ──
  useEffect(() => {
    fpOpenRef.current = fpOpen
    try { localStorage.setItem('qx_fp_open', fpOpen ? '1' : '0') } catch { /* ignore */ }
  }, [fpOpen])
  // ক্রিপ্টো: আসল ট্রেড (Binance/Kraken) থেকে ফুটপ্রিন্ট — প্যানেল খোলা থাকলে প্রতি ~১.৫ সেকেন্ডে
  useEffect(() => {
    setFpData(null)
    setFpErr(false)
    if (!fpOpen || boot !== 'ok' || !fpCrypto) return undefined
    let stop = false
    let busy = false
    let fails = 0
    const tick = async () => {
      if (busy || document.hidden) return
      busy = true
      try {
        const r = await fetchCryptoFootprint(market.name)
        if (stop) return
        if (r.ok && r.candles?.length) { fails = 0; setFpData({ source: r.source, step: r.step, candles: r.candles, sentNow: null }); setFpErr(false) }
        else if (++fails >= 4) { setFpData(null); setFpErr(true) } // আটকে থাকা পুরোনো সংখ্যা দেখানো নয়
      } finally { busy = false }
    }
    tick()
    const h = setInterval(tick, 1500)
    return () => { stop = true; clearInterval(h) }
  }, [fpOpen, market.td, market.name, fpCrypto, boot]) // eslint-disable-line

  // চার্টের ক্যান্ডেলের সাথে ফুটপ্রিন্টের ক্যান্ডেল হুবহু মেলানো: বডি/উইক চার্ট থেকে, স্তরগুলো সার্ভারের টিক থেকে
  const fpSource = useMemo(() => {
    if (!fpOpen) return null
    if (fpData) {
      if (!fpData.align) return fpData
      const mp = new Map()
      for (const c of candles) mp.set(candleTime(c), c)
      if (live) mp.set(live.time, live)
      return {
        ...fpData,
        candles: fpData.candles.map((c) => {
          const k = mp.get(c.time)
          if (!k) return c
          const o = +k.open; const h = +k.high; const l = +k.low; const cl = +k.close
          return Number.isFinite(o + h + l + cl) ? { ...c, open: o, high: h, low: l, close: cl } : c
        }),
      }
    }
    if (liveOn && !fpCrypto) return null // লোড হচ্ছে
    if (fpCrypto && !fpErr) return null
    return estimateFootprint(candles) // ফরেক্স (Quotex ছাড়া) বা সংযোগ না পেলে ক্যান্ডেল থেকে অনুমান
  }, [fpOpen, fpData, fpErr, candles, live, liveOn, fpCrypto])
  const fpAn = useMemo(() => (fpSource ? analyzeFootprint(fpSource, { nowMs: now }) : null), [fpSource, Math.floor(now / 1000)]) // eslint-disable-line
  const sessProf = useMemo(() => (fpOpen ? compositeProfile(candles) : null), [fpOpen, candles])
  const lvlLines = useMemo(() => {
    if (!sessProf) return null
    return [
      ...sessProf.hvn.map((p) => ({ price: p, color: 'rgba(14,203,129,0.7)', title: 'HVN' })),
      ...sessProf.lvn.map((p) => ({ price: p, color: 'rgba(246,70,93,0.7)', title: 'LVN' })),
    ]
  }, [sessProf])

  // ── লাইভ (OTC ও Quotex রিয়েল মার্কেট): প্রতি ~০.৮ সেকেন্ডে চলমান ক্যান্ডেল + ফুটপ্রিন্ট এক কলে ──
  const liveMinRef = useRef(0)
  useEffect(() => {
    setLive(null)
    setTickAge(null)
    liveMinRef.current = 0
    failRef.current = 0
    lastOkRef.current = 0
    if (!liveOn || boot !== 'ok') return undefined
    let stop = false
    let busy = false
    const sym = market.td
    const q = qxSym
    const tick = async () => {
      if (busy || document.hidden) return
      busy = true
      try {
        const r = await fetchOtcStream(q, { fp: fpOpenRef.current && !fpCrypto, n: 30 })
        if (stop) return
        if (!r.ok) {
          failRef.current += 1
          if (failRef.current >= 8) setFpData((d) => (d && d.align ? null : d)) // ৮ সেকেন্ড ডেটা নেই → পুরোনো সংখ্যা সরিয়ে "লোড হচ্ছে" দেখানো
          return
        }
        failRef.current = 0
        lastOkRef.current = Date.now()
        setTickAge(r.age ?? null)
        if (r.fp && r.fp.candles?.length) {
          setFpData({ source: market.otc ? 'ticks' : 'qxreal', align: true, step: r.fp.step, candles: r.fp.candles, sentNow: r.fp.sentNow ?? null, sentAgo: r.fp.sentAgo ?? null })
          setFpErr(false)
        }
        if (!r.candle) return
        setLive(r.candle)
        if (liveMinRef.current && r.candle.time > liveMinRef.current) {
          const m = r.candle.time
          if (r.prev) setCandles((cs) => appendFinal(cs, r.prev)) // আগের মিনিটের চূড়ান্ত ক্যান্ডেল সাথে সাথে চার্টে
          // সার্ভারের তাজা ইতিহাস (ক্যাশ ছাড়া) দিয়ে মিলিয়ে নেওয়া; সার্ভারে যা এখনো আসেনি সেটা স্থানীয়টা রাখে
          const reconcile = async () => {
            if (stop) return
            const c = await fetchCandles(sym, 'otc', { size: 150, fresh: true })
            if (stop || !c.ok || (!market.otc && c.src !== 'qx')) return
            const srv = closedCandles(c.candles)
            if (!srv.length) return
            const lt = candleTime(srv[srv.length - 1])
            setCandles((cs) => [...srv, ...cs.filter((x) => candleTime(x) > lt)])
          }
          setTimeout(reconcile, 2500)
          liveMinRef.current = m
        }
        if (!liveMinRef.current) liveMinRef.current = r.candle.time
      } finally { busy = false }
    }
    tick()
    const h = setInterval(tick, 800)
    const vis = () => { if (!document.hidden) tick() }
    document.addEventListener('visibilitychange', vis)
    return () => { stop = true; clearInterval(h); document.removeEventListener('visibilitychange', vis) }
  }, [market.td, market.otc, qxSym, liveOn, fpCrypto, boot]) // eslint-disable-line

  // ── মার্কেট বদলালে চার্ট লোড (১টি ক্রেডিট) ──
  useEffect(() => {
    store.set('qx_market', market.td)
    if (!activeKey || boot !== 'ok') return undefined
    setCandSrc(null)
    const h = setTimeout(async () => {
      const r = await fetchCandles(market.td, activeKey, { size: 150 })
      if (!r.ok) return
      setCandSrc(r.src || (market.otc ? 'qx' : 'td'))
      const closed = closedCandles(r.candles)
      setCandles(closed)
      // শুধু পেয়ার বদলালে আগের সিগনাল/ghost মুছবে — অ্যাপ আবার খুললে বা রিফ্রেশে নয়
      if (lastMarketRef.current !== market.td) { setSig(null); setGhost(null); setLate(false); lastMarketRef.current = market.td }
    }, 600)
    return () => clearTimeout(h)
  }, [market, activeKey, boot])

  // ── ফলাফল প্রয়োগ ──
  const applyResult = useCallback((outcome) => {
    const tr = store.get('qx_trade', null)
    const amount = tr?.amount || 0
    setBank((b) => {
      let { balance, win, loss, level, lockUntil } = b
      if (outcome === 'win') { balance += amount * PAYOUT; win += 1; level = 1 }
      else if (outcome === 'loss') { balance -= amount; loss += 1; level = level >= APP_MAX_STEPS ? 1 : level + 1 }
      balance = +balance.toFixed(2)
      const profit = balance - b.dayStart
      if (profit >= (b.dayStart * DAILY_TARGET_PCT) / 100 || -profit >= (b.dayStart * STOP_PCT) / 100) lockUntil = Date.now() + 12 * 3600 * 1000
      return { ...b, balance, win, loss, level, lockUntil }
    })
    setLastCall((l) => (l && tr && l.entryTime === tr.entryTime ? { ...l, result: outcome } : l))
    setTrade(null)
    setNeedManual(false)
    setStatus({ k: outcome === 'win' ? 'st.win' : outcome === 'loss' ? 'st.loss' : 'st.ready', extra: '' })
    haptic(outcome === 'win' ? 'success' : outcome === 'loss' ? 'error' : 'light')
  }, [])

  // ── ফলাফল অটো-যাচাই: এন্ট্রি ক্যান্ডেল বন্ধ হওয়ার ~৬৫ সেকেন্ড পর ──
  useEffect(() => {
    if (!trade || checkingRef.current) return
    if (now < (trade.entryTime + 65) * 1000) return
    if (now - lastCheckRef.current < 4000) return // প্রতি সেকেন্ডে কল নয় — Twelve Data ক্রেডিট বাঁচাতে ৪ সেকেন্ড অন্তর
    lastCheckRef.current = now
    if (!keyFor(trade.symbol)) { setNeedManual(true); return }
    checkingRef.current = true
    ;(async () => {
      const r = await fetchCandles(trade.symbol, keyFor(trade.symbol), { size: 6 })
      checkingRef.current = false
      if (!r.ok) { setNeedManual(true); return }
      const c = r.candles.find((x) => candleTime(x) === trade.entryTime)
      if (!c || candleTime(c) + 60 > Date.now() / 1000) { if (now > (trade.entryTime + 240) * 1000) setNeedManual(true); return }
      const o = parseFloat(c.open); const cl = parseFloat(c.close)
      if (cl === o) applyResult('tie')
      else applyResult((cl > o) === (trade.dir === 'CALL') ? 'win' : 'loss')
    })()
  }, [now, trade, tdKey, otcKey, applyResult]) // eslint-disable-line

  // ── সিগনাল ──
  // ── অ্যাডমিন অটো-ট্রেড প্যানেল: সার্ভার অবস্থা প্রতি ৩ সেকেন্ডে ──
  useEffect(() => {
    if (!me?.isAdmin || !autoOpenP) return undefined
    let stop = false
    const tick = async () => { const r = await autoState(); if (!stop && r.ok) setAuto(r) }
    tick()
    const id = setInterval(() => { if (!document.hidden) tick() }, 3000)
    return () => { stop = true; clearInterval(id) }
  }, [me?.isAdmin, autoOpenP])
  const autoSet = async (patch) => {
    setAutoBusy(true); setAutoErr('')
    const r = await autoConfig(patch)
    setAutoBusy(false)
    if (r.ok) setAuto(r)
    else { setAutoErr(r.error || 'ব্যর্থ'); if (r.symbol !== undefined) setAuto(r) }
  }

  const generate = useCallback(async () => {
    if (busyRef.current) return
    if (!activeKey) { setShowSettings(true); setStatus({ k: market.otc ? 'st.needOtcKey' : 'st.needKey', extra: '' }); return }
    if (locked) return
    busyRef.current = true
    setScanning(true)
    setLate(false); setBt(null)
    setStatus({ k: 'st.fetching', extra: '' })
    const t0 = Date.now()
    try {
      // কোটা শেষ দেখালে আগে সার্ভার থেকে তাজা স্ট্যাটাস (পেমেন্ট অনুমোদিত হয়ে থাকতে পারে)
      let premium = isPremium
      if (!premium && me && me.freeLeft !== null && me.freeLeft <= 0) {
        const fresh = await getMe(lang)
        if (fresh.ok) { setMe(fresh); premium = fresh.status === 'approved' }
        if (!premium && (!fresh.ok || fresh.freeLeft <= 0)) { setStatus({ k: 'st.freeLimit', extra: '' }); setShowPay(true); return }
      }
      // ── ১) তাজা ক্যান্ডেল আনা + ইঞ্জিন (৫০ সেকেন্ডের পরে চলমান ক্যান্ডেলসহ) ──
      const fetchAndAnalyse = async () => {
        const r = await fetchCandles(market.td, activeKey, { size: 150, fresh: true }) // fresh: ওয়ার্কারের ১৫s ক্যাশ এড়িয়ে তাজা ইতিহাস
        if (!r.ok) return { err: r.error, msg: r.message }
        // OTC (সার্ভার-মোড): ইতিহাসে চলমান ক্যান্ডেল পুরোনো/অনুপস্থিত থাকতে পারে — লাইভ টিক দিয়ে তাজা করা
        if (qxSym && (market.otc || r.src === 'qx')) {
          const lv = await fetchOtcStream(qxSym)
          r.candles = mergeLive(r.candles, lv)
        }
        const nowS = Date.now() / 1000
        const curStart = Math.floor(nowS / 60) * 60
        const usePre = nowS % 60 >= GEN_SEC && candleTime(r.candles[r.candles.length - 1]) === curStart
        const closed = usePre ? r.candles : closedCandles(r.candles)
        if (closed.length < MIN_CANDLES) return { closed, few: true }
        return { closed, res: runSignalEngine(closed, { minGrade, raw: usePre }) }
      }
      const startGhost = (closed, res) => { setGhostBusy(true); return predictNextCandles(loadGeminiKeys(), market.name, closed, res, { lang }) }
      const lastC = (arr) => parseFloat(arr[arr.length - 1].close)

      setGhost(null) // আগের ক্যান্ডেলের ghost নতুন ডেটার পাশে ভুল দেখাবে — তাই শুধু ghost মোছা (সিগনাল নয়)

      // ── ২) ৫০–৫৪ সেকেন্ডে চাপলে: এখনই Gemini শুরু (আগে ভাগে), সিগনাল দেখাবে ৫৫ সেকেন্ডে ──
      const sec0 = (Date.now() / 1000) % 60
      let ghostP = null
      let earlyLast = null
      if (sec0 >= GEN_SEC && sec0 < REVEAL_SEC) {
        const e = await fetchAndAnalyse()
        if (e.res) { setCandles(e.closed); earlyLast = lastC(e.closed); ghostP = startGhost(e.closed, e.res) }
        const until = Math.floor(Date.now() / 60000) * 60000 + REVEAL_SEC * 1000
        while (Date.now() < until) {
          setStatus({ k: 'st.revealIn', extra: `${Math.ceil((until - Date.now()) / 1000) + 1}s` })
          await new Promise((r) => setTimeout(r, 250))
        }
        setStatus({ k: 'st.fetching', extra: '' })
      }

      // ── ৩) চূড়ান্ত বিশ্লেষণ (৫৪–৫৫ সেকেন্ডের তাজা ডেটা) ──
      const f = await fetchAndAnalyse()
      if (f.err) { setStatus({ k: 'st.error', extra: tErr(lang, f.err) + (f.msg ? ' · ' + String(f.msg).slice(0, 90) : '') }); setGhostBusy(false); return }
      setCandles(f.closed)
      if (f.few) { setStatus({ k: 'st.noSignal', extra: L('why.few') }); setGhostBusy(false); return }
      const res = f.res
      setSig(res)
      setTookMs(Date.now() - t0)

      // Gemini ghost — আগেই শুরু হয়ে থাকলে সেটিই; না হলে এখন (সিগনাল আটকায় না)
      if (!ghostP) ghostP = startGhost(f.closed, res)
      const shift = earlyLast !== null ? lastC(f.closed) - earlyLast : 0 // ৫০→৫৪ সেকেন্ডে দাম সরলে ghost সেই অনুযায়ী সরানো
      ghostP
        .then((p) => {
          if (!p) return
          const mv = (c) => ({ open: c.open + shift, high: c.high + shift, low: c.low + shift, close: c.close + shift })
          let g = shift && p.candle1 ? { ...p, candle1: mv(p.candle1), candle2: mv(p.candle2) } : p
          // ghost গ্যাপ-মুক্ত: প্রথম ক্যান্ডেলের open = শেষ আসল close, দ্বিতীয়ের open = প্রথমের close
          if (g.ok && g.candle1 && g.candle2) {
            const fx = (c, o) => ({ open: o, close: +c.close, high: Math.max(+c.high, o, +c.close), low: Math.min(+c.low, o, +c.close) })
            const c1 = fx(g.candle1, lastC(f.closed))
            g = { ...g, candle1: c1, candle2: fx(g.candle2, c1.close), anchorT: candleTime(f.closed[f.closed.length - 1]) }
          }
          // সিগনাল ও ঘোস্ট যেন উল্টো না দেখায়: Gemini উল্টো বললে ঘোস্ট ক্যান্ডেলকে সিগনালের দিকে প্রতিফলিত (mirror) করা — আকার একই, শুধু দিক বদল
          let adjusted = false
          if (g.ok && g.candle1 && g.candle2 && res.direction && (res.direction === 'CALL') !== (g.candle1.close >= g.candle1.open)) {
            const o1 = g.candle1.open
            const n1 = { open: o1, close: o1 - (g.candle1.close - o1), high: o1 + (o1 - g.candle1.low), low: o1 - (g.candle1.high - o1) }
            const o2 = n1.close
            const n2 = { open: o2, close: o2 - (g.candle2.close - g.candle2.open), high: o2 + (g.candle2.open - g.candle2.low), low: o2 - (g.candle2.high - g.candle2.open) }
            g = { ...g, candle1: n1, candle2: n2 }
            adjusted = true
          }
          const agrees = g.ok && res.direction ? (res.direction === 'CALL') === (g.candle1.close >= g.candle1.open) : g.agrees ?? null
          setGhost({ ...g, agrees, adjusted })
        })
        .catch(() => {})
        .finally(() => setGhostBusy(false))

      if (!res.direction) { setStatus({ k: 'st.noSignal', extra: res.reason ? L(`why.${res.reason}`) : '' }); return }

      // দেরি-চেক: এন্ট্রি ক্যান্ডেল শুরুর অনেক পরে হলে ট্রেড নয়, কোটাও কাটবে না
      const lateBy = Date.now() / 1000 - res.entryTime
      if (lateBy > LATE_AFTER_SEC) { setLate(true); setStatus({ k: 'st.noSignal', extra: L('sig.late') }); return }

      // ফ্রি কোটা সার্ভারে গণনা
      if (!premium) {
        const c = await consumeSignal()
        if (!c.ok || c.ok === false) { setStatus({ k: 'st.freeLimit', extra: '' }); setShowPay(true); return }
        if (c.left !== undefined) setMe((m) => (m ? { ...m, freeLeft: c.left } : m))
        if (c.ok && c.left === 0 && c.unlimited !== true) { /* শেষ ফ্রি সিগনাল */ }
      }
      setTookMs(Date.now() - t0)
      setStatus({ k: 'st.signalReady', extra: '' })
      haptic('success')

      const b = bankRef.current
      const base = baseTrade(b.dayStart)
      const amount = b.level === 1 ? base : recoveryTrade(base, b.level)
      setTrade({ symbol: market.td, name: market.name, dir: res.direction, entryTime: res.entryTime, amount, level: b.level })
      setLastCall({ dir: res.direction, name: market.name, entryTime: res.entryTime, grade: res.grade || 'A', confidence: res.confidence, result: null })
    } finally {
      busyRef.current = false
      setScanning(false)
    }
  }, [activeKey, locked, isPremium, me, market, lang, minGrade, otcWorker, qxSym]) // eslint-disable-line

  // ── ৫৫ সেকেন্ডে অটো-জেনারেট (বাটন আগে চাপলে "অস্ত্রসজ্জিত" থাকে) ──
  useEffect(() => {
    if (armed && Math.floor(now / 1000) % 60 >= GEN_SEC) { setArmed(false); generate() }
  }, [now, armed, generate])

  // ── সেটিংস অ্যাকশন ──
  const saveKeys = () => {
    const g = cleanKeys(draftG)
    saveGeminiKeys(g); setGKeys(g)
    const typed = draftG.map((x) => x.trim()).filter(Boolean).length
    if (typed > g.length) { setGTest((x) => ({ ...x, 0: { ok: false, status: 'format' } })); haptic('error') }
    if (draftTd.trim()) { saveTwelveKey(draftTd.trim()); setTdKey(draftTd.trim()); setDraftTd('') }
    if (draftOtc.trim()) { const k = draftOtc.trim(); saveOtcKey(k); setOtcKey(k); setDraftOtc(''); clearOtcList(); loadOtcPairs(k) }
    warmUp(g)
    setSavedMsg(true); setTimeout(() => setSavedMsg(false), 1800)
    haptic('success')
  }
  const delTd = () => { if (window.confirm(L('set.deleteConfirm'))) { saveTwelveKey(''); setTdKey(''); setTdTest(null); setCandles([]) } }
  // OTC পেয়ার তালিকা আনা (নাম অটো ড্রপডাউনে আসে)
  const loadOtcPairs = async (key) => {
    const r = await fetchOtcMarkets(key)
    if (r.ok) { saveOtcList(r.list); setOtcMarkets(r.list); return r }
    return r
  }
  const delOtc = () => {
    if (!window.confirm(L('set.deleteConfirm'))) return
    saveOtcKey(''); setOtcKey(''); setOtcTest(null); clearOtcList(); setOtcMarkets([])
    if (market.otc) setMarket(allMarkets[0])
  }
  const testOtc = async () => {
    const k = draftOtc.trim() || otcKey
    setOtcTest({ busy: true })
    const r = await testOtcKey(k)
    if (r.ok) {
      const pr = await loadOtcPairs(k)
      setOtcTest({ ...r, pairs: pr.ok ? pr.list.length : null, pairErr: pr.ok ? '' : pr.error, pairMsg: pr.ok ? '' : `${pr.httpStatus || ''} ${pr.message || ''}` })
    } else setOtcTest(r)
  }
  const testG = async (i) => {
    const k = draftG[i].trim()
    if (!k) return
    setGTest((s) => ({ ...s, [i]: { busy: true } }))
    const r = await testGeminiKey(k)
    setGTest((s) => ({ ...s, [i]: r }))
  }
  const testTd = async () => {
    const k = draftTd.trim() || tdKey
    setTdTest({ busy: true })
    setTdTest(await testTwelveKey(k))
  }
  const runBacktest = async () => {
    if (!activeKey) return
    setBt({ busy: true })
    const r = await fetchCandles(market.td, activeKey, { size: market.otc ? 500 : 700 })
    if (!r.ok) { setBt({ err: r.error }); return }
    const closed = closedCandles(r.candles)
    setTimeout(() => setBt({ ...backtestEngine(closed, { maxScans: 500 }), n: closed.length }), 30)
  }

  // ── গণনা ──
  const secNow = Math.floor(now / 1000) % 60
  const inGenWin = secNow >= GEN_SEC
  const toGen = inGenWin ? 0 : GEN_SEC - secNow
  const toReveal = Math.max(0, 55 - secNow)
  const toNext = 60 - secNow
  const entryMs = (sig?.entryTime || 0) * 1000
  const entryLeft = sig?.direction && entryMs ? Math.ceil((entryMs - now) / 1000) : 0
  const base = baseTrade(bank.dayStart)
  const curAmount = bank.level === 1 ? base : recoveryTrade(base, bank.level)
  const target = Math.round((bank.dayStart * DAILY_TARGET_PCT) / 100)
  const profit = +(bank.balance - bank.dayStart).toFixed(2)
  const dir = sig?.direction
  const sigColor = dir === 'CALL' ? C.green : dir === 'PUT' ? C.red : C.muted
  const frvp = sig?.frvp || null
  const voteTxt = (v) => (v === 'BULL' ? L('vote.BULL') : v === 'BEAR' ? L('vote.BEAR') : v === 'NEUTRAL' ? L('vote.NEUTRAL') : v === 'weak ↑' ? L('vote.weakUp') : L('vote.weakDown'))
  const predicted = ghost ? [ghost.candle1, ghost.candle2] : null
  const cats = useMemo(() => ['Major', 'Cross', 'Exotic', 'Crypto', ...(otcMarkets.length ? ['OTC'] : [])], [otcMarkets])

  // ── স্ক্রিন: লোড / এরর ──
  if (boot === 'loading') {
    return (
      <div style={{ background: C.bg, minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: C.muted, padding: 20, textAlign: 'center' }}>
        <div style={{ fontSize: 34 }}>💹</div>
        <div style={{ fontSize: 13 }}>{slow ? L('app.waking') : L('app.loading')}</div>
      </div>
    )
  }
  if (boot === 'error') {
    return (
      <div style={{ background: C.bg, minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 14, color: C.text, padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 34 }}>⚠️</div>
        <div style={{ fontSize: 13, color: C.red }}>{inTelegram() ? tErr(lang, bootErr) : L('notice.notTelegram')}</div>
        {inTelegram() && <Btn onClick={() => window.location.reload()} style={{ padding: '10px 20px', borderRadius: 8, background: C.gold, fontWeight: 800 }}>{L('common.retry')}</Btn>}
      </div>
    )
  }

  const statusColor = status.k.includes('win') || status.k === 'st.signalReady' || status.k === 'st.ready' ? C.green : status.k === 'st.loss' || status.k === 'st.error' || status.k.includes('Limit') ? C.red : C.gold
  const links = config?.links || {}

  return (
    <div style={{ background: C.bg, color: C.text, fontFamily: "'Inter',sans-serif", minHeight: '100dvh', overflowX: 'hidden' }}>
      {/* ── হেডার ── */}
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: C.card, borderBottom: `1px solid ${C.border}`, fontSize: 11, fontWeight: 700, gap: 6 }}>
        <div style={{ flex: '0 0 66px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={{ color: statusColor, overflow: 'hidden', wordBreak: 'break-word', lineHeight: 1.2, fontSize: 10, maxHeight: 24 }}>
            {L(status.k)}{status.extra ? ` · ${status.extra}` : ''}
          </span>
          <span style={{ color: C.gold, fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums', letterSpacing: 0.2, whiteSpace: 'nowrap' }}>
            🕒 {new Date(now).toLocaleTimeString('en-GB', { hour12: false })}
          </span>
        </div>
        <div onClick={() => { setShowSes((v) => !v); haptic('light') }} role="button" aria-label={L('ses.title')}
          style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 3, cursor: 'pointer' }}>
          {sesStates.map((s) => {
            const col = !s.open ? C.red : s.color === 'gold' ? C.gold : C.green
            return (
              <span key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '2px 5px', borderRadius: 6, background: `${col}22`, border: `1px solid ${col}88`, color: col, fontSize: 9, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                <span style={{ width: 6, height: 6, borderRadius: 3, background: col, flexShrink: 0 }} />{L(`ses.${s.id}`)}
              </span>
            )
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {isPremium
            ? <span style={{ color: C.gold, fontWeight: 900 }}>💎</span>
            : <Btn onClick={() => setShowPay(true)} style={{ background: `linear-gradient(90deg, ${C.gold}, #ffd76a)`, color: '#000', borderRadius: 6, padding: '5px 9px', fontWeight: 800, fontSize: 11 }}>{L('hdr.upgrade')}</Btn>}
          <Btn onClick={() => setLang(lang === 'bn' ? 'en' : 'bn')} style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.text, borderRadius: 6, padding: '5px 8px', fontSize: 11, fontWeight: 800 }}>{lang === 'bn' ? 'EN' : 'বাং'}</Btn>
          <Btn onClick={() => setShowRules(true)} aria-label={L('hdr.rules')} style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.gold, borderRadius: 6, padding: '4px 8px', fontSize: 13 }}>📜</Btn>
        </div>
      </header>

      {showSes && (
        <div style={{ background: C.card, borderBottom: `1px solid ${C.border}`, padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: C.gold }}>🕒 {L('ses.title')}</div>
          {sesStates.map((s) => {
            const col = !s.open ? C.red : s.color === 'gold' ? C.gold : C.green
            const left = s.change ? s.change - now : 0
            return (
              <div key={s.id} style={{ border: `1px solid ${col}66`, background: `${col}12`, borderRadius: 8, padding: '6px 9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 800, color: col }}>
                  <span>● {L(`ses.${s.id}`)}</span><span>{s.open ? L('ses.on') : L('ses.off')}</span>
                </div>
                <div style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>{L(`ses.d.${s.id}`)}</div>
                {s.change && <div style={{ fontSize: 10.5, color: C.text, marginTop: 2 }}>{L(s.open ? 'ses.endsAt' : 'ses.startsAt', { t: clockText(s.change, lang), d: durText(left, lang) })}</div>}
              </div>
            )
          })}
          <div style={{ fontSize: 9.5, color: C.muted }}>{L('ses.note')}</div>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 12px', background: '#0d1117', borderBottom: `1px solid ${C.border}`, fontSize: 10.5, gap: 6 }}>
        <span style={{ color: C.gold, fontWeight: 700 }}>{L('hdr.target', { n: fmt(target) })}</span>
        {isPremium
          ? <span style={{ color: C.green, fontWeight: 700 }}>{L('hdr.premium', { d: me?.daysLeft ?? 0 })}</span>
          : <span style={{ color: (me?.freeLeft ?? 0) === 0 ? C.red : C.muted, fontWeight: 700 }}>{L('hdr.freeLeft', { n: me?.freeLeft ?? 0, max: me?.freeLimit ?? config?.freeDaily ?? 3 })}</span>}
      </div>

      {me?.status === 'pending' && <div style={{ background: '#1a1200', color: C.gold, fontSize: 11, padding: '8px 12px', textAlign: 'center' }}>{L('notice.pending')}</div>}
      {me?.status === 'rejected' && <div style={{ background: '#2a0000', color: C.red, fontSize: 11, padding: '8px 12px', textAlign: 'center' }}>{L('notice.rejected')}</div>}
      {me?.status === 'expired' && <div style={{ background: '#1a1200', color: C.gold, fontSize: 11, padding: '8px 12px', textAlign: 'center' }}>{L('notice.expired')}</div>}
      {isPremium && me?.daysLeft > 0 && me.daysLeft <= 3 && <div style={{ background: '#1a1200', color: C.gold, fontSize: 11, padding: '8px 12px', textAlign: 'center' }}>{L('notice.expiring', { d: me.daysLeft })}</div>}

      {/* ── স্কোর ── */}
      <div style={{ display: 'flex', gap: 6, padding: '10px 12px 0' }}>
        {[
          { l: L('score.win'), v: bank.win, c: C.green },
          { l: L('score.loss'), v: bank.loss, c: C.red },
          { l: L('score.profit'), v: `${profit >= 0 ? '+' : ''}৳${fmt(profit)}`, c: profit >= 0 ? C.gold : C.red },
          { l: L('score.balance'), v: `৳${fmt(bank.balance)}`, c: C.blue },
        ].map((x) => (
          <div key={x.l} style={{ flex: 1, padding: '8px 2px', borderRadius: 8, textAlign: 'center', background: C.panel, border: `1px solid ${x.c}22`, color: x.c, fontSize: 11, fontWeight: 800, minWidth: 0 }}>
            <div style={{ color: '#4b5160', fontSize: 9, marginBottom: 3 }}>{x.l}</div>{x.v}
          </div>
        ))}
        <Btn onClick={() => { if (window.confirm(L('score.resetConfirm'))) setBank((b) => ({ ...freshBank(b.balance), level: 1 })) }} style={{ padding: '0 10px', borderRadius: 8, background: C.panel, border: `1px solid ${C.border}`, color: C.muted, fontSize: 13 }}>↺</Btn>
      </div>


      {/* ── মার্কেট বাছাই: রিয়েল ও OTC আলাদা ট্যাব ── */}
      {showPick && (
        <div onClick={() => setShowPick(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 60, display: 'flex', alignItems: 'flex-end' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxHeight: '82vh', background: C.card, borderRadius: '16px 16px 0 0', border: `1px solid ${C.border}`, display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', gap: 8, padding: '12px 12px 8px' }}>
              {[['real', L('pick.real')], ['otc', L('pick.otc')]].map(([k, label]) => (
                <Btn key={k} onClick={() => setPickTab(k)} style={{ flex: 1, padding: '10px 6px', borderRadius: 8, fontWeight: 800, fontSize: 12.5, background: pickTab === k ? (k === 'otc' ? C.gold : C.green) : C.panel, color: pickTab === k ? '#000' : C.muted, border: `1px solid ${C.border}` }}>{label}</Btn>
              ))}
              <Btn onClick={() => setShowPick(false)} style={{ padding: '10px 12px', borderRadius: 8, background: C.panel, color: C.muted, border: `1px solid ${C.border}` }}>✕</Btn>
            </div>
            <div style={{ padding: '0 12px 8px' }}>
              <input value={pickQ} onChange={(e) => setPickQ(e.target.value)} placeholder={L('pick.search')}
                style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 8, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 13 }} />
            </div>
            <div style={{ overflowY: 'auto', padding: '0 12px 16px', WebkitOverflowScrolling: 'touch' }}>
              {pickTab === 'otc' && !otcReady && <div style={{ color: C.muted, fontSize: 12, padding: 12 }}>{L('pick.otcOff')}</div>}
              {(pickTab === 'otc' ? ['OTC'] : cats.filter((c) => c !== 'OTC')).map((cat) => {
                const q = pickQ.trim().toLowerCase()
                const items = marketsAll.filter((m) => m.cat === cat && (!q || m.name.toLowerCase().includes(q)))
                if (!items.length) return null
                return (
                  <div key={cat}>
                    {pickTab === 'real' && <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 800, margin: '10px 2px 4px' }}>{L(`cat.${cat}`)}</div>}
                    {items.map((m) => (
                      <Btn key={m.td} onClick={() => { setMarket(m); setShowPick(false) }}
                        style={{ width: '100%', display: 'flex', justifyContent: 'space-between', padding: '11px 10px', marginTop: 4, borderRadius: 8, textAlign: 'left', fontSize: 13, background: m.td === market.td ? 'rgba(14,203,129,0.12)' : C.panel, color: C.text, border: `1px solid ${m.td === market.td ? C.green : C.border}` }}>
                        <span>{m.name}</span>{m.td === market.td && <span style={{ color: C.green }}>✓</span>}
                      </Btn>
                    ))}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── TradingView লাইভ চার্ট (আসল ক্যান্ডেল) — OTC-তে TradingView নেই, নিচের চার্টে দেখুন ── */}
      {market.otc ? (
        <div style={{ margin: '10px 12px 0', padding: '10px 12px', borderRadius: 8, background: C.panel, border: `1px solid ${C.border}`, color: C.muted, fontSize: 11.5, lineHeight: 1.6 }}>
          {otcWorker && live
            ? <span style={{ color: C.green, fontWeight: 700 }}>{L('otc.liveChart', { p: String(+(+live.close).toPrecision(7)) })}</span>
            : L('otc.chartNote')}
        </div>
      ) : /^FX:/.test(market.tv || '') ? null : (
        <div style={{ height: '34vh', minHeight: 230, background: '#0d1117', marginTop: 10, position: 'relative' }}>
          <iframe
            key={market.td}
            src={`https://s.tradingview.com/widgetembed/?symbol=${market.tv}&interval=1&theme=dark&hide_top_toolbar=1&save_image=0&timezone=${encodeURIComponent(deviceTz)}`}
            width="100%" height="100%" style={{ border: 'none', display: 'block' }}
            title="chart"
          />
        </div>
      )}

      {/* ── Ghost + FRVP চার্ট ── */}
      <div style={{ padding: '10px 12px 0' }}>
        <div style={{ background: C.card, borderRadius: 12, padding: 10, border: `1px solid ${C.border}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 6 }}>
            <span style={{ fontSize: 10, color: C.muted, fontWeight: 700 }}>{L('ghost.title')}</span>
            {liveOn && (() => {
              const okAge = lastOkRef.current ? (now - lastOkRef.current) / 1000 : null
              const bad = okAge == null ? false : okAge > 6
              const quiet = !bad && tickAge != null && tickAge > 20
              return (
                <span style={{ fontSize: 10, fontWeight: 700, color: bad ? C.red : quiet ? C.gold : C.green }}>
                  {bad ? L('live.stuck', { s: Math.round(okAge) }) : quiet ? L('live.noTicks', { s: Math.round(tickAge) }) : L('live.ok')}
                </span>
              )
            })()}
            {ghostBusy && <span style={{ fontSize: 10, color: C.gold }}>{L('ghost.thinking')}</span>}
          </div>
          <GhostCandleChart candles={candles} predicted={predicted} frvp={frvp} live={liveOn ? live : null} anchorT={ghost?.anchorT || 0} levels={lvlLines} lang={lang} height={230} />
          {ghost && (
            <div style={{ marginTop: 8, fontSize: 11, color: '#aab', lineHeight: 1.5, textAlign: 'center' }}>
              {ghost.reason}
              {ghost.ok && (
                <div style={{ fontSize: 10, color: C.muted, marginTop: 4 }}>
                  {L('ghost.model', { m: ghost.model, k: ghost.keyIndex, s: (ghost.ms / 1000).toFixed(1) })}
                  {ghost.adjusted && <div style={{ color: C.muted }}>ℹ️ Gemini উল্টো দিক বলেছিল — ঘোস্ট সিগনালের দিকে মেলানো হয়েছে (সিগনাল ইঞ্জিনই সিদ্ধান্ত দেয়)</div>}
                  {ghost.agrees === true && !ghost.adjusted && <div style={{ color: C.green }}>{L('ghost.agree')}</div>}
                  {ghost.agrees === false && <div style={{ color: C.red, fontWeight: 700 }}>{L('ghost.disagree')}</div>}
                </div>
              )}
              {!ghost.ok && <div style={{ fontSize: 10, color: C.muted, marginTop: 4 }}>{L('ghost.engineOnly')}</div>}
              {!ghost.ok && ghost.errors?.length > 0 && (
                <div style={{ fontSize: 9.5, color: C.muted, marginTop: 3, wordBreak: 'break-word' }}>
                  {ghost.errors.slice(0, 3).map((e) => `${String(e.model || '').replace('gemini-', '')} #${e.key}: ${e.status}${e.status === 'BAD_FORMAT' && e.message ? ` (${String(e.message).slice(0, 70)})` : ''}`).join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>


      {/* ── অটো-ট্রেড (শুধু অ্যাডমিন · ডেমো) ── */}
      {me?.isAdmin && (
        <div style={{ padding: '10px 12px 0' }}>
          <div style={{ background: C.card, borderRadius: 12, padding: 10, border: `1px solid ${auto?.mode === 'real' ? C.red : auto?.enabled ? C.green : C.border}` }}>
            <Btn onClick={() => setAutoOpenP((v) => !v)} style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'transparent', color: C.text, fontWeight: 800, fontSize: 12.5, padding: '2px 0' }}>
              <span>🤖 অটো-ট্রেড ({auto?.mode === 'real' ? '💰 রিয়েল' : auto?.mode === 'tournament' ? '🏆 টুর্নামেন্ট' : 'ডেমো'} · শুধু অ্যাডমিন){auto?.enabled ? ' · 🟢 চালু' : ''}</span><span style={{ color: C.muted }}>{autoOpenP ? '▲' : '▼'}</span>
            </Btn>
            {autoOpenP && (
              <div style={{ marginTop: 8, fontSize: 11.5, color: C.text }}>
                {!auto && <div style={{ color: C.muted, textAlign: 'center', padding: 8 }}>⏳</div>}
                {auto && (
                  <>
                    <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                      <Btn disabled={autoBusy} onClick={() => auto.mode !== 'demo' && autoSet({ mode: 'demo' })} style={{ flex: 1, padding: 10, borderRadius: 8, fontWeight: 800, fontSize: 12, background: auto.mode === 'demo' ? C.blue : C.panel, color: auto.mode === 'demo' ? '#000' : C.muted, border: `1px solid ${C.border}` }}>🧪 ডেমো</Btn>
                      <Btn
                        disabled={autoBusy}
                        onClick={() => {
                          if (auto.mode === 'real') return
                          if (window.confirm('⚠️ রিয়েল ব্যালেন্সে অটো-ট্রেড?\n\nআসল টাকা ঝুঁকিতে। হারলে টাকা চলে যাবে; সব ধাপ পরপর হারলে শুরুর অঙ্কের কয়েকগুণ পর্যন্ত লোকসান।\nমোড বদলালে অটো বন্ধ থাকবে, আপনাকে নিজে চালু করতে হবে। শুরুর অঙ্ক সর্বোচ্চ $৪।')) autoSet({ mode: 'real', confirmReal: true })
                        }}
                        style={{ flex: 1, padding: 10, borderRadius: 8, fontWeight: 800, fontSize: 12, background: auto.mode === 'real' ? C.red : C.panel, color: auto.mode === 'real' ? '#000' : C.muted, border: `1px solid ${C.border}` }}
                      >💰 রিয়েল</Btn>
                      <Btn disabled={autoBusy} onClick={() => auto.mode !== 'tournament' && autoSet({ mode: 'tournament' })} style={{ flex: 1, padding: 10, borderRadius: 8, fontWeight: 800, fontSize: 12, background: auto.mode === 'tournament' ? C.gold : C.panel, color: auto.mode === 'tournament' ? '#000' : C.muted, border: `1px solid ${C.border}` }}>🏆 টুর্নামেন্ট</Btn>
                    </div>
                    {auto.mode === 'tournament' && (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                        <span style={{ color: C.muted }}>🏆 টুর্নামেন্ট ID (ফাঁকা রাখলে নিজে খুঁজবে):</span>
                        <input
                          type="number" inputMode="numeric" defaultValue={auto.tid || ''} key={'t' + auto.tid} placeholder="ঐচ্ছিক"
                          onBlur={(e) => { const n = Number(e.target.value); if (n && n !== auto.tid) autoSet({ tid: n }) }}
                          style={{ width: 150, padding: 6, borderRadius: 6, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 12 }}
                        />
                      </div>
                    )}
                    {auto.mode === 'real' && <div style={{ color: C.red, marginBottom: 6, fontWeight: 700 }}>⚠️ রিয়েল মোড: আসল টাকায় ট্রেড হবে। শুরুর অঙ্ক সর্বোচ্চ $৪।</div>}
                    <Btn disabled={autoBusy} onClick={() => autoSet({ scanAll: !auto.scanAll })} style={{ width: '100%', padding: 11, borderRadius: 8, fontWeight: 800, fontSize: 12.5, marginBottom: 6, background: auto.scanAll ? C.blue : C.panel, color: auto.scanAll ? '#000' : C.text, border: `1px solid ${C.border}` }}>
                      {auto.scanAll ? '✅' : '⬜'} 🌐 এনালাইসিস All মার্কেট (রিয়েল + OTC)
                    </Btn>
                    {auto.scanAll
                      ? <div style={{ color: C.muted, marginBottom: 6, fontSize: 10.5 }}>সব খোলা মার্কেট (পেআউট ≥ {auto.minPayout}%) বিশ্লেষণ করে সবচেয়ে শক্ত সিগনালে ১টি ট্রেড নেবে। স্ক্যানার গরম: {auto.scan?.ready ?? 0}/{auto.scan?.want ?? 0} (চালুর ৪–৬ মিনিট পর পূর্ণ ফুটপ্রিন্ট পাবে)।</div>
                      : (
                        <div style={{ color: C.muted, marginBottom: 6 }}>
                          মার্কেট (যেকোনো সময় বদলানো যায়):
                          <select
                            value={auto.symbol || ''}
                            disabled={autoBusy}
                            onChange={(e) => {
                              const v = e.target.value
                              const m = (auto.markets?.length ? auto.markets : AUTO_LIST).find((x) => x.v === v)
                              if (v) autoSet({ symbol: v, name: m ? m.n : v })
                            }}
                            style={{ display: 'block', width: '100%', marginTop: 4, padding: 10, borderRadius: 8, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 13 }}
                          >
                            {!auto.symbol && <option value="">— মার্কেট বাছুন —</option>}
                            {(auto.markets?.length ? auto.markets : AUTO_LIST).map((x) => <option key={x.v} value={x.v}>{x.n}{x.payout != null ? ` · ${x.payout}%` : ''}{x.open === false ? ' (বন্ধ)' : ''}</option>)}
                          </select>
                          {qxSym && qxSym !== auto.symbol && (auto.markets?.length ? auto.markets : AUTO_LIST).some((x) => x.v === qxSym) && (
                            <Btn disabled={autoBusy} onClick={() => autoSet({ symbol: qxSym, name: market.name })} style={{ marginTop: 6, padding: '6px 10px', borderRadius: 6, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>
                              চার্টে খোলা মার্কেট ({market.name}) বাছুন
                            </Btn>
                          )}
                        </div>
                      )}
                    <Btn disabled={autoBusy || (!auto.enabled && !auto.scanAll && !auto.symbol)} onClick={() => autoSet({ enabled: !auto.enabled })} style={{ width: '100%', padding: 13, borderRadius: 8, fontWeight: 800, fontSize: 13, background: auto.enabled ? C.red : C.green, color: '#000', opacity: autoBusy ? 0.6 : 1 }}>
                      {auto.enabled ? '⏹ অটো-ট্রেড বন্ধ করুন' : '▶️ অটো-ট্রেড চালু করুন'}
                    </Btn>
                    {autoErr && <div style={{ color: C.red, marginTop: 6 }}>⚠️ {autoErr}</div>}
                    {(() => {
                      const chip = (on, onClick, label, k) => (
                        <Btn key={k} disabled={autoBusy} onClick={onClick} style={{ padding: '6px 11px', borderRadius: 6, fontWeight: 800, fontSize: 11.5, background: on ? C.blue : C.panel, color: on ? '#000' : C.text, border: `1px solid ${C.border}` }}>{label}</Btn>
                      )
                      const bdt = auto.cur === 'BDT' && auto.mode !== 'tournament'
                      const tour = auto.mode === 'tournament'
                      const chips = tour ? [1, 2, 3, 4, 5, 10, 20, 30] : bdt ? [100, 200, 300, 400, 500] : [1, 2, 3, 4, 5]
                      const row = { display: 'flex', gap: 6, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }
                      return (
                        <>
                          {!tour && <div style={row}>
                            <span style={{ color: C.muted }}>Quotex মুদ্রা:</span>
                            {chip(!bdt, () => autoSet({ cur: 'USD' }), '$ USD', 'u')}
                            {chip(bdt, () => autoSet({ cur: 'BDT' }), '৳ BDT', 'b')}
                            {!bdt && auto.plan && (<>
                            <span style={{ color: C.muted }}>১$ = ৳</span>
                            <input
                              type="number" inputMode="decimal" defaultValue={auto.rate} key={'r' + auto.rate}
                              onBlur={(e) => { const n = Number(e.target.value); if (n && n !== auto.rate) autoSet({ rate: n }) }}
                              style={{ width: 62, padding: 6, borderRadius: 6, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 12 }}
                            />
                            </>)}
                          </div>}
                          {(
                            <>
                            <div style={row}>
                              <span style={{ color: C.muted }}>শুরুর অঙ্ক:</span>
                              {chips.filter((n) => auto.mode !== 'real' || (tour ? true : bdt ? n <= 500 : n <= 4)).map((n) => chip(auto.base === n, () => autoSet({ base: n }), (bdt ? '৳' : '$') + n, n))}
                            </div>
                            <div style={row}>
                              <span style={{ color: C.muted }}>নিজে ঠিক করুন:</span>
                              {chip(false, () => { const st = bdt ? (auto.base < 1000 ? 100 : 500) : auto.base < 10 ? 1 : auto.base < 100 ? 5 : 10; autoSet({ base: Math.max(bdt ? 100 : 1, auto.base - st) }) }, '−', 'dec')}
                              <input
                                type="number" inputMode="decimal" min={bdt ? 100 : 1} step={bdt ? 100 : 1} defaultValue={auto.base} key={'base' + auto.base}
                                onBlur={(e) => { const n = Number(e.target.value); if (n > 0 && n !== auto.base) autoSet({ base: n }) }}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur() }}
                                style={{ width: 84, padding: 6, borderRadius: 6, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 13, fontWeight: 800, textAlign: 'center' }}
                              />
                              {chip(false, () => { const st = bdt ? (auto.base < 1000 ? 100 : 500) : auto.base < 10 ? 1 : auto.base < 100 ? 5 : 10; autoSet({ base: auto.base + st }) }, '+', 'inc')}
                              <span style={{ color: C.muted, fontSize: 10.5 }}>শেষ ধাপ: {bdt ? '৳' : '$'}{Math.round(auto.base * Math.pow(2, (auto.maxSteps || 2) - 1))}</span>
                            </div>
                            </>
                          )}
                          <div style={row}>
                            <span style={{ color: C.muted }}>মার্টিংগেল ধাপ:</span>
                            {[2, 3, 4, 5].map((n) => chip(auto.maxSteps === n, () => autoSet({ steps: n }), n, 's' + n))}
                          </div>
                          <div style={row}>
                            <span style={{ color: C.muted }}>গ্রেড:</span>
                            {['A', 'B', 'C'].map((g) => { const on = (auto.grades || []).includes(g); return chip(on, () => autoSet({ grade: g }), (on ? '✓ ' : '') + g, g) })}
                            {chip(false, () => autoSet({ grade: 'ALL' }), 'সব', 'all')}
                          </div>
                          <div style={row}>
                            <span style={{ color: C.muted }}>ন্যূনতম পেআউট:</span>
                            {[80, 85, 88, 90, 92].map((n) => chip(auto.minPayout === n, () => autoSet({ minPayout: n }), n + '%', 'p' + n))}
                          </div>
                          <div style={row}>
                            <span style={{ color: C.muted }}>📈 কম্পাউন্ডিং (রুলস ট্যাব):</span>
                            {chip(!!auto.plan, () => autoSet({ plan: true }), 'ON', 'pon')}
                            {chip(!auto.plan, () => autoSet({ plan: false }), 'OFF', 'poff')}
                          </div>
                          {auto.plan && auto.vb && (
                            <div style={{ marginTop: 6, color: C.muted, fontSize: 11 }}>
                              Quotex ব্যালেন্স: <b style={{ color: C.text }}>{auto.vb.cur === 'BDT' ? '৳' : '$'}{auto.vb.balance != null ? Math.round(auto.vb.balance * 100) / 100 : '—'}</b> · আজ (প্ল্যান ট্রেড) <b style={{ color: auto.vb.profit >= 0 ? C.green : C.red }}>{auto.vb.profit >= 0 ? '+' : ''}{auto.vb.cur === 'BDT' ? '৳' : '$'}{auto.vb.profit}</b> / টার্গেট {auto.vb.cur === 'BDT' ? '৳' : '$'}{auto.vb.target}
                              {auto.vb.locked && <b style={{ color: C.gold }}> · 🔒 আজকের জন্য লক, কাল খুলবে</b>}
                              <Btn disabled={autoBusy} onClick={() => window.confirm('কম্পাউন্ডিং Quotex-এর এখনকার ব্যালেন্স থেকে নতুন শুরু হবে এবং আজকের লক খুলে যাবে। নিশ্চিত?') && autoSet({ planReset: true })} style={{ marginLeft: 8, padding: '3px 8px', borderRadius: 6, background: C.panel, color: C.muted, fontSize: 10.5, border: `1px solid ${C.border}` }}>♻️</Btn>
                            </div>
                          )}
                        </>
                      )
                    })()}
                    <div style={{ marginTop: 8, color: C.muted }}>
                      পরের ট্রেড: <b style={{ color: C.text }}>{auto.cur === 'BDT' ? '৳' : '$'}{auto.nextAmt}</b>{auto.clamped ? ' (ন্যূনতম)' : ''} (ধাপ {auto.step}/{auto.maxSteps}) · ট্রেড {auto.trades} · <span style={{ color: C.green }}>জিত {auto.wins}</span> · <span style={{ color: C.red }}>হার {auto.losses}</span> · ব্যর্থ-চক্র {auto.busted}
                      <br />নেট: <b style={{ color: auto.net >= 0 ? C.green : C.red }}>{auto.net >= 0 ? '+' : ''}{auto.cur === 'BDT' ? '৳' : '$'}{auto.net}</b>
                      {auto.bal && auto.bal[auto.mode] != null && <><br />Quotex {auto.mode === 'real' ? 'রিয়েল' : 'ডেমো'} ব্যালেন্স (শেষ ট্রেডের পর): <b style={{ color: C.text }}>{auto.cur === 'BDT' ? '৳' + Math.round(auto.bal[auto.mode]) : '$' + Number(auto.bal[auto.mode]).toFixed(2)}</b></>}
                      {auto.open && <span style={{ color: C.gold }}> · ⏳ চলছে: {auto.open.symbol} {auto.open.dir === 'call' ? '▲' : '▼'} {auto.open.cur === 'BDT' ? '৳' : '$'}{auto.open.amt}</span>}
                    </div>
                    {!auto.engine && <div style={{ color: C.red, marginTop: 6 }}>⚠️ সার্ভারে সিগনাল ইঞ্জিন লোড হয়নি — Dockerfile আপডেট করে আবার ডিপ্লয় করুন।</div>}
                    <div style={{ marginTop: 8, borderTop: `1px solid ${C.border}`, paddingTop: 6, color: C.muted, fontSize: 10.5, lineHeight: 1.6 }}>
                      {(auto.log || []).length === 0 && <div>এখনো কিছু হয়নি। চালু করলে বট প্রতি মিনিটে নিজে সিগনাল দেখে ট্রেড নেবে।</div>}
                      {(auto.log || []).map((l, i) => (
                        <div key={i}>{new Date(l.t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · {l.msg}</div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <Btn disabled={autoBusy} onClick={() => autoSet({ reset: true })} style={{ padding: '6px 11px', borderRadius: 6, background: C.panel, color: C.muted, fontSize: 11, border: `1px solid ${C.border}` }}>♻️ হিসাব রিসেট</Btn>
                    </div>
                    <div style={{ marginTop: 6, color: C.muted, fontSize: 10 }}>অ্যাপ বন্ধ থাকলেও সার্ভার নিজে চালায়। বন্ধ করলে নতুন ট্রেড খোলা বন্ধ (চলমান ট্রেডের ফল আসবে)। সার্ভার রিস্টার্ট হলে ডেমো মোডে ফিরে যায়, অটো বন্ধ থাকে।</div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── ফুটপ্রিন্ট প্যানেল ── */}
      <div style={{ padding: '10px 12px 0' }}>
        <div style={{ background: C.card, borderRadius: 12, padding: 10, border: `1px solid ${C.border}` }}>
          <Btn onClick={() => setFpOpen((v) => !v)} style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'transparent', color: C.text, fontWeight: 800, fontSize: 12.5, padding: '2px 0' }}>
            <span>{L('fp.title')}</span><span style={{ color: C.muted }}>{fpOpen ? '▲' : '▼'}</span>
          </Btn>
          {fpOpen && (
            <div style={{ marginTop: 8 }}>
              {!fpAn && <div style={{ color: C.muted, fontSize: 11, padding: 14, textAlign: 'center' }}>{fpErr ? L('fp.none') : L('fp.loading')}</div>}
              {fpAn && fpSource && (
                <>
                  <div style={{ fontSize: 10.5, color: fpSource.source === 'binance' || fpSource.source === 'kraken' || fpSource.source === 'qxreal' ? C.green : fpSource.source === 'ticks' ? C.gold : C.muted, fontWeight: 700, marginBottom: 6 }}>
                    {L(`fp.src.${fpSource.source}`)}
                  </div>
                  {liveOn && lastOkRef.current > 0 && now - lastOkRef.current > 6000 && (
                    <div style={{ fontSize: 10.5, color: C.red, fontWeight: 700, marginBottom: 6 }}>{L('live.stuck', { s: Math.round((now - lastOkRef.current) / 1000) })}</div>
                  )}
                  <div style={{ marginBottom: 8 }}>
                    <FpSum label={L('fp.now')} s={fpAn.summary.now} L={L} />
                    <FpSum label={L('fp.last3')} s={fpAn.summary.last3} L={L} />
                  </div>
                  <FootprintChart analysis={fpAn} lang={lang} />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, fontSize: 10.5 }}>
                    <span style={{ padding: '4px 8px', borderRadius: 6, background: C.panel, color: fpAn.last.delta >= 0 ? C.green : C.red }}>
                      {L('fp.delta')}: {fpAn.last.delta >= 0 ? '+' : ''}{Math.round(fpAn.last.delta)}
                    </span>
                    <span style={{ padding: '4px 8px', borderRadius: 6, background: C.panel, color: fpAn.last.cvd >= 0 ? C.green : C.red }}>
                      {L('fp.cvd')}: {fpAn.last.cvd >= 0 ? '+' : ''}{Math.round(fpAn.last.cvd)}
                    </span>
                  </div>
                  {fpAn.divergence && <div style={{ marginTop: 6, fontSize: 11, color: C.gold, fontWeight: 700 }}>{L(`fp.div.${fpAn.divergence}`)}</div>}
                  {fpAn.cols.slice(-2).some((c) => c.absorb) && <div style={{ marginTop: 4, fontSize: 11, color: C.gold }}>{L('fp.absorb')}</div>}
                  {fpAn.cols.slice(-2).some((c) => c.stackBuy) && <div style={{ marginTop: 4, fontSize: 11, color: C.green }}>{L('fp.stack.buy')}</div>}
                  {fpAn.cols.slice(-2).some((c) => c.stackSell) && <div style={{ marginTop: 4, fontSize: 11, color: C.red }}>{L('fp.stack.sell')}</div>}
                  {(fpSource.source === 'ticks' || fpSource.source === 'qxreal') && (() => {
                    const stale = fpSource.sentAgo != null && fpSource.sentAgo > 45
                    const ss = fpAn.cols.map((c) => c.sent).filter((x) => x != null)
                    if (fpSource.sentNow == null && !ss.length) return null
                    const nowS = fpSource.sentNow ?? ss[ss.length - 1]
                    return (
                      <div style={{ marginTop: 8, opacity: stale ? 0.55 : 1 }}>
                        <div style={{ fontSize: 10.5, color: C.muted, marginBottom: 3 }}>{L('fp.sent')}: <b style={{ color: nowS >= 50 ? C.green : C.red }}>{nowS}%</b>{ss.length > 1 ? ` · ${ss.slice(-6).join(' → ')}` : ''}{stale ? ` · ${L('fp.sent.stale')}` : ''}</div>
                        <div style={{ height: 6, borderRadius: 3, background: C.red, overflow: 'hidden' }}><div style={{ width: `${nowS}%`, height: '100%', background: C.green }} /></div>
                      </div>
                    )
                  })()}
                </>
              )}
              {sessProf && (
                <div style={{ marginTop: 8, fontSize: 10.5, color: C.muted, lineHeight: 1.7 }}>
                  <b style={{ color: C.text }}>{L('fp.session')}</b> {sessProf.source === 'proxy' ? L('fp.sess.proxy') : ''}<br />
                  POC {+sessProf.poc.toPrecision(7)} · VAH {+sessProf.vah.toPrecision(7)} · VAL {+sessProf.val.toPrecision(7)}
                  {sessProf.hvn.length > 0 && <><br /><span style={{ color: C.green }}>HVN</span> {sessProf.hvn.map((x) => +x.toPrecision(7)).join(' · ')}</>}
                  {sessProf.lvn.length > 0 && <><br /><span style={{ color: C.red }}>LVN</span> {sessProf.lvn.map((x) => +x.toPrecision(7)).join(' · ')}</>}
                </div>
              )}
              <div style={{ marginTop: 8, fontSize: 9.5, color: '#667', lineHeight: 1.5 }}>{L('fp.legend')}</div>
            </div>
          )}
        </div>
      </div>

      <div style={{ padding: '10px 12px 30px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {locked ? (
          <div style={{ background: 'rgba(243,186,47,0.08)', border: `2px solid ${C.gold}`, borderRadius: 14, padding: '26px 18px', textAlign: 'center' }}>
            <div style={{ fontSize: 30 }}>🎯</div>
            <div style={{ color: C.gold, fontWeight: 800, fontSize: 18, marginTop: 6 }}>{L('lock.title')}</div>
            <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>{L('lock.until', { time: new Date(bank.lockUntil).toLocaleTimeString() })}</div>
          </div>
        ) : (
          <>
            {/* ── মিনিট কাউন্টডাউন: ৫০ সেকেন্ডে বাটন, ৫৫ সেকেন্ডে সিগনাল ── */}
            <div style={{ borderRadius: 12, padding: '10px 14px', background: C.card, border: `1px solid ${inGenWin ? C.green : C.gold}66`, textAlign: 'center' }}>
              <div style={{ fontSize: 12.5, fontWeight: 900, color: inGenWin ? C.green : C.gold }}>
                {!inGenWin ? L('clk.wait') : secNow < 55 ? L('clk.go') : L('clk.enter')}
              </div>
              <div style={{ fontSize: 30, fontWeight: 900, lineHeight: 1.15, color: inGenWin ? C.green : C.text, fontVariantNumeric: 'tabular-nums' }}>
                {!inGenWin ? toGen : secNow < 55 ? toReveal : toNext}<span style={{ fontSize: 12, color: C.muted, fontWeight: 700 }}> {L('clk.sec')}</span>
              </div>
              <div style={{ fontSize: 10.5, color: C.muted }}>
                {!inGenWin ? L('clk.in', { s: toGen }) : secNow < 55 ? L('clk.reveal', { s: toReveal }) : L('clk.close', { s: toNext })}
              </div>
              <div style={{ height: 4, borderRadius: 2, background: C.panel, marginTop: 7, overflow: 'hidden' }}>
                <div style={{ width: `${(secNow / 60) * 100}%`, height: '100%', background: inGenWin ? C.green : C.gold, transition: 'width 0.9s linear' }} />
              </div>
              <div style={{ fontSize: 9.5, color: C.muted, marginTop: 6 }}>{L('clk.hint')}</div>
            </div>

            {/* ── আগের সিগনাল (নতুন সিগনাল না আসা পর্যন্ত থাকে) ── */}
            {lastCall && (
              <div style={{ borderRadius: 12, padding: '8px 12px', background: C.card, border: `1px solid ${C.border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 11 }}>
                <span style={{ color: C.muted, fontWeight: 700 }}>📌 {L('last.title')}</span>
                <span style={{ fontWeight: 900, color: lastCall.dir === 'CALL' ? C.green : C.red, whiteSpace: 'nowrap' }}>
                  {lastCall.dir === 'CALL' ? '▲ CALL' : '▼ PUT'} · {lastCall.name} · {new Date(lastCall.entryTime * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
                <span style={{ fontWeight: 800, whiteSpace: 'nowrap', color: lastCall.result === 'win' ? C.green : lastCall.result === 'loss' ? C.red : C.gold }}>
                  {lastCall.result === 'win' ? L('last.win') : lastCall.result === 'loss' ? L('last.loss') : lastCall.result === 'tie' ? L('last.tie') : L('last.pending')}
                </span>
              </div>
            )}

            {/* ── সিগনাল কার্ড ── */}
            <div style={{ borderRadius: 14, padding: 16, background: C.card, border: `2px solid ${dir ? sigColor : C.border}`, boxShadow: dir ? `0 0 24px ${sigColor}33` : 'none' }}>
              <div style={{ textAlign: 'center', fontSize: 20, fontWeight: 900, color: sigColor, marginBottom: 10 }}>
                {scanning ? L('sig.scanning') : dir === 'CALL' ? L('sig.call') : dir === 'PUT' ? L('sig.put') : trade && !dir ? L('sig.waiting') : L('sig.none')}
              </div>

              {dir && !late && (
                <>
                  <div style={{ textAlign: 'center', marginBottom: 8, fontSize: 12, fontWeight: 800, color: entryLeft > 0 ? C.gold : C.green }}>
                    {entryLeft > 0 ? L('sig.entryIn', { s: entryLeft }) : now > entryMs + 60000 ? L('sig.expired') : L('sig.entryNow')}
                  </div>
                  <div style={{ textAlign: 'center', marginBottom: 8, fontSize: 11, color: C.muted }}>
                    {L('sig.entryCandle', { time: new Date(entryMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) })} · {market.name}
                  </div>
                  <div style={{ textAlign: 'center', marginBottom: 10 }}>
                    <span style={{ background: `${sig.confidence >= 80 ? C.green : C.gold}22`, color: sig.confidence >= 80 ? C.green : C.gold, border: `1px solid ${sig.confidence >= 80 ? C.green : C.gold}55`, borderRadius: 20, padding: '3px 14px', fontSize: 11, fontWeight: 700 }}>
                      {L('sig.confidence', { n: sig.confidence })}
                    </span>
                    {sig.grade && (
                      <div style={{ marginTop: 6, fontSize: 11, fontWeight: 800, color: sig.grade === 'A' ? C.green : sig.grade === 'B' ? C.gold : C.red }}>
                        {L(`sig.grade${sig.grade}`)}
                      </div>
                    )}
                                  </div>
                  <div style={{ textAlign: 'center', fontSize: 12, fontWeight: 800, color: C.gold, marginBottom: 8 }}>
                    {trade?.level > 1 ? L('sig.martingale', { n: trade.level, amt: fmt(trade.amount) }) : L('sig.trade', { amt: fmt(trade?.amount || curAmount) })}
                  </div>
                </>
              )}

              {late && <div style={{ textAlign: 'center', color: C.red, fontWeight: 800, fontSize: 12, marginBottom: 8 }}>{L('sig.late')}</div>}

              {dir && ghost?.ok && ghost.agrees === false && (
                <div style={{ textAlign: 'center', color: C.red, fontWeight: 800, fontSize: 12, marginBottom: 8, padding: '8px 10px', borderRadius: 8, border: `1px solid ${C.red}`, background: 'rgba(246,70,93,0.08)', lineHeight: 1.5 }}>
                  {L('sig.conflict')}
                </div>
              )}

              {sig && !dir && sig.reason && !scanning && (
                <div style={{ textAlign: 'center', color: C.muted, fontSize: 12, marginBottom: 8 }}>{L(`why.${sig.reason}`)}</div>
              )}

              {sig && sig.votes?.length > 0 && (
                <>
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: C.muted, marginBottom: 3 }}>
                      <span>PUT ↓</span><span style={{ color: C.gold, fontWeight: 700 }}>{L('sig.strength', { n: sig.strength })}</span><span>↑ CALL</span>
                    </div>
                    <div style={{ height: 7, borderRadius: 4, background: '#0d1117', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.max(0, 50 - sig.strength)}%`, background: sig.strength <= 35 ? C.red : `${C.red}44` }} />
                      <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: `${Math.max(0, sig.strength - 50)}%`, background: sig.strength >= 65 ? C.green : `${C.green}44` }} />
                      <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, background: C.border }} />
                    </div>
                    {sig.regime && <div style={{ textAlign: 'center', fontSize: 10, color: C.muted, marginTop: 4 }}>{L(`sig.regime.${sig.regime}`)}{sig.adx ? ` · ADX ${sig.adx}` : ''}</div>}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 12, fontSize: 10.5, fontWeight: 800, marginBottom: 6 }}>
                    <span style={{ color: C.green }}>▲ {L('vote.up')} {sig.votes.filter((x) => x.dir === 'up').length}</span>
                    <span style={{ color: C.red }}>▼ {L('vote.down')} {sig.votes.filter((x) => x.dir === 'down').length}</span>
                    <span style={{ color: C.muted }}>▬ {L('vote.NEUTRAL')} {Object.values(sig.breakdown).filter((x) => x === 'NEUTRAL').length + sig.votes.filter((x) => x.dir === 'flat').length}</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 6px', marginBottom: 6 }}>
                    {Object.entries(sig.breakdown).map(([k, v]) => (
                      <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, padding: '5px 7px', borderRadius: 5, background: '#0d1117', gap: 4 }}>
                        <span style={{ color: '#6b7280', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{k}</span>
                        <span style={{ color: v === 'BULL' || v === 'weak ↑' ? C.green : v === 'BEAR' || v === 'weak ↓' ? C.red : C.muted, opacity: v === 'BULL' || v === 'BEAR' ? 1 : 0.7, fontWeight: 700, whiteSpace: 'nowrap', fontSize: 9 }}>{v === 'BULL' ? '▲ ' : v === 'BEAR' ? '▼ ' : ''}{voteTxt(v)}</span>
                      </div>
                    ))}
                  </div>
                  {tookMs > 0 && <div style={{ textAlign: 'center', fontSize: 10, color: C.muted }}>{L('sig.speed', { s: (tookMs / 1000).toFixed(1) })}</div>}
                </>
              )}

              {/* FRVP সারাংশ */}
              {frvp && (
                <div style={{ marginTop: 10, background: '#0d1117', borderRadius: 8, padding: '8px 10px', fontSize: 10.5, lineHeight: 1.7, color: '#aab' }}>
                  <div style={{ color: C.gold, fontWeight: 800, marginBottom: 2 }}>{L('vp.title')} · {frvp.source === 'real' ? L('vp.real') : L('vp.proxy')}</div>
                  <div>{L('vp.range', { n: sig.lastTime ? Math.max(1, candles.length - frvp.anchorIdx) : '—' })} · {L('vp.vote', { v: frvp.vote.toFixed(2) })}</div>
                  <div>{L('vp.poc', { p: frvp.poc.toFixed(5) })}</div>
                  <div style={{ color: frvp.support ? C.green : C.muted }}>{frvp.support ? L('vp.support', { p: frvp.support.price.toFixed(5) }) : ''}</div>
                  <div style={{ color: frvp.resistance ? C.red : C.muted }}>{frvp.resistance ? L('vp.resistance', { p: frvp.resistance.price.toFixed(5) }) : ''}</div>
                  {!frvp.support && !frvp.resistance && <div>{L('vp.noZone')}</div>}
                </div>
              )}
              <div style={{ textAlign: 'center', fontSize: 9.5, color: '#4b5160', marginTop: 10 }}>{L('sig.disclaimer')}</div>
            </div>

            {/* ── ফলাফল (ম্যানুয়াল ব্যাকআপ) ── */}
            {trade && now >= (trade.entryTime + 65) * 1000 && (
              <div style={{ background: C.card, border: `1px solid ${C.gold}55`, borderRadius: 12, padding: 12, textAlign: 'center' }}>
                <div style={{ fontSize: 12, color: C.gold, fontWeight: 700, marginBottom: 8 }}>{needManual ? L('result.question') : L('result.auto')}</div>
                {(
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Btn onClick={() => applyResult('win')} style={{ flex: 1, padding: 10, borderRadius: 8, background: C.green, fontWeight: 800 }}>WIN</Btn>
                    <Btn onClick={() => applyResult('loss')} style={{ flex: 1, padding: 10, borderRadius: 8, background: C.red, color: '#fff', fontWeight: 800 }}>LOSS</Btn>
                  </div>
                )}
              </div>
            )}

            {/* ── মার্কেট ও বাটন ── */}
            <Btn onClick={() => { setPickTab(market.otc ? 'otc' : 'real'); setPickQ(''); setShowPick(true) }}
              style={{ padding: '11px 12px', borderRadius: 8, background: C.panel, color: C.text, border: `1px solid ${C.border}`, fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', textAlign: 'left' }}>
              <span>{market.name}</span><span style={{ color: C.muted }}>▾</span>
            </Btn>
            {market.otc && otcWorker && otcSt && (
              <div style={{ fontSize: 10.5, textAlign: 'center', color: otcSt.status === 'connected' && otcSt.healthy ? C.green : otcSt.status === 'connected' ? C.gold : C.red }}>
                {otcSt.status === 'connected' && otcSt.healthy ? L('otc.live', { n: otcSt.openPairs ?? 0 }) : otcSt.status === 'connected' ? L('otc.stale') : L('otc.down')}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <Btn onClick={() => { if (!activeKey) return; if (secNow >= GEN_SEC) generate(); else setArmed((v) => !v) }} disabled={scanning || !activeKey} style={{ flex: 2, padding: 14, borderRadius: 8, fontWeight: 800, fontSize: 13, background: scanning ? C.panel : armed ? C.gold : C.green, color: scanning ? C.muted : '#000', opacity: activeKey ? 1 : 0.5 }}>
                {scanning ? L('sig.scanning') : armed ? L('sig.armed', { s: toGen }) : L('sig.generate')}
              </Btn>
              <Btn onClick={() => setShowSettings((s) => !s)} style={{ flex: 1, padding: 14, borderRadius: 8, background: C.panel, color: C.blue, fontWeight: 700, fontSize: 13, border: `1px solid ${C.border}` }}>⚙️</Btn>
            </div>
          </>
        )}

        {/* ── সেটিংস ── */}
        {showSettings && (
          <div style={{ background: C.card, borderRadius: 12, padding: 14, border: `1px solid ${C.border}`, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: C.gold }}>{L('set.title')}</div>

            <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700 }}>{L('set.language')}</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {LANGS.map((x) => (
                <Btn key={x.code} onClick={() => setLang(x.code)} style={{ flex: 1, padding: 9, borderRadius: 8, fontWeight: 800, fontSize: 12, background: lang === x.code ? `${C.gold}22` : C.panel, color: lang === x.code ? C.gold : C.muted, border: lang === x.code ? `2px solid ${C.gold}` : `1px solid ${C.border}` }}>{x.label}</Btn>
              ))}
            </div>

            <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, marginTop: 4 }}>{L('set.gemini.title')}</div>
            <div style={{ fontSize: 10.5, color: '#6b7280', lineHeight: 1.6 }}>{L('set.gemini.hint')}</div>
            {draftG.map((v, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="password" value={v} autoComplete="off" onChange={(e) => setDraftG((d) => d.map((x, j) => (j === i ? e.target.value : x)))}
                  placeholder={L('set.gemini.placeholder', { n: i + 1 })}
                  style={{ flex: 1, minWidth: 0, padding: '10px 10px', borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 12, outline: 'none' }} />
                <Btn onClick={() => testG(i)} disabled={!v.trim()} style={{ padding: '9px 10px', borderRadius: 8, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>{L('common.test')}</Btn>
                <span style={{ fontSize: 13, width: 18, textAlign: 'center' }}>{gTest[i]?.busy ? '⏳' : gTest[i] ? (gTest[i].ok ? '🟢' : '🔴') : ''}</span>
              </div>
            ))}
            <div style={{ fontSize: 10.5, color: gKeys.length ? C.green : C.muted }}>{gKeys.length ? L('set.gemini.count', { n: gKeys.length }) : L('set.gemini.none')}</div>
            {Object.entries(gTest).filter(([, x]) => x && x.ok).map(([i, x]) => (
              <div key={i} style={{ fontSize: 10.5, color: C.green }}>#{Number(i) + 1} {L('set.gemini.okModel', { m: x.model || '', s: ((x.ms || 0) / 1000).toFixed(1) })}</div>
            ))}
            {Object.values(gTest).some((x) => x && x.ok === false) && (
              <div style={{ fontSize: 10.5, color: C.red }}>
                {(() => { const x = Object.values(gTest).find((y) => y && y.ok === false); return L('set.gemini.bad', { s: `${x.status}${x.model ? ' · ' + x.model : ''}` }) })()}
              </div>
            )}

            <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, marginTop: 6 }}>{L('set.td.title')}</div>
            {tdKey && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: C.green, fontSize: 12, fontWeight: 700 }}>{L('set.td.saved', { k: tdKey.slice(-5) })}</span>
                <Btn onClick={delTd} style={{ padding: '4px 10px', borderRadius: 6, background: 'transparent', border: `1px solid ${C.red}`, color: C.red, fontSize: 10 }}>{L('common.delete')}</Btn>
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <input type="password" value={draftTd} autoComplete="off" onChange={(e) => setDraftTd(e.target.value)} placeholder={L('set.td.placeholder')}
                style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 12, outline: 'none' }} />
              <Btn onClick={testTd} disabled={!draftTd.trim() && !tdKey} style={{ padding: '9px 10px', borderRadius: 8, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>{L('common.test')}</Btn>
            </div>
            {tdTest && !tdTest.busy && (
              <div style={{ fontSize: 11, color: tdTest.ok ? C.green : C.red }}>
                {tdTest.ok ? L('set.td.valid') : tErr(lang, tdTest.error)}
                {tdTest.ok && tdTest.minuteLimit != null && <div style={{ color: C.muted }}>{L('set.td.usage', { u: tdTest.minuteUsage ?? 0, l: tdTest.minuteLimit })}</div>}
                {tdTest.ok && tdTest.dailyLimit != null && <div style={{ color: C.muted }}>{L('set.td.daily', { u: tdTest.dailyUsage ?? 0, l: tdTest.dailyLimit })}</div>}
              </div>
            )}
            {tdTest?.busy && <div style={{ fontSize: 11, color: C.muted }}>⏳</div>}
            <div style={{ fontSize: 10.5, color: '#6b7280', lineHeight: 1.6 }}>{L('set.td.hint')}</div>

            <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, marginTop: 6 }}>{otcWorker ? L('set.otc.titleServer') : L('set.otc.title')}</div>
            {otcWorker ? (
              <>
                <div style={{ fontSize: 12, fontWeight: 700, color: otcSt == null ? C.muted : otcSt.status === 'connected' && otcSt.healthy ? C.green : otcSt.status === 'connected' ? C.gold : C.red }}>
                  {otcSt == null ? '⏳' : otcSt.status === 'connected' && otcSt.healthy ? L('otc.live', { n: otcSt.openPairs ?? 0 }) : otcSt.status === 'connected' ? L('otc.stale') : L('otc.down')}
                </div>
                <div style={{ fontSize: 10.5, color: '#6b7280', lineHeight: 1.6 }}>{L('set.otc.serverHint')}</div>
                <Btn onClick={async () => { setOtcSt(null); await loadOtcSt(); const r = await fetchOtcMarkets(''); if (r.ok) { saveOtcList(r.list); setOtcMarkets(r.list) } }} style={{ padding: '9px 12px', borderRadius: 8, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>{L('common.refresh')}</Btn>
              </>
            ) : (
              <>
            {otcKey && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: C.green, fontSize: 12, fontWeight: 700 }}>{L('set.td.saved', { k: otcKey.slice(-5) })}</span>
                <Btn onClick={delOtc} style={{ padding: '4px 10px', borderRadius: 6, background: 'transparent', border: `1px solid ${C.red}`, color: C.red, fontSize: 10 }}>{L('common.delete')}</Btn>
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <input type="password" value={draftOtc} autoComplete="off" onChange={(e) => setDraftOtc(e.target.value)} placeholder={L('set.otc.placeholder')}
                style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 12, outline: 'none' }} />
              <Btn onClick={testOtc} disabled={!draftOtc.trim() && !otcKey} style={{ padding: '9px 10px', borderRadius: 8, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>{L('common.test')}</Btn>
            </div>
            {otcTest && !otcTest.busy && (
              <div style={{ fontSize: 11, color: otcTest.ok ? C.green : C.red }}>
                {otcTest.ok ? L('set.otc.valid', { p: otcTest.plan || '—' }) : tErr(lang, otcTest.error)}
                {!otcTest.ok && (otcTest.httpStatus || otcTest.message) && <div style={{ color: C.muted, fontSize: 10.5, wordBreak: 'break-word' }}>🔎 {otcTest.httpStatus || ''} {otcTest.message || ''}</div>}
                {otcTest.ok && otcTest.quota != null && <div style={{ color: C.muted }}>{L('set.otc.usage', { u: otcTest.used ?? 0, l: otcTest.quota, r: otcTest.remaining ?? 0 })}</div>}
                {otcTest.ok && otcTest.pairs != null && <div style={{ color: C.muted }}>{L('set.otc.pairs', { n: otcTest.pairs })}</div>}
                {otcTest.ok && otcTest.pairErr && <div style={{ color: C.red }}>{tErr(lang, otcTest.pairErr)}<div style={{ color: C.muted, fontSize: 10.5, wordBreak: 'break-word' }}>🔎 {otcTest.pairMsg}</div></div>}
              </div>
            )}
            {otcTest?.busy && <div style={{ fontSize: 11, color: C.muted }}>⏳</div>}
            <div style={{ fontSize: 10.5, color: '#6b7280', lineHeight: 1.6 }}>{L('set.otc.hint')}</div>
              </>
            )}

            <Btn onClick={saveKeys} style={{ padding: 12, borderRadius: 8, background: C.gold, color: '#000', fontWeight: 800, fontSize: 13 }}>{savedMsg ? L('set.saved') : L('common.save')}</Btn>
            <div style={{ fontSize: 10.5, color: C.muted }}>{L('set.privacy')}</div>

            <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 10, marginTop: 4, fontSize: 10.5, color: C.muted, lineHeight: 1.7 }}>
              <div style={{ color: C.gold, fontWeight: 800 }}>🔧 Debug</div>
              <div>build: {APP_BUILD}</div>
              <div>TG ID: {String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id || '—')}</div>
              <div>server status: <b style={{ color: isPremium ? C.green : C.red }}>{me?.status || '—'}</b> · days left: {me?.daysLeft ?? '—'} · pending: {String(!!me?.pendingPayment)}</div>
              <div>saved Gemini keys (this device): {loadGeminiKeys().length}</div>
              <Btn onClick={async () => { const ok = await loadMe(); haptic(ok ? 'success' : 'error') }} style={{ marginTop: 4, padding: '8px 12px', borderRadius: 8, background: C.panel, color: C.blue, fontSize: 11, border: `1px solid ${C.border}` }}>{L('common.refresh')} status</Btn>
            </div>

            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, marginBottom: 4 }}>{L('set.grade.title')}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {['A', 'B', 'C'].map((g) => (
                  <Btn key={g} onClick={() => { setMinGrade(g); store.set('qx_mingrade', g) }}
                    style={{ flex: 1, padding: '9px 4px', borderRadius: 8, fontSize: 11, fontWeight: 800, background: minGrade === g ? `${C.green}22` : C.panel, color: minGrade === g ? C.green : C.muted, border: `1px solid ${minGrade === g ? C.green : C.border}` }}>
                    {L(`set.grade.${g}`)}
                  </Btn>
                ))}
              </div>
              <div style={{ fontSize: 10, color: C.muted, marginTop: 4, lineHeight: 1.5 }}>{L('set.grade.note')}</div>
            </div>

            <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 10, marginTop: 4 }}>
              <div style={{ fontSize: 11, color: C.gold, fontWeight: 800, marginBottom: 6 }}>{L('bt.title')}</div>
              <Btn onClick={runBacktest} disabled={!activeKey || bt?.busy} style={{ width: '100%', padding: 11, borderRadius: 8, background: C.panel, color: C.blue, fontWeight: 800, fontSize: 12, border: `1px solid ${C.border}` }}>
                {bt?.busy ? L('bt.running') : `${L('bt.run')} · ${market.name}`}
              </Btn>
              {bt && !bt.busy && (
                <div style={{ fontSize: 11.5, marginTop: 8, color: bt.err ? C.red : C.text, lineHeight: 1.6 }}>
                  {bt.err ? tErr(lang, bt.err)
                    : L('bt.result', { scans: bt.scans, signals: bt.signals, w: bt.wins, l: bt.losses, r: bt.winRate === null ? L('bt.na') : `${(bt.winRate * 100).toFixed(1)}%` })}
                  {!bt.err && bt.byGrade && (
                    <div style={{ marginTop: 4, color: C.muted }}>
                      {['A', 'B', 'C'].map((g) => L('bt.grade', { g: g + '+', n: bt.byGrade[g].signals, r: bt.byGrade[g].winRate === null ? L('bt.na') : `${(bt.byGrade[g].winRate * 100).toFixed(1)}%` })).join(' · ')}
                    </div>
                  )}
                </div>
              )}
              <div style={{ fontSize: 10, color: C.muted, marginTop: 6, lineHeight: 1.6 }}>{L('bt.note')}</div>
            </div>
          </div>
        )}

        {/* ── সোশ্যাল ── */}
        <div style={{ display: 'flex', gap: 6 }}>
          {links.channel && <Btn onClick={() => openLink(links.channel)} style={socialBtn}>{L('soc.channel')}</Btn>}
          {links.group && <Btn onClick={() => openLink(links.group)} style={socialBtn}>{L('soc.group')}</Btn>}
          {links.chat && <Btn onClick={() => openLink(links.chat)} style={socialBtn}>{L('soc.chat')}</Btn>}
        </div>
      </div>

      {showPay && <PaymentPage lang={lang} config={config} me={me} onClose={() => setShowPay(false)} onSubmitted={() => loadMe()} />}
      {showRules && <RulesPage lang={lang} onClose={() => setShowRules(false)} />}
    </div>
  )
}

const socialBtn = { flex: 1, padding: '9px 4px', borderRadius: 8, background: '#1a2744', color: '#60a5fa', fontWeight: 700, fontSize: 10.5, border: '1px solid #60a5fa33' }
