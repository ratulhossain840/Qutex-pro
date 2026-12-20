// FILE: main.jsx
// PATH: src/admin/main.jsx
//
// অ্যাডমিন মিনি অ্যাপের এন্ট্রি (admin.html থেকে লোড হয়)। বট থেকে /admin দিলে এটি খোলে।

import React from 'react'
import ReactDOM from 'react-dom/client'
import AdminApp from './AdminApp.jsx'

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { err: null }
  }

  static getDerivedStateFromError(err) {
    return { err }
  }

  render() {
    if (!this.state.err) return this.props.children
    return (
      <div style={{ minHeight: '100dvh', background: '#0b0e11', color: '#e0e0e0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20, textAlign: 'center', fontFamily: 'sans-serif' }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>⚠️ Admin panel error</div>
        <div style={{ fontSize: 11, color: '#7a8190' }}>{String(this.state.err?.message || this.state.err).slice(0, 160)}</div>
        <button onClick={() => window.location.reload()} style={{ padding: '10px 20px', borderRadius: 8, border: 'none', background: '#f3ba2f', color: '#000', fontWeight: 800 }}>Reload</button>
      </div>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <AdminApp />
  </ErrorBoundary>
)
