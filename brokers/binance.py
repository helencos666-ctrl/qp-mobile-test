"""Binance USDⓈ-M 期货模拟盘适配器（demo-fapi.binance.com；密钥在 demo.binance.com 的 API 管理里创建）。
只做 USDT 永续。所有请求先过 guard.check_request；实盘主机不在白名单，无法连接。
Binance 的模拟盘没有「查看 Key 权限」的接口（apiRestrictions 只在实盘 SAPI 上），所以是否带提现权限只能请客户勾选确认。"""
from __future__ import annotations

import hashlib
import hmac
import time
import urllib.parse
from decimal import Decimal
from typing import Optional

from .base import (BrokerAdapter, BrokerError, SymbolSpec, Balance, Position, OrderRequest, OrderResult, KeyCheck,
                   parse_client_id)
from .creds import Creds
from .guard import check_request, urllib_transport

HOST = "https://demo-fapi.binance.com"


def _f(x, d=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return d


def _n(x) -> str:
    """'0.10000000' → '0.1'"""
    s = format(Decimal(str(x)), "f")
    return s.rstrip("0").rstrip(".") if "." in s else s


class BinanceDemoAdapter(BrokerAdapter):
    venue, label, kinds = "binance", "Binance", ("swap",)

    def __init__(self, creds: Optional[Creds] = None, env: str = "demo", transport=None):
        if env != "demo":
            raise ValueError("只支持 demo")
        self.env = env
        self._c = creds
        self._tx = transport or urllib_transport
        self._inst = None
        self._px = None
        self._dual = None

    def _req(self, method, path, params=None, signed=False):
        q = {k: str(v) for k, v in (params or {}).items() if v is not None}
        headers = {"User-Agent": "qp-term/0.1"}
        if signed:
            if not self._c:
                raise BrokerError("未连接：没有 Demo API Key")
            q["timestamp"] = str(int(time.time() * 1000))
            q["recvWindow"] = "10000"
            qs = urllib.parse.urlencode(q)
            q_sig = hmac.new(self._c.secret.encode(), qs.encode(), hashlib.sha256).hexdigest()
            qs += "&signature=" + q_sig
            headers["X-MBX-APIKEY"] = self._c.key
        else:
            qs = urllib.parse.urlencode(q)
        url = HOST + path + (("?" + qs) if qs else "")
        check_request("binance", self.env, method, url, headers)
        st, js = self._tx(method, url, headers, None)
        if isinstance(js, dict) and isinstance(js.get("code"), int) and js["code"] < 0:
            raise BrokerError(f"Binance {js['code']}: {js.get('msg', '')}"[:200])
        if st >= 400:
            raise BrokerError(f"Binance HTTP {st}")
        return js

    # ---- 品种 ----
    def _load(self):
        if self._inst and time.time() - self._inst[0] < 600:
            return self._inst[1]
        d = self._req("GET", "/fapi/v1/exchangeInfo")
        out = []
        for r in d.get("symbols", []):
            if r.get("contractType") != "PERPETUAL" or r.get("quoteAsset") != "USDT" or r.get("status") != "TRADING":
                continue
            fl = {f["filterType"]: f for f in r.get("filters", [])}
            lot, pf = fl.get("LOT_SIZE", {}), fl.get("PRICE_FILTER", {})
            mn = fl.get("MIN_NOTIONAL", {})
            out.append(SymbolSpec("binance", r["symbol"], "swap", r.get("baseAsset", ""), "USDT",
                                  _n(pf.get("tickSize", "0.01")), _n(lot.get("stepSize", "1")), _n(lot.get("minQty", "1")),
                                  "1", None, "7x24", min_notional=_n(mn.get("notional", "0"))))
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
            rows = self._req("GET", "/fapi/v1/ticker/price")
            self._px = (time.time(), {r["symbol"]: _f(r.get("price")) for r in rows})
        return {s: self._px[1][s] for s in symbols if s in self._px[1]}

    # ---- 账户 ----
    def check_key(self):
        a = self._req("GET", "/fapi/v2/account", signed=True)
        can_trade = a.get("canTrade") if isinstance(a, dict) else None
        notes = ["Binance 模拟盘不提供「查看 Key 权限」的接口，请确认创建 Key 时只勾了读取和期货交易，没有勾「提现」。",
                 "建议在 API 管理里绑定 IP 白名单。"]
        return KeyCheck(ok=can_trade is not False, can_trade=can_trade, can_withdraw=None, ip_bound=None, demo=True, notes=notes)

    def balances(self):
        out = []
        for r in self._req("GET", "/fapi/v2/balance", signed=True):
            bal = _f(r.get("balance"))
            if bal or _f(r.get("availableBalance")):
                out.append(Balance(r.get("asset", ""), bal + _f(r.get("crossUnPnl")), _f(r.get("availableBalance")), 0.0))
        return out

    def positions(self):
        out = []
        for r in self._req("GET", "/fapi/v2/positionRisk", signed=True):
            n = _f(r.get("positionAmt"))
            if not n:
                continue
            ps = r.get("positionSide", "BOTH")
            side = ps.lower() if ps in ("LONG", "SHORT") else ("long" if n > 0 else "short")
            out.append(Position(r["symbol"], "swap", side, abs(n), _f(r.get("entryPrice")), _f(r.get("markPrice")) or None,
                                _f(r.get("unRealizedProfit")), _f(r.get("leverage")) or None))
        return out

    def open_orders(self):
        return [{"order_id": str(r.get("orderId")), "client_id": r.get("clientOrderId"), "symbol": r.get("symbol"),
                 "side": str(r.get("side", "")).lower(), "size": r.get("origQty"), "price": r.get("price"),
                 "source": parse_client_id(r.get("clientOrderId", ""))["source"]}
                for r in self._req("GET", "/fapi/v1/openOrders", signed=True)]

    def fills(self, limit=50):
        out = []
        for sym in sorted({p.symbol for p in self.positions()})[:5]:      # userTrades 必须带 symbol
            for r in self._req("GET", "/fapi/v1/userTrades", {"symbol": sym, "limit": min(limit, 100)}, signed=True):
                out.append({"symbol": sym, "side": str(r.get("side", "")).lower(), "size": r.get("qty"), "price": r.get("price"),
                            "ts": r.get("time"), "client_id": None, "source": "unknown"})
        return out[:limit]

    # ---- 交易 ----
    def _hedge(self):
        if self._dual is None:
            self._dual = bool(self._req("GET", "/fapi/v1/positionSide/dual", signed=True).get("dualSidePosition"))
        return self._dual

    def place_order(self, req, client_id):
        if req.kind != "swap":
            return OrderResult(False, status="rejected", message="Binance 模拟盘这里只做永续")
        p = {"symbol": req.symbol, "side": req.side.upper(), "type": req.type.upper(), "quantity": req.size,
             "newClientOrderId": client_id}
        if req.type == "limit":
            if not req.price:
                return OrderResult(False, status="rejected", message="限价单需要价格")
            p.update(price=req.price, timeInForce="GTC")
        if self._hedge():
            p["positionSide"] = req.pos_side.upper() if req.pos_side else (
                ("SHORT" if req.side == "buy" else "LONG") if req.reduce_only else ("LONG" if req.side == "buy" else "SHORT"))
        elif req.reduce_only:
            p["reduceOnly"] = "true"
        if req.leverage:
            self._req("POST", "/fapi/v1/leverage", {"symbol": req.symbol, "leverage": req.leverage}, signed=True)
        d = self._req("POST", "/fapi/v1/order", p, signed=True)
        return OrderResult(True, str(d.get("orderId")), d.get("clientOrderId") or client_id, "placed")

    def cancel_order(self, symbol, order_id=None, client_id=None):
        p = {"symbol": symbol}
        if order_id:
            p["orderId"] = order_id
        elif client_id:
            p["origClientOrderId"] = client_id
        else:
            return OrderResult(False, status="rejected", message="缺少订单号")
        d = self._req("DELETE", "/fapi/v1/order", p, signed=True)
        return OrderResult(True, str(d.get("orderId")), d.get("clientOrderId"), "cancelled")

    def amend_order(self, symbol, order_id=None, client_id=None, new_price=None, new_size=None):
        """Binance 改单要求同时给 side/quantity/price（只支持限价单）：缺的从当前挂单里补。"""
        cur = next((o for o in self.open_orders() if o["symbol"] == symbol and
                    ((order_id and o["order_id"] == str(order_id)) or (client_id and o["client_id"] == client_id))), None)
        if not cur:
            return OrderResult(False, status="rejected", message="找不到这张挂单（只能改未成交的限价单）")
        p = {"symbol": symbol, "side": cur["side"].upper(), "quantity": new_size or cur["size"], "price": new_price or cur["price"]}
        p["orderId" if order_id else "origClientOrderId"] = order_id or client_id
        d = self._req("PUT", "/fapi/v1/order", p, signed=True)
        return OrderResult(True, str(d.get("orderId")), d.get("clientOrderId"), "amended")
