# -*- coding: utf-8 -*-
"""平台带单公开榜 + 实时持仓。只读各所公开接口，无密钥、无登录、无 cookie。
只收录能拉到完整实时持仓字段（品种、方向、杠杆、开仓价、未实现盈亏）的交易员；
接口失败的平台记 error，交易员列表为空。不是下单建议。"""
import json, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed

_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
OKX_LEADERS = "https://www.okx.com/api/v5/copytrading/public-lead-traders"
OKX_POS = "https://www.okx.com/api/v5/copytrading/public-current-subpositions"
BN_LIST = "https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/home-page/query-list"
BN_POS = "https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-data/positions"
BYBIT_REC = "https://api.bybit.com/v5/copy-trade/recommend-leader-list"
BITGET_TRY = "https://api.bitget.com/api/v2/copy/mix-trader/query-traders"
LABEL = "仅供参考，公开带单榜与公开持仓，未经核实，不是下单建议。"


def _f(x, default=None):
    try:
        if x is None or x == "":
            return default
        return float(x)
    except (TypeError, ValueError):
        return default


def _http(url, method="GET", body=None, timeout=12, origin=None):
    host = url.split("/")[2]
    origin = origin or ("https://" + host)
    h = {"User-Agent": _UA, "Accept": "application/json", "Origin": origin, "Referer": origin + "/"}
    data = None
    if body is not None:
        h["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def _coin(inst):
    s = (inst or "").upper().replace("_", "").replace("-", "")
    for suf in ("USDTSWAP", "USDCSWAP", "PERP", "USDT", "USDC"):
        if s.endswith(suf):
            s = s[: -len(suf)]
            break
    return s or inst


def _pos_ok(p):
    return bool(p.get("coin") and p.get("side") in ("long", "short")
                and p.get("entry") and p.get("lev")
                and (p.get("upnl") is not None or p.get("usd") is not None))


def _fetch_okx():
    d = _http(OKX_LEADERS + "?instType=SWAP&sortType=pnl&limit=20", origin="https://www.okx.com")
    if str(d.get("code")) != "0":
        raise RuntimeError("okx leaders code=" + str(d.get("code")))
    ranks = ((d.get("data") or [{}])[0] or {}).get("ranks") or []
    traders = []

    def one(item):
        code = item.get("uniqueCode")
        if not code:
            return None
        try:
            p = _http(f"{OKX_POS}?instType=SWAP&uniqueCode={code}", origin="https://www.okx.com")
        except Exception:
            return None
        if str(p.get("code")) != "0":
            return None
        positions = []
        for raw in p.get("data") or []:
            inst = raw.get("instId") or ""
            if not inst or inst in ("未披露合约", ""):
                continue
            side = (raw.get("posSide") or "").lower()
            if side not in ("long", "short"):
                continue
            qty = _f(raw.get("subPos")) or _f(raw.get("size"))
            entry = _f(raw.get("openAvgPx"))
            lev = _f(raw.get("lever"))
            upnl = _f(raw.get("upl"), 0)
            mark = _f(raw.get("markPx"))
            usd = None
            if qty and (mark or entry):
                usd = abs(qty) * (mark or entry)
            elif _f(raw.get("margin")) and lev:
                usd = abs(_f(raw.get("margin"))) * abs(lev)
            rec = {"coin": _coin(inst), "inst": inst, "side": side, "lev": lev,
                   "qty": qty, "entry": entry, "upnl": upnl, "usd": usd, "mark": mark}
            if _pos_ok(rec):
                positions.append(rec)
        wr = _f(item.get("winRatio"))
        return {
            "id": "okx-" + code, "name": item.get("nickName") or code, "platform": "okx",
            "roi_7d": None, "roi_30d": (_f(item.get("pnlRatio")) or 0) * 100.0,
            "pnl_7d": None, "pnl_30d": _f(item.get("pnl")),
            "win_rate": None if wr is None else wr * 100.0,
            "copiers": _f(item.get("copyTraderNum")),
            "aum": _f(item.get("aum")),
            "positions": positions, "empty": not positions,
            "url": "https://www.okx.com/copy-trading/account/" + code,
            "source": "OKX 官方公开 copytrading（public-lead-traders + public-current-subpositions）",
        }

    with ThreadPoolExecutor(6) as ex:
        futs = [ex.submit(one, it) for it in ranks[:12]]
        for fut in as_completed(futs):
            try:
                t = fut.result()
            except Exception:
                t = None
            if t:
                traders.append(t)
    traders.sort(key=lambda t: (t.get("pnl_30d") is not None, t.get("pnl_30d") or 0), reverse=True)
    return {
        "id": "okx", "name": "OKX", "ok": True, "error": None,
        "source": "OKX 官方公开 copytrading 接口", "traders": traders,
        "as_of": int(time.time()),
    }


def _fetch_binance():
    def lst(rng):
        d = _http(BN_LIST, "POST", {"pageNumber": 1, "pageSize": 15, "timeRange": rng, "dataType": "PNL", "sort": "DESC"},
                  origin="https://www.binance.com")
        if not d.get("success") and d.get("code") not in ("000000", 0, "0", None):
            raise RuntimeError("binance list " + str(d.get("code") or d.get("message")))
        return (d.get("data") or {}).get("list") or []

    rows30 = lst("30D")
    try:
        rows7 = lst("7D")
    except Exception:
        rows7 = []
    by7 = {str(x.get("leadPortfolioId")): x for x in rows7}

    def one(item):
        pid = str(item.get("leadPortfolioId") or "")
        if not pid:
            return None
        try:
            p = _http(BN_POS + "?portfolioId=" + pid, origin="https://www.binance.com")
        except Exception:
            return None
        if p.get("success") is False and p.get("code") not in ("000000", 0, "0", None):
            return None
        raws = p.get("data") or []
        if not isinstance(raws, list):
            return None
        positions = []
        for raw in raws:
            amt = _f(raw.get("positionAmount"), 0) or 0
            if not amt:
                continue
            sym = raw.get("symbol") or ""
            side_raw = (raw.get("positionSide") or "").upper()
            if side_raw == "SHORT" or amt < 0:
                side = "short"
            elif side_raw == "LONG" or amt > 0:
                side = "long"
            else:
                continue
            rec = {
                "coin": _coin(sym), "inst": sym, "side": side,
                "lev": _f(raw.get("leverage")), "qty": abs(amt),
                "entry": _f(raw.get("entryPrice")),
                "upnl": _f(raw.get("unrealizedProfit"), 0),
                "usd": abs(_f(raw.get("notionalValue"), 0) or 0) or None,
                "mark": _f(raw.get("markPrice")),
            }
            if _pos_ok(rec):
                positions.append(rec)
        a7 = by7.get(pid) or {}
        wr = _f(item.get("winRate"))
        return {
            "id": "bn-" + pid, "name": item.get("nickname") or pid, "platform": "binance",
            "roi_7d": _f(a7.get("roi")), "roi_30d": _f(item.get("roi")),
            "pnl_7d": _f(a7.get("pnl")), "pnl_30d": _f(item.get("pnl")),
            "win_rate": wr, "copiers": _f(item.get("currentCopyCount")) or _f(item.get("badgeCopierCount")),
            "aum": _f(item.get("aum")) or _f(item.get("copyAum")),
            "positions": positions, "empty": not positions,
            "url": "https://www.binance.com/en/copy-trading/lead-details/" + pid,
            "source": "Binance 公开带单首页榜 + lead-data/positions",
        }

    traders = []
    with ThreadPoolExecutor(6) as ex:
        futs = [ex.submit(one, it) for it in rows30[:10]]
        for fut in as_completed(futs):
            try:
                t = fut.result()
            except Exception:
                t = None
            if t:
                traders.append(t)
    traders.sort(key=lambda t: (t.get("pnl_30d") is not None, t.get("pnl_30d") or 0), reverse=True)
    return {
        "id": "binance", "name": "Binance", "ok": True, "error": None,
        "source": "Binance 公开带单接口（home-page/query-list + lead-data/positions）",
        "traders": traders, "as_of": int(time.time()),
    }


def _fetch_bybit():
    # 尝试官方推荐榜；若没有公开持仓字段则整所标记失败（不收录不完整条目）
    d = _http(BYBIT_REC, origin="https://www.bybit.com")
    # 未知结构或需登录时直接失败
    raise RuntimeError("no public live position endpoint (" + str(type(d).__name__) + ")")


def _fetch_bitget():
    _http(BITGET_TRY, origin="https://www.bitget.com")
    raise RuntimeError("no public live position endpoint without key")


def _safe(name, fn):
    t0 = time.time()
    try:
        out = fn()
        out["ms"] = int((time.time() - t0) * 1000)
        return out
    except Exception as e:
        return {"id": name, "name": {"okx": "OKX", "binance": "Binance", "bybit": "Bybit", "bitget": "Bitget"}.get(name, name),
                "ok": False, "error": type(e).__name__ + ": " + str(e)[:160], "traders": [],
                "source": None, "as_of": int(time.time()), "ms": int((time.time() - t0) * 1000)}


def build():
    jobs = [("okx", _fetch_okx), ("binance", _fetch_binance), ("bybit", _fetch_bybit), ("bitget", _fetch_bitget)]
    platforms = []
    with ThreadPoolExecutor(4) as ex:
        futs = {ex.submit(_safe, n, fn): n for n, fn in jobs}
        got = {}
        for fut in as_completed(futs):
            got[futs[fut]] = fut.result()
    for n, _ in jobs:
        platforms.append(got.get(n) or _safe(n, lambda: (_ for _ in ()).throw(RuntimeError("missing"))))
    return {
        "label": LABEL,
        "note": "只展示能读到实时持仓字段的带单员；空仓会标明「当前空仓」。接口失败的平台显示 —。",
        "as_of": int(time.time()),
        "platforms": platforms,
    }
