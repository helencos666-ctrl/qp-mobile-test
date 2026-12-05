"""Bitget 模拟盘适配器（paptrading: 1，USDT-FUTURES）。与现有 s07_bitget_demo.py 同一环境约定。"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import urllib.parse
from decimal import Decimal
from typing import Optional

from .base import (BrokerAdapter, BrokerError, SymbolSpec, Balance, Position, OrderRequest, OrderResult, KeyCheck,
                   parse_client_id, make_client_id)
from .creds import Creds
from .guard import check_request, urllib_transport

HOST = "https://api.bitget.com"
PRODUCT, COIN = "USDT-FUTURES", "USDT"


def _f(x, d=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return d


def _dstr(d: Decimal) -> str:
    s = format(d, "f")
    return s.rstrip("0").rstrip(".") if "." in s else s


class BitgetDemoAdapter(BrokerAdapter):
    venue, label, kinds = "bitget", "Bitget", ("swap",)

    def __init__(self, creds: Optional[Creds] = None, env: str = "demo", transport=None):
        if env != "demo":
            raise ValueError("只支持 demo")
        self.env = env
        self._c = creds
        self._tx = transport or urllib_transport
        self._inst = None
        self._px = None
        self._posmode = None

    def _req(self, method, path, query=None, body=None, auth=True):
        qs = ("?" + urllib.parse.urlencode(query)) if query else ""
        payload = json.dumps(body, separators=(",", ":")) if body is not None else ""
        headers = {"Content-Type": "application/json", "paptrading": "1", "locale": "en-US", "User-Agent": "qp-term/0.1"}
        if auth:
            if not self._c:
                raise BrokerError("未连接：没有 Demo API Key")
            ts = str(int(time.time() * 1000))
            sig = base64.b64encode(hmac.new(self._c.secret.encode(), (ts + method + path + qs + payload).encode(),
                                            hashlib.sha256).digest()).decode()
            headers.update({"ACCESS-KEY": self._c.key, "ACCESS-SIGN": sig, "ACCESS-TIMESTAMP": ts,
                            "ACCESS-PASSPHRASE": self._c.passphrase})
        url = HOST + path + qs
        check_request("bitget", self.env, method, url, headers)
        st, js = self._tx(method, url, headers, payload or None)
        if str(js.get("code", "00000")) not in ("00000", "0"):
            raise BrokerError(f"Bitget {js.get('code')}: {js.get('msg', '')}"[:200])
        if st >= 400:
            raise BrokerError(f"Bitget HTTP {st}")
        return js.get("data")

    # ---- 品种 ----
    def _load(self):
        if self._inst and time.time() - self._inst[0] < 600:
            return self._inst[1]
        rows = self._req("GET", "/api/v2/mix/market/contracts", {"productType": PRODUCT}, auth=False) or []
        out = []
        for r in rows:
            if r.get("symbolStatus") not in (None, "normal") or r.get("symbolType", "perpetual") != "perpetual":
                continue
            pp = int(_f(r.get("pricePlace")))
            step = Decimal(str(r.get("priceEndStep") or "1"))
            tick = _dstr(step * (Decimal(10) ** -pp))
            out.append(SymbolSpec("bitget", r["symbol"], "swap", r.get("baseCoin", ""), r.get("quoteCoin", "USDT"), tick,
                                  str(r.get("sizeMultiplier") or "1"), str(r.get("minTradeNum") or "1"), "1",
                                  int(_f(r.get("maxLever"))) or None, "7x24",
                                  min_notional=str(r.get("minTradeUSDT") or "0")))
        self._inst = (time.time(), out)
        return out

    def search_symbols(self, q, kind=None, limit=30):
        if kind and kind != "swap":
            return []
        q = (q or "").strip().upper()
        rows = self._load()
        if q:
            rows = [s for s in rows if s.base == q] + [s for s in rows if q in s.symbol and s.base != q]
        return rows[:limit]

    def get_symbol_spec(self, symbol, kind):
        return next((s for s in self._load() if s.symbol == symbol), None) if kind == "swap" else None

    def last_prices(self, symbols, kind):
        if kind != "swap":
            return {}
        if not self._px or time.time() - self._px[0] > 5:
            rows = self._req("GET", "/api/v2/mix/market/tickers", {"productType": PRODUCT}, auth=False) or []
            self._px = (time.time(), {r["symbol"]: _f(r.get("lastPr")) for r in rows})
        return {s: self._px[1][s] for s in symbols if s in self._px[1]}

    # ---- 账户 ----
    def check_key(self):
        d = self._req("GET", "/api/v2/spot/account/info") or {}
        auth = [str(a).lower() for a in (d.get("authorities") or [])]
        notes = []
        # Bitget 返回的是权限代码（如 cpor/coor），官方没有公开对照表：只要出现带 wd/withdraw 字样的就拒绝，
        # 其余一律标成「需人工确认」，由客户在引导页勾选确认。
        wd = True if any("withdraw" in a or a.startswith("wd") for a in auth) else None
        if wd:
            notes.append("这把 Key 带提现权限，已拒绝。请重新创建，只勾选「交易」")
        else:
            notes.append("Bitget 不直接告诉我们是否有提现权限，请确认创建 Key 时没有勾选「提现」")
        ip = bool(d.get("ips")) if "ips" in d else None
        if ip is False:
            notes.append("建议绑定 IP 白名单")
        return KeyCheck(ok=not wd, can_trade=True if auth else None, can_withdraw=wd, ip_bound=ip, demo=True, notes=notes)

    def balances(self):
        return [Balance(r.get("marginCoin", ""), _f(r.get("accountEquity")), _f(r.get("available")), _f(r.get("locked")))
                for r in (self._req("GET", "/api/v2/mix/account/accounts", {"productType": PRODUCT}) or [])]

    def positions(self):
        out = []
        for r in (self._req("GET", "/api/v2/mix/position/all-position", {"productType": PRODUCT, "marginCoin": COIN}) or []):
            n = _f(r.get("total"))
            if n:
                out.append(Position(r["symbol"], "swap", r.get("holdSide", "long"), n, _f(r.get("openPriceAvg")),
                                    _f(r.get("markPrice")) or None, _f(r.get("unrealizedPL")), _f(r.get("leverage")) or None))
        return out

    def open_orders(self):
        d = self._req("GET", "/api/v2/mix/order/orders-pending", {"productType": PRODUCT}) or {}
        return [{"order_id": r.get("orderId"), "client_id": r.get("clientOid"), "symbol": r.get("symbol"), "side": r.get("side"),
                 "size": r.get("size"), "price": r.get("price"), "source": parse_client_id(r.get("clientOid", ""))["source"]}
                for r in (d.get("entrustedList") or [])]

    def fills(self, limit=50):
        d = self._req("GET", "/api/v2/mix/order/fills", {"productType": PRODUCT, "limit": str(min(limit, 100))}) or {}
        return [{"symbol": r.get("symbol"), "side": r.get("side"), "size": r.get("baseVolume"), "price": r.get("price"),
                 "ts": r.get("cTime"), "client_id": None, "source": "unknown"} for r in (d.get("fillList") or [])]

    # ---- 交易 ----
    def _pos_mode(self, symbol):
        if self._posmode is None:
            d = self._req("GET", "/api/v2/mix/account/account", {"symbol": symbol, "productType": PRODUCT, "marginCoin": COIN}) or {}
            self._posmode = d.get("posMode", "one_way_mode")
        return self._posmode

    def place_order(self, req, client_id):
        if req.kind != "swap":
            return OrderResult(False, status="rejected", message="Bitget 模拟盘只支持永续")
        body = {"symbol": req.symbol, "productType": PRODUCT, "marginMode": req.margin_mode, "marginCoin": COIN,
                "size": req.size, "side": req.side, "orderType": req.type, "clientOid": client_id}
        if req.type == "limit":
            if not req.price:
                return OrderResult(False, status="rejected", message="限价单需要价格")
            body["price"] = req.price
        if self._pos_mode(req.symbol) == "hedge_mode":
            body["tradeSide"] = "close" if req.reduce_only else "open"
        elif req.reduce_only:
            body["reduceOnly"] = "YES"
        if req.leverage:
            self._req("POST", "/api/v2/mix/account/set-leverage",
                      body={"symbol": req.symbol, "productType": PRODUCT, "marginCoin": COIN, "leverage": str(req.leverage)})
        d = self._req("POST", "/api/v2/mix/order/place-order", body=body) or {}
        return OrderResult(True, d.get("orderId"), d.get("clientOid") or client_id, "placed")

    def cancel_order(self, symbol, order_id=None, client_id=None):
        body = {"symbol": symbol, "productType": PRODUCT, "marginCoin": COIN}
        if order_id:
            body["orderId"] = order_id
        elif client_id:
            body["clientOid"] = client_id
        else:
            return OrderResult(False, status="rejected", message="缺少订单号")
        d = self._req("POST", "/api/v2/mix/order/cancel-order", body=body) or {}
        return OrderResult(True, d.get("orderId"), d.get("clientOid"), "cancelled")

    def amend_order(self, symbol, order_id=None, client_id=None, new_price=None, new_size=None):
        body = {"symbol": symbol, "productType": PRODUCT, "newClientOid": make_client_id("manual")}
        if order_id:
            body["orderId"] = order_id
        elif client_id:
            body["clientOid"] = client_id
        if new_price:
            body["newPrice"] = new_price
        if new_size:
            body["newSize"] = new_size
        d = self._req("POST", "/api/v2/mix/order/modify-order", body=body) or {}
        return OrderResult(True, d.get("orderId"), d.get("clientOid"), "amended")
