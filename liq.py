# -*- coding: utf-8 -*-
"""可见爆仓采集：各所免费公开 WebSocket，滚动 24h 分桶。仅供参考，不是全网。
Binance !forceOrder@arr 每秒每品种只推最新一笔，记为下限。
Render 免费实例休眠会造成缺口，覆盖区间会如实标注。"""
import json, os, ssl, threading, time, traceback
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PATH = os.path.join(HERE, "data", "liq_buckets.json")
GAP_S = 90  # 超过此时长无心跳视为缺口
KEEP_S = 26 * 3600
FLUSH_S = 20

# 方向：被强平的仓位方向。Sell/SELL 平多 = 多头爆仓。
def _coin(sym):
    s = (sym or "").upper().replace("_", "").replace("-", "")
    for c in ("BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"):
        if s.startswith(c):
            return c
    return "OTHER"

def _usd(qty, px):
    try:
        v = float(qty) * float(px)
    except (TypeError, ValueError):
        return 0.0
    return v if v > 0 else 0.0


class LiqCollector:
    def __init__(self, path=None):
        self.path = path or DEFAULT_PATH
        self.lock = threading.Lock()
        self.events = []  # (ts, ex, coin, side, usd)
        self.stream_ok = {}      # ex -> last message ts
        self.stream_err = {}     # ex -> last error str
        self.coverage_start = None
        self.gaps = []           # {from, to}
        self._open_gap = None
        self._stop = threading.Event()
        self._started = False
        self._load()

    def _load(self):
        now = time.time()
        try:
            with open(self.path) as f:
                d = json.load(f)
            ev = [tuple(x) for x in (d.get("events") or []) if isinstance(x, (list, tuple)) and len(x) >= 5]
            ev = [e for e in ev if now - e[0] <= KEEP_S]
            self.events = ev
            self.stream_ok = {k: float(v) for k, v in (d.get("stream_ok") or {}).items()}
            self.coverage_start = d.get("coverage_start")
            self.gaps = list(d.get("gaps") or [])
            written = float(d.get("written_at") or 0)
            if written and now - written > GAP_S:
                self.gaps.append({"from": written, "to": now})
                self._open_gap = None
                # 休眠/重启后重新起算连续覆盖
                self.coverage_start = now
        except Exception:
            self.events, self.stream_ok, self.gaps = [], {}, []
            self.coverage_start = None

    def _flush(self):
        now = time.time()
        cut = now - KEEP_S
        self.events = [e for e in self.events if e[0] >= cut]
        try:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            tmp = self.path + ".tmp"
            with open(tmp, "w") as f:
                json.dump({"events": self.events[-200000:], "stream_ok": self.stream_ok,
                           "coverage_start": self.coverage_start, "gaps": self.gaps[-50:],
                           "written_at": now, "stream_err": self.stream_err}, f, separators=(",", ":"))
            os.replace(tmp, self.path)
        except Exception:
            pass

    def ingest(self, ex, coin, side, usd, ts=None):
        if usd <= 0 or side not in ("long", "short"):
            return
        ts = float(ts or time.time())
        with self.lock:
            now = time.time()
            if self.coverage_start is None:
                self.coverage_start = ts
            if self._open_gap:
                self.gaps.append({"from": self._open_gap, "to": ts})
                self._open_gap = None
            self.events.append((ts, ex, coin, side, float(usd)))
            self.stream_ok[ex] = now

    def mark_ok(self, ex):
        with self.lock:
            self.stream_ok[ex] = time.time()
            if self.coverage_start is None:
                self.coverage_start = time.time()

    def mark_err(self, ex, err):
        with self.lock:
            self.stream_err[ex] = (type(err).__name__ + ":" + str(err))[:120]

    def heartbeat_check(self):
        now = time.time()
        with self.lock:
            last = max(self.stream_ok.values()) if self.stream_ok else (self.coverage_start or 0)
            if last and now - last > GAP_S and not self._open_gap:
                self._open_gap = last

    def snapshot(self, now=None):
        now = float(now or time.time())
        with self.lock:
            ev = list(self.events)
            ok = dict(self.stream_ok)
            err = dict(self.stream_err)
            cov = self.coverage_start
            gaps = list(self.gaps)
            open_gap = self._open_gap
        if open_gap:
            gaps = gaps + [{"from": open_gap, "to": now}]
        windows = {"1h": 3600, "4h": 4 * 3600, "24h": 24 * 3600}
        out_w = {}
        for name, span in windows.items():
            t0 = now - span
            buckets = defaultdict(lambda: defaultdict(lambda: {"long": 0.0, "short": 0.0, "n": 0}))
            for ts, ex, coin, side, usd in ev:
                if ts < t0:
                    continue
                buckets[coin][ex][side] += usd
                buckets[coin][ex]["n"] += 1
                buckets["ALL"][ex][side] += usd
                buckets["ALL"][ex]["n"] += 1
            coins = {}
            for coin, exs in buckets.items():
                exchanges = {ex: {"long_usd": round(v["long"]), "short_usd": round(v["short"]), "n": v["n"]} for ex, v in exs.items()}
                tot_l = sum(v["long_usd"] for v in exchanges.values())
                tot_s = sum(v["short_usd"] for v in exchanges.values())
                coins[coin] = {"total": {"long_usd": tot_l, "short_usd": tot_s, "n": sum(v["n"] for v in exchanges.values())},
                               "exchanges": exchanges}
            # coverage in this window
            covered = span
            if cov is None:
                covered = 0
            else:
                # subtract gaps overlapping [t0, now], and time before coverage_start
                if cov > t0:
                    covered = max(0, now - cov)
                for g in gaps:
                    a, b = float(g.get("from") or 0), float(g.get("to") or 0)
                    lo, hi = max(a, t0, cov or t0), min(b, now)
                    if hi > lo:
                        covered -= (hi - lo)
            covered = max(0, min(span, covered))
            note = None
            if cov is None or covered < 60:
                note = "统计中"
            elif covered + 30 < span:
                h = covered / 3600
                if h < 1:
                    note = "数据不足%s小时（已覆盖 %d 分钟）" % (str(span // 3600) if span >= 3600 else "1", int(covered // 60))
                else:
                    note = "数据不足%s小时（已覆盖 %.1f 小时）" % (str(span // 3600), h)
            out_w[name] = {"coins": coins, "covered_s": round(covered, 1), "span_s": span, "note": note}
        streams = {}
        for ex in ("binance", "bybit", "okx", "gate"):
            t = ok.get(ex)
            streams[ex] = "ok" if t and now - t < 120 else ("stale" if t else "down")
        cov_h = ((now - cov) / 3600) if cov else 0
        if cov is None:
            cov_note = "统计中"
        elif cov_h < 24:
            if cov_h < 1:
                cov_note = "统计中（已覆盖 %d 分钟）" % int(cov_h * 60)
            else:
                cov_note = "数据不足24小时（已覆盖 %.1f 小时）" % cov_h
        else:
            cov_note = "已覆盖 24 小时"
        return {
            "source": "各交易所免费公开 WebSocket（可见爆仓，下限）",
            "label": "公开数据，仅供参考，纸面观察，不是下单建议。Binance 每秒每品种只推最新一笔，为可见下限，不是全网。",
            "coverage_start": cov,
            "coverage_hours": round(cov_h, 2),
            "coverage_note": cov_note,
            "streams": streams,
            "stream_err": err,
            "windows": out_w,
        }

    def start(self):
        if self._started:
            return
        self._started = True
        if self.coverage_start is None:
            self.coverage_start = time.time()
        for fn, name in ((self._run_binance, "binance"), (self._run_bybit, "bybit"),
                         (self._run_okx, "okx"), (self._run_gate, "gate")):
            t = threading.Thread(target=self._loop, args=(fn, name), name="liq-" + name, daemon=True)
            t.start()
        threading.Thread(target=self._flusher, name="liq-flush", daemon=True).start()

    def stop(self):
        self._stop.set()

    def _flusher(self):
        while not self._stop.wait(FLUSH_S):
            self.heartbeat_check()
            with self.lock:
                self._flush()

    def _loop(self, fn, name):
        delay = 2
        while not self._stop.is_set():
            try:
                fn()
                delay = 2
            except Exception as e:
                self.mark_err(name, e)
                delay = min(60, delay * 2)
            self._stop.wait(delay)

    def _ws(self, url, on_open=None, on_msg=None, ping=20):
        import websocket
        def _open(ws):
            self  # noqa
            if on_open:
                on_open(ws)
        def _msg(ws, message):
            if on_msg:
                on_msg(message)
        def _err(ws, err):
            pass
        ws = websocket.WebSocketApp(url, on_open=_open, on_message=_msg, on_error=_err)
        ws.run_forever(sslopt={"cert_reqs": ssl.CERT_REQUIRED}, ping_interval=ping, ping_timeout=10,
                       skip_utf8_validation=True)

    def _run_binance(self):
        # 全市场 USDT 本位强平；每秒每品种只推最新一笔
        def on_msg(message):
            try:
                d = json.loads(message)
            except Exception:
                return
            o = d.get("o") or (d if d.get("s") and d.get("S") else None)
            if not o:
                return
            side = "long" if str(o.get("S") or "").upper() == "SELL" else "short"
            usd = _usd(o.get("z") or o.get("q"), o.get("ap") or o.get("p"))
            ts = (o.get("T") or d.get("E") or 0) / 1000.0 or time.time()
            self.ingest("binance", _coin(o.get("s")), side, usd, ts)
        self._ws("wss://fstream.binance.com/ws/!forceOrder@arr", on_msg=on_msg)

    def _run_bybit(self):
        args = ["allLiquidation.%sUSDT" % c for c in ("BTC", "ETH", "SOL", "BNB", "XRP", "DOGE")]
        def on_open(ws):
            ws.send(json.dumps({"op": "subscribe", "args": args}))
        def on_msg(message):
            try:
                d = json.loads(message)
            except Exception:
                return
            if d.get("op") == "subscribe" or d.get("success"):
                self.mark_ok("bybit"); return
            rows = d.get("data") or []
            if isinstance(rows, dict):
                rows = [rows]
            for o in rows:
                side = "long" if str(o.get("S") or "").upper() == "SELL" else "short"
                usd = _usd(o.get("v"), o.get("p"))
                ts = (o.get("T") or d.get("ts") or 0) / 1000.0 or time.time()
                self.ingest("bybit", _coin(o.get("s")), side, usd, ts)
        self._ws("wss://stream.bybit.com/v5/public/linear", on_open=on_open, on_msg=on_msg)

    def _run_okx(self):
        def on_open(ws):
            ws.send(json.dumps({"op": "subscribe", "args": [{"channel": "liquidation-orders", "instType": "SWAP"}]}))
        def on_msg(message):
            try:
                d = json.loads(message)
            except Exception:
                return
            if d.get("event") in ("subscribe", "error"):
                if d.get("event") == "subscribe":
                    self.mark_ok("okx")
                else:
                    self.mark_err("okx", d.get("msg") or d)
                return
            for blk in (d.get("data") or []):
                inst = blk.get("instId") or blk.get("uly") or ""
                for x in (blk.get("details") or [blk]):
                    pos = (x.get("posSide") or "").lower()
                    if pos in ("long", "short"):
                        side = pos
                    else:
                        side = "long" if str(x.get("side") or "").lower() == "sell" else "short"
                    # OKX sz 多为张，优先用 bkPx*sz*ctVal 估计；若有 notional 字段则用之
                    usd = _usd(x.get("notionalUsd") or x.get("fillSz") or 0, 1)
                    if not usd:
                        px = x.get("bkPx") or x.get("px") or 0
                        sz = x.get("sz") or 0
                        coin = _coin(inst)
                        ct = 0.01 if coin == "BTC" else 0.1 if coin == "ETH" else 1
                        # 币本位合约面值不同，这里只把 BTC/ETH USDT 本位按张计；其余用 sz*px 若像金额则保留
                        try:
                            usd = float(sz) * float(px) * (ct if coin in ("BTC", "ETH") else 1)
                            # 若 sz*px 已经是 USD 量级（很大），不再乘 ct
                            if coin in ("BTC", "ETH") and float(sz) * float(px) > 50:
                                usd = float(sz) * float(px)
                        except (TypeError, ValueError):
                            usd = 0
                    ts = (float(x.get("ts") or blk.get("ts") or 0) / 1000.0) or time.time()
                    self.ingest("okx", _coin(inst), side, usd, ts)
        self._ws("wss://ws.okx.com:8443/ws/v5/public", on_open=on_open, on_msg=on_msg)

    def _run_gate(self):
        payload = ["%s_USDT" % c for c in ("BTC", "ETH", "SOL", "BNB", "XRP", "DOGE")]
        def on_open(ws):
            ws.send(json.dumps({"time": int(time.time()), "channel": "futures.liquidates",
                                "event": "subscribe", "payload": payload}))
        def on_msg(message):
            try:
                d = json.loads(message)
            except Exception:
                return
            if d.get("event") == "subscribe":
                self.mark_ok("gate"); return
            rows = d.get("result")
            if rows is None:
                return
            if isinstance(rows, dict):
                rows = [rows]
            for o in rows:
                # size>0 多为买入（平空），size<0 平多；也看 size/contract
                contract = o.get("contract") or o.get("market") or ""
                sz = float(o.get("size") or o.get("qty") or 0)
                px = o.get("fill_price") or o.get("price") or o.get("liq_price") or 0
                side = "short" if sz > 0 else "long"
                usd = _usd(abs(sz), px)
                # Gate USDT 合约 size 常为张，需乘 quanto
                # 若有 equity/order_size 字段优先
                if o.get("order_size") and o.get("fill_price"):
                    usd = _usd(abs(float(o.get("order_size"))), o.get("fill_price"))
                ts = float(o.get("time") or o.get("t") or 0)
                if ts > 1e12:
                    ts /= 1000.0
                if ts < 1e9:
                    ts = time.time()
                self.ingest("gate", _coin(contract), side, usd, ts)
        self._ws("wss://fx-ws.gateio.ws/v4/ws/usdt", on_open=on_open, on_msg=on_msg)
