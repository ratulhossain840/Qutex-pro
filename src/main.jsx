// FILE: main.jsx
// PATH: src/main.jsx
//
// ইউজার মিনি অ্যাপের এন্ট্রি। ErrorBoundary: কোনো কম্পোনেন্ট ক্র্যাশ করলে সাদা পর্দার বদলে
// বার্তা + "আবার লোড" বাটন দেখায় (আগে Rules পেজ ক্র্যাশ করলে পুরো অ্যাপ সাদা হয়ে যেত)।

import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { err: null }
  }

  static getDerivedStateFromError(err) {
    return { err }
  }

  componentDidCatch(err, info) {
    console.error('UI crash:', err, info?.componentStack)
  }

  render() {
    if (!this.state.err) return this.props.children
    return (
      <div style={{ minHeight: '100dvh', background: '#0b0e11', color: '#e0e0e0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, textAlign: 'center', fontFamily: 'sans-serif' }}>
        <div style={{ fontSize: 34 }}>⚠️</div>
        <div style={{ fontSize: 14, fontWeight: 700 }}>কিছু একটা সমস্যা হয়েছে / Something went wrong</div>
        <div style={{ fontSize: 11, color: '#7a8190', maxWidth: 300, wordBreak: 'break-word' }}>{String(this.state.err?.message || this.state.err).slice(0, 160)}</div>
        <button onClick={() => window.location.reload()} style={{ padding: '10px 20px', borderRadius: 8, border: 'none', background: '#f3ba2f', color: '#000', fontWeight: 800, cursor: 'pointer' }}>
          🔄 Reload
        </button>
      </div>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
