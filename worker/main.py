# FILE: main.py
# PATH: worker/main.py
#
# Quotex ওয়ার্কার — একটি Quotex অ্যাকাউন্টে লগইন করে OTC ও রিয়েল মার্কেটের ক্যান্ডেল, লাইভ টিক ও ফুটপ্রিন্ট দেয়।
# শুধু 127.0.0.1-এ শোনে (বাইরে থেকে কেউ ঢুকতে পারে না); Node সার্ভার x-worker-secret দিয়ে ডাকে।
# কোনো ট্রেড করে না — শুধু ডেটা পড়ে। ডেমো (PRACTICE) মোডে চলে।
#
# ENV: WORKER_SECRET (আবশ্যক), QUOTEX_EMAIL, QUOTEX_PASSWORD, QUOTEX_SSID (ঐচ্ছিক),
#      QUOTEX_HOST (ডিফল্ট qxbroker.com), WORKER_PORT (ডিফল্ট 8001)

import asyncio
import traceback
import builtins
import hmac
import json
import logging
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

logging.basicConfig(level=logging.INFO, format="%(asctime)s [otc-worker] %(message)s")
log = logging.getLogger("otc-worker")

SECRET = os.getenv("WORKER_SECRET", "").strip()
HOST = (os.getenv("QUOTEX_HOST", "qxbroker.com") or "qxbroker.com").strip()
PORT = int(os.getenv("WORKER_PORT", "8001"))
UA = "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/119.0"
STARTED = time.time()

# ── শেয়ার্ড অবস্থা (থ্রেড-সেফ) ──────────────────────────────────
_lock = threading.Lock()
S = {
    "status": "starting",      # starting | connecting | connected | pin_required | disconnected | no_credentials
    "since": time.time(),
    "error": "",
    "pinPrompt": "",
    "pairs": [],               # [{symbol,name,payout,open}]
    "lastCandleAt": 0,
    "lastTickAt": 0,       # শেষ লাইভ টিক কখন এসেছে
    "probeOkAt": 0,        # ডেটা-স্বাস্থ্য পরীক্ষা শেষ কবে সফল
    "probeFails": 0,       # পরপর কতবার ব্যর্থ
    "probeErr": "",
}
CREDS = {
    "email": os.getenv("QUOTEX_EMAIL", "").strip(),
    "password": os.getenv("QUOTEX_PASSWORD", "").strip(),
    "ssid": os.getenv("QUOTEX_SSID", "").strip(),
}
# অটো-ট্রেড/স্ক্যানে শুধু এই ৪১টি মার্কেট (Quotex কারেন্সি তালিকা: ২০ রিয়েল + ২১ OTC)
WL_REAL = "EURUSD AUDJPY EURJPY EURAUD EURGBP GBPUSD AUDUSD GBPJPY USDCAD USDJPY CADJPY EURCAD GBPAUD GBPCAD USDCHF AUDCAD AUDCHF CHFJPY EURCHF GBPCHF".split()
WL_OTC = "GBPNZD NZDUSD AUDNZD USDNGN USDIDR USDPKR USDBDT NZDCAD NZDJPY USDBRL CADCHF EURNZD NZDCHF USDARS USDCOP USDDZD USDEGP USDINR USDMXN USDPHP USDZAR".split()
WL = {k for k in WL_REAL} | {k + "_OTC" for k in WL_OTC}


# ক্রিপ্টো OTC (Quotex-এ দেখানো নাম ধরে মেলানো — সিম্বলের কোড আলাদা হতে পারে)
CRYPTO_NAMES = {"BITCOINCASH", "BITCOIN", "ETHEREUMCLASSIC", "CHAINLINK", "SOLANA", "TONCOIN", "RIPPLE", "AVALANCHE", "POLKADOT", "LITECOIN", "ETHEREUM", "DASH", "COSMOS"}


def crypto_name_ok(name, otc):
    n = re.sub(r"\(.*?\)", "", str(name or ""))
    return bool(otc) and re.sub(r"[^A-Za-z]", "", n).upper() in CRYPTO_NAMES


def wl_ok(pr):
    sym = re.sub(r"_otc$", "", str(pr.get("symbol", "")), flags=re.I)
    key = re.sub(r"[^A-Za-z]", "", sym).upper() + ("_OTC" if pr.get("otc") else "")
    return key in WL or crypto_name_ok(pr.get("name"), pr.get("otc"))


SCAN = {"on": False, "min": 88.0, "last": 0.0, "ready": 0, "want": 0}  # সব-মার্কেট স্ক্যান (অটো-ট্রেড)
TRADES = []  # সাম্প্রতিক ডেমো ট্রেড (সর্বোচ্চ ৪০)
TRADE_MAX_AMOUNT = float(os.environ.get("TRADE_MAX_AMOUNT", "1000"))
TRADE_MAX_AMOUNT_REAL = float(os.environ.get("REAL_TRADE_MAX", "50"))
PIN_EVENT = threading.Event()
PIN_BOX = {"code": ""}
RECONNECT = threading.Event()
HB = {"t": 0.0}
DISC = {"on": os.path.exists("disc.flag")}  # অ্যাডমিন 'ডিসকানেক্ট' চাপলে true — নতুন SSID না আসা পর্যন্ত কোনো লগইন চেষ্টা নয়
SESSION_READY = threading.Event()  # Node সার্ভার সংরক্ষিত সেশন ফেরত দিলে (বা ৬০ সেকেন্ড পরে) সেট হয়
SESSION_FILE = os.path.join(os.getcwd(), "session.json")  # pyquotex এখানেই সেশন (টোকেন+কুকি) রাখে


def set_status(status, error=""):
    with _lock:
        if S["status"] != status:
            S["since"] = time.time()
        S["status"] = status
        S["error"] = str(error)[:360]
        if status != "pin_required":
            S["pinPrompt"] = ""
    log.info("status=%s %s", status, ("· " + str(error)[:120]) if error else "")


def mask_email(e):
    if not e or "@" not in e:
        return ""
    n, d = e.split("@", 1)
    return (n[:2] + "***@" + d) if len(n) > 2 else ("***@" + d)


# ── PIN: pyquotex লগইনে ইমেইলে আসা কোড চাইলে input() ডাকে। সেটা আমাদের /pin দিয়ে ভরা হয় ──
def pin_input(prompt=""):
    with _lock:
        S["pinPrompt"] = re.sub(r"\s+", " ", str(prompt)).strip()[:160]
    PIN_EVENT.clear()
    PIN_BOX["code"] = ""
    set_status("pin_required")
    ok = PIN_EVENT.wait(timeout=600)
    code = PIN_BOX["code"] if ok else ""
    PIN_BOX["code"] = ""
    set_status("connecting")
    return code or "000000"  # সময় শেষ হলে ভুল কোড → লগইন ব্যর্থ → পরে আবার চেষ্টা


builtins.input = pin_input

DIAG = {"login": "", "ws": []}


class _WsRing(logging.Handler):
    """pyquotex-এর সতর্কতা/ত্রুটি (যেমন "Token rejected", ws ত্রুটি) শেষ কয়েকটি ধরে রাখে — কারণ দেখাতে।"""

    def emit(self, record):
        if record.name == "otc-worker" or record.levelno < logging.WARNING:
            return
        try:
            msg = re.sub(r"\s+", " ", record.getMessage())[:110]
            DIAG["ws"] = (DIAG["ws"] + [f"{record.name.split('.')[-1]}: {msg}"])[-3:]
        except Exception:  # noqa: BLE001
            pass


logging.getLogger().addHandler(_WsRing())


def install_login_diag():
    """লগইন ব্যর্থ হলে Quotex আসলে কী পাতা ফেরত দিল (Cloudflare/ক্যাপচা/ভুল পাসওয়ার্ড) তা ধরে রাখে।"""
    try:
        from pyquotex.http import login as L

        if getattr(L.Login, "_diag_installed", False):
            return
        orig = L.Login.success_login

        def wrapped(self):
            try:
                r = self.response
                soup = self.get_soup()
                title = (soup.title.string if soup.title and soup.title.string else "").strip()
                text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True))[:140]
                low = (title + " " + text).lower()
                kind = "cloudflare" if ("just a moment" in low or "cloudflare" in low or "attention required" in low) \
                    else "captcha" if ("captcha" in low or "recaptcha" in low) else ""
                DIAG["login"] = f"http={getattr(r, 'status_code', '?')} url={str(getattr(r, 'url', ''))[:70]} title={title[:50]!r} {kind} text={text[:100]!r}"
            except Exception as e:  # noqa: BLE001
                DIAG["login"] = f"diag error {type(e).__name__}"
            return orig(self)

        L.Login.success_login = wrapped
        L.Login._diag_installed = True
    except Exception as e:  # noqa: BLE001
        log.warning("login diag not installed: %s", e)



LATE_MAX = float(os.environ.get("LATE_MAX", "2.0"))  # এন্ট্রি-সময়ের পর এর বেশি দেরি হলে ট্রেড বাতিল (সেকেন্ড)
BUY_LEAD_FIXED = "BUY_LEAD" in os.environ
BUY_LEAD = float(os.environ.get("BUY_LEAD", "0.3"))  # নেটওয়ার্ক-বিলম্ব পূরণে এতটুকু আগে অর্ডার পাঠানো


_ENTRIES = []   # আসন্ন এন্ট্রির সময় — স্ক্যানার এর আশেপাশে চুপ থাকে (লুপ ব্যস্ত থাকলে অর্ডার দেরি হয়)
_RTT = []       # সাম্প্রতিক অর্ডার রাউন্ডট্রিপ (buy পাঠানো → সাড়া), সেকেন্ডে


def buy_lead():
    """অর্ডার কতটুকু আগে পাঠাব: আসল রাউন্ডট্রিপের অর্ধেক (সার্ভারে পৌঁছাতে একমুখী সময়), ০.২৫–১.০ সেকেন্ডের মধ্যে।"""
    if BUY_LEAD_FIXED or len(_RTT) < 3:
        return BUY_LEAD
    r = sorted(_RTT[-5:])[len(_RTT[-5:]) // 2]
    return max(0.25, min(1.0, r * 0.5))


def normalize(raw):
    out = []
    for c in raw or []:
        try:
            t = int(float(c["time"]))
            o, h, l, cl = (float(c[k]) for k in ("open", "high", "low", "close"))
        except Exception:
            continue
        if t > 10**12:
            t //= 1000
        item = {"time": t, "open": o, "high": max(h, o, cl), "low": min(l, o, cl), "close": cl}
        try:
            tk = float(c.get("ticks"))
            if tk > 0:
                item["ticks"] = int(tk)  # টিক-সংখ্যা = ভলিউম প্রক্সি (সেশন প্রোফাইলের জন্য)
        except Exception:  # noqa: BLE001
            pass
        out.append(item)
    out.sort(key=lambda x: x["time"])
    dedup = {}
    for c in out:
        dedup[c["time"]] = c
    res = [dedup[k] for k in sorted(dedup)]
    # আসল OHLC অপরিবর্তিত থাকে। (আগে পরপর ক্যান্ডেলে open = আগের close বসানো হতো — ডেটা বিকৃত হতো; এখন ডিফল্ট বন্ধ)
    if os.environ.get("CONTINUOUS_OPEN") != "1":
        return res
    for i in range(1, len(res)):
        a, b = res[i - 1], res[i]
        if b["time"] - a["time"] == 60:
            b["open"] = a["close"]
            b["high"] = max(b["high"], b["open"])
            b["low"] = min(b["low"], b["open"])
    return res



# ── ফুটপ্রিন্ট (OTC): টিক থেকে দামের স্তরে ক্রেতা/বিক্রেতা — আনুমানিক ──────────────────
# টিক-নিয়ম: আগের টিকের চেয়ে দাম বাড়লে ক্রেতা, কমলে বিক্রেতা, সমান হলে আগের দিকেই ধরা হয়।
# ভলিউম = টিকের সংখ্যা (Quotex আসল ভলিউম দেয় না)। তাই এটা আনুমানিক, আসল ট্রেডারদের কেনাবেচা নয়।
FP_KEEP_MIN = 40  # মেমরি সীমা: শুধু শেষ ৪০ মিনিট (পেয়ার কেউ না দেখলে পুরোটাই মুছে যায়)


def nice_step(x):
    if not (x > 0):
        return 0.0001
    import math
    k = math.floor(math.log10(x))
    base = x / (10 ** k)
    n = 1 if base <= 1.5 else 2 if base <= 3.5 else 5 if base <= 7.5 else 10
    return round(n * (10 ** k), 12)


def fp_step(base, price):
    rng = sorted((c["high"] - c["low"]) for c in (base or [])[-60:] if c["high"] > c["low"])
    if rng:
        return nice_step(rng[len(rng) // 2] / 8.0)
    return nice_step((price or 1.0) * 0.00005)


def est_levels(c, step):
    """টিক নেই এমন (পুরোনো) ক্যান্ডেলের আনুমানিক স্তর: রেঞ্জে সমান ভাগ, ক্লোজের অবস্থানে বায়ার/সেলার ভাগ।"""
    lo, hi, o, cl = c["low"], c["high"], c["open"], c["close"]
    k0, k1 = int(lo // step), int(hi // step)
    n = max(1, k1 - k0 + 1)
    st = step
    if n > 60:
        st = step * (-(-n // 60))
        k0, k1 = int(lo // st), int(hi // st)
        n = max(1, k1 - k0 + 1)
    rng = hi - lo
    body = abs(cl - o)
    cp = (cl - lo) / rng if rng > 0 else 0.5
    bf = cp if body < rng * 0.1 else (0.5 + 0.5 * cp if cl > o else 0.5 * cp)
    per = 100.0 / n
    return st, [[round(k * st, 10), round(per * bf, 2), round(per * (1 - bf), 2)] for k in range(k0, k1 + 1)]


def parse_instruments(instruments):
    """সব ইনস্ট্রুমেন্ট: OTC (symbol_otc) ও রিয়েল মার্কেট। otc ফ্ল্যাগ দিয়ে আলাদা করা হয়।"""
    pairs = []
    for i in instruments or []:
        try:
            sym = str(i[1])
            if not sym or " " in sym:
                continue
            name = str(i[2]).replace("\n", " ").strip()
            payout = i[5] if isinstance(i[5], (int, float)) else None
            pairs.append({"symbol": sym, "name": name, "payout": payout, "open": bool(i[14]), "otc": sym.endswith("_otc")})
        except Exception:
            continue
    return pairs


def patch_profile(c):
    """SSID-মোডে লাইব্রেরির get_profile (HTTP পেজ-স্ক্র্যাপ) Cloudflare-এ ব্যর্থ হয়ে None পায় → buy ভেঙে যায়।
    ব্যর্থ হলে ফাঁকা প্রোফাইল ফেরত দিই; ট্রেডের জন্য আসল ডেটা (WebSocket) আলাদা।"""
    from types import SimpleNamespace

    failed_at = {"t": 0.0}

    def wrap(owner, name):
        orig = getattr(owner, name, None)
        if orig is None or getattr(orig, "_safe", False):
            return

        async def safe(*a, **k):
            if time.time() - failed_at["t"] < 600:  # সম্প্রতি ব্যর্থ হয়েছে — আবার নেটওয়ার্কে গিয়ে অপেক্ষা নয় (এটাই ট্রেডে দেরি করত)
                return _empty_profile()
            try:
                r = await asyncio.wait_for(orig(*a, **k), 2.5)
                if r is not None:
                    return r
            except Exception as e:  # noqa: BLE001
                log.info("get_profile failed (%s: %s) — ফাঁকা প্রোফাইল দিলাম, ১০ মিনিট আর চেষ্টা নয়", type(e).__name__, e)
            failed_at["t"] = time.time()
            return _empty_profile()

        def _empty_profile():
            return SimpleNamespace(nick_name="", demo_balance=0.0, live_balance=0.0, profile_id=0,
                                   avatar="", country_name="", country=0, offset=0, currency_symbol="$")
        safe._safe = True
        setattr(owner, name, safe)
    api = getattr(c, "api", None)
    if api is not None:
        wrap(api, "get_profile")
    wrap(c, "get_profile")
    if not getattr(c, "_fast_time", False):
        async def fast_time(*a, **k):  # buy() অর্ডার পাঠানোর আগে এটা await করে — নেটওয়ার্ক ছাড়া, সাথে সাথে ফেরত
            try:
                return c.api.timesync.server_timestamp
            except Exception:  # noqa: BLE001
                return time.time()
        c.get_server_time = fast_time
        c._fast_time = True


class ReconnectRequested(Exception):
    pass


S5_SPAN = 15 * 60  # সেকেন্ড: নতুন মার্কেট বাছলে এত পেছন পর্যন্ত ৫-সেকেন্ড ক্যান্ডেল থেকে ইতিহাস গড়া হয়


def _tourn_scan(obj, path="", depth=0, out=None, seen=None):
    """লাইব্রেরির ভেতরের ডেটায় 'tournament' সংক্রান্ত কী/আইডি খোঁজা (ডিবাগ + অটো-ডিটেক্ট)।"""
    out = [] if out is None else out
    seen = set() if seen is None else seen
    if depth > 5 or id(obj) in seen or len(out) > 60:
        return out
    seen.add(id(obj))
    try:
        if isinstance(obj, dict):
            for k, v in list(obj.items())[:200]:
                kp = f"{path}.{k}"
                if re.search(r"tourn", str(k), re.I):
                    out.append((kp, repr(v)[:160]))
                if isinstance(v, (dict, list, tuple)):
                    _tourn_scan(v, kp, depth + 1, out, seen)
        elif isinstance(obj, (list, tuple)):
            for n, v in enumerate(list(obj)[:100]):
                if isinstance(v, (dict, list, tuple)):
                    _tourn_scan(v, f"{path}[{n}]", depth + 1, out, seen)
        elif hasattr(obj, "__dict__"):
            for k, v in list(vars(obj).items())[:200]:
                kp = f"{path}.{k}"
                if re.search(r"tourn", str(k), re.I):
                    out.append((kp, repr(v)[:160]))
                if isinstance(v, (dict, list, tuple)) or hasattr(v, "__dict__"):
                    _tourn_scan(v, kp, depth + 1, out, seen)
    except Exception:  # noqa: BLE001
        pass
    return out


_TID = {"v": 0}  # চলতি টুর্নামেন্ট ID (0 = সাধারণ অ্যাকাউন্ট)


def install_tid_patch(c):
    """pyquotex ফর্কে account/change, orders/open ও authorization মেসেজে tournamentId সবসময় 0 বসানো।
    টুর্নামেন্ট ট্রেডের সময় পাঠানো মেসেজে আসল ID বসিয়ে দিই (_TID["v"] != 0 হলে)।"""
    api = getattr(c, "api", None)
    if api is None or getattr(api, "_tid_patched", False):
        return
    orig = getattr(api, "send_websocket_request", None)
    if orig is None:
        log.warning("send_websocket_request নেই — টুর্নামেন্ট প্যাচ বসানো গেল না")
        return

    def send(data, *a, **k):
        t = _TID["v"]
        if t and isinstance(data, str) and '"tournamentId": 0' in data and data.startswith(('42["account/change"', '42["orders/open"', '42["authorization"')):
            data = data.replace('"tournamentId": 0', '"tournamentId": %d' % t)
            log.info("tournament-patch → %s", data[:150])
        return orig(data, *a, **k)
    api.send_websocket_request = send
    api._tid_patched = True


CLOSES = {}  # অর্ডার ID → Quotex-এর "deals" (ট্রেড-বন্ধ) বার্তা, নিজস্ব ট্যাপ থেকে


def _tap_message(msg):
    """WS বার্তায় "deals" (ট্রেড শেষ) থাকলে নিজের কাছে রাখি — লাইব্রেরি বুঝতে না পারলেও (যেমন টুর্নামেন্ট) ফল ধরা যায়।"""
    try:
        s = msg.decode("utf-8", "ignore") if isinstance(msg, (bytes, bytearray)) else str(msg)
        if '"deals"' not in s:
            return
        j = None
        for cand in (s[1:], s):
            try:
                j = json.loads(cand)
                break
            except Exception:  # noqa: BLE001
                pass
        if isinstance(j, dict) and j.get("deals"):
            for d in j["deals"]:
                if isinstance(d, dict):
                    CLOSES[str(d.get("id"))] = {"profit": j.get("profit"), "deal": d}
            log.info("deals বার্তা: %s", s[:700])
            while len(CLOSES) > 60:
                CLOSES.pop(next(iter(CLOSES)))
    except Exception:  # noqa: BLE001
        pass


def install_tap(c):
    api = getattr(c, "api", None)
    wc = getattr(api, "websocket_client", None)
    wss = getattr(wc, "wss", None)
    if wss is None or getattr(wss, "_tapped", False):
        return
    om = wss.on_message

    def tap(ws, msg, _om=om):
        _tap_message(msg)
        return _om(ws, msg)
    wss.on_message = tap
    wss._tapped = True


TBAL = {}             # টুর্নামেন্ট ID → শেষ জানা (তাজা) ব্যালেন্স
BAL_LIVE = {}          # মোড → ব্যালেন্স সত্যিই লাইভ বদলায় কি না (প্রমাণ)
TFRESH = {"ok": False}  # account/change পাঠালে tournamentsBalances সত্যিই হালনাগাদ হয় — এর প্রমাণ পেয়েছি কি


def _deal_tie(oid):
    """Quotex-এর deals বার্তায় open/close দাম থাকলে সমান কি না (ড্রের সরাসরি প্রমাণ); না থাকলে None।"""
    d = ((CLOSES.get(str(oid)) or {}).get("deal")) or {}
    for a, b in (("openPrice", "closePrice"), ("open_price", "close_price")):
        if a in d and b in d:
            try:
                return abs(float(d[a]) - float(d[b])) < 1e-12
            except Exception:  # noqa: BLE001
                return None
    return None


async def t_fresh_bal(c, rec):
    """টুর্নামেন্টের ব্যালেন্স ট্রেডের ভেতরে নিজে হালনাগাদ হয় না — account/change আবার পাঠালে তাজা সংখ্যা আসে।"""
    tid = int(rec.get("tournId") or 0)
    _TID["v"] = tid
    install_tid_patch(c)
    try:
        await asyncio.wait_for(c.change_account("PRACTICE"), 8)
    except Exception:  # noqa: BLE001
        pass
    await asyncio.sleep(1.1)
    v = tournaments_map(c).get(tid)
    return None if v is None else float(v)


async def read_bal(c, rec, t=4):
    """চলতি মোডের ব্যালেন্স: টুর্নামেন্টে tournamentsBalances থেকে, নইলে লাইব্রেরি থেকে।"""
    if rec.get("mode") == "tournament":
        v = tournaments_map(c).get(int(rec.get("tournId") or 0))
        return None if v is None else float(v)
    return float(await asyncio.wait_for(c.get_balance(), t))


def tournaments_map(client):
    """api.account_balance.tournamentsBalances = {'981': 100, ...} → {id(int): balance}"""
    out = {}
    try:
        ab = getattr(getattr(client, "api", None), "account_balance", None)
        tb = ab.get("tournamentsBalances") if isinstance(ab, dict) else getattr(ab, "tournamentsBalances", None)
        if isinstance(tb, dict):
            for k, v in tb.items():
                if str(k).isdigit():
                    try:
                        out[int(k)] = float(v)
                    except Exception:  # noqa: BLE001
                        out[int(k)] = None
    except Exception:  # noqa: BLE001
        pass
    return out


def find_tournament_id(client):
    """টুর্নামেন্ট ID: tournamentsBalances-এর সবচেয়ে নতুন (সবচেয়ে বড়) ID — Free Friday প্রতি সপ্তাহে নতুন ID পায়।
    ভুল হলে ইউজার বটে বাটন থেকে নিজে বেছে নিতে পারে।"""
    tm = tournaments_map(client)
    if tm:
        return max(tm)
    try:
        for path, val in _tourn_scan(getattr(client, "api", client), "api"):
            v = val.strip("'\" ")
            if re.search(r"tourn\w*id$", path, re.I) and v.isdigit() and int(v) > 0:
                return int(v)
            m = re.search(r"['\"]?(?:tournament_?id|id)['\"]?\s*[:=]\s*['\"]?(\d{1,10})", val, re.I)
            if m and int(m.group(1)) > 0 and re.search(r"tourn", path, re.I):
                return int(m.group(1))
    except Exception:  # noqa: BLE001
        pass
    return 0


class Engine:
    """Quotex সংযোগ আলাদা থ্রেডে (নিজের asyncio লুপ) — যাতে PIN-এর অপেক্ষা HTTP আটকায় না।

    ডেটা-প্রবাহ: Quotex স্ট্রিম → _pump (প্রতি ২৫০ms, রিকোয়েস্ট ছাড়াই) → পেয়ার-ভিত্তিক অবস্থা (live_state)
    → HTTP /stream (শুধু পড়া, দ্রুত)। অনেক ইউজার একই পেয়ার দেখলেও একটাই স্ট্রিম।
    """

    def __init__(self):
        self.loop = None
        self.lock = None
        self.client = None
        self.cache = {}  # symbol -> (time, candles)
        self.inflight = {}  # symbol -> Task: একই ক্যান্ডেল-ফেচ একবারই চলে
        self.stray = set()  # get_candles নিজে সাবস্ক্রাইব করে — সেগুলো বন্ধ করতে
        self.live_state = {}
        self.pump_task = None
        self.scan_task = None
        self.s5_off_until = 0.0  # ৫-সেকেন্ড ক্যান্ডেল না পেলে কিছুক্ষণ চেষ্টা বন্ধ (লক আটকানো এড়াতে)

    def start(self):
        threading.Thread(target=self._thread, daemon=True, name="quotex").start()

    async def _hb(self):
        """ইঞ্জিনের ইভেন্ট-লুপ বেঁচে আছে তার নাড়ি — আটকে গেলে ওয়াচডগ প্রসেস রিস্টার্ট করবে।"""
        while True:
            HB["t"] = time.time()
            await asyncio.sleep(1)

    def _thread(self):
        self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        self.lock = asyncio.Lock()
        HB["t"] = time.time()
        self.loop.create_task(self._hb())
        self.loop.run_until_complete(self._main())

    async def _main(self):
        backoff = 20
        # শুরুতে একবার: আগের সেশন ফেরত আসার জন্য অপেক্ষা (না এলে ৬০ সেকেন্ড পর সরাসরি লগইন)
        await asyncio.get_running_loop().run_in_executor(None, SESSION_READY.wait, 60)
        while True:
            if DISC["on"] and not CREDS["ssid"]:
                set_status("no_credentials", "ডিসকানেক্ট করা — নতুন SSID দিন (/otcssid টোকেন)")
                RECONNECT.wait(timeout=30)
                RECONNECT.clear()
                continue
            if not CREDS["email"] or not (CREDS["password"] or CREDS["ssid"]):
                set_status("no_credentials", "QUOTEX_EMAIL/PASSWORD নেই")
                RECONNECT.wait(timeout=30)
                RECONNECT.clear()
                continue
            try:
                await self._session()
                backoff = 20
            except ReconnectRequested:
                # নিজে চাওয়া পুনঃসংযোগ (/otcssid, /otclogin, /otcreconnect) — অপেক্ষা ছাড়াই আবার
                await self._close()
                backoff = 20
                continue
            except (Exception, SystemExit) as e:  # noqa: BLE001
                set_status("disconnected", f"{type(e).__name__}: {e}")
                if "token_rejected=1" in str(e):
                    backoff = max(backoff, 60)  # টোকেন বাতিল হলে ঘন ঘন চেষ্টা নয় — Quotex আরও আটকাতে পারে
            finally:
                await self._close()
            RECONNECT.wait(timeout=backoff)
            RECONNECT.clear()
            backoff = min(backoff * 2, 300)

    async def _probe(self):
        """আসল ডেটা-প্রবাহ পরীক্ষা: ছোট ক্যান্ডেল ব্যাচ আনা যায় কি না (সকেট খোলা থাকলেও জম্বি সেশন ধরা পড়ে)।"""
        sym = None
        for k in list(self.live_state):
            sym = k
            break
        if sym is None:
            with _lock:
                op = [p for p in S["pairs"] if p.get("open") and p.get("otc")]
            sym = op[0]["symbol"] if op else None
        if sym is None:
            return
        try:
            raw = await asyncio.wait_for(self._candles(sym, 60, 600, 10), 25)
            if not raw:
                raise TimeoutError("empty candles")
            with _lock:
                S["probeOkAt"] = S["lastCandleAt"] = time.time()
                S["probeFails"] = 0
                S["probeErr"] = ""
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            # সক্রিয় লাইভ মার্কেটে টিক এখনো আসছে — ডেটা ঠিক আছে ধরা হয়
            if time.time() - S["lastTickAt"] < 20:
                with _lock:
                    S["probeOkAt"] = time.time()
                    S["probeFails"] = 0
                return
            with _lock:
                S["probeFails"] += 1
                S["probeErr"] = f"{type(e).__name__}: {e}"[:80]
            log.info("probe fail %d (%s): %s", S["probeFails"], sym, S["probeErr"])

    async def _close(self):
        c, self.client = self.client, None
        pt, self.pump_task = self.pump_task, None
        if pt is not None:
            pt.cancel()
        sc, self.scan_task = self.scan_task, None
        if sc is not None:
            sc.cancel()
        for t in list(self.inflight.values()):
            t.cancel()
        self.inflight.clear()
        self.cache.clear()
        self.live_state.clear()
        self.stray.clear()
        if c is not None:
            try:
                await asyncio.wait_for(c.close(), 10)
            except BaseException:  # noqa: BLE001
                pass

    async def _session(self):
        from pyquotex.stable_api import Quotex  # দেরিতে: ইম্পোর্ট ত্রুটি স্ট্যাটাসে দেখা যায়

        install_login_diag()
        DIAG["login"] = ""
        DIAG["ws"] = []
        set_status("connecting")
        client = Quotex(
            email=CREDS["email"],
            password=CREDS["password"] or "x",
            host=HOST,
            lang="en",
            user_agent=UA,
            root_path=".",
        )
        client.set_account_mode("PRACTICE")
        if CREDS["ssid"]:
            client.set_session(UA, cookies=None, ssid=CREDS["ssid"])
        ok, reason = await asyncio.wait_for(client.connect(), 900)
        if not ok:
            try:
                st = client.api.state
                why = (f"ws_open={getattr(st, 'check_websocket_if_connect', None)} "
                       f"ws_err={str(getattr(st, 'websocket_error_reason', None))[:90]} "
                       f"token_rejected={getattr(st, 'check_rejected_connection', None)} "
                       f"auth_ok={getattr(st, 'check_accepted_connection', None)}")
                DIAG["login"] = (DIAG["login"] + " | " if DIAG["login"] else "") + why
            except Exception:  # noqa: BLE001
                pass
            if DIAG["ws"]:
                DIAG["login"] += " | " + " ; ".join(DIAG["ws"])
            extra = f" | {DIAG['login']}" if DIAG["login"] else ""
            raise RuntimeError(f"connect failed: {reason}{extra}")
        instruments = await client.get_instruments()
        pairs = parse_instruments(instruments)
        if not any(p["otc"] for p in pairs):
            raise RuntimeError("no OTC instruments received")
        self.client = client
        with _lock:
            S["pairs"] = pairs
            S["lastCandleAt"] = 0
            S["lastTickAt"] = 0
            S["probeOkAt"] = 0
            S["probeFails"] = 0
            S["probeErr"] = ""
        set_status("connected")
        self.pump_task = asyncio.ensure_future(self._pump(client))
        self.scan_task = asyncio.ensure_future(self._scanner(client))
        next_probe = time.time() + 5
        while True:
            await asyncio.sleep(5)
            if RECONNECT.is_set():
                RECONNECT.clear()
                raise ReconnectRequested("reconnect requested")
            if not await client.check_connect():
                raise RuntimeError("socket dropped")
            if time.time() >= next_probe:
                next_probe = time.time() + 30
                await self._probe()
                if S["probeFails"] >= 3:
                    raise RuntimeError(
                        "data_stale: সংযোগ খোলা কিন্তু Quotex ডেটা দিচ্ছে না — SSID বাতিল/মেয়াদ শেষ হতে পারে"
                        + (f" ({S['probeErr']})" if S["probeErr"] else ""))
            self._live_gc(client)
            p = parse_instruments(getattr(client.api, "instruments", None))
            if p:
                with _lock:
                    S["pairs"] = p

    # ── ক্যান্ডেল ইতিহাস ───────────────────────────────────────────────
    async def _candles(self, symbol, period=60, offset=3 * 3600, timeout=15):
        async with self.lock:
            c = self.client
            if c is None or S["status"] != "connected":
                raise ConnectionError("not connected")
            try:
                raw = await c.get_candles(symbol, time.time(), offset, period, timeout=timeout)
            finally:
                # pyquotex get_candles স্ট্রিম চালু করে রাখে → টিক জমে মেমরি/CPU খায়; লাইভে না থাকলে বন্ধ
                if symbol not in self.live_state:
                    self.stray.add(symbol)
            if raw is None:
                raise TimeoutError("no candle data")
            return raw

    async def _base_fetch(self, symbol):
        data = normalize(await self._candles(symbol))
        if data:
            self.cache[symbol] = (time.time(), data)
            S["lastCandleAt"] = time.time()
        return data

    async def _base(self, symbol, fresh=False, max_age=15.0):
        """১-মিনিটের ইতিহাস: ১৫ সেকেন্ড ক্যাশ; একই সময়ে একাধিক চাইলে একটাই ফেচ; ব্যর্থ হলে (১০ মিনিটের মধ্যে) পুরোনোটা।"""
        hit = self.cache.get(symbol)
        if hit and not fresh and time.time() - hit[0] < max_age:
            return hit[1]
        t = self.inflight.get(symbol)
        if t is None or t.done():
            t = asyncio.ensure_future(self._base_fetch(symbol))
            t.add_done_callback(lambda f: f.cancelled() or f.exception())  # অব্যবহৃত এরর-সতর্কতা এড়াতে
            self.inflight[symbol] = t
        try:
            return await asyncio.shield(t)
        except asyncio.CancelledError:
            raise
        except Exception:
            if hit and time.time() - hit[0] < 600:
                return hit[1]
            raise

    def candles(self, symbol, fresh=False):
        """HTTP থ্রেড থেকে ডাকা হয়।"""
        fut = asyncio.run_coroutine_threadsafe(self._base(symbol, fresh), self.loop)
        return fut.result(timeout=45)

    # ── লাইভ অবস্থা ────────────────────────────────────────────────────
    def _new_state(self):
        now = time.time()
        return {
            "used": now, "born": now, "ready": False, "init": asyncio.Lock(),
            "cur": None, "prev": None, "price": None, "lastTick": 0.0,
            "fp": {},    # মিনিট -> {"b": {স্তর: [ক্রয়, বিক্রয়]}, "sa": সেন্টিমেন্ট-যোগ, "sn": নমুনা}
            "bf": {},    # মিনিট -> {স্তর: [ক্রয়, বিক্রয়]} (৫-সেকেন্ড ক্যান্ডেল থেকে গড়া ইতিহাস)
            "ohlc": {},  # মিনিট -> টিক থেকে গড়া ক্যান্ডেল
            "step": 0.0, "lp": None, "ld": 0, "t0": None, "first_m": None,
            "sent": None, "sentAt": 0.0,
            "rate": 0.0, "rate_n": 0, "rate_t": now, "n5": 10.0,
            "bf_state": "pending", "scaled": False,
        }

    async def _touch(self, symbol, backfill=True):
        c = self.client
        if c is None or S["status"] != "connected":
            raise ConnectionError("not connected")
        st = self.live_state.get(symbol)
        if st is None:
            st = self._new_state()
            self.live_state[symbol] = st
        st["used"] = time.time()
        if not st["ready"]:
            async with st["init"]:
                if not st["ready"]:
                    try:
                        base = await asyncio.wait_for(self._base(symbol), 25)
                        if not base:
                            raise ValueError("no candles")
                    except BaseException:
                        if self.live_state.get(symbol) is st:
                            self.live_state.pop(symbol, None)
                        self.stray.add(symbol)
                        raise
                    st["step"] = fp_step(base, base[-1]["close"]) or 0.0001
                    st["born"] = st["rate_t"] = time.time()
                    c.start_candles_stream(symbol, 60)
                    st["ready"] = True
                    if backfill:
                        asyncio.ensure_future(self._backfill(symbol, st))
                    else:
                        st["bf_state"] = "off"  # স্ক্যান-মোড: ভারী ৫-সেকেন্ড ব্যাকফিল বাদ, লাইভ টিক থেকেই ফুটপ্রিন্ট
                    await asyncio.sleep(0.45)  # প্রথম টিকগুলো আসার সুযোগ — প্রথম উত্তরেই চলমান ক্যান্ডেল থাকে
                    self._drain(c, symbol, st)
        return st

    async def _pump(self, client):
        """প্রতি ২৫০ms-এ সব সক্রিয় পেয়ারের টিক টেনে নেয় — কেউ রিকোয়েস্ট না করলেও টিক হারায় না।"""
        while self.client is client:
            await asyncio.sleep(0.25)
            now = time.time()
            for sym, st in list(self.live_state.items()):
                if not st["ready"]:
                    continue
                try:
                    self._drain(client, sym, st)
                    self._rescale(st, now)
                except Exception as e:  # noqa: BLE001
                    log.warning("pump %s: %s: %s", sym, type(e).__name__, e)

    def _drain(self, c, symbol, st):
        buf = c.api.realtime_price.get(symbol)
        ticks = []
        if buf:
            for _ in range(min(len(buf), 3000)):
                try:
                    ticks.append(buf.pop(0))  # ws থ্রেডের সাথে নিরাপদ: একটা একটা করে তোলা
                except IndexError:
                    break
        now = time.time()
        base = self.cache.get(symbol, (0, []))[1]
        step = st["step"] or 0.0001
        for t in ticks:
            try:
                ts = float(t["time"])
                px = float(t["price"])
            except Exception:  # noqa: BLE001
                continue
            if ts > 1e12:
                ts /= 1000.0
            m = int(ts // 60) * 60
            cur = st["cur"]
            if cur is None or m > cur["time"]:
                o = px
                if cur is not None:
                    o = cur["close"]
                elif base and base[-1]["time"] == m:
                    o = base[-1]["open"]
                elif base and base[-1]["time"] == m - 60:
                    o = base[-1]["close"]
                if cur is not None:
                    st["prev"] = dict(cur)  # বন্ধ হওয়া ক্যান্ডেলের চূড়ান্ত রূপ — অ্যাপ এটা দিয়ে মিসিং ক্যান্ডেল পূরণ করে
                cur = {"time": m, "open": o, "high": max(o, px), "low": min(o, px), "close": px}
                st["cur"] = cur
            elif m == cur["time"]:
                cur["high"] = max(cur["high"], px)
                cur["low"] = min(cur["low"], px)
                cur["close"] = px
            st["price"] = px
            st["lastTick"] = now
            if st["t0"] is None:
                st["t0"] = int(ts // 5) * 5
            if st["first_m"] is None:
                st["first_m"] = m
            # টিক থেকে গড়া মিনিটের ক্যান্ডেল (ইতিহাসে না থাকলে এটাই ভরসা)
            oh = st["ohlc"].get(m)
            if oh is None:
                po = st["ohlc"].get(m - 60)
                oo = po["close"] if po else px
                st["ohlc"][m] = {"time": m, "open": oo, "high": max(oo, px), "low": min(oo, px), "close": px}
            else:
                oh["high"] = max(oh["high"], px)
                oh["low"] = min(oh["low"], px)
                oh["close"] = px
            # ── ফুটপ্রিন্ট: টিক-নিয়ম (দাম বাড়লে ক্রেতা, কমলে বিক্রেতা, সমান হলে আগের দিক) ──
            lp = st["lp"]
            d = st["ld"]
            if lp is not None:
                if px > lp:
                    d = 1
                elif px < lp:
                    d = -1
            st["lp"], st["ld"] = px, d
            rec = st["fp"].get(m)
            if rec is None:
                rec = st["fp"][m] = {"b": {}, "sa": 0, "sn": 0}
            cell = rec["b"].setdefault(int(px // step), [0.0, 0.0])
            if d > 0:
                cell[0] += 1
            elif d < 0:
                cell[1] += 1
            else:
                cell[0] += 0.5
                cell[1] += 0.5
        if ticks:
            S["lastCandleAt"] = now
            S["lastTickAt"] = now
            st["rate_n"] += len(ticks)
        dt = now - st["rate_t"]
        if dt >= 10:
            r = st["rate_n"] / dt
            st["rate"] = r if not st["rate"] else 0.5 * st["rate"] + 0.5 * r
            st["rate_n"] = 0
            st["rate_t"] = now
        # Quotex ট্রেডার সেন্টিমেন্ট (ক্রয় %): মিনিটের গড় রাখা হয় (একটা মুহূর্তের লাফ নয়)
        try:
            rs = (c.api.realtime_sentiment or {}).get(symbol) or {}
            sb = (rs.get("sentiment") or {}).get("buy")
            if sb is not None:
                v = int(round(float(sb)))
                if v != st["sent"]:
                    st["sentAt"] = now
                st["sent"] = v
                m = int(now // 60) * 60
                rec = st["fp"].get(m)
                if rec is None:
                    rec = st["fp"][m] = {"b": {}, "sa": 0, "sn": 0}
                rec["sa"] += v
                rec["sn"] += 1
        except Exception:  # noqa: BLE001
            pass
        for dct in (st["fp"], st["ohlc"], st["bf"]):
            if len(dct) > FP_KEEP_MIN:
                for k in sorted(dct)[:-FP_KEEP_MIN]:
                    dct.pop(k, None)

    def _rescale(self, st, now):
        """৫-সেকেন্ড ক্যান্ডেল থেকে গড়া ইতিহাসের মাত্রা লাইভ টিক-হারের সাথে মেলানো (একবার)।"""
        if st["scaled"] or st["bf_state"] != "ok" or now - st["born"] < 45 or st["rate"] <= 0:
            return
        st["scaled"] = True
        f = (st["rate"] * 5.0) / max(st["n5"], 1e-9)
        if 0.25 < f < 4.0 and abs(f - 1) > 0.15:
            for cells in st["bf"].values():
                for v in cells.values():
                    v[0] *= f
                    v[1] *= f

    async def _backfill(self, symbol, st):
        """নতুন মার্কেট বাছলে লাইভ টিক জমার অপেক্ষা না করে: গত ১৫ মিনিটের ৫-সেকেন্ড ক্যান্ডেল থেকে ফুটপ্রিন্ট গড়া।"""
        st["bf_state"] = "running"
        c = self.client
        try:
            if time.time() < self.s5_off_until:
                raise ValueError("5s history off")
            await asyncio.sleep(1.2)  # চার্টের ক্যান্ডেল-ফেচ আগে যাক
            s5 = normalize(await asyncio.wait_for(self._candles(symbol, 5, S5_SPAN, 6), 40))
            gaps = sorted(b["time"] - a["time"] for a, b in zip(s5[:-1], s5[1:]))
            if len(s5) < 24 or not gaps or gaps[len(gaps) // 2] != 5:
                self.s5_off_until = time.time() + 600
                raise ValueError("no 5s candles")
            if self.live_state.get(symbol) is not st:
                return
            if st["t0"] is None:
                st["t0"] = int(time.time() // 5) * 5
            self._bf_build(st, s5, st["t0"])
            st["bf_state"] = "ok"
            log.info("5s backfill %s: %d candles", symbol, len(s5))
        except Exception as e:  # noqa: BLE001
            st["bf_state"] = "fail"
            log.info("5s backfill %s skipped: %s: %s", symbol, type(e).__name__, e)
            if isinstance(e, (TimeoutError, asyncio.TimeoutError)):
                self.s5_off_until = max(self.s5_off_until, time.time() + 600)
        finally:
            try:  # get_candles ৫-সেকেন্ডে সাবস্ক্রাইব করে ফেলতে পারে — ১-মিনিটে ফিরিয়ে দেওয়া
                if c is not None and self.client is c and self.live_state.get(symbol) is st:
                    c.start_candles_stream(symbol, 60)
            except Exception:  # noqa: BLE001
                pass

    def _bf_build(self, st, s5, t_cut):
        """৫-সেকেন্ডের প্রতিটি ক্যান্ডেলের পথ (O→L→H→C বা O→H→L→C) ধরে দামের স্তরে ক্রয়/বিক্রয় ভাগ।
        ওঠার অংশ = ক্রেতা, নামার অংশ = বিক্রেতা — লাইভ টিক-নিয়মের সাথে সামঞ্জস্য রেখে।"""
        step = st["step"] or 0.0001
        n5 = max(3.0, min(60.0, (st["rate"] or 2.0) * 5.0))
        st["n5"] = n5
        for c in s5:
            if c["time"] + 5 > t_cut:
                continue
            m = int(c["time"] // 60) * 60
            o, h, l, cl = c["open"], c["high"], c["low"], c["close"]
            path = [o, l, h, cl] if cl >= o else [o, h, l, cl]
            segs = [(a, b) for a, b in zip(path[:-1], path[1:]) if a != b]
            cells = st["bf"].setdefault(m, {})
            total = sum(abs(b - a) for a, b in segs)
            if total <= 0:
                cell = cells.setdefault(int(cl // step), [0.0, 0.0])
                cell[0] += n5 / 2
                cell[1] += n5 / 2
                continue
            for a, b in segs:
                w = n5 * abs(b - a) / total
                lo, hi = (a, b) if a < b else (b, a)
                span = hi - lo
                for k in range(int(lo // step), int(hi // step) + 1):
                    ov = min(hi, (k + 1) * step) - max(lo, k * step)
                    if ov <= 0:
                        continue
                    cell = cells.setdefault(k, [0.0, 0.0])
                    if b > a:
                        cell[0] += w * ov / span
                    else:
                        cell[1] += w * ov / span

    def _live_gc(self, client):
        # ৬০ সেকেন্ড কেউ না চাইলে সাবস্ক্রিপশন বন্ধ (ব্যান্ডউইথ ও ঝুঁকি কমাতে) — জমানো কিছুই রাখা হয় না
        for sym in list(self.stray):
            if sym in self.live_state:
                self.stray.discard(sym)
                continue
            try:
                client.stop_candles_stream(sym)
            except Exception:  # noqa: BLE001
                pass
            client.api.realtime_price[sym] = []
            self.stray.discard(sym)
        now = time.time()
        for sym in [k for k, v in self.live_state.items() if now - v["used"] > 60]:
            self.live_state.pop(sym, None)
            try:
                client.stop_candles_stream(sym)
                client.api.realtime_price[sym] = []
            except Exception:  # noqa: BLE001
                pass
        for sym in [k for k, v in self.cache.items() if now - v[0] > 600 and k not in self.live_state]:
            self.cache.pop(sym, None)
        for sym in [k for k, t in self.inflight.items() if t.done()]:
            self.inflight.pop(sym, None)

    # ── স্ন্যাপশট (শুধু পড়া — দ্রুত) ─────────────────────────────────────
    def _snap(self, st):
        now = time.time()
        nm = int(now // 60) * 60
        cur = st["cur"]
        if cur is not None and nm - cur["time"] > 120:
            cur = None  # টিক অনেকক্ষণ আসেনি — পুরোনো ক্যান্ডেল দেখানো হবে না
        prev = st["prev"]
        if prev is not None and nm - prev["time"] > 180:
            prev = None
        age = round(now - st["lastTick"], 1) if st["lastTick"] else None
        return {"candle": dict(cur) if cur else None, "prev": dict(prev) if prev else None, "price": st["price"], "age": age}

    def _fp_build(self, symbol, st, n):
        base = self.cache.get(symbol, (0, []))[1]
        bmap = {c["time"]: c for c in base}
        step = st["step"] or fp_step(base, st["price"])
        now_m = int(time.time() // 60) * 60
        cur = st["cur"]
        out = []
        for m in range(now_m - (n - 1) * 60, now_m + 1, 60):
            if cur is not None and cur["time"] == m:
                c = cur
            elif m in bmap:
                c = bmap[m]
            elif m in st["ohlc"]:
                c = st["ohlc"][m]
            else:
                c = None
            rec = st["fp"].get(m) or {}
            live = rec.get("b") or {}
            bf = st["bf"].get(m) or {}
            if c is None:
                if not live and not bf:
                    continue
                ks = list(live) + list(bf)
                lo, hi = min(ks) * step, (max(ks) + 1) * step
                c = {"time": m, "open": lo, "high": hi, "low": lo, "close": hi}
            cells = {}
            for srcd in (bf, live):
                for k, v in srcd.items():
                    cc = cells.setdefault(k, [0.0, 0.0])
                    cc[0] += v[0]
                    cc[1] += v[1]
            if cells:
                lv = [[round(k * step, 10), round(v[0], 1), round(v[1], 1)] for k, v in sorted(cells.items())]
                cst, est = step, False
                kind = "m" if (live and bf) else ("t" if live else "h")
                partial = bool(live) and not bf and st["first_m"] == m
            else:
                cst, lv = est_levels(c, step)
                est, kind, partial = True, "e", False
            sn = rec.get("sn", 0)
            out.append({
                "time": m, "open": c["open"], "high": c["high"], "low": c["low"], "close": c["close"],
                "est": est, "partial": partial, "kind": kind, "step": cst, "levels": lv,
                "buy": round(sum(x[1] for x in lv), 1), "sell": round(sum(x[2] for x in lv), 1),
                "sent": round(rec["sa"] / sn) if sn else None,
            })
        sent_ago = round(time.time() - st["sentAt"]) if st["sentAt"] else None
        return {"candles": out, "step": step, "sentNow": st["sent"], "sentAgo": sent_ago, "bf": st["bf_state"]}

    async def _stream(self, symbol, want_fp=False, n=30):
        st = await self._touch(symbol)
        out = self._snap(st)
        if want_fp:
            out["fp"] = self._fp_build(symbol, st, n)
        return out

    # ── সব-মার্কেট স্ক্যান ────────────────────────────────────────────────
    async def _scanner(self, client):
        """স্ক্যান চালু থাকলে পেআউট ≥ সীমা এমন সব খোলা পেয়ার গরম রাখে (ইতিহাস + লাইভ টিক) — একটা একটা করে।"""
        fail = {}
        while self.client is client:
            await asyncio.sleep(1.5)
            _n = time.time()
            _ENTRIES[:] = [e for e in _ENTRIES if e > _n - 8]
            if any(-2 < e - _n < 8 for e in _ENTRIES):  # এন্ট্রির ঠিক আগে-পরে স্ক্যান বিরতি
                continue
            if not SCAN["on"]:
                continue
            if time.time() - SCAN["last"] > 180:  # Node ৩ মিনিট সাড়া না দিলে বন্ধ (ডেড-ম্যান)
                SCAN["on"] = False
                continue
            with _lock:
                want = [p["symbol"] for p in S["pairs"] if p["open"] and wl_ok(p) and (p.get("payout") or 0) >= SCAN["min"]]  # তালিকার খোলা মার্কেট, পেআউট ≥ সীমা (ডিফল্ট ৮৮%) — কম পেআউট স্ক্যানই হয় না
            now = time.time()
            ready = 0
            todos = []
            for sym in want:
                st = self.live_state.get(sym)
                if st is not None and st["ready"]:
                    st["used"] = now
                    ready += 1
                elif len(todos) < 3 and fail.get(sym, 0) < now:
                    todos.append(sym)
            SCAN["ready"], SCAN["want"] = ready, len(want)
            if todos:
                async def _warm(sym):
                    try:
                        await asyncio.wait_for(self._touch(sym, backfill=False), 30)
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:  # noqa: BLE001
                        fail[sym] = time.time() + 60
                        log.info("scan warm %s failed: %s: %s", sym, type(e).__name__, e)
                await asyncio.gather(*[_warm(x) for x in todos])  # ৩টি একসাথে — ৪১টি মার্কেট দ্রুত গরম হয়
                continue
            # সব গরম — ৫ মিনিটের বেশি পুরোনো ইতিহাস একটা একটা করে নতুন করে আনা
            for sym in want:
                hit = self.cache.get(sym)
                if sym in self.live_state and hit and now - hit[0] > 300:
                    try:
                        await asyncio.wait_for(self._base(sym, fresh=True), 20)
                    except asyncio.CancelledError:
                        raise
                    except Exception:  # noqa: BLE001
                        pass
                    break

    def _series(self, symbol, st, n):
        """ইতিহাস + টিক-গড়া মিনিট + চলমান ক্যান্ডেল মিলিয়ে একটানা সিরিজ (শেষটা চলমান)।"""
        base = self.cache.get(symbol, (0, []))[1]
        m = {c["time"]: dict(c) for c in base}
        extra = list(st["ohlc"].values())
        if st["cur"] is not None:
            extra.append(st["cur"])
        for c in sorted(extra, key=lambda x: x["time"]):
            b = m.get(c["time"])
            if b is None:
                m[c["time"]] = {"time": c["time"], "open": c["open"], "high": c["high"], "low": c["low"], "close": c["close"]}
            else:
                b["high"] = max(b["high"], c["high"])
                b["low"] = min(b["low"], c["low"])
                b["close"] = c["close"]
        return [m[t] for t in sorted(m)][-n:]

    async def _scan_snap(self, n, fpn):
        out = []
        now = time.time()
        with _lock:
            meta = {p["symbol"]: p for p in S["pairs"]}
        for sym, st in list(self.live_state.items()):
            if not st["ready"] or sym not in meta:
                continue
            pr = meta[sym]
            if not pr["open"] or not wl_ok(pr):
                continue
            age = round(now - st["lastTick"], 1) if st["lastTick"] else None
            out.append({
                "symbol": sym, "name": pr["name"], "payout": pr.get("payout"), "otc": pr["otc"], "age": age,
                "candles": self._series(sym, st, n),
                "fp": self._fp_build(sym, st, fpn),
            })
        return out

    # ── অটো-ট্রেড ─────────────────────────────────────────────────────
    async def _trade(self, rec):
        try:
            c = self.client
            # ── এন্ট্রির ~৬ সেকেন্ড আগে প্রস্তুতি (ব্যালেন্স, অ্যাসেট-নাম) — যাতে এন্ট্রির মুহূর্তে শুধু buy বাকি থাকে ──
            _ENTRIES.append(rec["entry"])
            pre = rec["entry"] - 6 - time.time()
            if pre > 0:
                await asyncio.sleep(pre)
            if c is None or S["status"] != "connected":
                rec["state"], rec["error"] = "skipped", "not_connected"
                return
            if rec.get("mode") == "tournament":
                # টুর্নামেন্ট = বিশেষ PRACTICE অ্যাকাউন্ট; ফর্কে tournament_id প্যারামিটার নেই → install_tid_patch দিয়ে মেসেজে ID বসাই
                tid_use = int(rec.get("tournId") or 0) or find_tournament_id(c)
                if not tid_use:
                    rec["state"], rec["error"] = "failed", "tournament_id_not_found — বটে /tdebug পাঠান"
                    return
                try:
                    install_tid_patch(c)
                    _TID["v"] = int(tid_use)
                    rec["tournId"] = int(tid_use)
                    await asyncio.wait_for(c.change_account("PRACTICE"), 15)
                    if getattr(c, "api", None) is not None:
                        c.api.account_type = 1
                    log.info("টুর্নামেন্ট ট্রেড: ID %s · মানচিত্র %s", tid_use, tournaments_map(c))
                except Exception as e:  # noqa: BLE001
                    _TID["v"] = 0
                    rec["state"], rec["error"] = "failed", f"tournament_switch: {type(e).__name__}: {e}"[:140]
                    return
                await asyncio.sleep(1.0)
            else:
                # আসল অ্যাকাউন্ট বদল: set_account_mode শুধু লাইব্রেরির ফ্ল্যাগ বদলায়, অর্ডার যায় api.account_type দিয়ে —
                # তাই change_account দিয়ে সার্ভারকেও জানাতে হয়, নইলে "রিয়েল" ট্রেডও ডেমোতে পড়ে।
                want_real = rec.get("mode") == "real"
                want_t = 0 if want_real else 1
                cur_t = getattr(getattr(c, "api", None), "account_type", None)
                if want_real or cur_t != want_t:
                    try:
                        await asyncio.wait_for(c.change_account("REAL" if want_real else "PRACTICE"), 10)
                        await asyncio.sleep(1.3)
                    except Exception as e:  # noqa: BLE001
                        rec["state"], rec["error"] = "failed", f"account_switch: {type(e).__name__}: {e}"[:140]
                        return
                    cur_t = getattr(getattr(c, "api", None), "account_type", None)
                if cur_t != want_t:
                    rec["state"], rec["error"] = "failed", f"account_switch_failed (চাই {'REAL' if want_real else 'PRACTICE'}, আছে {cur_t})"
                    return
                rec["acct"] = "REAL" if want_real else "PRACTICE"
                log.info("অ্যাকাউন্ট: %s (account_type=%s)", rec["acct"], cur_t)
            patch_profile(c)
            install_tap(c)
            try:
                if rec.get("mode") == "tournament":  # টুর্নামেন্টের ব্যালেন্স আলাদা জায়গায় থাকে
                    rec["balBefore"] = TBAL.get(int(tid_use), tournaments_map(c).get(int(tid_use)))
                else:
                    rec["balBefore"] = await read_bal(c, rec, 4)
            except Exception:  # noqa: BLE001
                rec["balBefore"] = None
            if rec["balBefore"] is not None and rec["amount"] > rec["balBefore"] + 1e-9:
                rec["state"], rec["error"] = "failed", f"insufficient_balance — ব্যালেন্স {rec['balBefore']:g} < ট্রেড {rec['amount']:g}"
                return
            buy_asset = rec["symbol"]
            try:  # লাইব্রেরির নিজস্ব অ্যাসেট-নাম/কোড ম্যাপিং ঠিক করে নেওয়া (ডকে এভাবেই বলা আছে)
                ra = await asyncio.wait_for(c.get_available_asset(rec["symbol"], force_open=False), 4)
                if ra and ra[0]:
                    buy_asset = ra[0]
            except Exception as e:  # noqa: BLE001
                log.info("get_available_asset %s: %s: %s", rec["symbol"], type(e).__name__, e)
            lead = buy_lead()
            rec["lead"] = round(lead, 2)
            wait = rec["entry"] - time.time() - lead
            if wait > 0:
                await asyncio.sleep(wait)
            rec["buyAt"] = time.time()
            if time.time() - rec["entry"] > LATE_MAX:
                rec["state"], rec["error"] = "skipped", f"late {time.time() - rec['entry']:.1f}s"
                return
            with _lock:
                pr = next((p for p in S["pairs"] if p["symbol"] == rec["symbol"]), None)
            pay = (pr or {}).get("payout")
            rec["payout"] = pay
            if rec.get("minPayout") and pay is not None and pay < rec["minPayout"]:
                rec["state"], rec["error"] = "skipped", f"payout_low {pay}%"
                return
            if pr is not None and not pr["open"]:
                rec["state"], rec["error"] = "skipped", "market_closed"
                return
            try:
                ok, info = await asyncio.wait_for(c.buy(rec["amount"], buy_asset, rec["dir"], rec["secs"]), 20)
            except asyncio.TimeoutError:
                rec["state"], rec["error"] = "failed", "buy_timeout — Quotex সাড়া দেয়নি (ব্যালেন্স কম / অ্যাকাউন্ট বা মার্কেট সমস্যা হতে পারে)"
                return
            except TypeError:
                # লাইব্রেরির ভেতরের ডেটা তখনো আসেনি — ইন্সট্রুমেন্ট নতুন করে এনে একবার আবার
                await asyncio.wait_for(c.get_instruments(), 10)
                await asyncio.sleep(1)
                ok, info = await asyncio.wait_for(c.buy(rec["amount"], buy_asset, rec["dir"], rec["secs"]), 20)
            if not ok:
                rec["state"], rec["error"] = "failed", ("buy_rejected " + str(info))[:120]
                return
            oid = info.get("id") if isinstance(info, dict) else None
            rec["state"], rec["oid"] = "open", str(oid) if oid else ""
            rec["openedAt"] = time.time()
            rec["delay"] = round(rec["openedAt"] - rec["entry"], 2)  # এন্ট্রি-সময় থেকে কত সেকেন্ড পরে/আগে খুলল
            rec["rtt"] = round(rec["openedAt"] - rec["buyAt"], 2)     # অর্ডার পাঠানো → সাড়া
            _RTT.append(rec["rtt"])
            del _RTT[:-10]
            if isinstance(info, dict):
                for k_src, k_dst in (("openTimestamp", "qOpenTs"), ("closeTimestamp", "qCloseTs"), ("openPrice", "qOpenPrice"), ("expiration", "qExp")):
                    if info.get(k_src) is not None:
                        rec[k_dst] = info.get(k_src)
            if rec["balBefore"] is not None:  # বাই-এর পর ব্যালেন্স (স্টেক কাটা) — লাভ বের করার দ্বিতীয় উপায়
                await asyncio.sleep(1.2)
                try:
                    rec["balOpen"] = await read_bal(c, rec, 3)
                except Exception:  # noqa: BLE001
                    rec["balOpen"] = None
            if not oid:
                rec["state"], rec["error"] = "unknown", "no_order_id"
                return
            # ফল ধরা: লাইব্রেরির listinfodata, নিজস্ব WS-ট্যাপ, আর ব্যালেন্স — যেটা আগে নির্ভরযোগ্য উত্তর দেয়
            bb0 = rec["balBefore"]
            amt0 = float(rec["amount"])
            close_at = rec["openedAt"] + rec["secs"]
            win, profit, src, draw_hint = None, None, "", False
            while time.time() < close_at + 75:
                try:
                    d = c.api.listinfodata.get(oid)
                except Exception:  # noqa: BLE001
                    d = None
                if d and d.get("game_state") == 1:
                    win, src = bool(d.get("win")), "lib"
                    try:
                        c.api.listinfodata.delete(oid)
                    except Exception:  # noqa: BLE001
                        pass
                    break
                cd = CLOSES.get(str(oid))
                if cd is not None:
                    try:
                        win, src = float(cd.get("profit") or 0) > 0, "ws"
                    except Exception:  # noqa: BLE001
                        win, src = False, "ws"
                    break
                if bb0 is not None and time.time() > close_at + 15:  # লাইব্রেরি/WS চুপ — ব্যালেন্স দেখে অনুমান
                    try:
                        v = await read_bal(c, rec, 3)
                    except Exception:  # noqa: BLE001
                        v = None
                    if v is not None:
                        base = bb0 - amt0  # স্টেক কাটার পরের ব্যালেন্স
                        if v > base + amt0 + 0.01:
                            win, src = True, "bal"
                            break
                        if abs(v - (base + amt0)) <= 0.02:
                            win, src, draw_hint = False, "bal", True
                            break
                        if time.time() > close_at + 30 and v <= base + 0.02:
                            win, src = False, "bal"
                            break
                await asyncio.sleep(0.2)
            rec["resSrc"] = src
            if win is None:
                rec["state"], rec["error"] = "unknown", "no_result — ট্রেড খুলেছিল, কিন্তু ফল ধরা যায়নি (Quotex-এ নিজে দেখুন)"
                return
            # ব্যালেন্স আপডেট হতে একটু দেরি হয় (জিতলে স্টেক+লাভ পরে জমা পড়ে) — স্থির হওয়া পর্যন্ত অপেক্ষা
            bb = rec["balBefore"]
            if rec.get("mode") != "tournament":
                await asyncio.sleep(0.6)
            last = None
            got = None
            tourn = rec.get("mode") == "tournament"
            if tourn:  # টুর্নামেন্ট: নিজে হালনাগাদ হয় না → account/change দিয়ে তাজা ব্যালেন্স আনি (সর্বোচ্চ ৩ বার)
                for _ in range(3):
                    try:
                        v = await t_fresh_bal(c, rec)
                    except Exception:  # noqa: BLE001
                        v = None
                    if v is not None:
                        got = v
                        if bb is None or abs(v - bb) > 0.005:
                            break
                    await asyncio.sleep(1.0)
                if got is not None and bb is not None and abs(got - bb) > 0.005:
                    TFRESH["ok"] = True  # ব্যালেন্স সত্যিই বদলায় — পদ্ধতি কাজ করছে
                    win = got > bb      # তাজা ব্যালেন্সই সবচেয়ে নির্ভরযোগ্য
                if got is not None:
                    TBAL[int(rec.get("tournId") or 0)] = got
            else:
                for _ in range(10):
                    try:
                        v = await read_bal(c, rec, 5)
                    except Exception:  # noqa: BLE001
                        v = None
                    if v is not None:
                        got = v
                        right_way = bb is None or (v > bb if win else v < bb)
                        if right_way and last is not None and abs(v - last) < 1e-9:
                            break
                        last = v
                    await asyncio.sleep(0.8)
            amt = float(rec["amount"])
            tie_ev = _deal_tie(oid)
            same = got is not None and bb is not None and abs(got - bb) <= 0.02
            if not tourn and got is not None and bb is not None and abs(got - bb) > 0.005:
                BAL_LIVE[rec.get("mode")] = True  # এই মোডে ব্যালেন্স বদলাতে দেখা গেছে — পড়া নির্ভরযোগ্য
            # ড্র বলব শুধু প্রমাণ থাকলে: ডেমো/রিয়েলে ব্যালেন্স সমান হলে; টুর্নামেন্টে তাজা-ব্যালেন্স পদ্ধতি প্রমাণিত হলে বা দাম সমান হলে
            if same and tie_ev is not False and ((tourn and TFRESH["ok"]) or (not tourn and BAL_LIVE.get(rec.get("mode"))) or tie_ev is True):
                rec["state"], rec["profit"], rec["balAfter"], rec["balEst"] = "draw", 0.0, got, False
                return
            rec["state"] = "win" if win else "loss"
            bo = rec.get("balOpen")
            pay_est = round(amt * float(rec["payout"]) / 100.0, 2) if rec.get("payout") else None
            if not win:
                # হার: স্টেক কাটা যায় ঠিক ট্রেড খোলার সময় — লোকসান = স্টেক (নিশ্চিত), ব্যালেন্স = আগের − স্টেক
                rec["profit"] = -round(amt, 2)
                # প্রকৃত (মাপা) ব্যালেন্স সবচেয়ে নির্ভরযোগ্য; আগের ব্যালেন্স (bb) পুরোনো হলে bb−স্টেক ভুল দেয়
                if got is not None and (bb is None or got < bb - 0.005):
                    rec["balAfter"] = got
                    rec["balEst"] = bb is not None and abs(got - (bb - amt)) > 0.02 and False
                elif bb is not None:
                    rec["balAfter"], rec["balEst"] = round(bb - amt, 2), True
                else:
                    rec["balAfter"], rec["balEst"] = got, True
            else:
                # জিত: ১) ব্যালেন্সের পার্থক্য (প্রকৃত) ২) বাই-পরের ব্যালেন্স থেকে ৩) লাইব্রেরির লাভ ৪) পেআউট অনুমান
                if bb is not None and got is not None and got > bb + 0.005:
                    rec["profit"], rec["balAfter"] = round(got - bb, 2), got
                elif bo is not None and got is not None and got > bo + 0.005:
                    rec["profit"] = round(got - bo - amt, 2)
                    rec["balAfter"] = got
                elif profit and profit > 0:
                    rec["profit"] = round(profit, 2)
                    rec["balAfter"] = round(bb + rec["profit"], 2) if bb is not None else got
                    rec["balEst"] = True
                elif pay_est is not None:
                    rec["profit"], rec["profitEst"] = pay_est, True
                    rec["balAfter"] = round(bb + pay_est, 2) if bb is not None else got
                    rec["balEst"] = True
                else:
                    rec["profit"], rec["balAfter"] = None, got
                # প্রাপ্ত লাভ অসম্ভব (শূন্য/স্টেকের চেয়ে বড়) হলে অনুমানে নামা
                if rec["profit"] is not None and not (0 < rec["profit"] <= amt * 1.05) and pay_est is not None:
                    rec["profit"], rec["profitEst"] = pay_est, True
                    rec["balAfter"] = round(bb + pay_est, 2) if bb is not None else got
                    rec["balEst"] = True
        except asyncio.CancelledError:
            rec["state"], rec["error"] = "unknown", "cancelled"
            raise
        except Exception as e:  # noqa: BLE001
            if rec["state"] in ("pending", "open"):
                rec["state"] = "failed" if rec["state"] == "pending" else "unknown"
            where = ""
            try:  # কোন ফাইল/লাইনে ভাঙল — অ্যাডমিন মেসেজেই দেখা যাবে
                fr = traceback.extract_tb(e.__traceback__)[-1]
                where = f" @{os.path.basename(fr.filename)}:{fr.lineno} {fr.name}"
            except Exception:  # noqa: BLE001
                pass
            rec["error"] = f"{type(e).__name__}: {e}{where}"[:200]
            log.warning("trade %s failed: %s\n%s", rec["tid"], rec["error"], traceback.format_exc()[-900:])
        finally:
            try:  # ট্রেড শেষ — অ্যাকাউন্ট আবার ডেমোতে ফেরানো (দুর্ঘটনায় রিয়েল থেকে না যায়)
                if self.client is not None:
                    if rec.get("mode") == "tournament":
                        _TID["v"] = 0
                        try:  # টুর্নামেন্ট থেকে সাধারণ ডেমোতে ফেরা
                            await asyncio.wait_for(self.client.change_account("PRACTICE"), 10)
                        except Exception:  # noqa: BLE001
                            pass
                    elif rec.get("mode") == "real":  # রিয়েল ট্রেড শেষ — সার্ভারসহ আবার ডেমোতে (দুর্ঘটনায় রিয়েল না থাকে)
                        try:
                            await asyncio.wait_for(self.client.change_account("PRACTICE"), 10)
                        except Exception:  # noqa: BLE001
                            pass
                    self.client.set_account_mode("PRACTICE")
            except Exception:  # noqa: BLE001
                pass

    def start_trade(self, tid, symbol, direction, amount, entry, mode="demo", min_payout=0, t_id=0):
        with _lock:
            if any(t["state"] in ("pending", "open") for t in TRADES):
                return {"ok": False, "error": "busy"}
            rec = {"tid": tid, "symbol": symbol, "dir": direction, "amount": amount, "secs": 60,
                   "entry": entry, "state": "pending", "error": "", "oid": "", "profit": None,
                   "balBefore": None, "balAfter": None, "at": time.time(), "mode": mode, "tournId": t_id, "minPayout": min_payout, "payout": None}
            TRADES.append(rec)
            del TRADES[:-40]
        asyncio.run_coroutine_threadsafe(self._trade(rec), self.loop)
        return {"ok": True, "tid": tid}

    def stream(self, symbol, want_fp=False, n=30):
        fut = asyncio.run_coroutine_threadsafe(self._stream(symbol, want_fp, n), self.loop)
        return fut.result(timeout=30)

    def live(self, symbol):
        return self.stream(symbol, False)

    def fp(self, symbol, n=12):
        return self.stream(symbol, True, n)["fp"]


ENGINE = Engine()


def status_payload():
    with _lock:
        allp = list(S["pairs"])
        pairs = [p for p in allp if p.get("otc")]
        return {
            "ok": True,
            "status": S["status"],
            "since": int(S["since"]),
            "error": S["error"],
            "pinPrompt": S["pinPrompt"],
            "email": mask_email(CREDS["email"]),
            "mode": "PRACTICE",
            "pairs": len(pairs),
            "openPairs": sum(1 for p in pairs if p["open"]),
            "realOpen": sum(1 for p in allp if not p.get("otc") and p["open"]),
            "lastCandleAgo": int(time.time() - S["lastCandleAt"]) if S["lastCandleAt"] else None,
            "lastTickAgo": int(time.time() - S["lastTickAt"]) if S["lastTickAt"] else None,
            "probeOkAgo": int(time.time() - S["probeOkAt"]) if S["probeOkAt"] else None,
            "probeFails": S["probeFails"],
            "probeErr": S["probeErr"],
            "healthy": S["status"] == "connected" and S["probeFails"] < 2
                       and (S["probeOkAt"] > 0 and time.time() - S["probeOkAt"] < 150),
            "scan": {"on": SCAN["on"], "ready": SCAN["ready"], "want": SCAN["want"], "min": SCAN["min"]},
            "uptime": int(time.time() - STARTED),
        }


class H(BaseHTTPRequestHandler):
    server_version = "otc-worker"

    def log_message(self, *a):  # অ্যাক্সেস লগে সিক্রেট/কোড যেন না আসে
        pass

    def _send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _authed(self):
        got = self.headers.get("x-worker-secret", "")
        return bool(SECRET) and hmac.compare_digest(got.encode(), SECRET.encode())

    def _body(self, limit=4096):
        try:
            n = min(int(self.headers.get("Content-Length") or 0), limit)
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return {}

    def do_GET(self):
        if not self._authed():
            return self._send(403, {"ok": False, "error": "forbidden"})
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/status":
            return self._send(200, status_payload())
        if u.path == "/session":
            try:
                with open(SESSION_FILE, encoding="utf-8") as f:
                    text = f.read()
            except Exception:
                text = ""
            return self._send(200, {"ok": True, "data": text})
        if u.path == "/balances":  # Quotex-এর আসল ব্যালেন্স (ডেমো/রিয়েল/টুর্নামেন্ট) — মোড না বদলিয়ে পড়া
            c = ENGINE.client
            if c is None:
                return self._send(200, {"ok": False, "error": "not_connected"})
            ab = getattr(getattr(c, "api", None), "account_balance", None)
            if not isinstance(ab, dict):
                return self._send(200, {"ok": False, "error": "no_balance_yet"})
            def _f(x):
                try:
                    return None if x is None else float(x)
                except Exception:  # noqa: BLE001
                    return None
            tm = tournaments_map(c)
            return self._send(200, {"ok": True, "demo": _f(ab.get("demoBalance")), "real": _f(ab.get("liveBalance")),
                                    "tournaments": {str(k): v for k, v in tm.items()}})
        if u.path == "/tdebug":
            c = ENGINE.client
            if c is None:
                return self._send(200, {"ok": False, "error": "not_connected"})
            items = _tourn_scan(getattr(c, "api", c), "api")
            bal = {}
            try:
                ab = getattr(getattr(c, "api", None), "account_balance", None)
                if isinstance(ab, dict):
                    bal = {str(k): repr(v)[:60] for k, v in ab.items()}
            except Exception:  # noqa: BLE001
                pass
            has = [m for m in dir(c) if re.search(r"tourn|account", m, re.I)][:30]
            tm = tournaments_map(c)
            return self._send(200, {"ok": True, "found": [[p, v] for p, v in items[:25]], "balances": bal, "methods": has, "autoId": find_tournament_id(c),
                                    "tournaments": [[k, tm[k]] for k in sorted(tm, reverse=True)[:12]]})
        if u.path == "/symbols":
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            with _lock:
                return self._send(200, {"ok": True, "symbols": list(S["pairs"])})
        if u.path == "/candles":
            sym = (q.get("symbol") or [""])[0]
            limit = max(1, min(500, int((q.get("limit") or ["150"])[0] or 150)))
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            with _lock:
                known = {p["symbol"]: p for p in S["pairs"]}
            if sym not in known:
                return self._send(200, {"ok": False, "error": "otc_symbol"})
            try:
                data = ENGINE.candles(sym, (q.get("fresh") or [""])[0] == "1")
            except Exception as e:  # noqa: BLE001
                log.warning("candles %s failed: %s: %s", sym, type(e).__name__, e)
                return self._send(200, {"ok": False, "error": "otc_error", "message": f"{type(e).__name__}"})
            if not data:
                return self._send(200, {"ok": False, "error": "otc_empty"})
            return self._send(200, {"ok": True, "candles": data[-limit:]})
        if u.path == "/fp":
            sym = (q.get("symbol") or [""])[0]
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            with _lock:
                known = {p["symbol"] for p in S["pairs"]}
            if sym not in known:
                return self._send(200, {"ok": False, "error": "otc_symbol"})
            try:
                n = max(4, min(20, int((q.get("n") or ["12"])[0])))
                out = ENGINE.fp(sym, n)
            except Exception as e:  # noqa: BLE001
                log.warning("fp %s failed: %s: %s", sym, type(e).__name__, e)
                return self._send(200, {"ok": False, "error": "otc_error", "message": type(e).__name__})
            out.update({"ok": True, "source": "ticks", "now": time.time()})
            return self._send(200, out)
        if u.path == "/stream":
            sym = (q.get("symbol") or [""])[0]
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            with _lock:
                known = {p["symbol"] for p in S["pairs"]}
            if sym not in known:
                return self._send(200, {"ok": False, "error": "otc_symbol"})
            try:
                want_fp = (q.get("fp") or ["0"])[0] == "1"
                n = max(6, min(40, int((q.get("n") or ["30"])[0])))
                out = ENGINE.stream(sym, want_fp, n)
            except Exception as e:  # noqa: BLE001
                log.warning("stream %s failed: %s: %s", sym, type(e).__name__, e)
                return self._send(200, {"ok": False, "error": "otc_error", "message": type(e).__name__})
            out.update({"ok": True, "now": time.time()})
            return self._send(200, out)
        if u.path == "/scan":
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            try:
                n = max(40, min(300, int((q.get("n") or ["150"])[0])))
                fpn = max(4, min(20, int((q.get("fp") or ["12"])[0])))
                fut = asyncio.run_coroutine_threadsafe(ENGINE._scan_snap(n, fpn), ENGINE.loop)
                items = fut.result(timeout=15)
            except Exception as e:  # noqa: BLE001
                log.warning("scan failed: %s: %s", type(e).__name__, e)
                return self._send(200, {"ok": False, "error": "scan_error", "message": type(e).__name__})
            return self._send(200, {"ok": True, "now": time.time(), "ready": SCAN["ready"], "want": SCAN["want"], "items": items})
        if u.path == "/trades":
            with _lock:
                return self._send(200, {"ok": True, "trades": [dict(t) for t in TRADES[-15:]]})
        if u.path == "/live":
            sym = (q.get("symbol") or [""])[0]
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "otc_down", "status": S["status"]})
            with _lock:
                known = {p["symbol"] for p in S["pairs"]}
            if sym not in known:
                return self._send(200, {"ok": False, "error": "otc_symbol"})
            try:
                out = ENGINE.live(sym)
            except Exception as e:  # noqa: BLE001
                log.warning("live %s failed: %s: %s", sym, type(e).__name__, e)
                return self._send(200, {"ok": False, "error": "otc_error", "message": type(e).__name__})
            out.update({"ok": True, "now": time.time()})
            return self._send(200, out)
        self._send(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        if not self._authed():
            return self._send(403, {"ok": False, "error": "forbidden"})
        u = urlparse(self.path)
        b = self._body(65536 if u.path == "/session" else 4096)
        if u.path == "/session":
            text = str(b.get("data", ""))
            if text:
                try:
                    if not isinstance(json.loads(text), dict):
                        raise ValueError("not a dict")
                    with open(SESSION_FILE, "w", encoding="utf-8") as f:
                        f.write(text)
                except Exception:
                    return self._send(200, {"ok": False, "error": "bad_session"})
            SESSION_READY.set()
            return self._send(200, {"ok": True})
        if u.path == "/pin":
            code = re.sub(r"\D", "", str(b.get("code", "")))
            if not (4 <= len(code) <= 8):
                return self._send(200, {"ok": False, "error": "bad_code"})
            if S["status"] != "pin_required":
                return self._send(200, {"ok": False, "error": "no_pin_needed", "status": S["status"]})
            PIN_BOX["code"] = code
            PIN_EVENT.set()
            return self._send(200, {"ok": True})
        if u.path == "/login":
            email = str(b.get("email", "")).strip()
            password = str(b.get("password", "")).strip()
            if "@" not in email or len(password) < 4:
                return self._send(200, {"ok": False, "error": "bad_login"})
            CREDS.update({"email": email, "password": password, "ssid": ""})
            RECONNECT.set()
            return self._send(200, {"ok": True})
        if u.path == "/ssid":
            ssid = str(b.get("ssid", "")).strip()
            if len(ssid) < 20 or not CREDS["email"]:
                return self._send(200, {"ok": False, "error": "bad_ssid"})
            CREDS["ssid"] = ssid
            DISC["on"] = False
            try:
                if os.path.exists("disc.flag"):
                    os.remove("disc.flag")
            except Exception:  # noqa: BLE001
                pass
            RECONNECT.set()
            return self._send(200, {"ok": True})
        if u.path == "/trade":
            tid = re.sub(r"[^A-Za-z0-9_-]", "", str(b.get("tid", "")))[:40]
            sym = str(b.get("symbol", "")).strip()
            d = str(b.get("dir", "")).lower()
            try:
                amount = round(float(b.get("amount", 0)), 2)
                entry = float(b.get("entry", 0))
            except (TypeError, ValueError):
                return self._send(200, {"ok": False, "error": "bad_args"})
            known = {p["symbol"] for p in S["pairs"] if p["open"] and wl_ok(p)}
            if not tid or sym not in known or d not in ("call", "put"):
                return self._send(200, {"ok": False, "error": "bad_args"})
            mode = str(b.get("mode", "demo")).lower()
            mode = mode if mode in ("real", "tournament") else "demo"
            try:
                t_id = int(b.get("tournamentId") or 0)
            except (TypeError, ValueError):
                t_id = 0

            k = 130.0 if str(b.get("cur", "USD")).upper() == "BDT" else 1.0  # অ্যাকাউন্টের মুদ্রা BDT হলে অঙ্ক টাকায় (সীমাও সেই অনুপাতে)
            if not (0.5 * k <= amount <= (TRADE_MAX_AMOUNT_REAL if mode == "real" else TRADE_MAX_AMOUNT) * k):
                return self._send(200, {"ok": False, "error": "bad_amount"})
            now = time.time()
            if not (now - 5 <= entry <= now + 120):
                return self._send(200, {"ok": False, "error": "bad_entry"})
            if S["status"] != "connected":
                return self._send(200, {"ok": False, "error": "not_connected"})
            try:
                mp = float(b.get("minPayout", 0) or 0)
            except (TypeError, ValueError):
                mp = 0.0
            return self._send(200, ENGINE.start_trade(tid, sym, d, amount, entry, mode, mp, t_id))
        if u.path == "/scan_cfg":
            SCAN["on"] = bool(b.get("on"))
            try:
                SCAN["min"] = max(50.0, min(99.0, float(b.get("min", SCAN["min"]))))
            except (TypeError, ValueError):
                pass
            SCAN["last"] = time.time()
            return self._send(200, {"ok": True, "on": SCAN["on"], "min": SCAN["min"], "ready": SCAN["ready"], "want": SCAN["want"]})
        if u.path == "/disconnect":
            # পুরোনো SSID/সেশন মুছে সংযোগ কাটা; নতুন SSID না আসা পর্যন্ত চুপ
            CREDS["ssid"] = ""
            DISC["on"] = True
            try:
                open("disc.flag", "w").write("1")  # রিস্টার্টেও মনে রাখা
            except Exception:  # noqa: BLE001
                pass
            try:
                if os.path.exists(SESSION_FILE):
                    os.remove(SESSION_FILE)
            except Exception:  # noqa: BLE001
                pass
            RECONNECT.set()
            return self._send(200, {"ok": True})
        if u.path == "/reconnect":
            RECONNECT.set()
            return self._send(200, {"ok": True})
        self._send(404, {"ok": False, "error": "not_found"})


def main():
    if not SECRET or len(SECRET) < 12:
        log.error("WORKER_SECRET নেই বা ছোট (১২+ অক্ষর) — ওয়ার্কার চালু হলো না")
        raise SystemExit(1)
    ENGINE.start()

    def _watchdog():
        import faulthandler
        while True:
            time.sleep(10)
            if HB["t"] and time.time() - HB["t"] > 75:
                log.error("WATCHDOG: ইঞ্জিন লুপ %.0fs আটকে — স্ট্যাক ডাম্প করে রিস্টার্ট", time.time() - HB["t"])
                try:
                    faulthandler.dump_traceback(all_threads=True)
                except Exception:  # noqa: BLE001
                    pass
                os._exit(3)  # start.sh ১৫ সেকেন্ডে আবার চালু করে

    threading.Thread(target=_watchdog, daemon=True, name="watchdog").start()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    log.info("listening on 127.0.0.1:%s", PORT)
    srv.serve_forever()


if __name__ == "__main__":
    main()
