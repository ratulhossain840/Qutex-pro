// FILE: FootprintChart.jsx
// PATH: src/FootprintChart.jsx
//
// ফুটপ্রিন্ট ক্যানভাস: প্রতিটি ক্যান্ডেল একটি কলাম, প্রতিটি সারি একটি দামের স্তর।
// ঘরে "বিক্রি × ক্রয়"। সবুজ = ক্রেতা বেশি, লাল = বিক্রেতা বেশি। সোনালি বর্ডার = POC, উজ্জ্বল বর্ডার = ইম্ব্যালান্স।
// প্রতি কলামের নিচে: কে এগিয়ে (ক্রেতা/বিক্রেতা + %), ক্রেতা/বিক্রেতার জোর (আগের গড়ের চেয়ে + বা −), Δ ও Σ।
// ডানে-বামে স্ক্রল করা যায় (দামের অক্ষ বাঁয়ে স্থির); নতুন ক্যান্ডেল এলে শেষে থাকলে নিজে ডানে সরে।
import { useEffect, useRef } from 'react'

const COL = { green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', text: '#d6dbe4', muted: '#7a8394', bg: '#0e1420', blue: '#60a5fa' }

const TXT = {
  bn: { buyers: 'ক্রেতা', sellers: 'বিক্রেতা', even: 'সমান', b: 'ক্রে', s: 'বি', lvl: ['', 'হালকা', 'মাঝারি', 'জোরালো'] },
  en: { buyers: 'Buyers', sellers: 'Sellers', even: 'Even', b: 'Buy', s: 'Sell', lvl: ['', 'Slight', 'Medium', 'Strong'] },
}

const fmt = (v) => {
  const a = Math.abs(v)
  if (a >= 10000) return `${(v / 1000).toFixed(0)}k`
  if (a >= 1000) return `${(v / 1000).toFixed(1)}k`
  if (a >= 100) return String(Math.round(v))
  if (a >= 10) return v.toFixed(0)
  return v % 1 === 0 ? String(v) : v.toFixed(1)
}

const decimalsOf = (step) => {
  const s = String(+step)
  if (s.includes('e-')) return Math.min(10, +s.split('e-')[1] + 1)
  const d = (s.split('.')[1] || '').length
  return Math.min(10, d)
}

const AXIS_W = 46
const TOP = 16
const BOTTOM = 92
const MAX_ROWS = 34

export default function FootprintChart({ analysis, lang = 'bn', rowH = 15 }) {
  const wrapRef = useRef(null)
  const axRef = useRef(null)
  const scRef = useRef(null)
  const cvRef = useRef(null)
  const stick = useRef(true)

  useEffect(() => {
    const wrap = wrapRef.current
    const ax = axRef.current
    const sc = scRef.current
    const cv = cvRef.current
    if (!wrap || !ax || !sc || !cv || !analysis) return undefined
    const T = TXT[lang === 'en' ? 'en' : 'bn']

    const setSize = (c, w, h, dpr) => {
      const pw = Math.round(w * dpr)
      const ph = Math.round(h * dpr)
      if (c.width !== pw) c.width = pw
      if (c.height !== ph) c.height = ph
      c.style.width = `${w}px`
      c.style.height = `${h}px`
    }
    // লেখা জায়গায় না ধরলে ফন্ট ছোট করে বসায়
    const fitText = (g, text, x, y, maxW, px, weight = '') => {
      let f = px
      g.font = `${weight} ${f}px system-ui, sans-serif`
      while (f > 6.5 && g.measureText(text).width > maxW) { f -= 0.5; g.font = `${weight} ${f}px system-ui, sans-serif` }
      g.fillText(text, x, y)
    }

    const draw = () => {
      const W = Math.max(280, wrap.clientWidth)
      const viewW = W - AXIS_W
      const cols = analysis.cols
      if (!cols.length) return
      const colW = Math.max(58, Math.floor(viewW / 6))
      const totalW = Math.max(viewW, cols.length * colW)
      let lo = Infinity
      let hi = -Infinity
      for (const c of cols) for (const x of c.levels) { lo = Math.min(lo, x[0]); hi = Math.max(hi, x[0]) }
      if (!(hi >= lo)) return
      let gs = analysis.step
      let nRows = Math.round((hi - lo) / gs) + 1
      while (nRows > MAX_ROWS) { gs *= 2; nRows = Math.round((hi - lo) / gs) + 1 }
      const H = TOP + nRows * rowH + BOTTOM
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      setSize(ax, AXIS_W, H, dpr)
      setSize(cv, totalW, H, dpr)
      const dec = decimalsOf(gs)
      const rowOf = (price) => Math.round((hi - price) / gs) // 0 = সবচেয়ে উপরে
      const yOf = (p) => TOP + ((hi - p) / gs) * rowH + rowH / 2
      const yb = TOP + nRows * rowH

      // ── দামের অক্ষ (স্থির) ──
      const ga = ax.getContext('2d')
      ga.setTransform(dpr, 0, 0, dpr, 0, 0)
      ga.fillStyle = COL.bg
      ga.fillRect(0, 0, AXIS_W, H)
      ga.fillStyle = COL.muted
      ga.textAlign = 'right'
      ga.textBaseline = 'middle'
      ga.font = '9px system-ui, sans-serif'
      for (let r = 0; r < nRows; r += 2) ga.fillText((hi - r * gs).toFixed(dec), AXIS_W - 3, TOP + r * rowH + rowH / 2)

      // ── কলাম ──
      const g = cv.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.fillStyle = COL.bg
      g.fillRect(0, 0, totalW, H)
      g.textBaseline = 'middle'

      cols.forEach((c, ci) => {
        const x0 = ci * colW
        const cx = x0 + colW / 2
        if (c.forming) { g.fillStyle = 'rgba(96,165,250,0.07)'; g.fillRect(x0, 0, colW, H) }
        // সারি অনুযায়ী যোগ
        const rows = new Map()
        for (const x of c.levels) {
          const r = rowOf(x[0])
          const cell = rows.get(r) || { buy: 0, sell: 0, imb: null, poc: false }
          cell.buy += x[1]
          cell.sell += x[2]
          if (c.imb[x[0]]) cell.imb = c.imb[x[0]]
          if (c.poc === x[0]) cell.poc = true
          rows.set(r, cell)
        }
        let mx = 0
        for (const v of rows.values()) mx = Math.max(mx, v.buy + v.sell)
        g.globalAlpha = c.est ? 0.55 : 1
        g.textAlign = 'center'
        for (const [r, v] of rows) {
          const y = TOP + r * rowH
          const tot = v.buy + v.sell
          const dom = tot > 0 ? (v.buy - v.sell) / tot : 0
          const a = 0.12 + 0.5 * (tot / (mx || 1))
          g.fillStyle = dom >= 0 ? `rgba(14,203,129,${a * (0.4 + Math.abs(dom))})` : `rgba(246,70,93,${a * (0.4 + Math.abs(dom))})`
          g.fillRect(x0 + 6, y + 0.5, colW - 7, rowH - 1)
          if (v.imb) {
            g.strokeStyle = v.imb === 'B' ? '#35f2a6' : '#ff7a8c'
            g.lineWidth = 1.4
            g.strokeRect(x0 + 6.5, y + 1, colW - 8, rowH - 2)
          }
          if (v.poc) {
            g.strokeStyle = COL.gold
            g.lineWidth = 1.2
            g.setLineDash([3, 2])
            g.strokeRect(x0 + 5.5, y + 0.5, colW - 6, rowH - 1)
            g.setLineDash([])
          }
          g.fillStyle = COL.text
          fitText(g, `${fmt(v.sell)}×${fmt(v.buy)}`, x0 + 6 + (colW - 7) / 2, y + rowH / 2 + 0.5, colW - 10, 9)
        }
        g.globalAlpha = 1
        // ক্যান্ডেল বডি/উইক (বাঁ পাশে সরু)
        const up = c.close >= c.open
        g.strokeStyle = up ? COL.green : COL.red
        g.fillStyle = up ? COL.green : COL.red
        g.lineWidth = 1
        g.beginPath(); g.moveTo(x0 + 2.5, yOf(c.high)); g.lineTo(x0 + 2.5, yOf(c.low)); g.stroke()
        const yo = yOf(c.open)
        const yc = yOf(c.close)
        g.fillRect(x0 + 0.5, Math.min(yo, yc), 4, Math.max(1.5, Math.abs(yc - yo)))

        // ফ্ল্যাগ: স্ট্যাকড / অ্যাবজরপশন / আনুমানিক / আংশিক / চলমান
        let flag = ''
        if (c.stackBuy) flag += '▲▲'
        if (c.stackSell) flag += '▼▼'
        if (c.absorb) flag += '◎'
        if (c.est) flag += '~'
        else if (c.partial) flag += '½'
        g.fillStyle = COL.gold
        g.textAlign = 'center'
        fitText(g, flag, cx, 8, colW - 14, 9)
        if (c.forming) { g.fillStyle = COL.blue; g.beginPath(); g.arc(x0 + colW - 7, 8, 2.6, 0, Math.PI * 2); g.fill() }

        // ── নিচের ব্লক: কে এগিয়ে ──
        const w = c.winner
        const wc = w > 0 ? COL.green : w < 0 ? COL.red : COL.muted
        const word = w > 0 ? `▲ ${T.buyers}` : w < 0 ? `▼ ${T.sellers}` : `◆ ${T.even}`
        g.textAlign = 'center'
        g.fillStyle = wc
        fitText(g, word, cx, yb + 9, colW - 6, 10, 'bold')
        const pctW = w >= 0 ? c.buyPct : 100 - c.buyPct
        fitText(g, `${T.lvl[c.level] ? T.lvl[c.level] + ' ' : ''}${w === 0 ? 50 : pctW}%`, cx, yb + 21, colW - 6, 9)
        // ক্রেতা/বিক্রেতা অনুপাত বার
        const bx = x0 + 6
        const bw = colW - 12
        g.fillStyle = COL.red
        g.fillRect(bx, yb + 28, bw, 4)
        g.fillStyle = COL.green
        g.fillRect(bx, yb + 28, (bw * c.buyPct) / 100, 4)
        // জোর: আগের ৫ ক্যান্ডেলের গড়ের তুলনায় + (বেশি) / − (কম)
        const pw = (label, v, colPos, colNeg) => ({ t: v == null ? `${label} —` : `${label} ${v >= 0 ? '+' : '−'}${Math.abs(v)}%`, c: v == null ? COL.muted : v >= 0 ? colPos : colNeg })
        const bp = pw(T.b, c.buyPow, '#35f2a6', '#3f8f74')
        const sp = pw(T.s, c.sellPow, '#ff7a8c', '#a8566a')
        g.fillStyle = bp.c
        fitText(g, bp.t, cx, yb + 43, colW - 6, 9, 'bold')
        g.fillStyle = sp.c
        fitText(g, sp.t, cx, yb + 56, colW - 6, 9, 'bold')
        // Δ / Σ
        g.fillStyle = c.delta >= 0 ? COL.green : COL.red
        fitText(g, `Δ ${c.delta >= 0 ? '+' : ''}${fmt(c.delta)}`, cx, yb + 69, colW - 6, 9)
        g.fillStyle = c.cvd >= 0 ? COL.green : COL.red
        fitText(g, `Σ ${c.cvd >= 0 ? '+' : ''}${fmt(c.cvd)}`, cx, yb + 82, colW - 6, 9)

        g.strokeStyle = 'rgba(255,255,255,0.06)'
        g.lineWidth = 1
        g.beginPath(); g.moveTo(x0 + colW, TOP); g.lineTo(x0 + colW, H); g.stroke()
      })
      g.strokeStyle = 'rgba(255,255,255,0.08)'
      g.beginPath(); g.moveTo(0, yb + 1); g.lineTo(totalW, yb + 1); g.stroke()

      if (stick.current) sc.scrollLeft = sc.scrollWidth
    }

    const onScroll = () => { stick.current = sc.scrollWidth - sc.clientWidth - sc.scrollLeft < 28 }
    sc.addEventListener('scroll', onScroll, { passive: true })
    draw()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null
    ro?.observe(wrap)
    return () => { ro?.disconnect(); sc.removeEventListener('scroll', onScroll) }
  }, [analysis, lang, rowH])

  return (
    <div ref={wrapRef} style={{ display: 'flex', width: '100%', borderRadius: 8, overflow: 'hidden', background: COL.bg }}>
      <canvas ref={axRef} style={{ display: 'block', flex: '0 0 auto' }} />
      <div ref={scRef} style={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', WebkitOverflowScrolling: 'touch', touchAction: 'pan-x pan-y' }}>
        <canvas ref={cvRef} style={{ display: 'block' }} />
      </div>
    </div>
  )
}
