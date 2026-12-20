// FILE: RulesPage.jsx
// PATH: src/RulesPage.jsx
//
// রুলস ও গাইড — শুরুর ব্যালেন্স ৳10,000, কম্পাউন্ডিং, মার্টিঙ্গেল (৫ ধাপ) — বাংলা/ইংরেজি।
// ফিক্স: পেজ না খোলার সমস্যা — `inset` (পুরোনো Telegram WebView-এ চলে না) বদলে top/left/right/bottom
// ও 100dvh ব্যবহার; ভেতরে কোনো ক্র্যাশ হলে ErrorBoundary (main.jsx) ধরে।
// এই ফাইলের হেল্পার (baseTrade, ladder ...) App.jsx-ও ব্যবহার করে, যাতে অ্যাপ ও রুলস একই হিসাব দেখায়।

import { useMemo, useState } from 'react'
import { t, tl, fmt } from './i18n'

// ── হিসাবের নিয়ম (এক জায়গায়) ───────────────────────────
export const START_BALANCE = 10000
export const PAYOUT = 0.85
export const RISK_PCT = 1       // প্রতি ট্রেড = দিনের শুরুর ব্যালেন্সের ১%
export const STOP_PCT = 10      // দিনের সর্বোচ্চ লস সীমা
export const APP_MAX_STEPS = 3  // অ্যাপের ডিফল্ট: ৩ ধাপ লসের পর থামা
export const MAX_STEPS = 5

export const baseTrade = (balance) => Math.max(1, Math.round((balance * RISK_PCT) / 100))

// ধাপে ধাপে রিকভারি: প্রতি ধাপে WIN হলে আগের সব লস + (base × payout) লাভ ফেরত আসে
export function ladder(base, steps = MAX_STEPS) {
  const target = Math.round(base * PAYOUT)
  const rows = []
  let cum = 0
  let trade = base
  for (let step = 1; step <= steps; step++) {
    const winGain = +(trade * PAYOUT).toFixed(2)
    rows.push({ step, trade, cumLossBefore: cum, winNet: +(winGain - cum).toFixed(2), cumLossAfter: cum + trade })
    cum += trade
    trade = Math.ceil((cum + target) / PAYOUT)
  }
  return rows
}

export const recoveryTrade = (base, level) => {
  const l = ladder(base, MAX_STEPS)
  return l[Math.min(Math.max(level, 1), MAX_STEPS) - 1].trade
}

const C = {
  bg: '#0b0e11', card: '#141820', panel: '#1a1f2e', border: '#2b3139',
  text: '#e0e0e0', muted: '#7a8190', green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', blue: '#60a5fa',
}

const card = { background: C.card, borderRadius: 12, padding: 14, border: `1px solid ${C.border}` }
const ulSt = { margin: 0, paddingLeft: 18, fontSize: 12, color: C.text, lineHeight: 1.8, display: 'flex', flexDirection: 'column', gap: 4 }
const label = { fontSize: 10, color: '#6b7280', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 10 }

function Row({ cells, head, small }) {
  return (
    <div style={{
      display: 'grid', gridTemplateColumns: `repeat(${cells.length}, 1fr)`, gap: 4,
      padding: small ? '5px 0' : '7px 0', borderBottom: `1px solid ${head ? C.border : C.border + '33'}`,
    }}>
      {cells.map((c, i) => (
        <div key={i} style={{
          fontSize: head ? 9.5 : small ? 10.5 : 12, color: head ? C.muted : C.text,
          fontWeight: head ? 700 : 400, textAlign: i === 0 ? 'left' : 'center',
        }}>{c}</div>
      ))}
    </div>
  )
}

function Badge({ l, v, color }) {
  return (
    <div style={{ background: '#0d1117', borderRadius: 8, padding: '6px 12px', border: `1px solid ${color}44` }}>
      <div style={{ fontSize: 9, color: C.muted }}>{l}</div>
      <div style={{ fontSize: 13, fontWeight: 800, color }}>{v}</div>
    </div>
  )
}

export default function RulesPage({ lang = 'bn', onClose = () => {} }) {
  const [tab, setTab] = useState('rules')
  const [pct, setPct] = useState(10)

  const base = baseTrade(START_BALANCE)
  const target = Math.round(base * PAYOUT)
  const rows = useMemo(() => ladder(base, MAX_STEPS), [base])
  const worstLoss = rows[rows.length - 1].cumLossAfter
  const worstPct = ((worstLoss / START_BALANCE) * 100).toFixed(1)

  const plan = useMemo(() => {
    const out = []
    let bal = START_BALANCE
    for (let day = 1; day <= 30; day++) {
      const tgt = +(bal * pct / 100).toFixed(2)
      out.push({ day, start: bal, trade: baseTrade(bal), target: tgt, end: +(bal + tgt).toFixed(2) })
      bal = +(bal + tgt).toFixed(2)
    }
    return out
  }, [pct])
  const finalBal = plan[plan.length - 1].end

  const tabs = [
    { k: 'rules', l: t(lang, 'rules.tab.rules') },
    { k: 'mtg', l: t(lang, 'rules.tab.mtg') },
    { k: 'plan', l: t(lang, 'rules.tab.plan') },
  ]

  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, height: '100dvh', background: C.bg, zIndex: 1000,
      overflowY: 'auto', WebkitOverflowScrolling: 'touch', color: C.text,
    }}>
      <div style={{
        position: 'sticky', top: 0, zIndex: 10, background: C.card, borderBottom: `1px solid ${C.border}`,
        padding: '12px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      }}>
        <div style={{ fontSize: 15, fontWeight: 900, color: C.gold }}>{t(lang, 'rules.title')}</div>
        <button onClick={onClose} style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.muted, borderRadius: 8, padding: '6px 12px', fontSize: 12, cursor: 'pointer' }}>
          {t(lang, 'common.close')}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, padding: '12px 12px 0' }}>
        {tabs.map((x) => (
          <button key={x.k} onClick={() => setTab(x.k)} style={{
            flex: 1, padding: '10px 4px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer',
            background: tab === x.k ? `${C.gold}22` : C.panel, color: tab === x.k ? C.gold : C.muted,
            border: tab === x.k ? `2px solid ${C.gold}` : `1px solid ${C.border}`,
          }}>{x.l}</button>
        ))}
      </div>

      <div style={{ padding: 14, paddingBottom: 40, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {tab === 'rules' && (
          <>
            <div style={{ ...card, textAlign: 'center', border: `1px solid ${C.gold}44` }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: C.gold }}>بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>{t(lang, 'rules.bismillah')}</div>
            </div>
            <div style={{ ...card, border: `1px solid ${C.red}55` }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: C.red, marginBottom: 8 }}>{t(lang, 'rules.risk.title')}</div>
              <ul style={ulSt}>{tl(lang, 'rules.risk.list').map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
            <div style={{ ...card, border: `1px solid ${C.gold}55` }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: C.gold, marginBottom: 8 }}>{t(lang, 'rules.money.title')}</div>
              <ul style={ulSt}>
                {tl(lang, 'rules.money.list', {
                  start: fmt(START_BALANCE), pct: RISK_PCT, base: fmt(base),
                  stop: STOP_PCT, stopAmt: fmt((START_BALANCE * STOP_PCT) / 100),
                }).map((x, i) => <li key={i}>{x}</li>)}
              </ul>
            </div>
            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 800, color: C.blue, marginBottom: 8 }}>{t(lang, 'rules.mtg.warn.title')}</div>
              <ul style={ulSt}>{tl(lang, 'rules.mtg.warn.list').map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          </>
        )}

        {tab === 'mtg' && (
          <>
            <div style={{ ...card, textAlign: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 900, color: C.gold }}>{t(lang, 'rules.mtg.title')}</div>
              <div style={{ fontSize: 11, color: C.muted, marginTop: 6, lineHeight: 1.7 }}>
                {t(lang, 'rules.mtg.intro', { base: fmt(base), target: fmt(target) })}
              </div>
              <div style={{ marginTop: 10, background: '#0d1117', borderRadius: 8, padding: '8px 12px', display: 'inline-block' }}>
                <span style={{ fontSize: 11, color: C.muted }}>{t(lang, 'rules.mtg.start')}: </span>
                <span style={{ fontSize: 14, fontWeight: 800 }}>৳{fmt(START_BALANCE)}</span>
              </div>
            </div>

            <div style={card}>
              <div style={{ ...label, color: C.green }}>{t(lang, 'rules.mtg.winScenario', { base: fmt(base) })}</div>
              <Row head cells={[t(lang, 'rules.col.step'), t(lang, 'rules.col.trade'), t(lang, 'rules.col.result'), t(lang, 'rules.col.balance')]} />
              {[1, 2, 3, 4, 5].map((n) => (
                <Row key={n} cells={[n, `৳${fmt(base)}`, <span key="w" style={{ color: C.green }}>WIN ✅</span>, `৳${fmt(START_BALANCE + target * n)}`]} />
              ))}
            </div>

            <div style={card}>
              <div style={{ ...label, color: C.red }}>🔁 LOSS → RECOVERY</div>
              {rows.map((r, idx) => {
                const prevBal = START_BALANCE - r.cumLossBefore
                const next = rows[idx + 1]
                return (
                  <div key={r.step} style={{
                    marginBottom: idx === rows.length - 1 ? 0 : 14, paddingBottom: idx === rows.length - 1 ? 0 : 14,
                    borderBottom: idx === rows.length - 1 ? 'none' : `1px solid ${C.border}55`,
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6, gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 800 }}>{t(lang, 'rules.mtg.step', { n: r.step, amt: fmt(r.trade) })}</span>
                      <span style={{ fontSize: 10.5, color: C.muted }}>{t(lang, 'rules.mtg.before', { b: fmt(prevBal) })}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', background: `${C.green}14`, border: `1px solid ${C.green}33`, borderRadius: 8, padding: '7px 10px', marginBottom: 6 }}>
                      <span style={{ fontSize: 11.5, color: C.green, fontWeight: 700 }}>{t(lang, 'rules.mtg.win')}</span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: C.green }}>৳{fmt(prevBal + r.trade * PAYOUT)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', background: `${C.red}14`, border: `1px solid ${C.red}33`, borderRadius: 8, padding: '7px 10px' }}>
                      <span style={{ fontSize: 11.5, color: C.red, fontWeight: 700 }}>{t(lang, 'rules.mtg.loss')}</span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: C.red }}>৳{fmt(prevBal - r.trade)}</span>
                    </div>
                    <div style={{ fontSize: 10.5, marginTop: 6, textAlign: 'right', color: next ? C.muted : C.red, fontWeight: next ? 400 : 700 }}>
                      {next ? <>{t(lang, 'rules.mtg.next', { amt: fmt(next.trade) })}</> : t(lang, 'rules.mtg.last')}
                    </div>
                    {r.step === APP_MAX_STEPS && (
                      <div style={{ fontSize: 10.5, marginTop: 4, textAlign: 'right', color: C.gold, fontWeight: 700 }}>{t(lang, 'rules.mtg.recommend')}</div>
                    )}
                  </div>
                )
              })}
              <div style={{ fontSize: 11, color: C.muted, marginTop: 12, lineHeight: 1.7, borderTop: `1px solid ${C.border}`, paddingTop: 10 }}>
                {t(lang, 'rules.mtg.worst', { b: fmt(START_BALANCE - worstLoss), l: fmt(worstLoss), p: worstPct })}
              </div>
            </div>
          </>
        )}

        {tab === 'plan' && (
          <>
            <div style={{ ...card, textAlign: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 900, color: C.gold }}>{t(lang, 'rules.plan.title')}</div>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <Badge l={t(lang, 'rules.plan.start')} v={`৳${fmt(START_BALANCE)}`} color={C.blue} />
                <Badge l={t(lang, 'rules.plan.daily')} v={`${pct}%`} color={C.green} />
                <Badge l={t(lang, 'rules.plan.risk')} v={`${RISK_PCT}%`} color={C.gold} />
              </div>
              <div style={{ fontSize: 10.5, color: C.muted, marginTop: 12 }}>{t(lang, 'rules.plan.pick')}</div>
              <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 6 }}>
                {[2, 5, 10].map((p) => (
                  <button key={p} onClick={() => setPct(p)} style={{
                    padding: '6px 14px', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer',
                    background: pct === p ? `${C.gold}22` : C.panel, color: pct === p ? C.gold : C.muted,
                    border: pct === p ? `2px solid ${C.gold}` : `1px solid ${C.border}`,
                  }}>{p}%</button>
                ))}
              </div>
            </div>

            <div style={{ ...card, border: `1px solid ${C.gold}44`, fontSize: 11, color: C.muted, lineHeight: 1.7 }}>
              <b style={{ color: C.text }}>{t(lang, 'rules.plan.formula', { pct })}</b>
              <br />
              <span style={{ color: C.red }}>{t(lang, 'rules.plan.warn')}</span>
            </div>

            <div style={card}>
              <div style={label}>{t(lang, 'rules.plan.table')}</div>
              <Row head small cells={[t(lang, 'rules.col.day'), t(lang, 'rules.col.start'), t(lang, 'rules.col.trade1'), t(lang, 'rules.col.target'), t(lang, 'rules.col.end')]} />
              <div style={{ maxHeight: 340, overflowY: 'auto' }}>
                {plan.map((r) => (
                  <Row key={r.day} small cells={[r.day, `৳${fmt(r.start)}`, `৳${fmt(r.trade)}`, `৳${fmt(r.target)}`, <b key="e" style={{ color: C.green }}>৳{fmt(r.end)}</b>]} />
                ))}
              </div>
            </div>

            <div style={{ ...card, textAlign: 'center', border: `1px solid ${C.green}55` }}>
              <div style={{ fontSize: 11, color: C.muted }}>{t(lang, 'rules.plan.after')}</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: C.green, margin: '4px 0' }}>৳{fmt(finalBal)}</div>
              <div style={{ fontSize: 11, color: C.gold }}>{t(lang, 'rules.plan.profit', { p: fmt(finalBal - START_BALANCE) })}</div>
            </div>

            <div style={card}>
              <div style={{ ...label, color: C.blue }}>{t(lang, 'rules.plan.mgmt.title')}</div>
              <ul style={ulSt}>{tl(lang, 'rules.plan.mgmt.list').map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
