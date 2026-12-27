// FILE: GhostCandleChart.jsx
// PATH: src/GhostCandleChart.jsx
//
// আসল ক্যান্ডেল + Ghost (AI) ক্যান্ডেল + FRVP (Fixed Range Volume Profile) ওভারলে।
//
// ফিক্স:
//  • চার্ট একবারই তৈরি হয় (আগে প্রতিবার prop বদলালে ধ্বংস করে নতুন বানানো হতো → ঝিলিক/থেমে যাওয়া)।
//    ডেটা, ghost ও FRVP আলাদা effect-এ আপডেট হয়।
//  • Ghost ক্যান্ডেল একটি সিরিজে, প্রতি পয়েন্টে নিজস্ব রঙ: সাদা = UP, গোল্ডেন = DOWN।
//  • Ghost-এর সময় = সর্বশেষ বন্ধ ক্যান্ডেল + ১ মিনিট (এন্ট্রি ক্যান্ডেল), তারপর +২ মিনিট।
//  • সময় ডিভাইসের লোকাল টাইমে দেখায় (ডেটা UTC)।
//  • FRVP: কাস্টম ক্যানভাস — বায়ার (সবুজ) / সেলার (লাল) বার, POC, VAH/VAL, সাপোর্ট/রেজিস্ট্যান্স লাইন।

import { useEffect, useRef } from 'react'
import { createChart } from 'lightweight-charts'
import { t } from './i18n'
import { candleTime } from './signalEngine'

const C = {
  text: '#8a93a3',
  grid: '#1a1f2e',
  green: '#0ecb81',
  red: '#f6465d',
  gold: '#f3ba2f',
  ghostUp: 'rgba(255,255,255,0.45)',
  ghostDown: 'rgba(243,186,47,0.45)',
}

const hhmm = (sec) => {
  const d = new Date(sec * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * @param candles   বন্ধ হওয়া ক্যান্ডেল [{open,high,low,close,datetime}] (পুরোনো→নতুন)
 * @param predicted [candle1, candle2] | null   — {open,high,low,close}
 * @param frvp      analyzeVolumeProfile() ফলাফল | null
 * @param lang      'bn' | 'en'
 */
export default function GhostCandleChart({ candles, predicted, frvp, live = null, anchorT = 0, levels = null, lang = 'bn', height = 230 }) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const chartRef = useRef(null)
  const realRef = useRef(null)
  const ghostRef = useRef(null)
  const linesRef = useRef([])
  const frvpRef = useRef(null)
  const lvlRef = useRef([])
  const dirtyRef = useRef(true)
  const lastTimeRef = useRef(0)

  // ── চার্ট একবার তৈরি ─────────────────────────────────────
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return undefined

    const chart = createChart(wrap, {
      width: wrap.clientWidth || 300,
      height,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: C.text, fontSize: 10 },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      rightPriceScale: { borderColor: C.grid },
      timeScale: {
        borderColor: C.grid, timeVisible: true, secondsVisible: false, rightOffset: 4,
        tickMarkFormatter: (time) => hhmm(time),
      },
      localization: { timeFormatter: (time) => hhmm(time) },
      crosshair: { mode: 0 },
    })
    chartRef.current = chart

    realRef.current = chart.addCandlestickSeries({
      upColor: C.green, downColor: C.red,
      borderUpColor: C.green, borderDownColor: C.red,
      wickUpColor: C.green, wickDownColor: C.red,
    })
    ghostRef.current = chart.addCandlestickSeries({
      upColor: C.ghostUp, downColor: C.ghostDown,
      borderUpColor: '#ffffff', borderDownColor: C.gold,
      wickUpColor: '#ffffff', wickDownColor: C.gold,
      priceLineVisible: false, lastValueVisible: false,
    })

    // ── FRVP ক্যানভাস ওভারলে ──
    const cv = canvasRef.current
    let raf = 0
    let sig = ''

    const draw = () => {
      const f = frvpRef.current
      const series = realRef.current
      const W = wrap.clientWidth
      const H = height
      if (!cv || !series || !chartRef.current) return
      const dpr = window.devicePixelRatio || 1
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
        cv.width = Math.round(W * dpr)
        cv.height = Math.round(H * dpr)
        cv.style.width = W + 'px'
        cv.style.height = H + 'px'
      }
      const ctx = cv.getContext('2d')
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)
      if (!f || !f.rows || !f.rows.length) return

      const psW = chartRef.current.priceScale('right').width()
      const plotR = Math.max(60, W - psW)
      let x0 = chartRef.current.timeScale().timeToCoordinate(f.anchorTime)
      x0 = Number.isFinite(x0) ? Math.max(0, Math.min(x0, plotR - 40)) : 0
      const maxW = Math.min(plotR - x0, plotR * 0.34)
      const maxT = Math.max(...f.rows.map((r) => r.total)) || 1

      for (const r of f.rows) {
        const y1 = series.priceToCoordinate(r.hi)
        const y2 = series.priceToCoordinate(r.lo)
        if (y1 === null || y2 === null) continue
        const top = Math.min(y1, y2)
        const h = Math.max(1, Math.abs(y2 - y1) - 0.6)
        const inVA = r.lo >= f.val - 1e-12 && r.hi <= f.vah + 1e-12
        const a = inVA ? 0.5 : 0.26
        const wTot = (r.total / maxT) * maxW
        const wBuy = r.total > 0 ? (r.buy / r.total) * wTot : 0
        ctx.fillStyle = `rgba(14,203,129,${a})`
        ctx.fillRect(x0, top, wBuy, h)
        ctx.fillStyle = `rgba(246,70,93,${a})`
        ctx.fillRect(x0 + wBuy, top, wTot - wBuy, h)
      }

      // শুরুর (anchor) দাগ
      ctx.strokeStyle = 'rgba(243,186,47,0.55)'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(x0 + 0.5, 0)
      ctx.lineTo(x0 + 0.5, H)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = 'rgba(243,186,47,0.9)'
      ctx.font = '9px sans-serif'
      ctx.fillText('FRVP', x0 + 4, 10)
    }

    const loop = () => {
      raf = requestAnimationFrame(loop)
      const f = frvpRef.current
      const s = realRef.current
      if (!f || !s) {
        if (dirtyRef.current) { dirtyRef.current = false; draw() }
        return
      }
      const ref = f.poc
      const y = s.priceToCoordinate(ref)
      const y2 = s.priceToCoordinate(ref + (f.vah - f.val || 1))
      const x = chartRef.current.timeScale().timeToCoordinate(f.anchorTime)
      const w = wrap.clientWidth
      const cur = `${w}|${Math.round(y ?? -1)}|${Math.round(y2 ?? -1)}|${Math.round(x ?? -1)}`
      if (cur !== sig || dirtyRef.current) {
        sig = cur
        dirtyRef.current = false
        draw()
      }
    }
    raf = requestAnimationFrame(loop)

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: wrap.clientWidth })
      dirtyRef.current = true
    })
    ro.observe(wrap)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      chart.remove()
      chartRef.current = null
      realRef.current = null
      ghostRef.current = null
      linesRef.current = []
    }
  }, [height])

  // ── আসল ক্যান্ডেল ───────────────────────────────────────
  useEffect(() => {
    const s = realRef.current
    const chart = chartRef.current
    if (!s || !chart || !candles || !candles.length) return
    const data = candles
      .map((c) => ({
        time: candleTime(c),
        open: parseFloat(c.open), high: parseFloat(c.high), low: parseFloat(c.low), close: parseFloat(c.close),
      }))
      .filter((c, i, a) => c.time > 0 && Number.isFinite(c.close) && (i === 0 || c.time > a[i - 1].time))
    s.setData(data)
    const lastT = data.length ? data[data.length - 1].time : 0
    if (lastT !== lastTimeRef.current) {
      lastTimeRef.current = lastT
      const n = data.length
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 70), to: n + 3 })
    }
    dirtyRef.current = true
  }, [candles, height])

  // ── চলমান (লাইভ) ক্যান্ডেল — শুধু বন্ধ ক্যান্ডেলের পরের সময় হলে ──
  const closedT = candles && candles.length ? candleTime(candles[candles.length - 1]) : 0
  useEffect(() => {
    const s = realRef.current
    if (!s || !live || !closedT) return
    const o = +live.open, h = +live.high, l = +live.low, c = +live.close
    if (!(live.time > closedT) || ![o, h, l, c].every(Number.isFinite)) return
    try { s.update({ time: live.time, open: o, high: h, low: l, close: c }) } catch { /* পুরোনো সময় — উপেক্ষা */ }
    dirtyRef.current = true
  }, [live, closedT, candles])

  // ── Ghost ক্যান্ডেল ─────────────────────────────────────
  useEffect(() => {
    const g = ghostRef.current
    if (!g) return
    if (!predicted || !predicted.length || !candles || !candles.length) { g.setData([]); return }
    const realT = Math.max(candleTime(candles[candles.length - 1]), live?.time || 0)
    // ghost সবসময় তৈরির সময়ের বন্ধ-ক্যান্ডেলের পরে বসে (anchorT) — নতুন ক্যান্ডেল এলে সরে যায় না
    const lastT = anchorT || candleTime(candles[candles.length - 1])
    if (!lastT) { g.setData([]); return }
    const pts = predicted.filter(Boolean).map((p, i) => {
      const up = p.close >= p.open
      const t = lastT + 60 * (i + 1)
      const bd = up ? '#ffffff' : C.gold
      // আসল ক্যান্ডেল ওই স্লটে এসে গেলে ঘোস্ট মুছে না — শুধু ফাঁপা (outline) হয়ে আসলের উপর তুলনা দেখায়
      const hollow = t <= realT
      return { time: t, open: p.open, high: p.high, low: p.low, close: p.close, color: hollow ? 'rgba(0,0,0,0)' : (up ? C.ghostUp : C.ghostDown), borderColor: bd, wickColor: bd }
    })
    g.setData(pts)
  }, [predicted, candles, height, live?.time, anchorT])

  // ── FRVP লাইন (POC, VAH, VAL, সাপোর্ট, রেজিস্ট্যান্স) ──
  useEffect(() => {
    const s = realRef.current
    if (!s) return
    for (const l of linesRef.current) { try { s.removePriceLine(l) } catch { /* ignore */ } }
    linesRef.current = []
    frvpRef.current = frvp || null
    dirtyRef.current = true
    if (!frvp) return
    const add = (price, color, title, style = 2, width = 1) => {
      if (!Number.isFinite(price)) return
      linesRef.current.push(s.createPriceLine({ price, color, lineWidth: width, lineStyle: style, axisLabelVisible: false, title }))
    }
    add(frvp.poc, '#f3ba2f', 'POC', 0, 1)
    add(frvp.vah, 'rgba(160,170,190,0.8)', 'VAH', 2)
    add(frvp.val, 'rgba(160,170,190,0.8)', 'VAL', 2)
    if (frvp.support) add(frvp.support.price, 'rgba(14,203,129,0.9)', 'BUY', 1)
    if (frvp.resistance) add(frvp.resistance.price, 'rgba(246,70,93,0.9)', 'SELL', 1)
  }, [frvp, candles, height])

  // ── অতিরিক্ত স্তর (সেশন HVN/LVN ইত্যাদি) ──
  useEffect(() => {
    const s = realRef.current
    if (!s) return
    for (const l of lvlRef.current) { try { s.removePriceLine(l) } catch { /* ignore */ } }
    lvlRef.current = []
    for (const lv of levels || []) {
      if (!Number.isFinite(lv.price)) continue
      lvlRef.current.push(s.createPriceLine({ price: lv.price, color: lv.color, lineWidth: 1, lineStyle: 1, axisLabelVisible: false, title: lv.title }))
    }
  }, [levels, candles])

  const has = candles && candles.length > 0

  return (
    <div>
      <div style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', display: has ? 'block' : 'none' }}>
        <div ref={wrapRef} style={{ width: '100%', height }} />
        <canvas ref={canvasRef} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} />
      </div>

      {!has && (
        <div style={{
          height, display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: '#555', fontSize: 11, background: '#0d1117', borderRadius: 10, textAlign: 'center', padding: 12,
        }}>
          {t(lang, 'chart.empty')}
        </div>
      )}

      {has && (
        <div style={{ marginTop: 6, fontSize: 9.5, color: '#666', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {predicted && predicted.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: C.ghostUp, border: '1px solid #fff' }} />
                {t(lang, 'chart.ghostUp')}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: C.ghostDown, border: `1px solid ${C.gold}` }} />
                {t(lang, 'chart.ghostDown')}
              </span>
            </div>
          )}
          {frvp && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ color: C.green }}>■ {t(lang, 'chart.buyers')} {Math.round(frvp.buyPct * 100)}%</span>
              <span style={{ color: C.red }}>■ {t(lang, 'chart.sellers')} {Math.round(frvp.sellPct * 100)}%</span>
              <span style={{ color: C.gold }}>— POC</span>
              {frvp.source === 'proxy' && <span style={{ color: '#8a6d1f' }}>{t(lang, 'chart.proxyVol')}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
