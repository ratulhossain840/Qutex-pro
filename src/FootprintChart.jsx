// FILE: FootprintChart.jsx
// PATH: src/FootprintChart.jsx
//
// ফুটপ্রিন্ট ক্যানভাস: প্রতিটি ক্যান্ডেল একটি কলাম, প্রতিটি সারি একটি দামের স্তর।
// ঘরে "বিক্রি × ক্রয়"। সবুজ = ক্রেতা বেশি, লাল = বিক্রেতা বেশি।
// সোনালি বর্ডার = POC, উজ্জ্বল বর্ডার = ইম্ব্যালান্স (৩× বেশি)। নিচে Δ (ডেল্টা) ও ΣΔ (CVD)।
import { useEffect, useRef } from 'react'

const COL = { green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', text: '#d6dbe4', muted: '#7a8394', bg: '#0e1420' }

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

export default function FootprintChart({ analysis, shown = 6, rowH = 15 }) {
  const wrapRef = useRef(null)
  const cvRef = useRef(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const cv = cvRef.current
    if (!wrap || !cv || !analysis) return undefined
    const draw = () => {
      const W = Math.max(280, wrap.clientWidth)
      const cols = analysis.cols.slice(-shown)
      const axisW = 50
      const colW = (W - axisW) / cols.length
      let lo = Infinity
      let hi = -Infinity
      for (const c of cols) for (const x of c.levels) { lo = Math.min(lo, x[0]); hi = Math.max(hi, x[0]) }
      if (!(hi >= lo)) return
      let gs = analysis.step
      let nRows = Math.round((hi - lo) / gs) + 1
      while (nRows > 30) { gs *= 2; nRows = Math.round((hi - lo) / gs) + 1 }
      const top = 16
      const bottom = 38
      const H = top + nRows * rowH + bottom
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      cv.width = W * dpr
      cv.height = H * dpr
      cv.style.width = `${W}px`
      cv.style.height = `${H}px`
      const g = cv.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.fillStyle = COL.bg
      g.fillRect(0, 0, W, H)
      const dec = decimalsOf(gs)
      const rowOf = (price) => Math.round((hi - price) / gs) // 0 = সবচেয়ে উপরে
      g.font = '9px system-ui, sans-serif'
      g.textBaseline = 'middle'

      // দামের অক্ষ
      g.fillStyle = COL.muted
      g.textAlign = 'right'
      for (let r = 0; r < nRows; r += 2) g.fillText((hi - r * gs).toFixed(dec), axisW - 4, top + r * rowH + rowH / 2)

      cols.forEach((c, ci) => {
        const x0 = axisW + ci * colW
        // সারি অনুযায়ী যোগ
        const rows = new Map()
        for (const x of c.levels) {
          const r = rowOf(x[0])
          const cell = rows.get(r) || { buy: 0, sell: 0, price: x[0], imb: null, poc: false }
          cell.buy += x[1]
          cell.sell += x[2]
          if (c.imb[x[0]]) cell.imb = c.imb[x[0]]
          if (c.poc === x[0]) cell.poc = true
          rows.set(r, cell)
        }
        let mx = 0
        for (const v of rows.values()) mx = Math.max(mx, v.buy + v.sell)
        g.globalAlpha = c.est ? 0.55 : 1
        for (const [r, v] of rows) {
          const y = top + r * rowH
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
          g.textAlign = 'center'
          g.fillText(`${fmt(v.sell)}×${fmt(v.buy)}`, x0 + 6 + (colW - 7) / 2, y + rowH / 2 + 0.5)
        }
        g.globalAlpha = 1
        // ক্যান্ডেল বডি/উইক (বাঁ পাশে সরু)
        const yOf = (p) => top + (hi - p) / gs * rowH + rowH / 2
        const up = c.close >= c.open
        g.strokeStyle = up ? COL.green : COL.red
        g.fillStyle = up ? COL.green : COL.red
        g.lineWidth = 1
        g.beginPath(); g.moveTo(x0 + 2.5, yOf(c.high)); g.lineTo(x0 + 2.5, yOf(c.low)); g.stroke()
        const yo = yOf(c.open)
        const yc = yOf(c.close)
        g.fillRect(x0 + 0.5, Math.min(yo, yc), 4, Math.max(1.5, Math.abs(yc - yo)))
        // ফ্ল্যাগ: স্ট্যাকড / অ্যাবজরপশন / আনুমানিক / আংশিক
        g.textAlign = 'center'
        g.font = '9px system-ui, sans-serif'
        let flag = ''
        if (c.stackBuy) flag += '▲▲'
        if (c.stackSell) flag += '▼▼'
        if (c.absorb) flag += '◎'
        if (c.est) flag += '~'
        else if (c.partial) flag += '½'
        g.fillStyle = COL.gold
        g.fillText(flag, x0 + colW / 2, 8)
        // ডেল্টা / CVD
        const yb = top + nRows * rowH
        g.fillStyle = c.delta >= 0 ? COL.green : COL.red
        g.fillText(`Δ ${c.delta >= 0 ? '+' : ''}${fmt(c.delta)}`, x0 + colW / 2, yb + 12)
        g.fillStyle = c.cvd >= 0 ? COL.green : COL.red
        g.fillText(`Σ ${c.cvd >= 0 ? '+' : ''}${fmt(c.cvd)}`, x0 + colW / 2, yb + 27)
        g.strokeStyle = 'rgba(255,255,255,0.06)'
        g.beginPath(); g.moveTo(x0 + colW, top); g.lineTo(x0 + colW, yb + bottom); g.stroke()
      })
    }
    draw()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null
    ro?.observe(wrap)
    return () => ro?.disconnect()
  }, [analysis, shown, rowH])

  return (
    <div ref={wrapRef} style={{ width: '100%', overflow: 'hidden', borderRadius: 8 }}>
      <canvas ref={cvRef} style={{ display: 'block' }} />
    </div>
  )
}
