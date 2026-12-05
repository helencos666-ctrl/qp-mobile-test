"""虚拟盘引擎（纯计算，无网络、无密钥、不下真实单）。【虚拟模拟，不是真实交易】
与 static/sim.js 公式保持一致，供单元测试使用。"""
import copy, math

TAKER_FEE = 0.0005  # 0.05%
START_CASH = 10000.0
MAINT_RATE = 0.005  # 维持保证金占名义 0.5%
ASSETS = ("BTC", "ETH", "SOL", "BNB", "XRP", "DOGE")
LEVERAGES = (1, 3, 5)
LABEL = "【虚拟模拟，不是真实交易】"


def blank_book():
    return {"label": LABEL, "cash": START_CASH, "positions": [], "history": [], "seq": 1}


def _r(x, n=10):
    return round(float(x), n)


def buy_px(p):
    return float(p.get("ask") or p.get("last") or 0)


def sell_px(p):
    return float(p.get("bid") or p.get("last") or 0)


def mark_px(p):
    if not p:
        return 0.0
    if p.get("last"):
        return float(p["last"])
    bid, ask = p.get("bid"), p.get("ask")
    if bid and ask:
        return (float(bid) + float(ask)) / 2
    return float(bid or ask or 0)


def liq_price(entry, side, leverage):
    entry, leverage = float(entry), float(leverage)
    if leverage <= 0:
        return None
    if side == "long":
        return _r(entry * (1 + MAINT_RATE - 1 / leverage), 8)
    return _r(entry * (1 - MAINT_RATE + 1 / leverage), 8)


def liq_move_pct(side, leverage):
    """距离开仓价大约涨/跌多少会触及强平（不含价差）。"""
    lev = float(leverage)
    if side == "long":
        return _r((1 / lev - MAINT_RATE) * 100, 2)
    return _r((1 / lev - MAINT_RATE) * 100, 2)


def upnl(pos, mark):
    mark = float(mark)
    if pos["kind"] == "spot":
        return _r((mark - pos["entry"]) * pos["qty"])
    sign = 1 if pos["side"] == "long" else -1
    return _r((mark - pos["entry"]) * pos["qty"] * sign)


def _maint(pos):
    if pos["kind"] != "perp":
        return 0.0
    return _r(pos["entry"] * pos["qty"] * MAINT_RATE)


def equity(book, prices):
    e = float(book["cash"])
    for p in book["positions"]:
        mk = mark_px(prices.get(p["asset"]) or {}) or p["entry"]
        if p["kind"] == "spot":
            e += p["qty"] * mk
        else:
            e += p["margin"] + upnl(p, mk)
    return _r(e, 8)


def _hist(book, rec):
    rec = dict(rec)
    rec["id"] = book["seq"]
    book["seq"] += 1
    rec["label"] = LABEL
    book["history"].insert(0, rec)
    book["history"] = book["history"][:200]


def _need_px(prices, asset, side="buy"):
    p = (prices or {}).get(asset) or {}
    px = buy_px(p) if side == "buy" else sell_px(p)
    return (px if px > 0 else 0), p


def preview(book, order, prices):
    typ = order.get("type")
    asset = (order.get("asset") or "").upper()
    if typ in ("spot_buy", "open") and typ != "open":
        pass
    if asset not in ASSETS:
        return {"ok": False, "error": "bad_asset"}
    if typ == "spot_buy":
        amount = float(order.get("amount_usdt") or 0)
        if amount <= 0:
            return {"ok": False, "error": "bad_amount"}
        px, _ = _need_px(prices, asset, "buy")
        if px <= 0:
            return {"ok": False, "error": "no_price"}
        notional = amount / (1 + TAKER_FEE)
        fee = _r(notional * TAKER_FEE)
        qty = _r(notional / px)
        if book["cash"] + 1e-12 < amount:
            return {"ok": False, "error": "insufficient", "need": amount, "cash": book["cash"]}
        return {"ok": True, "type": typ, "asset": asset, "px": px, "qty": qty, "fee": fee,
                "notional": _r(notional), "cash_after": _r(book["cash"] - notional - fee)}
    if typ == "spot_sell":
        held = sum(p["qty"] for p in book["positions"] if p["kind"] == "spot" and p["asset"] == asset)
        qty = held if order.get("qty") in (None, "", "all") else float(order.get("qty") or 0)
        if qty <= 0 or qty > held + 1e-12:
            return {"ok": False, "error": "no_position" if held <= 0 else "bad_qty", "held": held}
        px, _ = _need_px(prices, asset, "sell")
        if px <= 0:
            return {"ok": False, "error": "no_price"}
        notional = qty * px
        fee = _r(notional * TAKER_FEE)
        return {"ok": True, "type": typ, "asset": asset, "px": px, "qty": _r(qty), "fee": fee,
                "notional": _r(notional), "proceeds": _r(notional - fee),
                "cash_after": _r(book["cash"] + notional - fee)}
    if typ == "open":
        side = order.get("side")
        lev = int(order.get("leverage") or 1)
        margin = float(order.get("margin") or 0)
        if side not in ("long", "short") or lev not in LEVERAGES or margin <= 0:
            return {"ok": False, "error": "bad_order"}
        px, _ = _need_px(prices, asset, "buy" if side == "long" else "sell")
        if px <= 0:
            return {"ok": False, "error": "no_price"}
        notional = margin * lev
        fee = _r(notional * TAKER_FEE)
        need = margin + fee
        if book["cash"] + 1e-12 < need:
            return {"ok": False, "error": "insufficient", "need": need, "cash": book["cash"]}
        qty = _r(notional / px)
        liq = liq_price(px, side, lev)
        move = liq_move_pct(side, lev)
        direction = "下跌" if side == "long" else "上涨"
        warn = (f"{lev}倍{'做多' if side=='long' else '做空'}，价格大约{direction} {move}% 将触发模拟强平"
                f"（另扣 0.05% 手续费）。【虚拟模拟，不是真实交易】")
        return {"ok": True, "type": typ, "asset": asset, "side": side, "px": px, "qty": qty,
                "fee": fee, "margin": margin, "leverage": lev, "notional": _r(notional),
                "liq": liq, "warning": warn, "cash_after": _r(book["cash"] - need)}
    return {"ok": False, "error": "bad_type"}


def apply_order(book, order, prices, now):
    prev = preview(book, order, prices)
    if not prev["ok"]:
        return prev
    b = copy.deepcopy(book)
    typ, asset = prev["type"], prev["asset"]
    if typ == "spot_buy":
        b["cash"] = _r(b["cash"] - prev["notional"] - prev["fee"])
        found = next((p for p in b["positions"] if p["kind"] == "spot" and p["asset"] == asset), None)
        if found:
            tot = found["qty"] * found["entry"] + prev["notional"]
            found["qty"] = _r(found["qty"] + prev["qty"])
            found["entry"] = _r(tot / found["qty"]) if found["qty"] else prev["px"]
        else:
            b["positions"].append({"id": f"S{b['seq']}", "kind": "spot", "asset": asset, "side": "long",
                                   "qty": prev["qty"], "entry": prev["px"], "leverage": 1, "margin": 0,
                                   "opened": now})
        _hist(b, {"t": now, "action": "买入", "asset": asset, "side": "long", "qty": prev["qty"],
                  "px": prev["px"], "fee": prev["fee"], "pnl": None, "lev": 1})
    elif typ == "spot_sell":
        qty, left = prev["qty"], prev["qty"]
        for p in list(b["positions"]):
            if p["kind"] != "spot" or p["asset"] != asset or left <= 0:
                continue
            take = min(p["qty"], left)
            p["qty"] = _r(p["qty"] - take)
            left = _r(left - take)
            if p["qty"] <= 1e-12:
                b["positions"].remove(p)
        b["cash"] = _r(b["cash"] + prev["proceeds"])
        _hist(b, {"t": now, "action": "卖出", "asset": asset, "side": "sell", "qty": qty,
                  "px": prev["px"], "fee": prev["fee"], "pnl": None, "lev": 1})
    elif typ == "open":
        b["cash"] = _r(b["cash"] - prev["margin"] - prev["fee"])
        pid = f"P{b['seq']}"
        b["positions"].append({"id": pid, "kind": "perp", "asset": asset, "side": prev["side"],
                               "qty": prev["qty"], "entry": prev["px"], "leverage": prev["leverage"],
                               "margin": prev["margin"], "liq": prev["liq"], "opened": now})
        _hist(b, {"t": now, "action": "开多" if prev["side"] == "long" else "开空", "asset": asset,
                  "side": prev["side"], "qty": prev["qty"], "px": prev["px"], "fee": prev["fee"],
                  "pnl": None, "lev": prev["leverage"]})
    b["label"] = LABEL
    prev = {**prev, "book": b}
    return prev


def close_position(book, pid, prices, now, reason="平仓"):
    b = copy.deepcopy(book)
    pos = next((p for p in b["positions"] if p["id"] == pid), None)
    if not pos:
        return {"ok": False, "error": "not_found"}
    side = "sell" if pos["kind"] == "spot" or pos["side"] == "long" else "buy"
    px, _ = _need_px(prices, pos["asset"], side)
    if px <= 0:
        return {"ok": False, "error": "no_price"}
    fee = _r(pos["qty"] * px * TAKER_FEE)
    if pos["kind"] == "spot":
        proceeds = _r(pos["qty"] * px - fee)
        pnl = _r(proceeds - pos["qty"] * pos["entry"])
        b["cash"] = _r(b["cash"] + proceeds)
    else:
        pnl = upnl(pos, px)
        b["cash"] = _r(b["cash"] + pos["margin"] + pnl - fee)
    b["positions"] = [p for p in b["positions"] if p["id"] != pid]
    _hist(b, {"t": now, "action": reason, "asset": pos["asset"], "side": pos.get("side"),
              "qty": pos["qty"], "px": px, "fee": fee, "pnl": pnl, "lev": pos.get("leverage") or 1})
    return {"ok": True, "book": b, "px": px, "fee": fee, "pnl": pnl}


def check_liquidations(book, prices, now):
    b = copy.deepcopy(book)
    closed = []
    for pos in list(b["positions"]):
        if pos["kind"] != "perp":
            continue
        mk = mark_px(prices.get(pos["asset"]) or {})
        if mk <= 0:
            continue
        if pos["margin"] + upnl(pos, mk) <= _maint(pos) + 1e-9:
            res = close_position(b, pos["id"], prices, now, reason="强平")
            if res.get("ok"):
                b = res["book"]
                closed.append(pos["id"])
    return {"book": b, "closed": closed}


def reset_book(now):
    b = blank_book()
    _hist(b, {"t": now, "action": "重置", "asset": "", "side": None, "qty": 0, "px": 0, "fee": 0,
              "pnl": None, "lev": None})
    return b
