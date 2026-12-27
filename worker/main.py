# FILE: main.py
# PATH: worker/main.py
#
# Quotex OTC ওয়ার্কার — একটি Quotex অ্যাকাউন্টে লগইন করে OTC ক্যান্ডেল/পেয়ার তালিকা দেয়।
# শুধু 127.0.0.1-এ শোনে (বাইরে থেকে কেউ ঢুকতে পারে না); Node সার্ভার x-worker-secret দিয়ে ডাকে।
# কোনো ট্রেড করে না — শুধু ডেটা পড়ে। ডেমো (PRACTICE) মোডে চলে।
#
# ENV: WORKER_SECRET (আবশ্যক), QUOTEX_EMAIL, QUOTEX_PASSWORD, QUOTEX_SSID (ঐচ্ছিক),
#      QUOTEX_HOST (ডিফল্ট qxbroker.com), WORKER_PORT (ডিফল্ট 8001)

import asyncio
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
}
CREDS = {
    "email": os.getenv("QUOTEX_EMAIL", "").strip(),
    "password": os.getenv("QUOTEX_PASSWORD", "").strip(),
    "ssid": os.getenv("QUOTEX_SSID", "").strip(),
}
PIN_EVENT = threading.Event()
PIN_BOX = {"code": ""}
RECONNECT = threading.Event()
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
        out.append({"time": t, "open": o, "high": max(h, o, cl), "low": min(l, o, cl), "close": cl})
    out.sort(key=lambda x: x["time"])
    dedup = {}
    for c in out:
        dedup[c["time"]] = c
    res = [dedup[k] for k in sorted(dedup)]
    # Quotex চার্টের মতো ধারাবাহিক ক্যান্ডেল: পরপর মিনিটে open = আগের close (গ্যাপ নেই)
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
    pairs = []
    for i in instruments or []:
        try:
            sym = str(i[1])
            if not sym.endswith("_otc"):
                continue
            name = str(i[2]).replace("\n", " ").strip()
            payout = i[5] if isinstance(i[5], (int, float)) else None
            pairs.append({"symbol": sym, "name": name, "payout": payout, "open": bool(i[14])})
        except Exception:
            continue
    return pairs


class ReconnectRequested(Exception):
    pass


class Engine:
    """Quotex সংযোগ আলাদা থ্রেডে (নিজের asyncio লুপ) — যাতে PIN-এর অপেক্ষা HTTP আটকায় না।"""

    def __init__(self):
        self.loop = None
        self.lock = None
        self.client = None
        self.cache = {}
        self.stray = set()  # get_candles নিজে সাবস্ক্রাইব করে — সেগুলো বন্ধ করতে
        self.live_state = {}  # symbol -> {"used": ts, "cur": candle|None, "price": float|None}

    def start(self):
        threading.Thread(target=self._thread, daemon=True, name="quotex").start()

    def _thread(self):
        self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        self.lock = asyncio.Lock()
        self.loop.run_until_complete(self._main())

    async def _main(self):
        backoff = 20
        # শুরুতে একবার: আগের সেশন ফেরত আসার জন্য অপেক্ষা (না এলে ৬০ সেকেন্ড পর সরাসরি লগইন)
        await asyncio.get_running_loop().run_in_executor(None, SESSION_READY.wait, 60)
        while True:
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

    async def _close(self):
        c, self.client = self.client, None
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
        if not pairs:
            raise RuntimeError("no OTC instruments received")
        self.client = client
        with _lock:
            S["pairs"] = pairs
        set_status("connected")
        while True:
            await asyncio.sleep(15)
            if RECONNECT.is_set():
                RECONNECT.clear()
                raise ReconnectRequested("reconnect requested")
            if not await client.check_connect():
                raise RuntimeError("socket dropped")
            self._live_gc(client)
            p = parse_instruments(getattr(client.api, "instruments", None))
            if p:
                with _lock:
                    S["pairs"] = p

    async def _candles(self, symbol):
        async with self.lock:
            c = self.client
            if c is None or S["status"] != "connected":
                raise ConnectionError("not connected")
            try:
                raw = await c.get_candles(symbol, time.time(), 3 * 3600, 60, timeout=15)
            finally:
                # pyquotex get_candles স্ট্রিম চালু করে রাখে → টিক জমে মেমরি/CPU খায়; লাইভে না থাকলে বন্ধ
                if symbol not in self.live_state:
                    self.stray.add(symbol)
            if raw is None:
                raise TimeoutError("no candle data")
            return raw

    def _live_gc(self, client):
        # ৬০ সেকেন্ড কেউ না চাইলে সাবস্ক্রিপশন বন্ধ (ব্যান্ডউইথ ও ঝুঁকি কমাতে)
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

    async def _live(self, symbol, base):
        """চলমান (forming) ১-মিনিট ক্যান্ডেল: সাবস্ক্রাইব → টিক পড়া → মিনিটের OHLC।"""
        c = self.client
        if c is None or S["status"] != "connected":
            raise ConnectionError("not connected")
        st = self.live_state.get(symbol)
        if st is None:
            st = {"used": time.time(), "cur": None, "price": None, "fp": {}, "step": 0.0, "lp": None, "ld": 0, "sent": None, "first_m": None}
            self.live_state[symbol] = st
            c.start_candles_stream(symbol, 60)
            await asyncio.sleep(0.4)
        st["used"] = time.time()
        buf = c.api.realtime_price.get(symbol)
        ticks = []
        while buf:
            ticks.append(buf.pop(0))  # ws থ্রেডের সাথে নিরাপদ: একটা একটা করে তোলা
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
                # নতুন মিনিট: ইতিহাসে ওই মিনিটের ক্যান্ডেল থাকলে তার open ব্যবহার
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
            # ── ফুটপ্রিন্ট জমা ──
            if not st["step"]:
                st["step"] = fp_step(base, px)
            if st["first_m"] is None:
                st["first_m"] = m
            lp = st["lp"]
            d = st["ld"]
            if lp is not None:
                if px > lp:
                    d = 1
                elif px < lp:
                    d = -1
            st["lp"], st["ld"] = px, d
            rec = st["fp"].setdefault(m, {"b": {}, "sent": None})
            cell = rec["b"].setdefault(int(px // st["step"]), [0.0, 0.0])
            if d > 0:
                cell[0] += 1
            elif d < 0:
                cell[1] += 1
            else:
                cell[0] += 0.5
                cell[1] += 0.5
            if st["sent"] is not None:
                rec["sent"] = st["sent"]
        try:
            rs = (c.api.realtime_sentiment or {}).get(symbol) or {}
            sb = (rs.get("sentiment") or {}).get("buy")
            if sb is not None:
                st["sent"] = int(sb)
        except Exception:  # noqa: BLE001
            pass
        if len(st["fp"]) > FP_KEEP_MIN:
            for k in sorted(st["fp"])[:-FP_KEEP_MIN]:
                st["fp"].pop(k, None)
        if ticks:
            S["lastCandleAt"] = time.time()
        cur = st["cur"]
        if cur is not None and int(time.time() // 60) * 60 - cur["time"] > 120:
            cur = None  # টিক অনেকক্ষণ আসেনি — পুরোনো ক্যান্ডেল দেখানো হবে না
        prev = st.get("prev")
        if prev is not None and int(time.time() // 60) * 60 - prev["time"] > 180:
            prev = None
        return {"candle": dict(cur) if cur else None, "prev": dict(prev) if prev else None, "price": st["price"], "ticks": len(ticks)}

    def live(self, symbol):
        base = self.cache.get(symbol, (0, []))[1]
        fut = asyncio.run_coroutine_threadsafe(self._live(symbol, base), self.loop)
        return fut.result(timeout=10)

    async def _fp(self, symbol, base, n):
        await self._live(symbol, base)  # স্ট্রিম/অবস্থা নিশ্চিত + টিক টেনে নেওয়া
        st = self.live_state.get(symbol)
        if not st:
            raise ConnectionError("no live state")
        merged = [dict(x) for x in (base or [])]
        cur = st["cur"]
        if cur is not None and int(time.time() // 60) * 60 - cur["time"] <= 120:
            if merged and merged[-1]["time"] == cur["time"]:
                merged[-1] = dict(cur)
            elif not merged or cur["time"] > merged[-1]["time"]:
                merged.append(dict(cur))
        merged = merged[-n:]
        step = st["step"] or fp_step(base, st["price"])
        out = []
        for c in merged:
            rec = st["fp"].get(c["time"])
            partial = bool(rec) and st["first_m"] == c["time"]
            if rec and rec["b"] and not partial:
                lv = [[round(k * step, 10), round(v[0], 1), round(v[1], 1)] for k, v in sorted(rec["b"].items())]
                cst, est = step, False
            else:
                cst, lv = est_levels(c, step)
                est = True
                if partial:  # আংশিক টিক + বাকিটা আনুমানিক নয়; শুধু চিহ্ন দেওয়া
                    lv = [[round(k * step, 10), round(v[0], 1), round(v[1], 1)] for k, v in sorted(rec["b"].items())]
                    cst, est = step, False
            buy = round(sum(x[1] for x in lv), 1)
            sell = round(sum(x[2] for x in lv), 1)
            out.append({"time": c["time"], "open": c["open"], "high": c["high"], "low": c["low"], "close": c["close"],
                        "est": est, "partial": partial, "step": cst, "levels": lv, "buy": buy, "sell": sell,
                        "sent": rec["sent"] if rec else None})
        return {"candles": out, "step": step, "sentNow": st["sent"]}

    def fp(self, symbol, n=12):
        base = self.cache.get(symbol, (0, []))[1]
        if not base:
            base = self.candles(symbol)
        fut = asyncio.run_coroutine_threadsafe(self._fp(symbol, base, n), self.loop)
        return fut.result(timeout=15)

    def candles(self, symbol, fresh=False):
        """HTTP থ্রেড থেকে ডাকা হয়। ১৫ সেকেন্ড ক্যাশ — সবার জন্য এক কল।"""
        hit = self.cache.get(symbol)
        if hit and not fresh and time.time() - hit[0] < 15:
            return hit[1]
        fut = asyncio.run_coroutine_threadsafe(self._candles(symbol), self.loop)
        data = normalize(fut.result(timeout=40))
        if data:
            self.cache[symbol] = (time.time(), data)
            S["lastCandleAt"] = time.time()
        return data


ENGINE = Engine()


def status_payload():
    with _lock:
        pairs = list(S["pairs"])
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
            "lastCandleAgo": int(time.time() - S["lastCandleAt"]) if S["lastCandleAt"] else None,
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
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    log.info("listening on 127.0.0.1:%s", PORT)
    srv.serve_forever()


if __name__ == "__main__":
    main()
