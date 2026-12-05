"""韩国量化大叔 · 手机版（测试实例）。只读数据快照 + 7 天试用码访问。
【纸面模拟，不是真实交易】本文件无下单/提现/划转代码，策略逻辑不在本服务里；模拟盘（Demo）交易终端在 brokers/ 包里，只接 OKX/Bitget 模拟环境，无提现/划转，密钥只从环境变量或加密保险箱读取。
环境变量：QP_SECRET（令牌签名密钥，必填）、QP_CODE_SHA256（试用码的 sha256，必填）、
QP_CODE_EXPIRES（试用码整体失效日期 YYYY-MM-DD，可选，只约束试用码）、QP_DATA_KEY（解密 data/snapshot.enc 的密钥）、
QP_OWNER_ACCESS_CODE 或 QP_OWNER_CODE_SHA256（主人码，长期有效，不限设备；比较时忽略大小写、空格和横杠）。
不要把主人码写入日志或响应。没有 QP_ADMIN_TOKEN，也没有 /admin。
公开行情代理 /api/m/{tickers,candles,book,trades,meta} 只拉 OKX/Binance 公开接口，不带任何密钥。"""
import base64, hashlib, hmac, json, os, secrets, sys, time, urllib.error, urllib.parse, urllib.request
from collections import defaultdict, deque
from flask import Flask, request, jsonify, send_from_directory, abort, make_response

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
from liq import LiqCollector
import callers as callers_mod
import leads as leads_mod
import moves as moves_mod
SNAP = os.path.join(HERE, "data", "snapshot.json")      # 本机/测试用明文（不进仓库）
SNAP_ENC = os.path.join(HERE, "data", "snapshot.enc")  # 部署用：Fernet 加密，密钥在环境变量 QP_DATA_KEY
TRIAL_SECONDS = 7 * 86400
OWNER_SECONDS = 10 * 365 * 86400  # 主人码：长期有效（10 年），不是 7 天试用
LABEL = "【纸面模拟，不是真实交易】"
LABEL_V = "【虚拟模拟，不是真实交易】"


def _sha256_hex(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def normalize_owner_code(s):
    """忽略首尾空白、中间空格/横杠，大小写不敏感，方便手机输入。"""
    return "".join(str(s).split()).replace("-", "").casefold()


def matches_owner(code):
    """用哈希比较，避免明文出现在异常信息里。环境变量里的值也不回显。"""
    got = normalize_owner_code(code)
    if not got:
        return False
    got_h = _sha256_hex(got)
    raw = os.environ.get("QP_OWNER_ACCESS_CODE", "")
    want_h = (os.environ.get("QP_OWNER_CODE_SHA256") or "").strip().lower()
    ok = False
    if raw:
        want = normalize_owner_code(raw)
        if want:
            ok = hmac.compare_digest(got_h, _sha256_hex(want))
    if want_h and len(want_h) == 64 and all(c in "0123456789abcdef" for c in want_h):
        ok = ok or hmac.compare_digest(got_h, want_h)
    return ok



# 公开行情（无密钥）。只请求公开的行情/深度/成交/K线/资金费率/合约参数，绝不请求下单或账户接口。
ASSET_LIST = ("BTC", "ETH", "SOL", "BNB", "XRP", "DOGE")
TICKER_ASSETS = tuple((x, x + "-USDT", x + "USDT") for x in ASSET_LIST)
# OKX 拿不到时的保底最大杠杆（仅手动虚拟盘；S07 策略的 5x 上限不变）
FALLBACK_MAX_LEV = {"BTC": 100, "ETH": 100, "SOL": 50, "BNB": 50, "XRP": 50, "DOGE": 50}
BARS = {"1m": ("1m", "1m"), "5m": ("5m", "5m"), "15m": ("15m", "15m"), "30m": ("30m", "30m"),
        "1h": ("1H", "1h"), "4h": ("4H", "4h"), "1d": ("1D", "1d")}
_UA = "Mozilla/5.0 (compatible; qp-mobile-test/1.0; paper-sim)"


def _http_json(url, timeout=6):
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def _f(x):
    try:
        v = float(x)
        return v if v == v else 0.0
    except (TypeError, ValueError):
        return 0.0


def _pack(last, bid, ask, ts, open24=None, high24=None, low24=None, vol24=None, volq24=None):
    last, bid, ask = _f(last) or None, _f(bid) or None, _f(ask) or None
    if not last and bid and ask:
        last = (bid + ask) / 2
    if not last:
        return None
    return {"last": last, "bid": bid or last, "ask": ask or last, "ts": ts,
            "open24h": _f(open24) or None, "high24h": _f(high24) or None, "low24h": _f(low24) or None,
            "vol24h": _f(vol24) or None, "volq24h": _f(volq24) or None}


class PublicMarket:
    """OKX 公开接口为主，币安公开接口兜底。所有方法只读、无密钥。"""

    def tickers(self):
        try:
            data = _http_json("https://www.okx.com/api/v5/market/tickers?instType=SPOT")
            rows = {x["instId"]: x for x in (data.get("data") or [])}
            out = {}
            for name, inst, _ in TICKER_ASSETS:
                x = rows.get(inst)
                if x:
                    pk = _pack(x.get("last"), x.get("bidPx"), x.get("askPx"), x.get("ts"), x.get("open24h"),
                               x.get("high24h"), x.get("low24h"), x.get("vol24h"), x.get("volCcy24h"))
                    if pk:
                        out[name] = pk
            if len(out) == len(TICKER_ASSETS):
                return {"source": "okx-public", "prices": out}
        except Exception:
            pass
        try:
            syms = json.dumps([t[2] for t in TICKER_ASSETS], separators=(",", ":"))
            data = _http_json("https://api.binance.com/api/v3/ticker/24hr?symbols=" + urllib.parse.quote(syms))
            rows = {x["symbol"]: x for x in data}
            out = {}
            for name, _, sym in TICKER_ASSETS:
                x = rows.get(sym)
                if x:
                    pk = _pack(x.get("lastPrice"), x.get("bidPrice"), x.get("askPrice"), None, x.get("openPrice"),
                               x.get("highPrice"), x.get("lowPrice"), x.get("volume"), x.get("quoteVolume"))
                    if pk:
                        out[name] = pk
            if out:
                return {"source": "binance-public", "prices": out}
        except Exception:
            pass
        return None

    def candles(self, asset, bar, limit=200):
        okx_bar, bn_bar = BARS[bar]
        try:
            d = _http_json(f"https://www.okx.com/api/v5/market/candles?instId={asset}-USDT&bar={okx_bar}&limit={limit}")
            rows = [[int(x[0]), _f(x[1]), _f(x[2]), _f(x[3]), _f(x[4]), _f(x[5])] for x in (d.get("data") or [])]
            if rows:
                rows.sort(key=lambda r: r[0])
                return {"source": "okx-public", "candles": rows}
        except Exception:
            pass
        try:
            d = _http_json(f"https://api.binance.com/api/v3/klines?symbol={asset}USDT&interval={bn_bar}&limit={limit}")
            rows = [[int(x[0]), _f(x[1]), _f(x[2]), _f(x[3]), _f(x[4]), _f(x[5])] for x in d]
            if rows:
                return {"source": "binance-public", "candles": rows}
        except Exception:
            pass
        return None

    def book(self, asset, size=50):
        try:
            d = _http_json(f"https://www.okx.com/api/v5/market/books?instId={asset}-USDT&sz={size}")
            x = (d.get("data") or [None])[0]
            if x:
                return {"source": "okx-public", "asks": [[_f(r[0]), _f(r[1])] for r in x["asks"]],
                        "bids": [[_f(r[0]), _f(r[1])] for r in x["bids"]]}
        except Exception:
            pass
        try:
            d = _http_json(f"https://api.binance.com/api/v3/depth?symbol={asset}USDT&limit={size}")
            return {"source": "binance-public", "asks": [[_f(r[0]), _f(r[1])] for r in d["asks"]],
                    "bids": [[_f(r[0]), _f(r[1])] for r in d["bids"]]}
        except Exception:
            return None

    def trades(self, asset, limit=30):
        try:
            d = _http_json(f"https://www.okx.com/api/v5/market/trades?instId={asset}-USDT&limit={limit}")
            rows = [{"ts": int(x["ts"]), "px": _f(x["px"]), "sz": _f(x["sz"]), "side": x.get("side")} for x in (d.get("data") or [])]
            if rows:
                return {"source": "okx-public", "trades": rows}
        except Exception:
            pass
        try:
            d = _http_json(f"https://api.binance.com/api/v3/trades?symbol={asset}USDT&limit={limit}")
            rows = [{"ts": int(x["time"]), "px": _f(x["price"]), "sz": _f(x["qty"]),
                     "side": "sell" if x.get("isBuyerMaker") else "buy"} for x in reversed(d)]
            return {"source": "binance-public", "trades": rows}
        except Exception:
            return None

    def marks(self, insts):
        """永续合约最新价（OKX 公开 ticker，与 S07 账本 harness.last_price 同源）。"""
        d = _http_json("https://www.okx.com/api/v5/market/tickers?instType=SWAP")
        out = {x["instId"]: {"last": _f(x["last"]), "ts": int(_f(x.get("ts")) or 0)} for x in (d.get("data") or []) if x["instId"] in insts}
        return {"source": "okx-public", "marks": out} if out else None


    # ---------------- 多交易所汇总（全部是各家免费公开接口，无密钥）----------------
    def _ex_binance(self, c):
        """USDT 本位 + 币本位。主接口失败时退回 futures/data 的历史接口（给的就是 USD 价值）。"""
        s = c + "USDT"
        hist = None
        try:
            h = _http_json(f"https://fapi.binance.com/futures/data/openInterestHist?symbol={s}&period=1h&limit=25")
            hist = (_f(h[0]["sumOpenInterestValue"]), _f(h[-1]["sumOpenInterestValue"]))
        except Exception:
            pass
        mark = fund = None
        try:
            mp = _http_json(f"https://fapi.binance.com/fapi/v1/premiumIndex?symbol={s}")
            mark, fund = _f(mp.get("markPrice")), _f(mp.get("lastFundingRate"))
        except Exception:
            pass
        usd = None
        try:
            usd = _f(_http_json(f"https://fapi.binance.com/fapi/v1/openInterest?symbol={s}").get("openInterest")) * (mark or 0)
        except Exception:
            pass
        if not usd:
            if not hist:
                raise RuntimeError("binance usdm unavailable")
            usd = hist[1]
        chg = round((hist[1] / hist[0] - 1) * 100, 2) if hist and hist[0] else None
        try:  # 币本位永续（BTC 每张 100 USD，ETH 每张 10 USD）；主接口失败则退回历史接口
            d = _http_json(f"https://dapi.binance.com/dapi/v1/openInterest?symbol={c}USD_PERP")
            usd += _f(d.get("openInterest")) * (100 if c == "BTC" else 10)
        except Exception:
            try:
                h2 = _http_json(f"https://dapi.binance.com/futures/data/openInterestHist?pair={c}USD&contractType=PERPETUAL&period=1h&limit=2")
                usd += _f(h2[-1]["sumOpenInterest"]) * (100 if c == "BTC" else 10)
            except Exception:
                pass
        return {"oi_usd": usd, "chg": chg, "funding": fund}

    def _ex_okx(self, c):
        usd = 0.0
        for inst in (c + "-USDT-SWAP", c + "-USD-SWAP"):
            try:
                d = (_http_json(f"https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId={inst}").get("data") or [{}])[0]
                usd += _f(d.get("oiUsd"))
            except Exception:
                if inst.endswith("USDT-SWAP"):
                    raise
        chg = None
        try:
            rows = _http_json(f"https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId={c}-USDT-SWAP&period=1H").get("data") or []
            rows = sorted(rows, key=lambda r: int(r[0]))
            if len(rows) >= 2:
                ref = next((r for r in reversed(rows) if int(rows[-1][0]) - int(r[0]) >= 24 * 3600e3), rows[0])
                chg = round((_f(rows[-1][3]) / _f(ref[3]) - 1) * 100, 2) if _f(ref[3]) else None
        except Exception:
            pass
        fr = None
        try:
            fr = _f((_http_json(f"https://www.okx.com/api/v5/public/funding-rate?instId={c}-USDT-SWAP").get("data") or [{}])[0].get("fundingRate"))
        except Exception:
            pass
        return {"oi_usd": usd, "chg": chg, "funding": fr}

    def _ex_bybit(self, c):
        t = (_http_json(f"https://api.bybit.com/v5/market/tickers?category=linear&symbol={c}USDT")["result"]["list"] or [{}])[0]
        usd = _f(t.get("singleOpenInterestValue")) or _f(t.get("openInterestValue")) / 2
        try:  # 币本位：张数即 USD
            ti = (_http_json(f"https://api.bybit.com/v5/market/tickers?category=inverse&symbol={c}USD")["result"]["list"] or [{}])[0]
            usd += _f(ti.get("singleOpenInterest"))
        except Exception:
            pass
        chg = None
        try:
            h = _http_json(f"https://api.bybit.com/v5/market/open-interest?category=linear&symbol={c}USDT&intervalTime=1h&limit=26")["result"]["list"]
            now_c, old_c = _f(h[0]["singleOpenInterest"]), _f(h[min(24, len(h) - 1)]["singleOpenInterest"])
            px_now, px_old = _f(t.get("lastPrice")), _f(t.get("prevPrice24h"))
            if old_c and px_old:
                chg = round((now_c * px_now / (old_c * px_old) - 1) * 100, 2)
        except Exception:
            pass
        return {"oi_usd": usd, "chg": chg, "funding": _f(t.get("fundingRate"))}

    def _ex_bitget(self, c):
        t = (_http_json(f"https://api.bitget.com/api/v2/mix/market/ticker?symbol={c}USDT&productType=USDT-FUTURES")["data"] or [{}])[0]
        return {"oi_usd": _f(t.get("holdingAmount")) * _f(t.get("markPrice") or t.get("lastPr")), "chg": None, "funding": _f(t.get("fundingRate"))}

    def _ex_gate(self, c):
        d = _http_json(f"https://api.gateio.ws/api/v4/futures/usdt/contracts/{c}_USDT")
        usd = _f(d.get("position_size")) * _f(d.get("quanto_multiplier")) * _f(d.get("mark_price"))
        return {"oi_usd": usd, "chg": None, "funding": _f(d.get("funding_rate"))}

    def _ex_htx(self, c):
        d = _http_json(f"https://api.hbdm.com/linear-swap-api/v1/swap_open_interest?contract_code={c}-USDT")
        return {"oi_usd": _f((d.get("data") or [{}])[0].get("value")), "chg": None, "funding": None}

    def _ex_kucoin(self, c):
        sym = ("XBT" if c == "BTC" else c) + "USDTM"
        d = _http_json(f"https://api-futures.kucoin.com/api/v1/contracts/{sym}")["data"]
        return {"oi_usd": _f(d.get("openInterest")) * _f(d.get("multiplier")) * _f(d.get("markPrice")), "chg": None, "funding": _f(d.get("fundingFeeRate"))}

    def _ex_deribit(self, c):
        d = _http_json(f"https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency={c}&kind=future")["result"]
        return {"oi_usd": sum(_f(x.get("open_interest")) for x in d), "chg": None, "funding": None}

    EXCHANGES = [("binance", "Binance", "#f3ba2f"), ("okx", "OKX", "#e8e8ea"), ("bybit", "Bybit", "#f7a600"), ("bitget", "Bitget", "#1fb6c1"),
                 ("gate", "Gate", "#2354e6"), ("htx", "HTX", "#2a7de1"), ("kucoin", "KuCoin", "#23af91"), ("deribit", "Deribit", "#12c2e9")]

    def _ratios(self, c):
        """各家公开的多空账户比 / 大户比，统一成“多头占比 %”。拿不到的交易所不出现。"""
        out = {}
        def put(key, label, fn):
            try:
                v = fn()
                if v is not None:
                    out[key] = {"label": label, "long_pct": round(v, 2)}
            except Exception:
                pass
        put("binance_acc", "Binance 账户", lambda: _f(_http_json(f"https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol={c}USDT&period=1h&limit=1")[-1]["longAccount"]) * 100)
        put("binance_top", "Binance 大户持仓", lambda: _f(_http_json(f"https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol={c}USDT&period=1h&limit=1")[-1]["longAccount"]) * 100)
        put("bybit_acc", "Bybit 账户", lambda: _f(_http_json(f"https://api.bybit.com/v5/market/account-ratio?category=linear&symbol={c}USDT&period=1h&limit=1")["result"]["list"][0]["buyRatio"]) * 100)
        put("bitget_acc", "Bitget 账户", lambda: _f(_http_json(f"https://api.bitget.com/api/v2/mix/market/account-long-short?symbol={c}USDT&period=1h")["data"][-1]["longAccountRatio"]) * 100)
        def okx_acc():
            r = _f(_http_json(f"https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy={c}&period=1H")["data"][0][1])
            return r / (1 + r) * 100 if r else None
        def okx_top():
            r = _f(_http_json(f"https://www.okx.com/api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader?instId={c}-USDT-SWAP&period=1H")["data"][0][1])
            return r / (1 + r) * 100 if r else None
        put("okx_acc", "OKX 账户", okx_acc)
        put("okx_top", "OKX 大户持仓", okx_top)
        def gate_acc():
            r = _f(_http_json(f"https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract={c}_USDT&interval=1h&limit=1")[-1]["lsr_account"])
            return r / (1 + r) * 100 if r else None
        put("gate_acc", "Gate 账户", gate_acc)
        return out

    def _liq_gate(self, c):
        rows = _http_json(f"https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract={c}_USDT&interval=1h&limit=24")
        lu = sum(_f(x.get("long_liq_usd_new") or x.get("long_liq_usd")) for x in rows)
        su = sum(_f(x.get("short_liq_usd_new") or x.get("short_liq_usd")) for x in rows)
        return {"long_usd": round(lu), "short_usd": round(su), "span_h": len(rows)}

    def multi(self):
        """BTC/ETH 永续合约：多交易所持仓量(OI)、资金费率、多空比、可见爆仓。每家独立容错。"""
        from concurrent.futures import ThreadPoolExecutor
        fns = {"binance": self._ex_binance, "okx": self._ex_okx, "bybit": self._ex_bybit, "bitget": self._ex_bitget,
               "gate": self._ex_gate, "htx": self._ex_htx, "kucoin": self._ex_kucoin, "deribit": self._ex_deribit}
        jobs = []
        with ThreadPoolExecutor(14) as ex:
            for c in ("BTC", "ETH"):
                for k, (key, name, col) in enumerate(self.EXCHANGES):
                    jobs.append((c, key, ex.submit(fns[key], c)))
                jobs.append((c, "_ratio", ex.submit(self._ratios, c)))
                jobs.append((c, "_liqgate", ex.submit(self._liq_gate, c)))
            res = {}; errs = {}
            for c, key, fut in jobs:
                try:
                    res[(c, key)] = fut.result(timeout=20)
                except Exception as e:
                    res[(c, key)] = None
                    errs[(c, key)] = (type(e).__name__ + ":" + str(e))[:80]
        out = {"source": "各交易所免费公开接口", "coins": {}, "exchanges": [{"id": k, "name": n, "color": col} for k, n, col in self.EXCHANGES]}
        for c in ("BTC", "ETH"):
            exs = {}
            for key, name, col in self.EXCHANGES:
                v = res.get((c, key))
                if v and v.get("oi_usd", 0) > 0:
                    exs[key] = {"oi_usd": round(v["oi_usd"]), "chg": v.get("chg"), "funding": v.get("funding")}
                else:
                    exs[key] = None
            tot = sum(v["oi_usd"] for v in exs.values() if v)
            ch = [(v["oi_usd"], v["chg"]) for v in exs.values() if v and v.get("chg") is not None]
            chg_all = None
            if ch:
                now_sum = sum(o for o, _ in ch); old_sum = sum(o / (1 + g / 100) for o, g in ch)
                chg_all = round((now_sum / old_sum - 1) * 100, 2) if old_sum else None
            fr = [v["funding"] for v in exs.values() if v and v.get("funding") is not None]
            w = [(v["oi_usd"], v["funding"]) for v in exs.values() if v and v.get("funding") is not None]
            fr_avg = (sum(o * f for o, f in w) / sum(o for o, _ in w)) if w else None
            ratios = res.get((c, "_ratio")) or {}
            acc = [x["long_pct"] for k2, x in ratios.items() if k2.endswith("_acc")]
            top = [x["long_pct"] for k2, x in ratios.items() if k2.endswith("_top")]
            out["coins"][c] = {"total_usd": tot, "n_ok": sum(1 for v in exs.values() if v), "n_all": len(exs), "chg_all": chg_all,
                               "chg_n": len(ch), "funding_avg": fr_avg, "exchanges": exs, "ratios": ratios,
                               "acc_avg": round(sum(acc) / len(acc), 2) if acc else None, "acc_n": len(acc),
                               "top_avg": round(sum(top) / len(top), 2) if top else None, "top_n": len(top),
                               "errs": {k: errs[(c, k)] for k, _, _ in self.EXCHANGES if (c, k) in errs},
                               "liq_gate": res.get((c, "_liqgate"))}
        return out if any(out["coins"][c]["n_ok"] for c in out["coins"]) else None

    def _senti_coin(self, c):
        ctval = {"BTC": 0.01, "ETH": 0.1}
        inst = c + "-USDT-SWAP"
        item = {}
        try:
            d = (_http_json(f"https://www.okx.com/api/v5/public/funding-rate?instId={inst}").get("data") or [{}])[0]
            item["funding"] = _f(d.get("fundingRate"))
            item["next_funding_ts"] = int(_f(d.get("nextFundingTime")) or 0)
        except Exception:
            pass
        try:
            rows = (_http_json(f"https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy={c}&period=1H").get("data") or [])
            rows = sorted([[int(r[0]), _f(r[1])] for r in rows], key=lambda r: r[0])
            if len(rows) >= 2:
                ref = next((r for r in reversed(rows) if rows[-1][0] - r[0] >= 24 * 3600e3), rows[0])
                item["oi_usd"] = rows[-1][1]
                item["oi_chg_pct"] = round((rows[-1][1] / ref[1] - 1) * 100, 2) if ref[1] else None
                item["oi_span_h"] = round((rows[-1][0] - ref[0]) / 3600e3)
        except Exception:
            pass
        if "oi_chg_pct" not in item:  # 币安兜底
            try:
                rows = _http_json(f"https://fapi.binance.com/futures/data/openInterestHist?symbol={c}USDT&period=1h&limit=25")
                v = [_f(r["sumOpenInterestValue"]) for r in rows]
                if len(v) >= 2 and v[0]:
                    item["oi_usd"] = v[-1]; item["oi_chg_pct"] = round((v[-1] / v[0] - 1) * 100, 2); item["oi_span_h"] = len(v) - 1
            except Exception:
                pass
        try:
            lu = su = n = 0; t0 = None; cur = ""; now_ms = int(time.time() * 1000)
            for _ in range(5):  # 每页 100 笔，往前翻页，最多 5 页或覆盖 24 小时
                dd = _http_json(f"https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&uly={c}-USDT&state=filled&limit=100" + (f"&after={cur}" if cur else ""))
                page = [x for blk in (dd.get("data") or []) for x in (blk.get("details") or [])]
                if not page:
                    break
                for x in page:
                    usd = _f(x.get("sz")) * ctval[c] * _f(x.get("bkPx")); ts = int(_f(x.get("ts")) or 0)
                    if now_ms - ts > 24 * 3600e3:
                        continue
                    if x.get("posSide") == "long": lu += usd
                    else: su += usd
                    n += 1; t0 = ts if t0 is None else min(t0, ts)
                cur = min(int(_f(x.get("ts")) or 0) for x in page)
                if now_ms - cur > 24 * 3600e3 or len(page) < 100:
                    break
            if n:
                item["liq"] = {"long_usd": round(lu), "short_usd": round(su), "n": n, "since_ts": t0}
        except Exception:
            pass
        return item

    def sentiment(self):
        """衍生品情绪：资金费率 / 持仓量 24h 变化 / 可见爆仓（仅 OKX 公开强平单）/ 恐慌贪婪。只读公开数据。"""
        out = {"source": "okx-public + alternative.me", "coins": {}}
        ctval = {"BTC": 0.01, "ETH": 0.1}
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(2) as ex:
            for c, item in zip(("BTC", "ETH"), ex.map(self._senti_coin, ("BTC", "ETH"))):
                if item:
                    out["coins"][c] = item
        def fng_alt():
            d = _http_json("https://api.alternative.me/fng/?limit=2")
            r = d["data"]
            return {"id": "alternative", "name": "alternative.me", "value": int(r[0]["value"]),
                    "label": r[0]["value_classification"], "prev": int(r[1]["value"]) if len(r) > 1 else None,
                    "ts": int(r[0]["timestamp"])}

        def fng_cmc():
            d = _http_json("https://pro-api.coinmarketcap.com/public-api/v3/fear-and-greed/latest")["data"]
            return {"id": "cmc", "name": "CoinMarketCap", "value": int(d["value"]),
                    "label": d.get("value_classification") or "", "prev": None, "ts": d.get("update_time")}

        def fng_cfgi():
            # 公开页（API 需密钥）。解析失败则视为不可用。
            req = urllib.request.Request("https://cfgi.io/crypto-fear-greed-index/",
                                         headers={"User-Agent": _UA, "Accept": "text/html"})
            with urllib.request.urlopen(req, timeout=6) as r:
                html = r.read().decode("utf-8", "replace")
            import re
            m = re.search(r"([Ii]ndex(?: today)?(?: is)?[:\s]*|Today[:\s]*)(\d{1,3})\s*/\s*100", html)
            if not m:
                m = re.search(r'"score"\s*:\s*(\d{1,3})', html) or re.search(r'data-score="(\d{1,3})"', html)
                val = int(m.group(1)) if m else None
            else:
                val = int(m.group(2))
            if val is None or not (0 <= val <= 100):
                raise RuntimeError("cfgi parse")
            lab = "Extreme Fear" if val <= 20 else "Fear" if val < 40 else "Neutral" if val < 60 else "Greed" if val < 80 else "Extreme Greed"
            return {"id": "cfgi", "name": "CFGI", "value": val, "label": lab, "prev": None, "ts": None}

        srcs = []
        from concurrent.futures import ThreadPoolExecutor as _Ex
        fns = [("alternative", fng_alt), ("cmc", fng_cmc), ("cfgi", fng_cfgi)]
        with _Ex(3) as ex:
            futs = [(k, ex.submit(fn)) for k, fn in fns]
            for k, fut in futs:
                try:
                    srcs.append(fut.result(timeout=8))
                except Exception:
                    name = {"alternative": "alternative.me", "cmc": "CoinMarketCap", "cfgi": "CFGI"}[k]
                    srcs.append({"id": k, "name": name, "value": None, "label": None, "prev": None, "ts": None})
        out["fng_sources"] = srcs
        alt = next((x for x in srcs if x["id"] == "alternative" and x.get("value") is not None), None)
        if alt:
            out["fng"] = {"value": alt["value"], "label": alt["label"], "prev": alt.get("prev"), "ts": alt.get("ts")}
        else:
            # 主表盘兜底：任一家成功的数据
            ok = next((x for x in srcs if x.get("value") is not None), None)
            if ok:
                out["fng"] = {"value": ok["value"], "label": ok["label"], "prev": ok.get("prev"), "ts": ok.get("ts"), "via": ok["id"]}
        return out if (out["coins"] or out.get("fng") or out.get("fng_sources")) else None

    def ratio(self):
        """OKX 公开 rubik：全市场账户多空比 + 大户（top trader）持仓/账户多空比，近 12 小时。"""
        out = {"source": "okx-public", "coins": {}}
        base = "https://www.okx.com/api/v5/rubik/stat/contracts/"
        for c in ("BTC", "ETH"):
            inst = c + "-USDT-SWAP"
            item = {}
            for key, url in (("account", f"long-short-account-ratio?ccy={c}&period=1H"),
                             ("top_pos", f"long-short-position-ratio-contract-top-trader?instId={inst}&period=1H"),
                             ("top_acc", f"long-short-account-ratio-contract-top-trader?instId={inst}&period=1H")):
                try:
                    d = _http_json(base + url)
                    rows = [[int(r[0]), _f(r[1])] for r in (d.get("data") or [])[:12]]
                    rows.sort(key=lambda r: r[0])
                    if rows:
                        item[key] = rows
                except Exception:
                    pass
            if item:
                out["coins"][c] = item
        return out if out["coins"] else None

    def meta(self):
        """资金费率（永续公开接口）+ 各品种永续合约最大杠杆（OKX instruments.lever）。拿不到的字段省略。"""
        out = {"funding": {}, "levmax": {}, "lev_source": "fallback"}
        for a in ASSET_LIST:
            inst = a + "-USDT-SWAP"
            try:
                d = _http_json(f"https://www.okx.com/api/v5/public/funding-rate?instId={inst}")
                x = (d.get("data") or [None])[0]
                if x and x.get("fundingRate") not in (None, ""):
                    out["funding"][a] = {"rate": _f(x["fundingRate"]), "next": int(_f(x.get("nextFundingTime")) or 0) or None}
            except Exception:
                pass
            try:
                d = _http_json(f"https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId={inst}")
                x = (d.get("data") or [None])[0]
                lv = int(_f(x.get("lever"))) if x else 0
                if lv >= 1:
                    out["levmax"][a] = lv
            except Exception:
                pass
        if len(out["levmax"]) == len(ASSET_LIST):
            out["lev_source"] = "okx-public"
        for a in ASSET_LIST:
            out["levmax"].setdefault(a, FALLBACK_MAX_LEV[a])
        return out


def create_app(fetch_tickers=None, market=None, start_liq=None, terminal_transport=None):
    app = Flask(__name__, static_folder=None)
    hits = defaultdict(deque)
    mk = market or PublicMarket()
    get_tickers = fetch_tickers or mk.tickers
    ticker_cache = {"t": 0, "data": None}
    mcache = {}
    if start_liq is None:
        start_liq = os.environ.get("QP_LIQ_DISABLE") != "1"
    liq_col = LiqCollector(os.path.join(HERE, "data", "liq_buckets.json"))
    if start_liq:
        liq_col.start()
    app.config["LIQ"] = liq_col

    def cached(key, ttl, fn):
        now = time.time(); hit = mcache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1], False
        try:
            val = fn()
        except Exception:
            val = None
        if val is None:
            return (hit[1], True) if hit else (None, True)
        mcache[key] = (now, val)
        return val, False


    def limited(bucket, n, per=300):
        k = (bucket, request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip())
        dq = hits[k]; now = time.time()
        while dq and now - dq[0] > per:
            dq.popleft()
        dq.append(now)
        return len(dq) > n

    def secret():
        return os.environ.get("QP_SECRET", "").encode()

    def sign(payload):
        return hmac.new(secret(), payload.encode(), hashlib.sha256).hexdigest()[:40]


    def parse_token(tok):
        try:
            p, sig = tok.split(".", 1)
            if not secret() or not hmac.compare_digest(sig, sign(p)):
                return None
            d = json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))
            return d if d["exp"] > time.time() else None
        except Exception:
            return None

    def code_deadline():
        e = os.environ.get("QP_CODE_EXPIRES", "")
        if not e:
            return None
        try:
            return time.mktime(time.strptime(e, "%Y-%m-%d")) + 86400
        except ValueError:
            return None

    snap_cache = {"t": 0, "data": None, "fetching": False}
    SNAP_URL = os.environ.get("QP_SNAPSHOT_URL", "https://raw.githubusercontent.com/helencos666-ctrl/qp-mobile-test/data/data/snapshot.enc")
    SNAP_TTL = float(os.environ.get("QP_SNAPSHOT_TTL", "300"))

    def _decrypt(raw):
        key = os.environ.get("QP_DATA_KEY", "")
        from cryptography.fernet import Fernet
        return json.loads(Fernet(key.encode()).decrypt(raw))

    def _bundled():
        key = os.environ.get("QP_DATA_KEY", "")
        try:
            if key and os.path.exists(SNAP_ENC):
                with open(SNAP_ENC, "rb") as f:
                    return _decrypt(f.read())
            with open(SNAP) as f:
                return json.load(f)
        except Exception:
            return None

    def _remote():
        """运行时拉取数据分支上的加密快照（只是密文，不需要重新部署）。失败返回 None。"""
        if not SNAP_URL or not os.environ.get("QP_DATA_KEY"):
            return None
        try:
            req = urllib.request.Request(SNAP_URL + "?t=" + str(int(time.time() // 30)), headers={"User-Agent": _UA})
            with urllib.request.urlopen(req, timeout=8) as r:
                return _decrypt(r.read())
        except Exception:
            return None

    def load_snapshot():
        now = time.time()
        if snap_cache["data"] is not None and now - snap_cache["t"] < SNAP_TTL:
            return dict(snap_cache["data"], _src=snap_cache.get("src", "bundled"))
        remote, bundled = _remote(), None
        best = remote
        if best is None:
            bundled = _bundled()
            # 远端暂时拿不到：沿用上次缓存的远端数据，其次才是随部署打包的版本
            best = snap_cache["data"] or bundled
            src = snap_cache.get("src", "bundled") if snap_cache["data"] else "bundled"
        else:
            src = "remote"
            b = _bundled()
            if b and str(b.get("as_of", "")) > str(best.get("as_of", "")):
                best, src = b, "bundled"
        if best is None:
            return None
        snap_cache.update(t=now, data=best, src=src)
        return dict(best, _src=src)

    def authed():
        h = request.headers.get("Authorization", "")
        return parse_token(h[7:]) if h.startswith("Bearer ") else None

    @app.after_request
    def hdr(r):
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["Referrer-Policy"] = "no-referrer"
        r.headers["X-Robots-Tag"] = "noindex, nofollow"
        if request.path.startswith("/api/"):
            r.headers["Cache-Control"] = "no-store"
        return r

    @app.route("/")
    def index():
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "index.html"))
        r.headers["Cache-Control"] = "no-cache"
        return r

    @app.route("/robots.txt")
    def robots():
        return "User-agent: *\nDisallow: /\n", 200, {"Content-Type": "text/plain"}

    @app.route("/manifest.webmanifest")
    def manifest():
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "manifest.webmanifest",
                                              mimetype="application/manifest+json"))
        r.headers["Cache-Control"] = "no-cache"
        return r

    @app.route("/sw.js")
    def sw():  # 放在根路径，作用域覆盖全站
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "sw.js", mimetype="application/javascript"))
        r.headers["Cache-Control"] = "no-cache"
        r.headers["Service-Worker-Allowed"] = "/"
        return r

    @app.route("/static/<path:p>")
    def static_files(p):
        r = make_response(send_from_directory(os.path.join(HERE, "static"), p))
        r.headers["Cache-Control"] = "public, max-age=3600"
        return r

    @app.route("/healthz")
    def healthz():
        return jsonify(ok=True)

    def make_token(iat, exp, plan="trial"):
        p = base64.urlsafe_b64encode(json.dumps({"iat": iat, "exp": exp, "plan": plan, "jti": secrets.token_hex(8)}).encode()).decode().rstrip("=")
        return p + "." + sign(p)

    @app.route("/api/activate", methods=["POST"])
    def activate():
        if limited("act", 30):
            return jsonify(error="rate_limited"), 429
        if not secret():
            return jsonify(error="not_configured"), 503
        want = os.environ.get("QP_CODE_SHA256", "").lower()
        owner_configured = bool(os.environ.get("QP_OWNER_ACCESS_CODE") or os.environ.get("QP_OWNER_CODE_SHA256"))
        if not want and not owner_configured:
            return jsonify(error="not_configured"), 503
        body = request.get_json(silent=True) or {}
        raw_code = str(body.get("code", ""))
        now = time.time()
        old = parse_token(str(body.get("token", "")))

        if matches_owner(raw_code):
            if old and old.get("plan") == "owner":
                tok, exp = body["token"], old["exp"]
            else:
                exp = now + OWNER_SECONDS
                tok = make_token(int(now), int(exp), "owner")
            return jsonify(token=tok, expires_at=int(exp), plan="owner", label=LABEL)

        # 试用码：保持原规范化（去空格、转大写），与已存哈希兼容
        code = raw_code.strip().upper().replace(" ", "")
        if not want or not hmac.compare_digest(_sha256_hex(code), want):
            return jsonify(error="bad_code"), 403
        dl = code_deadline()
        if dl and now > dl:
            return jsonify(error="code_expired"), 403
        if old and old.get("plan") != "owner":
            tok, exp = body["token"], old["exp"]
        else:
            exp = now + TRIAL_SECONDS
            if dl:
                exp = min(exp, dl)
            tok = make_token(int(now), int(exp), "trial")
        return jsonify(token=tok, expires_at=int(exp), plan="trial", label=LABEL)

    @app.route("/api/m/snapshot")
    def snapshot():
        t = authed()
        if not t:
            return jsonify(error="unauthorized"), 401
        if limited("snap", 240, 60):
            return jsonify(error="rate_limited"), 429
        d = load_snapshot()
        if d is None:
            return jsonify(error="no_snapshot"), 503
        d["snapshot_source"] = d.pop("_src", "bundled")
        d["server_time"] = int(time.time())
        try:
            feed = d.setdefault("feed", {})
            wv = feed.setdefault("wv", {})
            wv["timeline"] = moves_mod.merge_timeline(wv.get("timeline") or [], d["server_time"])
            wv["tl_sum"] = moves_mod.summarize(wv["timeline"])
        except Exception:
            pass
        kind = t.get("plan") or "trial"
        if kind == "owner":
            d["license"] = {"plan": "长期访问", "kind": "owner", "issued_at": t["iat"], "expires_at": t["exp"],
                            "days_left": None}
        else:
            d["license"] = {"plan": "7 天试用", "kind": "trial", "issued_at": t["iat"], "expires_at": t["exp"],
                            "days_left": max(0, round((t["exp"] - time.time()) / 86400, 1))}
        return jsonify(d)


    def _all_insts():
        s = load_snapshot() or {}
        ins = {q.get("inst") for sl in (s.get("home") or {}).get("sleeves", []) for q in sl.get("pos", []) if q.get("inst")}
        return ins | {a + "-USDT-SWAP" for a in ASSET_LIST}

    def need_auth(bucket="mk", n=900):
        if not authed():
            return jsonify(error="unauthorized"), 401
        if limited(bucket, n, 60):
            return jsonify(error="rate_limited"), 429
        return None

    @app.route("/api/m/tickers")
    def tickers():
        bad = need_auth("tick", 600)
        if bad:
            return bad
        now = time.time()
        if ticker_cache["data"] and now - ticker_cache["t"] < 2:
            body = ticker_cache["data"]
        else:
            got = get_tickers()
            if not got or not got.get("prices"):
                if ticker_cache["data"]:
                    body = dict(ticker_cache["data"]); body["stale"] = True
                else:
                    return jsonify(error="no_price", label=LABEL_V), 503
            else:
                body = {"label": LABEL_V, "source": got.get("source") or "public", "as_of": int(now),
                        "prices": got["prices"], "stale": False}
                ticker_cache["t"] = now; ticker_cache["data"] = body
        return jsonify(body)

    def _asset():
        a = (request.args.get("asset") or "BTC").upper()
        return a if a in ASSET_LIST else None

    @app.route("/api/m/candles")
    def candles():
        bad = need_auth()
        if bad:
            return bad
        a, bar = _asset(), request.args.get("bar", "15m")
        if not a or bar not in BARS:
            return jsonify(error="bad_param"), 400
        val, stale = cached(("c", a, bar), 3, lambda: mk.candles(a, bar))
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, asset=a, bar=bar, stale=stale, label=LABEL_V))

    @app.route("/api/m/book")
    def book():
        bad = need_auth()
        if bad:
            return bad
        a = _asset()
        if not a:
            return jsonify(error="bad_param"), 400
        val, stale = cached(("b", a), 1.5, lambda: mk.book(a))
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, asset=a, stale=stale, label=LABEL_V))

    @app.route("/api/m/trades")
    def trades():
        bad = need_auth()
        if bad:
            return bad
        a = _asset()
        if not a:
            return jsonify(error="bad_param"), 400
        val, stale = cached(("t", a), 2, lambda: mk.trades(a))
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, asset=a, stale=stale, label=LABEL_V))

    @app.route("/api/m/marks")
    def marks():
        bad = need_auth("marks", 600)
        if bad:
            return bad
        import re as _re
        insts = [i for i in (request.args.get("insts") or "").split(",") if _re.fullmatch(r"[A-Z0-9]{2,12}-USDT-SWAP", i)][:40]
        if not insts:
            return jsonify(error="bad_param"), 400
        val, stale = cached(("marks",), 2, lambda: mk.marks(set(_all_insts())))
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        sel = {i: v for i, v in val["marks"].items() if i in insts}
        return jsonify({"source": val["source"], "marks": sel, "stale": stale, "as_of": int(time.time()), "label": LABEL_V})

    @app.route("/api/m/multi")
    def multi():
        bad = need_auth("multi", 300)
        if bad:
            return bad
        val, stale = cached(("multi",), 120, mk.multi)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, as_of=int(time.time()), label="公开数据，仅供参考，纸面观察，不是下单建议"))


    @app.route("/api/m/liqs")
    def liqs():
        bad = need_auth("liqs", 300)
        if bad:
            return bad
        def build():
            snap = liq_col.snapshot()
            # REST 兜底：OKX 可见 + Gate 24h（多接口汇总里已有则复用缓存逻辑，这里现拉一次失败则忽略）
            rest = {}
            mhit = mcache.get(("multi",))
            if mhit and isinstance(mhit[1], dict):
                for c, v in (mhit[1].get("coins") or {}).items():
                    rest[c] = {"gate": v.get("liq_gate")}
            shit = mcache.get(("senti",))
            if shit and isinstance(shit[1], dict):
                for c, v in (shit[1].get("coins") or {}).items():
                    rest.setdefault(c, {})["okx"] = v.get("liq")
            snap["rest_fallback"] = rest
            return snap
        val, stale = cached(("liqs",), 15, build)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, as_of=int(time.time()), label=val.get("label") or "公开数据，仅供参考，纸面观察，不是下单建议"))

    @app.route("/api/m/callers")
    def callers():
        bad = need_auth("callers", 200)
        if bad:
            return bad
        val, stale = cached(("callers",), 60, callers_mod.build)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, as_of=int(time.time()), label=val.get("label") or "仅供参考，纸面观察，未经核实，不是下单建议"))

    @app.route("/api/m/leads")
    def leads():
        bad = need_auth("leads", 120)
        if bad:
            return bad
        val, stale = cached(("leads",), 120, leads_mod.build)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, label=val.get("label") or "仅供参考，未经核实，不是下单建议"))

    @app.route("/api/m/sentiment")
    def sentiment():
        bad = need_auth("senti", 300)
        if bad:
            return bad
        val, stale = cached(("senti",), 120, mk.sentiment)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, as_of=int(time.time()), label="公开数据，纸面观察，不是下单建议"))

    @app.route("/api/m/ratio")
    def ratio():
        bad = need_auth("ratio", 300)
        if bad:
            return bad
        val, stale = cached(("ratio",), 120, mk.ratio)
        if not val:
            return jsonify(error="no_data", label=LABEL_V), 503
        return jsonify(dict(val, stale=stale, as_of=int(time.time()), label="公开数据，未经核实，纸面观察"))

    @app.route("/api/m/meta")
    def meta():
        bad = need_auth("meta", 300)
        if bad:
            return bad
        val, stale = cached(("meta",), 120, mk.meta)
        if not val:
            val = {"funding": {}, "levmax": dict(FALLBACK_MAX_LEV), "lev_source": "fallback"}
        return jsonify(dict(val, stale=stale, label=LABEL_V))

    # 交易终端骨架（仅 OKX/Bitget 模拟盘；代码在 brokers/ 包里，这里只挂载）
    from brokers.api import make_blueprint
    from brokers.registry import Registry
    from brokers.store import Store
    _tstore = Store(os.environ.get("QP_STATE_FILE") or os.path.join(HERE, "data", "state", "terminal.json"))
    from brokers import vaultsync
    vaultsync.restore_on_boot(_tstore)
    app.register_blueprint(make_blueprint(authed, limited, _tstore, Registry(_tstore, transport=terminal_transport)))

    @app.route("/admin")
    @app.route("/admin/<path:p>")
    def no_admin(p=None):
        abort(404)

    return app


app = create_app()
if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 8790)))
