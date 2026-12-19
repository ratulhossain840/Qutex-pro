// FILE: i18n.js
// PATH: src/i18n.js
//
// পুরো ইউজার মিনি অ্যাপ + অ্যাডমিন প্যানেল — বাংলা (bn) / ইংরেজি (en)।
// ব্যবহার:  t(lang, 'key', { n: 5 })   → স্ট্রিং
//           tl(lang, 'key')            → অ্যারে (তালিকার জন্য)
// কী না পাওয়া গেলে ইংরেজি, তারপরও না পেলে কী-টাই দেখায় (ডেভেলপমেন্টে ধরা সহজ)।

const S = {
  // ── সাধারণ ──────────────────────────────────────────────
  'app.name': { bn: 'Qutex Pro', en: 'Qutex Pro' },
  'app.loading': { bn: 'লোড হচ্ছে...', en: 'Loading...' },
  'app.waking': { bn: 'সার্ভার জাগছে, ১ মিনিট পর্যন্ত লাগতে পারে...', en: 'Server is waking up, this can take up to a minute...' },
  'common.close': { bn: '✕ বন্ধ', en: '✕ Close' },
  'common.save': { bn: '💾 সেভ', en: '💾 Save' },
  'common.delete': { bn: '🗑️ মুছুন', en: '🗑️ Delete' },
  'common.cancel': { bn: 'বাতিল', en: 'Cancel' },
  'common.confirm': { bn: 'নিশ্চিত', en: 'Confirm' },
  'common.retry': { bn: '🔄 আবার চেষ্টা', en: '🔄 Retry' },
  'common.copy': { bn: 'কপি', en: 'Copy' },
  'common.copied': { bn: 'কপি হয়েছে ✓', en: 'Copied ✓' },
  'common.test': { bn: 'টেস্ট', en: 'Test' },
  'common.refresh': { bn: '🔄 রিফ্রেশ', en: '🔄 Refresh' },
  'common.back': { bn: '← ফিরুন', en: '← Back' },
  'common.days': { bn: '{n} দিন', en: '{n} days' },
  'common.none': { bn: 'নেই', en: 'None' },
  'common.loadingDots': { bn: '⏳ অপেক্ষা করুন...', en: '⏳ Please wait...' },

  // ── এরর কোড (ব্যাকএন্ড + Twelve Data) ───────────────────
  'err.generic': { bn: 'কিছু একটা সমস্যা হয়েছে, আবার চেষ্টা করুন', en: 'Something went wrong, please try again' },
  'err.network': { bn: 'ইন্টারনেট/সার্ভারে পৌঁছানো যায়নি', en: 'Could not reach the server / internet' },
  'err.timeout': { bn: 'সময়মতো উত্তর আসেনি', en: 'The request timed out' },
  'err.rate_limited': { bn: 'অনেক বেশি চেষ্টা হয়েছে, একটু পরে আবার চেষ্টা করুন', en: 'Too many attempts, please try again shortly' },
  'err.unauthorized': { bn: 'যাচাই ব্যর্থ — অ্যাপটি Telegram বট থেকে আবার খুলুন', en: 'Verification failed — reopen the app from the Telegram bot' },
  'err.forbidden': { bn: 'আপনার এই অনুমতি নেই', en: 'You do not have permission' },
  'err.no_backend': { bn: 'ব্যাকএন্ড লিংক সেট করা নেই (VITE_BACKEND_URL)', en: 'Backend URL is not configured (VITE_BACKEND_URL)' },
  'err.server_error': { bn: 'সার্ভারে সমস্যা, একটু পরে চেষ্টা করুন', en: 'Server error, please try later' },
  'err.not_found': { bn: 'পাওয়া যায়নি', en: 'Not found' },
  'err.already': { bn: 'এটি আগেই প্রসেস হয়ে গেছে', en: 'This was already processed' },
  'err.busy': { bn: 'আগের কাজ এখনো চলছে, একটু অপেক্ষা করুন', en: 'A previous job is still running, please wait' },
  'err.bad_request': { bn: 'ভুল তথ্য পাঠানো হয়েছে', en: 'Invalid request' },
  'err.invalid_text': { bn: 'মেসেজ খালি বা অনেক বড়', en: 'Message is empty or too long' },
  'err.invalid_lang': { bn: 'ভাষা সমর্থিত নয়', en: 'Unsupported language' },
  'err.td_nokey': { bn: 'Twelve Data API key দিন (⚙️ Settings)', en: 'Add your Twelve Data API key (⚙️ Settings)' },
  'err.td_key': { bn: 'Twelve Data API key ভুল বা মেয়াদোত্তীর্ণ', en: 'Twelve Data API key is invalid or expired' },
  'err.td_rate': { bn: 'Twelve Data-র লিমিট শেষ (মিনিটে ৮ / দিনে ৮০০)। একটু পরে চেষ্টা করুন', en: 'Twelve Data limit reached (8/min, 800/day). Try again shortly' },
  'err.td_symbol': { bn: 'এই মার্কেটের ডেটা আপনার প্ল্যানে নেই', en: 'This market is not available on your plan' },
  'err.td_error': { bn: 'মার্কেট ডেটা আনা যায়নি', en: 'Could not load market data' },

  // ── স্ট্যাটাস বার ───────────────────────────────────────
  'st.ready': { bn: 'READY', en: 'READY' },
  'st.needKey': { bn: 'API KEY লাগবে', en: 'API KEY NEEDED' },
  'st.fetching': { bn: 'ডেটা আনা হচ্ছে...', en: 'Fetching data...' },
  'st.analyzing': { bn: 'বিশ্লেষণ হচ্ছে...', en: 'Analyzing...' },
  'st.connected': { bn: 'CONNECTED ✅', en: 'CONNECTED ✅' },
  'st.signalReady': { bn: 'সিগনাল তৈরি ✅', en: 'Signal ready ✅' },
  'st.noSignal': { bn: '⏸ নিশ্চিত সিগনাল নেই', en: '⏸ No confirmed signal' },
  'st.freeLimit': { bn: 'ফ্রি লিমিট শেষ ❌', en: 'Free limit reached ❌' },
  'st.dailyLimit': { bn: 'ডেটা লিমিট শেষ ❌', en: 'Data limit reached ❌' },
  'st.locked': { bn: 'লক্ষ্য অর্জিত 🎯', en: 'Target reached 🎯' },
  'st.win': { bn: 'WIN ✅', en: 'WIN ✅' },
  'st.loss': { bn: 'LOSS ❌', en: 'LOSS ❌' },
  'st.mismatch': { bn: '⏸ ইঞ্জিন ও Gemini মেলেনি — ট্রেড নয়', en: '⏸ Engine and Gemini disagree — skip' },
  'st.ghostBg': { bn: 'Ghost ক্যান্ডেল আসছে...', en: 'Ghost candles loading...' },
  'st.error': { bn: 'ERROR ❌', en: 'ERROR ❌' },

  // ── কেন সিগনাল নেই ─────────────────────────────────────
  'why.weak': { bn: 'ইন্ডিকেটরগুলো যথেষ্ট জোরালো একমত নয়', en: 'Indicators are not strongly aligned' },
  'why.conflict': { bn: 'ইন্ডিকেটর গ্রুপগুলো পরস্পর বিরোধী', en: 'Indicator groups conflict with each other' },
  'why.no_confirm': { bn: 'রেজিম অনুযায়ী পর্যাপ্ত কনফার্মেশন নেই', en: 'Not enough confirmation for the current regime' },
  'why.blocked': { bn: 'সামনে শক্ত ভলিউম জোন (FRVP) — ঝুঁকিপূর্ণ', en: 'Strong volume zone ahead (FRVP) — risky' },
  'why.stale': { bn: 'ডেটা পুরোনো — বাজার বন্ধ বা ফিড দেরিতে', en: 'Data is stale — market closed or feed delayed' },
  'why.flat': { bn: 'বাজার প্রায় স্থির — সিগনাল নয়', en: 'Market is flat — no signal' },
  'why.few': { bn: 'পর্যাপ্ত ক্যান্ডেল নেই', en: 'Not enough candles' },
  'why.bad_data': { bn: 'ডেটায় ত্রুটি আছে', en: 'Data contains errors' },

  // ── হেডার / ব্যানার ────────────────────────────────────
  'hdr.upgrade': { bn: '⬆️ আপগ্রেড', en: '⬆️ Upgrade' },
  'hdr.rules': { bn: 'রুলস', en: 'Rules' },
  'hdr.settings': { bn: 'সেটিংস', en: 'Settings' },
  'hdr.target': { bn: '🎯 লক্ষ্য: ৳{n}', en: '🎯 Target: ৳{n}' },
  'hdr.premium': { bn: '✅ প্রিমিয়াম — আনলিমিটেড ({d} দিন বাকি)', en: '✅ Premium — unlimited ({d} days left)' },
  'hdr.freeLeft': { bn: '🆓 ফ্রি সিগনাল বাকি: {n}/{max}', en: '🆓 Free signals left: {n}/{max}' },
  'notice.pending': { bn: '⏳ আপনার পেমেন্ট রিভিউতে আছে — কনফার্ম হলে বটে মেসেজ আসবে', en: '⏳ Your payment is under review — you will get a bot message once confirmed' },
  'notice.rejected': { bn: '❌ আগের পেমেন্ট রিজেক্ট হয়েছে — আবার চেষ্টা করতে আপগ্রেড চাপুন', en: '❌ Your last payment was rejected — tap Upgrade to try again' },
  'notice.expired': { bn: '⚠️ প্রিমিয়ামের মেয়াদ শেষ — ফ্রি প্ল্যানে ফেরা হয়েছে', en: '⚠️ Premium expired — you are back on the free plan' },
  'notice.expiring': { bn: '⏰ প্রিমিয়াম আর {d} দিন আছে — আগেই রিনিউ করুন', en: '⏰ Premium ends in {d} day(s) — renew early' },
  'notice.notTelegram': { bn: 'এই অ্যাপটি Telegram বটের ভেতর থেকে খুলুন', en: 'Please open this app from inside the Telegram bot' },

  // ── সিগনাল কার্ড ───────────────────────────────────────
  'sig.call': { bn: '▲  CALL  (UP)', en: '▲  CALL  (UP)' },
  'sig.put': { bn: '▼  PUT  (DOWN)', en: '▼  PUT  (DOWN)' },
  'sig.none': { bn: '—  সিগনাল জেনারেট করুন', en: '—  Generate a signal' },
  'sig.waiting': { bn: '⏳  রেজাল্ট আসছে...', en: '⏳  Waiting for result...' },
  'sig.scanning': { bn: '⟳  স্ক্যান হচ্ছে...', en: '⟳  Scanning...' },
  'sig.generate': { bn: '🔍 সিগনাল জেনারেট', en: '🔍 Generate signal' },
  'sig.entryIn': { bn: '⏱ নতুন ক্যান্ডেল শুরু হতে {s} সেকেন্ড — তখন এন্ট্রি নিন', en: '⏱ New candle starts in {s}s — enter then' },
  'sig.entryNow': { bn: '🟢 এখনই এন্ট্রি নিন (ক্যান্ডেল চলছে)', en: '🟢 Enter now (candle in progress)' },
  'sig.late': { bn: '⚠️ দেরি হয়ে গেছে — এই ক্যান্ডেলে এন্ট্রি নয়', en: '⚠️ Too late — skip this candle' },
  'sig.entryCandle': { bn: 'এন্ট্রি ক্যান্ডেল: {time}', en: 'Entry candle: {time}' },
  'sig.confidence': { bn: '{n}% কনফিডেন্স', en: '{n}% confidence' },
  'sig.strength': { bn: 'শক্তি {n}%', en: 'Strength {n}%' },
  'sig.regime.trend': { bn: 'ট্রেন্ডিং বাজার', en: 'Trending market' },
  'sig.regime.range': { bn: 'রেঞ্জ বাজার', en: 'Ranging market' },
  'sig.regime.mixed': { bn: 'মিশ্র বাজার', en: 'Mixed market' },
  'sig.speed': { bn: '⚡ {s} সেকেন্ডে তৈরি', en: '⚡ built in {s}s' },
  'sig.martingale': { bn: '💰 রিকভারি ধাপ {n} — ট্রেড ৳{amt}', en: '💰 Recovery step {n} — trade ৳{amt}' },
  'sig.trade': { bn: 'ট্রেড এমাউন্ট: ৳{amt}', en: 'Trade amount: ৳{amt}' },
  'sig.disclaimer': { bn: 'সিগনাল কোনো লাভের গ্যারান্টি নয়। নিজের ঝুঁকিতে ট্রেড করুন।', en: 'Signals are not a guarantee of profit. Trade at your own risk.' },

  'vote.BULL': { bn: 'BULL', en: 'BULL' },
  'vote.BEAR': { bn: 'BEAR', en: 'BEAR' },
  'vote.NEUTRAL': { bn: 'নিরপেক্ষ', en: 'NEUTRAL' },
  'vote.weakUp': { bn: 'দুর্বল ↑', en: 'weak ↑' },
  'vote.weakDown': { bn: 'দুর্বল ↓', en: 'weak ↓' },

  'mkt.select': { bn: 'মার্কেট', en: 'Market' },
  'cat.Major': { bn: 'মেজর', en: 'Major' },
  'cat.Cross': { bn: 'ক্রস', en: 'Cross' },
  'cat.Exotic': { bn: 'এক্সোটিক', en: 'Exotic' },
  'cat.Crypto': { bn: 'ক্রিপ্টো (আসল ভলিউম)', en: 'Crypto (real volume)' },

  // ── Ghost ক্যান্ডেল / চার্ট / FRVP ──────────────────────
  'ghost.title': { bn: '🔮 AI প্রেডিক্টেড পরের ২ ক্যান্ডেল', en: '🔮 AI predicted next 2 candles' },
  'ghost.thinking': { bn: '⟳ Gemini ভাবছে...', en: '⟳ Gemini is thinking...' },
  'ghost.engineOnly': { bn: 'ইঞ্জিন-ভিত্তিক অনুমান (Gemini ছাড়া)', en: 'Engine-based estimate (no Gemini)' },
  'ghost.agree': { bn: '✅ Gemini ইঞ্জিনের সাথে একমত', en: '✅ Gemini agrees with the engine' },
  'ghost.disagree': { bn: '⚠️ Gemini ইঞ্জিনের সাথে একমত নয় — সতর্ক থাকুন', en: '⚠️ Gemini disagrees with the engine — be careful' },
  'ghost.model': { bn: 'মডেল: {m} · key #{k} · {s}s', en: 'Model: {m} · key #{k} · {s}s' },
  'chart.empty': { bn: 'চার্ট ডেটা নেই — সিগনাল জেনারেট করুন', en: 'No chart data — generate a signal' },
  'chart.ghostUp': { bn: 'সাদা = AI প্রেডিক্টেড UP', en: 'White = AI predicted UP' },
  'chart.ghostDown': { bn: 'গোল্ডেন = AI প্রেডিক্টেড DOWN', en: 'Gold = AI predicted DOWN' },
  'chart.buyers': { bn: 'বায়ার', en: 'Buyers' },
  'chart.sellers': { bn: 'সেলার', en: 'Sellers' },
  'chart.proxyVol': { bn: '⚠ ফরেক্সে ভলিউম আনুমানিক', en: '⚠ forex volume is estimated' },

  'vp.title': { bn: '📊 Fixed Range Volume Profile', en: '📊 Fixed Range Volume Profile' },
  'vp.range': { bn: 'রেঞ্জ: {n} ক্যান্ডেল (অটো)', en: 'Range: {n} candles (auto)' },
  'vp.poc': { bn: 'POC (সবচেয়ে বেশি ভলিউম): {p}', en: 'POC (highest volume): {p}' },
  'vp.va': { bn: 'ভ্যালু এরিয়া: {lo} – {hi}', en: 'Value area: {lo} – {hi}' },
  'vp.support': { bn: '🟢 বায়ার-জোন (সাপোর্ট): {p}', en: '🟢 Buyer zone (support): {p}' },
  'vp.resistance': { bn: '🔴 সেলার-জোন (রেজিস্ট্যান্স): {p}', en: '🔴 Seller zone (resistance): {p}' },
  'vp.noZone': { bn: 'কাছে কোনো শক্ত জোন নেই', en: 'No strong zone nearby' },
  'vp.real': { bn: 'আসল ভলিউম', en: 'Real volume' },
  'vp.proxy': { bn: 'আনুমানিক ভলিউম (ফরেক্স)', en: 'Estimated volume (forex)' },
  'vp.vote': { bn: 'FRVP ভোট: {v}', en: 'FRVP vote: {v}' },

  // ── স্কোর / লক ─────────────────────────────────────────
  'score.win': { bn: 'WIN', en: 'WIN' },
  'score.loss': { bn: 'LOSS', en: 'LOSS' },
  'score.profit': { bn: 'PROFIT', en: 'PROFIT' },
  'score.balance': { bn: 'ব্যালেন্স', en: 'BALANCE' },
  'score.reset': { bn: '↺', en: '↺' },
  'score.resetConfirm': { bn: 'স্কোর রিসেট করবেন? (লক্ষ্য ও ব্যালেন্স ঠিক থাকবে)', en: 'Reset the score? (target and balance are kept)' },
  'lock.title': { bn: 'লক্ষ্য অর্জিত!', en: 'Target reached!' },
  'lock.until': { bn: 'আনলক: {time}', en: 'Unlocks: {time}' },
  'result.question': { bn: 'ট্রেডের ফলাফল কী হলো?', en: 'How did the trade end?' },
  'result.auto': { bn: 'ফলাফল অটো যাচাই হচ্ছে...', en: 'Checking the result automatically...' },

  // ── সোশ্যাল ────────────────────────────────────────────
  'soc.channel': { bn: '📢 চ্যানেল', en: '📢 Channel' },
  'soc.group': { bn: '👥 গ্রুপ', en: '👥 Group' },
  'soc.chat': { bn: '💬 চ্যাট', en: '💬 Chat' },

  // ── সেটিংস ─────────────────────────────────────────────
  'set.title': { bn: '⚙️ সেটিংস', en: '⚙️ Settings' },
  'set.language': { bn: '🌐 ভাষা', en: '🌐 Language' },
  'set.gemini.title': { bn: '🔮 Gemini API Keys (১–৪টি)', en: '🔮 Gemini API Keys (1–4)' },
  'set.gemini.hint': { bn: 'আলাদা প্রজেক্টের key দিলে কোটা বেশি পাবেন। একটি key-র লিমিট শেষ হলে অটো পরেরটিতে যাবে। ১টি, ২টি বা ৩টি দিলেও চলবে।', en: 'Keys from separate projects give more quota. When one key hits its limit the next one is used automatically. 1, 2 or 3 keys also work.' },
  'set.gemini.placeholder': { bn: 'Gemini key #{n} (ঐচ্ছিক)', en: 'Gemini key #{n} (optional)' },
  'set.gemini.count': { bn: '{n}টি key সেভ আছে', en: '{n} key(s) saved' },
  'set.gemini.none': { bn: 'কোনো key নেই — শুধু ইঞ্জিনের ghost ক্যান্ডেল আসবে', en: 'No keys — only engine-based ghost candles' },
  'set.gemini.ok': { bn: '🟢 কাজ করছে', en: '🟢 Working' },
  'set.gemini.bad': { bn: '🔴 কাজ করছে না ({s})', en: '🔴 Not working ({s})' },
  'set.gemini.get': { bn: 'ফ্রি key: aistudio.google.com/apikey', en: 'Free key: aistudio.google.com/apikey' },
  'set.td.title': { bn: '🔑 Twelve Data API Key (মার্কেট ডেটা)', en: '🔑 Twelve Data API Key (market data)' },
  'set.td.placeholder': { bn: 'আপনার Twelve Data key', en: 'Your Twelve Data key' },
  'set.td.hint': { bn: 'ফ্রি key: twelvedata.com — ফ্রি প্ল্যানে মিনিটে ৮, দিনে ৮০০ কল। প্রতিটি সিগনালে ১টি কল লাগে।', en: 'Free key: twelvedata.com — free plan allows 8 calls/min, 800/day. Each signal uses 1 call.' },
  'set.td.valid': { bn: '🟢 Key ঠিক আছে', en: '🟢 Key is valid' },
  'set.td.invalid': { bn: '🔴 Key ভুল বা মেয়াদোত্তীর্ণ', en: '🔴 Key invalid or expired' },
  'set.td.usage': { bn: 'এই মিনিটে ব্যবহার: {u}/{l}', en: 'Used this minute: {u}/{l}' },
  'set.td.daily': { bn: 'আজ ব্যবহার: {u}/{l}', en: 'Used today: {u}/{l}' },
  'set.td.saved': { bn: '✅ Key সেভ আছে (...{k})', en: '✅ Key saved (...{k})' },
  'set.privacy': { bn: '🔒 আপনার key শুধু এই ডিভাইসে থাকে — আমাদের সার্ভারে পাঠানো হয় না।', en: '🔒 Your keys stay on this device only — they are never sent to our server.' },
  'set.saved': { bn: 'সেভ হয়েছে ✓', en: 'Saved ✓' },
  'set.deleteConfirm': { bn: 'এই key মুছে ফেলবেন?', en: 'Delete this key?' },
  'bt.title': { bn: '🧪 ব্যাকটেস্ট (আপনার ডেটায় ইঞ্জিন কেমন করত)', en: '🧪 Backtest (how the engine would have done on your data)' },
  'bt.run': { bn: '▶ ব্যাকটেস্ট চালান (১টি কল)', en: '▶ Run backtest (1 call)' },
  'bt.running': { bn: '⏳ হিসাব হচ্ছে...', en: '⏳ Calculating...' },
  'bt.result': { bn: '{scans}টি স্ক্যানে {signals}টি সিগনাল · জিত {w} · হার {l} · উইন-রেট {r}', en: '{signals} signals in {scans} scans · wins {w} · losses {l} · win rate {r}' },
  'bt.na': { bn: 'যথেষ্ট সিগনাল নেই', en: 'not enough signals' },
  'bt.note': { bn: 'এটি শুধু গত কিছু ঘণ্টার ডেটার ফল — ভবিষ্যতের নিশ্চয়তা নয়। ৩০০+ সিগনালের কম হলে ফল ভরসাযোগ্য নয়। ৫৫%-এর নিচে হলে ৮৫% পে-আউটে লাভ হয় না (ব্রেক-ইভেন ≈ ৫৪.১%)।', en: 'This reflects only the last few hours of data — not a guarantee. Below ~300 signals the result is unreliable. Below ~55% you lose money at an 85% payout (break-even ≈ 54.1%).' },

  // ── পেমেন্ট ────────────────────────────────────────────
  'pay.title': { bn: '💎 প্রিমিয়াম', en: '💎 Premium' },
  'pay.plan': { bn: '{n} দিনের আনলিমিটেড সিগনাল', en: '{n} days of unlimited signals' },
  'pay.price': { bn: 'মূল্য', en: 'Price' },
  'pay.method': { bn: 'পেমেন্ট পদ্ধতি', en: 'Payment method' },
  'pay.bkash': { bn: 'bKash', en: 'bKash' },
  'pay.nagad': { bn: 'Nagad', en: 'Nagad' },
  'pay.usdt': { bn: 'USDT (BEP20)', en: 'USDT (BEP20)' },
  'pay.sendTo': { bn: 'এই নম্বরে Send Money করুন', en: 'Send Money to this number' },
  'pay.sendToAddr': { bn: 'এই ঠিকানায় USDT পাঠান', en: 'Send USDT to this address' },
  'pay.network': { bn: 'নেটওয়ার্ক: BNB Smart Chain (BEP20) — অন্য নেটওয়ার্কে পাঠালে টাকা হারাবে!', en: 'Network: BNB Smart Chain (BEP20) — sending on any other network loses your funds!' },
  'pay.amount': { bn: 'পরিমাণ', en: 'Amount' },
  'pay.sender.bd': { bn: 'যে নম্বর থেকে পাঠিয়েছেন (01XXXXXXXXX)', en: 'Number you sent from (01XXXXXXXXX)' },
  'pay.sender.usdt': { bn: 'আপনার ওয়ালেট ঠিকানা (ঐচ্ছিক, 0x...)', en: 'Your wallet address (optional, 0x...)' },
  'pay.txid.bd': { bn: 'Transaction ID (TrxID)', en: 'Transaction ID (TrxID)' },
  'pay.txid.usdt': { bn: 'Transaction Hash (0x...)', en: 'Transaction hash (0x...)' },
  'pay.promo': { bn: 'প্রমো কোড (থাকলে)', en: 'Promo code (if any)' },
  'pay.apply': { bn: 'প্রয়োগ', en: 'Apply' },
  'pay.promoOk': { bn: '🎉 প্রমো কোড প্রযোজ্য!', en: '🎉 Promo code applied!' },
  'pay.promoBad': { bn: 'কোডটি সঠিক নয়', en: 'Invalid code' },
  'pay.submit': { bn: '✅ পেমেন্ট জমা দিন', en: '✅ Submit payment' },
  'pay.submitting': { bn: '⏳ জমা হচ্ছে...', en: '⏳ Submitting...' },
  'pay.success': { bn: '✅ জমা হয়েছে! অ্যাডমিন যাচাই করলে বটে নোটিফিকেশন পাবেন।', en: '✅ Submitted! You will get a bot notification once the admin reviews it.' },
  'pay.successUsdt': { bn: '✅ জমা হয়েছে! হ্যাশ অন-চেইন যাচাই করা হচ্ছে, অ্যাডমিন কনফার্ম করলে বটে জানানো হবে।', en: '✅ Submitted! The hash is being checked on-chain; the bot will notify you after admin confirmation.' },
  'pay.startBot': { bn: '⚠️ নোটিফিকেশন পেতে আগে বটে /start দিন', en: '⚠️ To receive notifications, send /start to the bot first' },
  'pay.already_pending': { bn: 'আপনার একটি পেমেন্ট ইতিমধ্যে রিভিউতে আছে', en: 'You already have a payment under review' },
  'pay.txid_used': { bn: 'এই Transaction ID আগেই ব্যবহার হয়েছে', en: 'This transaction ID was already used' },
  'pay.invalid_txid': { bn: 'Transaction ID সঠিক নয়', en: 'Transaction ID looks invalid' },
  'pay.invalid_sender': { bn: 'নম্বর/ঠিকানা সঠিক নয়', en: 'Number/address looks invalid' },
  'pay.invalid_method': { bn: 'এই পদ্ধতি এখন চালু নেই', en: 'This method is not available right now' },
  'pay.noMethods': { bn: 'এখন কোনো পেমেন্ট পদ্ধতি চালু নেই — অ্যাডমিনের সাথে যোগাযোগ করুন', en: 'No payment method is enabled — contact the admin' },
  'pay.pendingInfo': { bn: '⏳ আপনার পেমেন্ট রিভিউতে আছে।', en: '⏳ Your payment is under review.' },
  'pay.howto': { bn: 'টাকা পাঠিয়ে নিচের ফর্মে TrxID দিন। এক TrxID একবারই ব্যবহার করা যাবে।', en: 'Send the money, then enter the TrxID below. Each TrxID can be used once.' },
  'pay.renewNote': { bn: 'আগের মেয়াদ বাকি থাকলে নতুন দিনগুলো তার সাথে যোগ হবে।', en: 'If you still have time left, the new days are added on top.' },

  // ── রুলস পেজ ───────────────────────────────────────────
  'rules.title': { bn: '📜 রুলস ও গাইড', en: '📜 Rules & Guide' },
  'rules.tab.rules': { bn: '⚠️ নিয়মাবলী', en: '⚠️ Rules' },
  'rules.tab.mtg': { bn: '🎯 5-Step MTG', en: '🎯 5-Step MTG' },
  'rules.tab.plan': { bn: '📈 30 Day Plan', en: '📈 30 Day Plan' },
  'rules.bismillah': { bn: 'বিসমিল্লাহির রাহমানির রাহিম', en: 'Bismillahir Rahmanir Rahim' },
  'rules.risk.title': { bn: '⚠️ ঝুঁকি সম্পর্কিত সতর্কতা', en: '⚠️ Risk warning' },
  'rules.risk.list': {
    bn: [
      'ট্রেডিং (ফরেক্স/বাইনারি/ক্রিপ্টো) একটি উচ্চ-ঝুঁকিপূর্ণ কাজ — টাকা হারানোর সম্ভাবনা সবসময় থাকে।',
      'এই অ্যাপের সিগনাল লাভের গ্যারান্টি নয় — এটি একটি সহায়ক টুল মাত্র, আর্থিক পরামর্শ নয়।',
      'যা হারালে আপনার সংসার/জীবন চলবে না, সেই টাকা দিয়ে কখনো ট্রেড করবেন না।',
      'নিজের আর্থিক সিদ্ধান্তের দায় সম্পূর্ণ আপনার — অ্যাপ বা ডেভেলপার কোনো ক্ষতির দায় নেবে না।',
    ],
    en: [
      'Trading (forex/binary/crypto) is high-risk — you can lose money at any time.',
      'Signals in this app are not a guarantee of profit — it is a helper tool, not financial advice.',
      'Never trade with money you cannot afford to lose.',
      'You are solely responsible for your financial decisions — the app and its developer accept no liability for losses.',
    ],
  },
  'rules.money.title': { bn: '💰 মানি ম্যানেজমেন্ট', en: '💰 Money management' },
  'rules.money.list': {
    bn: [
      'শুরুর ব্যালেন্স ধরা হয়েছে ৳{start}। প্রতিটি ট্রেড দিনের শুরুর ব্যালেন্সের {pct}% (এখন ৳{base})।',
      'কম্পাউন্ডিং: প্রতিদিন সকালে নতুন ব্যালেন্স ধরে ট্রেড এমাউন্ট আবার হিসাব হয় — ব্যালেন্স বাড়লে এমাউন্টও সামান্য বাড়ে, কমলে কমে।',
      'দিনে সর্বোচ্চ ৩–৫টি ট্রেড চক্র। লক্ষ্য পূর্ণ হলে বা দিনের সর্বোচ্চ লস সীমায় পৌঁছালে সেদিনের মতো থামুন।',
      'দিনের সর্বোচ্চ লস সীমা: শুরুর ব্যালেন্সের {stop}% (৳{stopAmt})। এটা ছুঁলে আর ট্রেড নয়।',
      'লাভ বা লস — কোনোটাতেই আবেগে সিদ্ধান্ত বদলাবেন না। পরিকল্পনা মেনে চলুন।',
      'সিগনালে "এন্ট্রি ক্যান্ডেল" যা দেখানো হয়, শুধু সেই ক্যান্ডেলের শুরুতেই এন্ট্রি নিন — দেরি হলে বাদ দিন।',
    ],
    en: [
      'Starting balance is set to ৳{start}. Each trade is {pct}% of the day\'s starting balance (now ৳{base}).',
      'Compounding: each morning the trade amount is recalculated from the new balance — it grows slightly when the balance grows and shrinks when it falls.',
      'At most 3–5 trade cycles per day. Stop for the day when the target is reached or the daily loss limit is hit.',
      'Daily loss limit: {stop}% of the starting balance (৳{stopAmt}). Once touched, no more trades.',
      'Do not change decisions emotionally after a win or a loss. Follow the plan.',
      'Only enter at the start of the "entry candle" shown in the signal — if you are late, skip it.',
    ],
  },
  'rules.mtg.warn.title': { bn: '🎯 মার্টিঙ্গেল নিয়ে বিশেষ সতর্কতা', en: '🎯 Special warning about martingale' },
  'rules.mtg.warn.list': {
    bn: [
      'প্রতিটি লসের পর পরের ট্রেড এমনভাবে বাড়ানো হয় যাতে WIN হলে আগের লস উঠে সামান্য লাভ থাকে।',
      'কিন্তু টানা লস হলে ট্রেডের পরিমাণ দ্রুত বিশাল হয়ে যায় — ৫ ধাপ টানা লসে ব্যালেন্সের প্রায় ৪১% চলে যায় (নিচের টেবিল দেখুন)।',
      'এটি পরিচিত উচ্চ-ঝুঁকির কৌশল ("risk of ruin")। টানা ৩ লসের পর থামাই নিরাপদ — এই অ্যাপের ডিফল্ট সীমা ৩ ধাপ।',
    ],
    en: [
      'After each loss the next trade is sized so that a WIN recovers earlier losses and leaves a small profit.',
      'But in a losing streak the size explodes — 5 losses in a row costs about 41% of the balance (see table below).',
      'This is a known high-risk method ("risk of ruin"). Stopping after 3 straight losses is safer — the app default limit is 3 steps.',
    ],
  },
  'rules.mtg.title': { bn: 'MTG 5-STEP রিকভারি পদ্ধতি', en: 'MTG 5-STEP RECOVERY METHOD' },
  'rules.mtg.intro': {
    bn: 'নিয়ম: WIN হলে আবার ৳{base} দিয়ে শুরু। LOSS হলে পরের ট্রেড এমন এমাউন্টে, যাতে WIN হলে আগের সব লস কভার হয়ে ৳{target} লাভ থাকে (পে-আউট ৮৫%)।',
    en: 'Rule: after a WIN start again with ৳{base}. After a LOSS the next trade is sized so that a WIN covers all earlier losses and leaves ৳{target} profit (85% payout).',
  },
  'rules.mtg.start': { bn: 'শুরুর ব্যালেন্স', en: 'START BALANCE' },
  'rules.mtg.step': { bn: 'ধাপ {n} — ট্রেড ৳{amt}', en: 'Step {n} — trade ৳{amt}' },
  'rules.mtg.before': { bn: '(আগের ব্যালেন্স ৳{b})', en: '(balance before ৳{b})' },
  'rules.mtg.win': { bn: '✅ WIN হলে', en: '✅ If WIN' },
  'rules.mtg.loss': { bn: '❌ LOSS হলে', en: '❌ If LOSS' },
  'rules.mtg.next': { bn: '→ LOSS হলে পরের ট্রেড: ৳{amt}', en: '→ next trade after a LOSS: ৳{amt}' },
  'rules.mtg.last': { bn: '⚠️ ৫ ধাপ শেষ — এরপর আর রিকভারি নয়', en: '⚠️ Step 5 reached — no further recovery' },
  'rules.mtg.recommend': { bn: '⛔ এই অ্যাপ ৩য় ধাপের পর থামার পরামর্শ দেয়', en: '⛔ The app recommends stopping after step 3' },
  'rules.mtg.worst': { bn: '৫টি টানা LOSS হলে ব্যালেন্স হবে ৳{b} (মোট লস ৳{l} = {p}%)। এটাই এই কৌশলের সবচেয়ে বড় ঝুঁকি — কখনো এমাউন্ট বাড়িয়ে জোর করে চালাবেন না।', en: 'After 5 straight LOSSES the balance is ৳{b} (total loss ৳{l} = {p}%). This is the biggest risk of the method — never force it by raising amounts.' },
  'rules.mtg.winScenario': { bn: '✅ শুধু WIN হলে (৫টি ট্রেড, প্রতিটি ৳{base})', en: '✅ All-WIN scenario (5 trades of ৳{base})' },
  'rules.col.step': { bn: 'ধাপ', en: 'Step' },
  'rules.col.trade': { bn: 'ট্রেড', en: 'Trade' },
  'rules.col.result': { bn: 'রেজাল্ট', en: 'Result' },
  'rules.col.balance': { bn: 'ব্যালেন্স', en: 'Balance' },
  'rules.col.day': { bn: 'দিন', en: 'Day' },
  'rules.col.start': { bn: 'শুরু', en: 'Start' },
  'rules.col.target': { bn: 'টার্গেট', en: 'Target' },
  'rules.col.end': { bn: 'শেষ', en: 'End' },
  'rules.col.trade1': { bn: 'ট্রেড (1%)', en: 'Trade (1%)' },
  'rules.plan.title': { bn: '30 DAYS COMPOUNDING PLAN', en: '30 DAYS COMPOUNDING PLAN' },
  'rules.plan.start': { bn: 'স্টার্ট', en: 'Start' },
  'rules.plan.daily': { bn: 'দৈনিক টার্গেট', en: 'Daily target' },
  'rules.plan.pick': { bn: 'দৈনিক টার্গেট বাছুন', en: 'Pick daily target' },
  'rules.plan.risk': { bn: 'রিস্ক/ট্রেড', en: 'Risk/trade' },
  'rules.plan.formula': { bn: 'ফর্মুলা: পরের দিনের শুরু = আজকের শুরু × (১ + {pct}%)', en: 'Formula: next day start = today start × (1 + {pct}%)' },
  'rules.plan.warn': {
    bn: '⚠️ এই হিসাব ধরে নিচ্ছে প্রতিদিন টার্গেট পূর্ণ হবে ও কোনো লস দিন নেই — বাস্তবে এটা নিশ্চিত নয়। এটি শুধু গাণিতিক উদাহরণ, প্রতিশ্রুতি নয়। দৈনিক ১০% টার্গেট অত্যন্ত আক্রমণাত্মক; ২–৫% অনেক বেশি বাস্তবসম্মত।',
    en: '⚠️ This assumes the target is hit every day with no losing days — that is not guaranteed. It is a mathematical example, not a promise. A 10% daily target is extremely aggressive; 2–5% is far more realistic.',
  },
  'rules.plan.table': { bn: 'দৈনিক ব্যালেন্স টেবিল', en: 'Daily balance table' },
  'rules.plan.after': { bn: '৩০ দিন পর (হাইপোথেটিক্যাল)', en: 'After 30 days (hypothetical)' },
  'rules.plan.profit': { bn: 'সম্ভাব্য লাভ: ৳{p} (যদি প্রতিদিন লক্ষ্য পূর্ণ হয়)', en: 'Potential profit: ৳{p} (only if the target is hit every day)' },
  'rules.plan.mgmt.title': { bn: 'রিস্ক ম্যানেজমেন্ট', en: 'Risk management' },
  'rules.plan.mgmt.list': {
    bn: [
      'প্রতি ট্রেডে ব্যালেন্সের ১% ঝুঁকি; টানা ৩ লসে থামুন।',
      'দিনের লক্ষ্য পূর্ণ হলে বা লস সীমা ছুঁলে সেদিন আর ট্রেড নয়।',
      'আবেগ নয়, পরিকল্পনা মেনে ট্রেড করুন।',
      'আগে ডেমোতে প্র্যাকটিস করুন; সিগনালের ব্যাকটেস্ট (Settings) দেখে নিন।',
    ],
    en: [
      'Risk 1% of the balance per trade; stop after 3 losses in a row.',
      'Stop for the day when the target is reached or the loss limit is touched.',
      'Trade by plan, not by emotion.',
      'Practice on a demo first; check the signal backtest in Settings.',
    ],
  },

  // ── অ্যাডমিন প্যানেল ───────────────────────────────────
  'adm.title': { bn: '🛡️ অ্যাডমিন প্যানেল', en: '🛡️ Admin Panel' },
  'adm.denied': { bn: 'শুধু অ্যাডমিনের জন্য', en: 'Admins only' },
  'adm.deniedHint': { bn: 'এটি বটের /admin কমান্ড থেকে খুলুন। আপনার Telegram ID অ্যাডমিন তালিকায় থাকতে হবে।', en: 'Open this from the bot\'s /admin command. Your Telegram ID must be on the admin list.' },
  'adm.tab.dash': { bn: '📊 ড্যাশবোর্ড', en: '📊 Dashboard' },
  'adm.tab.pay': { bn: '💳 পেমেন্ট', en: '💳 Payments' },
  'adm.tab.users': { bn: '👥 ইউজার', en: '👥 Users' },
  'adm.tab.cast': { bn: '📣 নোটিফাই', en: '📣 Notify' },
  'adm.st.users': { bn: 'মোট ইউজার', en: 'Total users' },
  'adm.st.active': { bn: 'প্রিমিয়াম সক্রিয়', en: 'Active premium' },
  'adm.st.expired': { bn: 'মেয়াদ শেষ', en: 'Expired' },
  'adm.st.free': { bn: 'ফ্রি', en: 'Free' },
  'adm.st.pending': { bn: 'পেন্ডিং পেমেন্ট', en: 'Pending payments' },
  'adm.rev.title': { bn: '💰 আয়', en: '💰 Revenue' },
  'adm.rev.total': { bn: 'মোট', en: 'Total' },
  'adm.rev.30': { bn: 'গত ৩০ দিন', en: 'Last 30 days' },
  'adm.soon': { bn: '⏰ শীঘ্রই মেয়াদ শেষ হবে', en: '⏰ Expiring soon' },
  'adm.recent': { bn: '🕒 সাম্প্রতিক পেমেন্ট', en: '🕒 Recent payments' },
  'adm.pending.empty': { bn: 'কোনো পেন্ডিং পেমেন্ট নেই 🎉', en: 'No pending payments 🎉' },
  'adm.list.empty': { bn: 'কিছু পাওয়া যায়নি', en: 'Nothing found' },
  'adm.approve': { bn: '✅ অনুমোদন', en: '✅ Approve' },
  'adm.reject': { bn: '❌ বাতিল', en: '❌ Reject' },
  'adm.approveConfirm': { bn: 'এই পেমেন্ট অনুমোদন করবেন? ইউজার বটে নোটিফিকেশন পাবে।', en: 'Approve this payment? The user will be notified in the bot.' },
  'adm.rejectConfirm': { bn: 'এই পেমেন্ট বাতিল করবেন? ইউজার বটে নোটিফিকেশন পাবে।', en: 'Reject this payment? The user will be notified in the bot.' },
  'adm.done.approve': { bn: '✅ অনুমোদিত', en: '✅ Approved' },
  'adm.done.reject': { bn: '❌ বাতিল হয়েছে', en: '❌ Rejected' },
  'adm.userNotified': { bn: 'ইউজারকে বটে জানানো হয়েছে', en: 'User notified in the bot' },
  'adm.userNotNotified': { bn: '⚠️ ইউজারকে জানানো যায়নি (সে বটে /start দেয়নি?)', en: '⚠️ Could not notify the user (has not pressed /start?)' },
  'adm.pay.user': { bn: 'ইউজার', en: 'User' },
  'adm.pay.method': { bn: 'পদ্ধতি', en: 'Method' },
  'adm.pay.amount': { bn: 'পরিমাণ', en: 'Amount' },
  'adm.pay.sender': { bn: 'প্রেরক', en: 'Sender' },
  'adm.pay.tx': { bn: 'TrxID / Hash', en: 'TrxID / Hash' },
  'adm.pay.promo': { bn: 'প্রমো', en: 'Promo' },
  'adm.pay.time': { bn: 'সময়', en: 'Time' },
  'adm.pay.chain.ok': { bn: '⛓ অন-চেইন: মিলেছে', en: '⛓ On-chain: matched' },
  'adm.pay.chain.bad': { bn: '⛓ অন-চেইন: মেলেনি', en: '⛓ On-chain: mismatch' },
  'adm.pay.chain.unk': { bn: '⛓ অন-চেইন: যাচাই হয়নি', en: '⛓ On-chain: not verified' },
  'adm.f.pending': { bn: 'পেন্ডিং', en: 'Pending' },
  'adm.f.approved': { bn: 'অনুমোদিত', en: 'Approved' },
  'adm.f.rejected': { bn: 'বাতিল', en: 'Rejected' },
  'adm.f.all': { bn: 'সব', en: 'All' },
  'adm.f.active': { bn: 'সক্রিয়', en: 'Active' },
  'adm.f.expired': { bn: 'মেয়াদ শেষ', en: 'Expired' },
  'adm.f.free': { bn: 'ফ্রি', en: 'Free' },
  'adm.search': { bn: 'নাম / @username / ID খুঁজুন', en: 'Search name / @username / ID' },
  'adm.u.expires': { bn: 'মেয়াদ: {d}', en: 'Expires: {d}' },
  'adm.u.grant': { bn: '🎁 দিন যোগ', en: '🎁 Grant days' },
  'adm.u.grantAsk': { bn: 'কত দিন যোগ করবেন? (১–৩৬৫)', en: 'How many days to grant? (1–365)' },
  'adm.u.disconnect': { bn: '⛔ প্রিমিয়াম বন্ধ', en: '⛔ Revoke premium' },
  'adm.u.disconnectConfirm': { bn: 'এই ইউজারের প্রিমিয়াম বন্ধ করবেন?', en: 'Revoke this user\'s premium?' },
  'adm.u.granted': { bn: '✅ দিন যোগ হয়েছে', en: '✅ Days granted' },
  'adm.u.revoked': { bn: '⛔ প্রিমিয়াম বন্ধ হয়েছে', en: '⛔ Premium revoked' },
  'adm.u.total': { bn: 'মোট {n} জন', en: '{n} users' },
  'adm.cast.title': { bn: 'সবাইকে নোটিফিকেশন পাঠান', en: 'Send a notification to users' },
  'adm.cast.audience': { bn: 'কাদের পাঠাবেন', en: 'Audience' },
  'adm.cast.all': { bn: 'সবাই', en: 'Everyone' },
  'adm.cast.active': { bn: 'প্রিমিয়াম ইউজার', en: 'Premium users' },
  'adm.cast.free': { bn: 'ফ্রি ইউজার', en: 'Free users' },
  'adm.cast.expired': { bn: 'মেয়াদ শেষ ইউজার', en: 'Expired users' },
  'adm.cast.text': { bn: 'মেসেজ লিখুন (HTML নয়, সাধারণ লেখা)', en: 'Write the message (plain text)' },
  'adm.cast.send': { bn: '📣 পাঠান', en: '📣 Send' },
  'adm.cast.confirm': { bn: 'এই মেসেজ {aud}-কে পাঠাবেন?', en: 'Send this message to {aud}?' },
  'adm.cast.running': { bn: '⏳ পাঠানো হচ্ছে: {sent}/{total} (ব্যর্থ {failed})', en: '⏳ Sending: {sent}/{total} (failed {failed})' },
  'adm.cast.finished': { bn: '✅ শেষ: {sent}/{total} পাঠানো, ব্যর্থ {failed}', en: '✅ Done: {sent}/{total} sent, {failed} failed' },
  'adm.cast.note': { bn: 'শুধু যারা বটে /start দিয়েছে তারাই মেসেজ পাবে।', en: 'Only users who have pressed /start in the bot will receive it.' },
}

const get = (lang, key) => {
  const e = S[key]
  if (!e) return undefined
  return e[lang] ?? e.en
}

const fill = (str, vars) =>
  typeof str === 'string' && vars ? str.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m)) : str

export const t = (lang, key, vars) => {
  const v = get(lang === 'en' ? 'en' : 'bn', key)
  if (v === undefined) return key
  return Array.isArray(v) ? v.map((x) => fill(x, vars)) : fill(v, vars)
}

// তালিকার জন্য (সবসময় অ্যারে)
export const tl = (lang, key, vars) => {
  const v = t(lang, key, vars)
  return Array.isArray(v) ? v : [v]
}

// ব্যাকএন্ড/নেটওয়ার্ক এরর কোড → মানুষের ভাষা
export const tErr = (lang, code) => {
  const k = `err.${code}`
  return S[k] ? t(lang, k) : t(lang, 'err.generic')
}

export const LANGS = [
  { code: 'bn', label: 'বাংলা' },
  { code: 'en', label: 'English' },
]

export const KEYS_ALL = Object.keys(S)

// সংখ্যা ফরম্যাট (বাংলা অঙ্ক নয়, পড়তে সহজ রাখতে ইংরেজি অঙ্কই)
export const fmt = (n, d = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
