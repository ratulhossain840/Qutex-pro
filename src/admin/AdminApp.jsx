// FILE: AdminApp.jsx
// PATH: src/admin/AdminApp.jsx
//
// অ্যাডমিন-অনলি Telegram মিনি ওয়েব অ্যাপ (বটের /admin কমান্ড থেকে খোলে)।
//  • ড্যাশবোর্ড: ইউজার/সক্রিয়/মেয়াদ-শেষ/ফ্রি/পেন্ডিং, আয় (BDT/USDT), শীঘ্রই মেয়াদ শেষ হবে, পেন্ডিং পেমেন্ট
//  • পেমেন্ট: অনুমোদন/বাতিল (ইউজার অটো বটে নোটিফিকেশন পায়), ফিল্টার
//  • ইউজার: খোঁজা, দিন যোগ, প্রিমিয়াম বন্ধ
//  • নোটিফাই: সবাই/প্রিমিয়াম/ফ্রি/মেয়াদ-শেষ ইউজারকে বটে মেসেজ, অগ্রগতি দেখায়
// অ্যাডমিন যাচাই সার্ভারে (initData HMAC + ADMIN_TELEGRAM_ID)। ক্লায়েন্টে লুকানো বাটন নয়, আসল নিরাপত্তা সার্ভারে।

import { useCallback, useEffect, useRef, useState } from 'react'
import { t, tErr, fmt } from '../i18n'
import {
  tgReady, tg, haptic, store, inTelegram,
  adminDashboard, adminPayments, adminDecide, adminUsers, adminGrant, adminDisconnect,
  adminBroadcast, adminBroadcastStatus,
} from '../api'

const C = {
  bg: '#0b0e11', card: '#141820', panel: '#1a1f2e', border: '#2b3139',
  text: '#e0e0e0', muted: '#7a8190', green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', blue: '#60a5fa',
}

const when = (iso) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}
const money = (n, cur) => (cur === 'USDT' ? `${fmt(n, 2)} USDT` : `৳${fmt(n)}`)

const ask = (text) =>
  new Promise((resolve) => {
    const w = tg()
    if (w?.showConfirm) w.showConfirm(text, (ok) => resolve(!!ok))
    else resolve(window.confirm(text))
  })

const btn = (bg, color = '#000') => ({
  padding: '9px 12px', borderRadius: 8, border: 'none', background: bg, color, fontWeight: 800, fontSize: 12, cursor: 'pointer',
})
const box = { background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, padding: 12 }

function Chip({ active, onClick, children }) {
  return (
    <button onClick={onClick} style={{
      padding: '6px 12px', borderRadius: 16, fontSize: 11, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
      background: active ? `${C.gold}22` : C.panel, color: active ? C.gold : C.muted,
      border: active ? `1px solid ${C.gold}` : `1px solid ${C.border}`,
    }}>{children}</button>
  )
}

function Stat({ label, value, color = C.text }) {
  return (
    <div style={{ ...box, flex: '1 1 30%', minWidth: 96, textAlign: 'center', padding: 10 }}>
      <div style={{ fontSize: 20, fontWeight: 900, color }}>{value}</div>
      <div style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>{label}</div>
    </div>
  )
}

function PaymentCard({ p, lang, onDecide, busy }) {
  const cs = p.chain?.state
  const chainTxt = p.method !== 'usdt' ? null
    : cs === 'ok' ? { c: C.green, k: 'adm.pay.chain.ok' }
      : ['low', 'failed', 'no_transfer'].includes(cs) ? { c: C.red, k: 'adm.pay.chain.bad' }
        : { c: C.gold, k: 'adm.pay.chain.unk' }
  const row = (k, v) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, padding: '2px 0' }}>
      <span style={{ color: C.muted, flexShrink: 0 }}>{t(lang, k)}</span>
      <span style={{ color: C.text, textAlign: 'right', wordBreak: 'break-all' }}>{v}</span>
    </div>
  )
  const stColor = p.status === 'approved' ? C.green : p.status === 'rejected' ? C.red : C.gold
  return (
    <div style={{ ...box, borderColor: p.status === 'pending' ? `${C.gold}66` : C.border }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
        <b style={{ fontSize: 13 }}>{p.name || p.userId}</b>
        <span style={{ fontSize: 11, color: stColor, fontWeight: 800 }}>{t(lang, `adm.f.${p.status}`)}</span>
      </div>
      {row('adm.pay.user', `${p.username ? '@' + p.username + ' · ' : ''}${p.userId}`)}
      {row('adm.pay.method', p.method === 'usdt' ? 'USDT BEP20' : p.method)}
      {row('adm.pay.amount', <b style={{ color: C.green }}>{money(p.amount, p.currency)}</b>)}
      {row('adm.pay.sender', p.sender || '—')}
      {row('adm.pay.tx', <code>{p.txId}</code>)}
      {p.promoCode ? row('adm.pay.promo', p.promoCode) : null}
      {row('adm.pay.time', when(p.createdAt))}
      {chainTxt && <div style={{ fontSize: 11.5, color: chainTxt.c, marginTop: 4, fontWeight: 700 }}>{t(lang, chainTxt.k)}{p.chain?.amount ? ` (${p.chain.amount} USDT)` : ''}</div>}
      {p.status === 'pending' && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button disabled={busy} onClick={() => onDecide(p, 'approve')} style={{ ...btn(C.green), flex: 1, opacity: busy ? 0.5 : 1 }}>{t(lang, 'adm.approve')}</button>
          <button disabled={busy} onClick={() => onDecide(p, 'reject')} style={{ ...btn(C.red, '#fff'), flex: 1, opacity: busy ? 0.5 : 1 }}>{t(lang, 'adm.reject')}</button>
        </div>
      )}
    </div>
  )
}

export default function AdminApp() {
  const [lang, setLang] = useState(store.get('qx_admin_lang', 'bn'))
  const [tab, setTab] = useState('dash')
  const [state, setState] = useState('loading') // loading | ok | denied | error
  const [errCode, setErrCode] = useState('')
  const [dash, setDash] = useState(null)
  const [toast, setToast] = useState(null)
  const [busyId, setBusyId] = useState('')

  // পেমেন্ট ট্যাব
  const [pFilter, setPFilter] = useState('pending')
  const [pays, setPays] = useState(null)
  // ইউজার ট্যাব
  const [uFilter, setUFilter] = useState('all')
  const [uq, setUq] = useState('')
  const [users, setUsers] = useState(null)
  const [uTotal, setUTotal] = useState(0)
  const [grantDays, setGrantDays] = useState({})
  // নোটিফাই
  const [aud, setAud] = useState('all')
  const [text, setText] = useState('')
  const [cast, setCast] = useState(null)
  const pollRef = useRef(null)

  const say = (type, msg) => { setToast({ type, msg }); setTimeout(() => setToast(null), 3500) }
  const toggleLang = () => { const n = lang === 'bn' ? 'en' : 'bn'; setLang(n); store.set('qx_admin_lang', n) }

  const loadDash = useCallback(async () => {
    const r = await adminDashboard()
    if (r.ok) { setDash(r); setState('ok'); return }
    setErrCode(r.error || '')
    setState(r.httpStatus === 403 || r.error === 'forbidden' ? 'denied' : r.error === 'unauthorized' ? 'denied' : 'error')
  }, [])

  const loadPays = useCallback(async (f = pFilter) => {
    setPays(null)
    const r = await adminPayments(f)
    if (r.ok) setPays(r.payments)
    else { setPays([]); say('err', tErr(lang, r.error)) }
  }, [pFilter, lang])

  const loadUsers = useCallback(async (f = uFilter, q = uq) => {
    setUsers(null)
    const r = await adminUsers(f, q)
    if (r.ok) { setUsers(r.users); setUTotal(r.total) }
    else { setUsers([]); say('err', tErr(lang, r.error)) }
  }, [uFilter, uq, lang])

  useEffect(() => { tgReady(); loadDash() }, [loadDash])
  useEffect(() => { if (state === 'ok' && tab === 'pay') loadPays(pFilter) }, [tab, pFilter, state]) // eslint-disable-line
  useEffect(() => {
    if (state !== 'ok' || tab !== 'users') return undefined
    const h = setTimeout(() => loadUsers(uFilter, uq), 350)
    return () => clearTimeout(h)
  }, [tab, uFilter, uq, state]) // eslint-disable-line
  useEffect(() => () => clearInterval(pollRef.current), [])

  const decide = async (p, action) => {
    const ok = await ask(t(lang, action === 'approve' ? 'adm.approveConfirm' : 'adm.rejectConfirm'))
    if (!ok) return
    setBusyId(p.id)
    const r = await adminDecide(p.id, action)
    setBusyId('')
    if (r.ok) {
      haptic('success')
      say('ok', `${t(lang, action === 'approve' ? 'adm.done.approve' : 'adm.done.reject')} · ${t(lang, r.userNotified ? 'adm.userNotified' : 'adm.userNotNotified')}`)
      loadDash()
      if (tab === 'pay') loadPays(pFilter)
    } else {
      haptic('error')
      say('err', r.error === 'already' ? t(lang, 'err.already') : tErr(lang, r.error))
      loadDash()
      if (tab === 'pay') loadPays(pFilter)
    }
  }

  const doGrant = async (u) => {
    const days = parseInt(grantDays[u.id] || '', 10)
    if (!(days >= 1 && days <= 365)) { say('err', t(lang, 'adm.u.grantAsk')); return }
    const r = await adminGrant(u.id, days)
    if (r.ok) { haptic('success'); say('ok', t(lang, 'adm.u.granted')); loadUsers(); loadDash() } else say('err', tErr(lang, r.error))
  }
  const doRevoke = async (u) => {
    if (!(await ask(t(lang, 'adm.u.disconnectConfirm')))) return
    const r = await adminDisconnect(u.id)
    if (r.ok) { say('ok', t(lang, 'adm.u.revoked')); loadUsers(); loadDash() } else say('err', tErr(lang, r.error))
  }

  const sendCast = async () => {
    if (!text.trim()) return
    const audName = t(lang, `adm.cast.${aud}`)
    if (!(await ask(t(lang, 'adm.cast.confirm', { aud: audName })))) return
    const r = await adminBroadcast(text.trim(), aud)
    if (!r.ok) { say('err', r.error === 'busy' ? t(lang, 'err.busy') : tErr(lang, r.error)); return }
    setCast({ status: 'running', total: r.total, sent: 0, failed: 0 })
    clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      const s = await adminBroadcastStatus(r.id)
      if (!s.ok) return
      setCast({ status: s.status, total: s.total, sent: s.sent, failed: s.failed })
      if (s.status !== 'running') { clearInterval(pollRef.current); haptic('success'); setText('') }
    }, 1500)
  }

  // ── স্ক্রিন: লোড / অননুমোদিত / এরর ──
  if (state === 'loading') {
    return <div style={{ minHeight: '100dvh', background: C.bg, color: C.muted, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>{t(lang, 'app.waking')}</div>
  }
  if (state === 'denied') {
    return (
      <div style={{ minHeight: '100dvh', background: C.bg, color: C.text, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 38 }}>🔒</div>
        <div style={{ fontSize: 16, fontWeight: 800 }}>{t(lang, 'adm.denied')}</div>
        <div style={{ fontSize: 12, color: C.muted, maxWidth: 300, lineHeight: 1.6 }}>{inTelegram() ? t(lang, 'adm.deniedHint') : t(lang, 'notice.notTelegram')}</div>
      </div>
    )
  }
  if (state === 'error') {
    return (
      <div style={{ minHeight: '100dvh', background: C.bg, color: C.text, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 13, color: C.red }}>{tErr(lang, errCode)}</div>
        <button onClick={() => { setState('loading'); loadDash() }} style={btn(C.gold)}>{t(lang, 'common.retry')}</button>
      </div>
    )
  }

  const tot = dash?.totals || {}
  const rev = dash?.revenue || {}
  const tabs = [['dash', 'adm.tab.dash'], ['pay', 'adm.tab.pay'], ['users', 'adm.tab.users'], ['cast', 'adm.tab.cast']]

  return (
    <div style={{ minHeight: '100dvh', background: C.bg, color: C.text, fontFamily: "'Inter',sans-serif", paddingBottom: 60 }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 20, background: C.card, borderBottom: `1px solid ${C.border}`, padding: '10px 12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 900, color: C.gold }}>{t(lang, 'adm.title')}</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => { loadDash(); if (tab === 'pay') loadPays(); if (tab === 'users') loadUsers() }} style={{ ...btn(C.panel, C.blue), border: `1px solid ${C.border}` }}>🔄</button>
            <button onClick={toggleLang} style={{ ...btn(C.panel, C.text), border: `1px solid ${C.border}` }}>{lang === 'bn' ? 'EN' : 'বাং'}</button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 8, overflowX: 'auto' }}>
          {tabs.map(([k, l]) => (
            <Chip key={k} active={tab === k} onClick={() => setTab(k)}>
              {t(lang, l)}{k === 'pay' && tot.pendingPayments ? ` (${tot.pendingPayments})` : ''}
            </Chip>
          ))}
        </div>
      </div>

      {toast && (
        <div style={{
          position: 'fixed', left: 12, right: 12, bottom: 16, zIndex: 50, padding: '11px 14px', borderRadius: 10, fontSize: 12, fontWeight: 700, textAlign: 'center',
          background: toast.type === 'ok' ? '#0d3b2a' : '#3b0d16', color: toast.type === 'ok' ? C.green : C.red, border: `1px solid ${toast.type === 'ok' ? C.green : C.red}66`,
        }}>{toast.msg}</div>
      )}

      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* ── ড্যাশবোর্ড ── */}
        {tab === 'dash' && (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <Stat label={t(lang, 'adm.st.users')} value={fmt(tot.users || 0)} />
              <Stat label={t(lang, 'adm.st.active')} value={fmt(tot.active || 0)} color={C.green} />
              <Stat label={t(lang, 'adm.st.expired')} value={fmt(tot.expired || 0)} color={C.red} />
              <Stat label={t(lang, 'adm.st.free')} value={fmt(tot.free || 0)} color={C.muted} />
              <Stat label={t(lang, 'adm.st.pending')} value={fmt(tot.pendingPayments || 0)} color={C.gold} />
            </div>

            <div style={box}>
              <div style={{ fontSize: 12, fontWeight: 800, color: C.gold, marginBottom: 8 }}>{t(lang, 'adm.rev.title')}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1, background: '#0d1117', borderRadius: 8, padding: 10 }}>
                  <div style={{ fontSize: 10, color: C.muted }}>{t(lang, 'adm.rev.total')}</div>
                  <div style={{ fontWeight: 800, color: C.green }}>৳{fmt(rev.bdt || 0)}</div>
                  <div style={{ fontWeight: 800, color: C.green, fontSize: 12 }}>{fmt(rev.usdt || 0, 2)} USDT</div>
                </div>
                <div style={{ flex: 1, background: '#0d1117', borderRadius: 8, padding: 10 }}>
                  <div style={{ fontSize: 10, color: C.muted }}>{t(lang, 'adm.rev.30')}</div>
                  <div style={{ fontWeight: 800, color: C.blue }}>৳{fmt(rev.bdt30 || 0)}</div>
                  <div style={{ fontWeight: 800, color: C.blue, fontSize: 12 }}>{fmt(rev.usdt30 || 0, 2)} USDT</div>
                </div>
              </div>
            </div>

            <div style={{ fontSize: 12, fontWeight: 800, color: C.gold }}>{t(lang, 'adm.tab.pay')} · {t(lang, 'adm.f.pending')}</div>
            {(dash?.pending || []).length === 0
              ? <div style={{ ...box, textAlign: 'center', color: C.muted, fontSize: 12 }}>{t(lang, 'adm.pending.empty')}</div>
              : dash.pending.map((p) => <PaymentCard key={p.id} p={p} lang={lang} onDecide={decide} busy={busyId === p.id} />)}

            {(dash?.expiringSoon || []).length > 0 && (
              <div style={box}>
                <div style={{ fontSize: 12, fontWeight: 800, color: C.gold, marginBottom: 6 }}>{t(lang, 'adm.soon')}</div>
                {dash.expiringSoon.map((u) => (
                  <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, padding: '3px 0' }}>
                    <span>{u.name || u.id}{u.username ? ` @${u.username}` : ''}</span>
                    <span style={{ color: C.muted }}>{when(u.expiresAt)}</span>
                  </div>
                ))}
              </div>
            )}

            {(dash?.recent || []).length > 0 && (
              <div style={box}>
                <div style={{ fontSize: 12, fontWeight: 800, color: C.gold, marginBottom: 6 }}>{t(lang, 'adm.recent')}</div>
                {dash.recent.slice(0, 8).map((p) => (
                  <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, padding: '3px 0', gap: 6 }}>
                    <span>{p.name || p.userId} · {money(p.amount, p.currency)}</span>
                    <span style={{ color: p.status === 'approved' ? C.green : p.status === 'rejected' ? C.red : C.gold }}>{t(lang, `adm.f.${p.status}`)}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ── পেমেন্ট ── */}
        {tab === 'pay' && (
          <>
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
              {['pending', 'approved', 'rejected', 'all'].map((f) => (
                <Chip key={f} active={pFilter === f} onClick={() => setPFilter(f)}>{t(lang, `adm.f.${f}`)}</Chip>
              ))}
            </div>
            {pays === null ? <div style={{ color: C.muted, fontSize: 12, textAlign: 'center' }}>{t(lang, 'common.loadingDots')}</div>
              : pays.length === 0 ? <div style={{ ...box, textAlign: 'center', color: C.muted, fontSize: 12 }}>{t(lang, pFilter === 'pending' ? 'adm.pending.empty' : 'adm.list.empty')}</div>
                : pays.map((p) => <PaymentCard key={p.id} p={p} lang={lang} onDecide={decide} busy={busyId === p.id} />)}
          </>
        )}

        {/* ── ইউজার ── */}
        {tab === 'users' && (
          <>
            <input value={uq} onChange={(e) => setUq(e.target.value)} placeholder={t(lang, 'adm.search')}
              style={{ padding: '10px 12px', borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 13, outline: 'none' }} />
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
              {['all', 'active', 'expired', 'pending', 'free'].map((f) => (
                <Chip key={f} active={uFilter === f} onClick={() => setUFilter(f)}>{t(lang, f === 'pending' ? 'adm.f.pending' : `adm.f.${f}`)}</Chip>
              ))}
            </div>
            {users && <div style={{ fontSize: 11, color: C.muted }}>{t(lang, 'adm.u.total', { n: uTotal })}</div>}
            {users === null ? <div style={{ color: C.muted, fontSize: 12, textAlign: 'center' }}>{t(lang, 'common.loadingDots')}</div>
              : users.length === 0 ? <div style={{ ...box, textAlign: 'center', color: C.muted, fontSize: 12 }}>{t(lang, 'adm.list.empty')}</div>
                : users.map((u) => (
                  <div key={u.id} style={box}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <b style={{ fontSize: 13 }}>{u.name || u.id}{u.username ? <span style={{ color: C.muted, fontWeight: 400 }}> @{u.username}</span> : null}</b>
                      <span style={{ fontSize: 11, fontWeight: 800, color: u.status === 'approved' ? C.green : u.status === 'expired' ? C.red : C.muted }}>{u.status === 'approved' ? '💎' : u.status}</span>
                    </div>
                    <div style={{ fontSize: 11, color: C.muted, marginTop: 3 }}>
                      ID {u.id} · {u.lang?.toUpperCase()}{u.expiresAt && u.status === 'approved' ? ` · ${t(lang, 'adm.u.expires', { d: when(u.expiresAt) })}` : ''}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 8, alignItems: 'center' }}>
                      <input value={grantDays[u.id] || ''} onChange={(e) => setGrantDays({ ...grantDays, [u.id]: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                        inputMode="numeric" placeholder="30"
                        style={{ width: 54, padding: '8px 6px', textAlign: 'center', borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 12, outline: 'none' }} />
                      <button onClick={() => doGrant(u)} style={{ ...btn(C.gold), flex: 1 }}>{t(lang, 'adm.u.grant')}</button>
                      {u.status === 'approved' && <button onClick={() => doRevoke(u)} style={{ ...btn(C.panel, C.red), border: `1px solid ${C.red}66` }}>{t(lang, 'adm.u.disconnect')}</button>}
                    </div>
                  </div>
                ))}
          </>
        )}

        {/* ── নোটিফাই ── */}
        {tab === 'cast' && (
          <div style={{ ...box, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: C.gold }}>{t(lang, 'adm.cast.title')}</div>
            <div style={{ fontSize: 11, color: C.muted }}>{t(lang, 'adm.cast.audience')}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {['all', 'active', 'free', 'expired'].map((a) => (
                <Chip key={a} active={aud === a} onClick={() => setAud(a)}>{t(lang, `adm.cast.${a}`)}</Chip>
              ))}
            </div>
            <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, 3500))} rows={6} placeholder={t(lang, 'adm.cast.text')}
              style={{ padding: 10, borderRadius: 8, background: '#0d1117', color: C.text, border: `1px solid ${C.border}`, fontSize: 13, outline: 'none', resize: 'vertical' }} />
            <div style={{ fontSize: 10.5, color: C.muted }}>{t(lang, 'adm.cast.note')}</div>
            <button onClick={sendCast} disabled={!text.trim() || cast?.status === 'running'}
              style={{ ...btn(C.green), padding: 13, opacity: !text.trim() || cast?.status === 'running' ? 0.5 : 1 }}>{t(lang, 'adm.cast.send')}</button>
            {cast && (
              <div style={{ fontSize: 12, textAlign: 'center', color: cast.status === 'running' ? C.gold : C.green, fontWeight: 700 }}>
                {t(lang, cast.status === 'running' ? 'adm.cast.running' : 'adm.cast.finished', { sent: cast.sent, total: cast.total, failed: cast.failed })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
