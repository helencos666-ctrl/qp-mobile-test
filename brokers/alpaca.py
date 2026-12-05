"""Alpaca 美股纸上交易适配器（paper-api.alpaca.markets）。只做美股、纸上交易；实盘主机不在 guard 白名单里。
品种：随包的 NASDAQ/NYSE 代码表（data/us_symbols.tsv，Alpaca 的 assets 接口需要密钥，所以不依赖它搜索）；
连上 Key 后，加品种时用 /v2/assets/{代码} 校正「能否交易 / 能否碎股」。
下单：市价 / 限价；碎股（数量可以是小数，最小 1 美元）；盘前盘后只能限价整股（限价单自动带 extended_hours）。"""
from __future__ import annotations

import os
import urllib.parse
from decimal import Decimal, ROUND_DOWN
from typing import Optional

from . import usmarket
from .base import (BrokerAdapter, BrokerError, SymbolSpec, Balance, Position, OrderRequest, OrderResult, KeyCheck,
                   parse_client_id)
from .creds import Creds
from .guard import check_request, urllib_transport

PAPER = "https://paper-api.alpaca.markets"
DATA = "https://data.alpaca.markets"
_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "us_symbols.tsv")
POPULAR = ("AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "SPY", "QQQ", "AMD", "NFLX", "COIN")
FRAC = "0.000000001"
_cache = {}


def _f(x, d=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return d


def load_symbols():
    if "rows" not in _cache:
        rows = []
        try:
            with open(_FILE, encoding="utf-8") as f:
                for line in f:
                    if line.startswith("#") or not line.strip():
                        continue
                    p = line.rstrip("\n").split("\t")
                    if len(p) >= 4:
                        rows.append(p[:4])
        except OSError:
            pass
        _cache["rows"] = rows
        _cache["by"] = {r[0]: r for r in rows}
    return _cache["rows"]


def _spec(row, fractional=True, tradable=True) -> SymbolSpec:
    sym, name, ex, typ = row
    return SymbolSpec("alpaca", sym, "stock", sym, "USD", "0.01", FRAC if fractional else "1", FRAC if fractional else "1", "1", None,
                      usmarket.SESSIONS_TEXT, "live" if tradable else "inactive", tradable, "1" if fractional else "0",
                      name + (" · ETF" if typ == "E" else ""), "1", fractional, ex)


class AlpacaPaperAdapter(BrokerAdapter):
    venue, label, kinds = "alpaca", "美股", ("stock",)

    def __init__(self, creds: Optional[Creds] = None, env: str = "demo", transport=None):
        if env != "demo":
            raise ValueError("只支持纸上交易（demo）")
        self.env = env
        self._c = creds
        self._tx = transport or urllib_transport
        self._px = {}

    def _req(self, method, path, query=None, body=None, data=False, auth=True):
        import json
        qs = ("?" + urllib.parse.urlencode(query)) if query else ""
        headers = {"Accept": "application/json", "User-Agent": "qp-term/0.1"}
        if auth:
            if not self._c:
                raise BrokerError("未连接：没有纸上交易 API Key")
            headers["APCA-API-KEY-ID"] = self._c.key
            headers["APCA-API-SECRET-KEY"] = self._c.secret
        payload = None
        if body is not None:
            payload = json.dumps(body, separators=(",", ":"))
            headers["Content-Type"] = "application/json"
        url = (DATA if data else PAPER) + path + qs
        check_request("alpaca", self.env, method, url, headers)
        st, js = self._tx(method, url, headers, payload)
        if st >= 400:
            msg = (js or {}).get("message", "") if isinstance(js, dict) else ""
            raise BrokerError(f"Alpaca {st}: {msg}"[:200])
        return js

    # ---- 品种（随包代码表）----
    def search_symbols(self, q, kind=None, limit=30):
        if kind and kind != "stock":
            return []
        rows = load_symbols()
        q = (q or "").strip()
        if not q:
            by = _cache["by"]
            return [_spec(by[s]) for s in POPULAR if s in by][:limit]
        qu, ql = q.upper(), q.lower()
        exact = [r for r in rows if r[0] == qu]
        pre = [r for r in rows if r[0].startswith(qu) and r[0] != qu]
        name = [r for r in rows if ql in r[1].lower() and not r[0].startswith(qu)]
        return [_spec(r) for r in (exact + pre + name)[:limit]]

    def get_symbol_spec(self, symbol, kind):
        if kind != "stock":
            return None
        load_symbols()
        row = _cache["by"].get(symbol.upper())
        if not row:
            return None
        if not self._c:
            return _spec(row)
        try:                                  # 连上 Key 后用 Alpaca 自己的资产信息校正
            a = self._req("GET", "/v2/assets/" + urllib.parse.quote(row[0]))
        except (BrokerError, OSError):
            return _spec(row)
        s = _spec(row, fractional=bool(a.get("fractionable")), tradable=bool(a.get("tradable")) and a.get("status") == "active")
        if a.get("exchange"):
            s.exchange = a["exchange"]
        return s

    def last_prices(self, symbols, kind):
        if kind != "stock" or not symbols:
            return {}
        out = {}
        for i in range(0, len(symbols), 100):
            part = symbols[i:i + 100]
            d = self._req("GET", "/v2/stocks/trades/latest", {"symbols": ",".join(part), "feed": "iex"}, data=True)
            for s, t in (d.get("trades") or {}).items():
                out[s] = _f(t.get("p"))
        return out

    # ---- 时段 ----
    def market_status(self):
        st = usmarket.status()
        st["sessions"] = usmarket.SESSIONS_TEXT
        return st

    def clock(self):
        """连上 Key 后取 Alpaca 官方时钟（以它为准校验我们的本地规则）。"""
        c = self._req("GET", "/v2/clock")
        return {"is_open": bool(c.get("is_open")), "next_open": c.get("next_open"), "next_close": c.get("next_close")}

    def session_check(self, req):
        s = usmarket.status()["session"]
        frac = Decimal(req.size) % 1 != 0
        if s in ("pre", "after"):
            if req.type != "limit":
                return "盘前盘后只能下限价单"
            if frac:
                return "盘前盘后不支持碎股，请下整股，或等盘中（按保守规则，未核实 Alpaca 是否放开）"
        return None

    # ---- 账户 ----
    def check_key(self):
        a = self._req("GET", "/v2/account")
        blocked = bool(a.get("trading_blocked") or a.get("account_blocked"))
        ok = str(a.get("status", "")).upper() == "ACTIVE" and not blocked
        notes = ["这是纸上交易（Paper）Key：只能下模拟单；Alpaca 的交易 API 没有提现功能。"]
        if not ok:
            notes.append("账户状态不是 ACTIVE 或被限制交易，请到 Alpaca 后台查看。")
        return KeyCheck(ok=ok, can_trade=not blocked, can_withdraw=False, ip_bound=None, demo=True, notes=notes)

    def balances(self):
        a = self._req("GET", "/v2/account")
        return [Balance("USD", _f(a.get("equity")), _f(a.get("cash")), 0.0)]

    def positions(self):
        out = []
        for r in self._req("GET", "/v2/positions"):
            n = _f(r.get("qty"))
            if n:
                out.append(Position(r["symbol"], "stock", "short" if r.get("side") == "short" or n < 0 else "long", abs(n),
                                    _f(r.get("avg_entry_price")), _f(r.get("current_price")) or None, _f(r.get("unrealized_pl"))))
        return out

    def open_orders(self):
        return [{"order_id": r.get("id"), "client_id": r.get("client_order_id"), "symbol": r.get("symbol"), "side": r.get("side"),
                 "size": r.get("qty"), "price": r.get("limit_price"), "source": parse_client_id(r.get("client_order_id", ""))["source"]}
                for r in self._req("GET", "/v2/orders", {"status": "open", "limit": "100"})]

    def fills(self, limit=50):
        out = []
        for r in self._req("GET", "/v2/orders", {"status": "closed", "limit": str(min(limit, 100))}):
            if _f(r.get("filled_qty")) > 0:
                out.append({"symbol": r.get("symbol"), "side": r.get("side"), "size": r.get("filled_qty"),
                            "price": r.get("filled_avg_price"), "ts": r.get("filled_at"), "client_id": r.get("client_order_id"),
                            "source": parse_client_id(r.get("client_order_id", ""))["source"]})
        return out

    # ---- 交易 ----
    def place_order(self, req, client_id):
        if req.kind != "stock":
            return OrderResult(False, status="rejected", message="这里只做美股")
        why = self.session_check(req)
        if why:
            return OrderResult(False, status="rejected", message=why)
        st = usmarket.status()
        body = {"symbol": req.symbol, "qty": req.size, "side": req.side, "type": req.type, "time_in_force": "day",
                "client_order_id": client_id}
        if req.type == "limit":
            if not req.price:
                return OrderResult(False, status="rejected", message="限价单需要价格")
            body["limit_price"] = req.price
            if st["session"] in ("pre", "after"):
                body["extended_hours"] = True
        d = self._req("POST", "/v2/orders", body=body)
        msg = "休市，已排队，开盘后才会成交" if st["session"] == "closed" else ""
        return OrderResult(True, d.get("id"), d.get("client_order_id") or client_id, "placed", msg)

    def _oid(self, order_id, client_id):
        if order_id:
            return order_id
        for o in self.open_orders():
            if client_id and o["client_id"] == client_id:
                return o["order_id"]
        return None

    def cancel_order(self, symbol, order_id=None, client_id=None):
        oid = self._oid(order_id, client_id)
        if not oid:
            return OrderResult(False, status="rejected", message="找不到这张挂单")
        self._req("DELETE", "/v2/orders/" + urllib.parse.quote(str(oid)))
        return OrderResult(True, oid, client_id, "cancelled")

    def amend_order(self, symbol, order_id=None, client_id=None, new_price=None, new_size=None):
        oid = self._oid(order_id, client_id)
        if not oid:
            return OrderResult(False, status="rejected", message="找不到这张挂单")
        body = {}
        if new_price:
            body["limit_price"] = new_price
        if new_size:
            body["qty"] = new_size
        d = self._req("PATCH", "/v2/orders/" + urllib.parse.quote(str(oid)), body=body)
        return OrderResult(True, d.get("id") or oid, d.get("client_order_id"), "amended")
