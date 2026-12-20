// FILE: PaymentPage.jsx
// PATH: src/PaymentPage.jsx
//
// পেমেন্ট: bKash / Nagad / USDT (BEP20) — নম্বর, ঠিকানা ও দাম সবই সার্ভারের /api/config থেকে
// (Render env), কোডে কিছু হার্ডকোড নেই। জমা দিলে ব্যাকএন্ড অ্যাডমিনকে বটে জানায়;
// অনুমোদনের পর ইউজার বটে নোটিফিকেশন পায়।
// ফিক্স: আগে সাবমিট ব্যর্থ হলেও ইউজার সফল দেখত — এখন প্রতিটি রেসপন্স যাচাই হয়।

import { useEffect, useMemo, useState } from 'react'
import { t, tErr, fmt } from './i18n'
import { checkPromo, submitPayment, haptic } from './api'

const C = {
  bg: '#0b0e11', card: '#141820', panel: '#1a1f2e', border: '#2b3139',
  text: '#e0e0e0', muted: '#7a8190', green: '#0ecb81', red: '#f6465d', gold: '#f3ba2f', blue: '#60a5fa',
}

const input = {
  width: '100%', padding: '11px 12px', borderRadius: 8, background: '#0d1117', color: C.text,
  border: `1px solid ${C.border}`, fontSize: 13, outline: 'none',
}

export default function PaymentPage({ lang = 'bn', config, me, onClose, onSubmitted }) {
  const methods = useMemo(() => (config?.methods || []).filter((m) => ['bkash', 'nagad', 'usdt'].includes(m)), [config])
  const [method, setMethod] = useState(methods[0] || '')
  const [sender, setSender] = useState('')
  const [txId, setTxId] = useState('')
  const [promo, setPromo] = useState('')
  const [promoState, setPromoState] = useState(null) // null | {valid, priceBdt, priceUsdt}
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null) // {type:'ok'|'err', text}
  const [copied, setCopied] = useState('')

  useEffect(() => { if (!method && methods[0]) setMethod(methods[0]) }, [methods, method])

  const isUsdt = method === 'usdt'
  const price = isUsdt
    ? (promoState?.valid ? promoState.priceUsdt : config?.priceUsdt)
    : (promoState?.valid ? promoState.priceBdt : config?.priceBdt)
  const oldPrice = isUsdt ? config?.priceUsdt : config?.priceBdt
  const dest = method === 'bkash' ? config?.bkash : method === 'nagad' ? config?.nagad : config?.usdtAddress
  const pending = me?.pendingPayment || me?.status === 'pending'

  const copy = async (text, k) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(k)
      haptic('light')
      setTimeout(() => setCopied(''), 1500)
    } catch { /* ignore */ }
  }

  const applyPromo = async () => {
    if (!promo.trim()) return
    const r = await checkPromo(promo.trim())
    if (!r.ok) { setMsg({ type: 'err', text: tErr(lang, r.error) }); return }
    setPromoState(r)
    setMsg(r.valid ? { type: 'ok', text: t(lang, 'pay.promoOk') } : { type: 'err', text: t(lang, 'pay.promoBad') })
  }

  const submit = async () => {
    if (busy) return
    setMsg(null)
    setBusy(true)
    const r = await submitPayment({
      method, senderNumber: sender.trim(), txId: txId.trim(),
      promoCode: promoState?.valid ? promo.trim() : '',
    })
    setBusy(false)
    if (r.ok) {
      haptic('success')
      if (r.duplicate) setMsg({ type: 'ok', text: t(lang, 'pay.pendingInfo') })
      else setMsg({ type: 'ok', text: t(lang, isUsdt ? 'pay.successUsdt' : 'pay.success') })
      setTxId('')
      onSubmitted?.()
      return
    }
    haptic('error')
    const key = `pay.${r.error}`
    const text = ['already_pending', 'txid_used', 'invalid_txid', 'invalid_sender', 'invalid_method'].includes(r.error)
      ? t(lang, key)
      : tErr(lang, r.error)
    setMsg({ type: 'err', text })
  }

  const canSubmit = !busy && !!txId.trim() && (isUsdt || !!sender.trim())

  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, height: '100dvh', background: 'rgba(0,0,0,0.88)',
      zIndex: 1000, overflowY: 'auto', WebkitOverflowScrolling: 'touch',
    }}>
      <div style={{ maxWidth: 460, margin: '0 auto', padding: '14px 12px 40px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ fontSize: 16, fontWeight: 900, color: C.gold }}>{t(lang, 'pay.title')}</div>
          <button onClick={onClose} style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.muted, borderRadius: 8, padding: '6px 12px', fontSize: 12, cursor: 'pointer' }}>
            {t(lang, 'common.close')}
          </button>
        </div>

        <div style={{ background: C.card, border: `1px solid ${C.gold}44`, borderRadius: 14, padding: 16, textAlign: 'center', marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: C.muted }}>{t(lang, 'pay.plan', { n: config?.subDays ?? 30 })}</div>
          {methods.length > 0 && (
            <div style={{ marginTop: 6 }}>
              {promoState?.valid && oldPrice !== price && (
                <span style={{ color: C.muted, textDecoration: 'line-through', marginRight: 8, fontSize: 14 }}>
                  {isUsdt ? '' : '৳'}{fmt(oldPrice, isUsdt ? 2 : 0)}
                </span>
              )}
              <span style={{ fontSize: 28, fontWeight: 900, color: C.green }}>
                {isUsdt ? '' : '৳'}{fmt(price || 0, isUsdt ? 2 : 0)}{isUsdt ? ' USDT' : ''}
              </span>
            </div>
          )}
          <div style={{ fontSize: 10.5, color: C.muted, marginTop: 6 }}>{t(lang, 'pay.renewNote')}</div>
        </div>

        {pending && (
          <div style={{ background: '#1a1200', border: `1px solid ${C.gold}55`, color: C.gold, borderRadius: 10, padding: 10, fontSize: 12, textAlign: 'center', marginBottom: 12 }}>
            {t(lang, 'pay.pendingInfo')}
          </div>
        )}

        {methods.length === 0 ? (
          <div style={{ background: C.card, borderRadius: 12, padding: 16, color: C.red, textAlign: 'center', fontSize: 13 }}>
            {config ? t(lang, 'pay.noMethods') : tErr(lang, 'network')}
          </div>
        ) : (
          <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, marginBottom: 6 }}>{t(lang, 'pay.method')}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {methods.map((m) => (
                  <button key={m} onClick={() => { setMethod(m); setMsg(null) }} style={{
                    flex: 1, padding: '10px 4px', borderRadius: 8, fontSize: 12, fontWeight: 800, cursor: 'pointer',
                    background: method === m ? `${C.gold}22` : C.panel, color: method === m ? C.gold : C.muted,
                    border: method === m ? `2px solid ${C.gold}` : `1px solid ${C.border}`,
                  }}>{t(lang, `pay.${m}`)}</button>
                ))}
              </div>
            </div>

            <div style={{ background: '#0d1117', borderRadius: 10, padding: 12, border: `1px dashed ${C.gold}55` }}>
              <div style={{ fontSize: 11, color: C.muted, marginBottom: 6 }}>{t(lang, isUsdt ? 'pay.sendToAddr' : 'pay.sendTo')}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <code style={{ flex: 1, fontSize: isUsdt ? 11 : 17, fontWeight: 800, color: C.text, wordBreak: 'break-all' }}>{dest}</code>
                <button onClick={() => copy(dest, 'dest')} style={{ padding: '6px 10px', borderRadius: 6, background: C.panel, border: `1px solid ${C.border}`, color: C.blue, fontSize: 11, cursor: 'pointer', flexShrink: 0 }}>
                  {copied === 'dest' ? t(lang, 'common.copied') : t(lang, 'common.copy')}
                </button>
              </div>
              <div style={{ fontSize: 12, color: C.green, fontWeight: 800, marginTop: 8 }}>
                {t(lang, 'pay.amount')}: {isUsdt ? '' : '৳'}{fmt(price || 0, isUsdt ? 2 : 0)}{isUsdt ? ' USDT' : ''}
              </div>
              {isUsdt && <div style={{ fontSize: 11, color: C.red, marginTop: 6, lineHeight: 1.5, fontWeight: 700 }}>{t(lang, 'pay.network')}</div>}
            </div>

            <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.6 }}>{t(lang, 'pay.howto')}</div>

            <input style={input} value={sender} onChange={(e) => setSender(e.target.value)} inputMode={isUsdt ? 'text' : 'tel'}
              placeholder={t(lang, isUsdt ? 'pay.sender.usdt' : 'pay.sender.bd')} autoComplete="off" />
            <input style={input} value={txId} onChange={(e) => setTxId(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false}
              placeholder={t(lang, isUsdt ? 'pay.txid.usdt' : 'pay.txid.bd')} autoComplete="off" />

            {config?.promoEnabled && (
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={{ ...input, flex: 1 }} value={promo} onChange={(e) => { setPromo(e.target.value); setPromoState(null) }}
                  placeholder={t(lang, 'pay.promo')} autoCapitalize="characters" autoComplete="off" />
                <button onClick={applyPromo} style={{ padding: '0 14px', borderRadius: 8, background: C.panel, border: `1px solid ${C.border}`, color: C.gold, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>
                  {t(lang, 'pay.apply')}
                </button>
              </div>
            )}

            {msg && (
              <div style={{
                padding: 10, borderRadius: 8, fontSize: 12, lineHeight: 1.5, textAlign: 'center',
                background: msg.type === 'ok' ? `${C.green}18` : `${C.red}18`,
                color: msg.type === 'ok' ? C.green : C.red, border: `1px solid ${msg.type === 'ok' ? C.green : C.red}44`,
              }}>{msg.text}</div>
            )}

            <button onClick={submit} disabled={!canSubmit} style={{
              padding: 14, borderRadius: 10, border: 'none', fontWeight: 900, fontSize: 14,
              background: canSubmit ? C.green : C.panel, color: canSubmit ? '#000' : C.muted, cursor: canSubmit ? 'pointer' : 'not-allowed',
            }}>
              {busy ? t(lang, 'pay.submitting') : t(lang, 'pay.submit')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
