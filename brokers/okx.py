"""OKX 模拟盘适配器（x-simulated-trading: 1）。只做模拟盘；所有请求先过 guard.check_request。"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import urllib.parse
from datetime import datetime, timezone
from typing import Optional

from .base import (BrokerAdapter, BrokerError, SymbolSpec, Balance, Position, OrderRequest, OrderResult, KeyCheck,
                   parse_client_id)
from .creds import Creds
from .guard import check_request, urllib_transport

HOST = "https://www.okx.com"


def _f(x, d=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return d


class OkxDemoAdapter(BrokerAdapter):
    venue, label, kinds = "okx", "OKX", ("spot", "swap")

    def __init__(self, creds: Optional[Creds] = None, env: str = "demo", transport=None):
        if env != "demo":
            raise ValueError("只支持 demo")
        self.env = env
        self._c = creds
        self._tx = transport or urllib_transport
        self._inst = {}      # kind -> (ts, [SymbolSpec])
        self._px = {}        # kind -> (ts, {symbol: last})
        self._posmode = None

    # ---- 底层 ----
    def _req(self, method, path, query=None, body=None, auth=True):
        qs = ("?" + urllib.parse.urlencode(query)) if query else ""
        payload = json.dumps(body, separators=(",", ":")) if body is not None else ""
        headers = {"Content-Type": "application/json", "x-simulated-trading": "1", "User-Agent": "qp-term/0.1"}
        if auth:
            if not self._c:
                raise BrokerError("未连接：没有 Demo API Key")
            ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (int(time.time() * 1000) % 1000)
            sig = base64.b64encode(hmac.new(self._c.secret.encode(), (ts + method + path + qs + payload).encode(),
                                            hashlib.sha256).digest()).decode()
            headers.update({"OK-ACCESS-KEY": self._c.key, "OK-ACCESS-SIGN": sig, "OK-ACCESS-TIMESTAMP": ts,
                            "OK-ACCESS-PASSPHRASE": self._c.passphrase})
        url = HOST + path + qs
        check_request("okx", self.env, method, url, headers)
        st, js = self._tx(method, url, headers, payload or None)
        if str(js.get("code", "0")) != "0":
            msg = js.get("msg") or ""
            if js.get("data") and isinstance(js["data"], list) and js["data"] and js["data"][0].get("sMsg"):
                msg = js["data"][0]["sMsg"]
            raise BrokerError(f"OKX {js.get('code')}: {msg}"[:200])
        if st >= 400:
            raise BrokerError(f"OKX HTTP {st}")
        return js.get("data") or []

    # ---- 品种 ----
    def _load(self, kind):
        hit = self._inst.get(kind)
        if hit and time.time() - hit[0] < 600:
            return hit[1]
        rows = self._req("GET", "/api/v5/public/instruments", {"instType": "SPOT" if kind == "spot" else "SWAP"}, auth=False)
        out = []
        for r in rows:
            if r.get("state") != "live":
                continue
            if kind == "swap":
                if r.get("settleCcy") != "USDT" or r.get("ctType") != "linear":
                    continue
                base = r["instId"].split("-")[0]
                out.append(SymbolSpec("okx", r["instId"], "swap", base, "USDT", r["tickSz"], r["lotSz"], r["minSz"],
                                      r.get("ctVal") or "1", int(_f(r.get("lever"))) or None, "7x24"))
            else:
                out.append(SymbolSpec("okx", r["instId"], "spot", r.get("baseCcy", ""), r.get("quoteCcy", ""), r["tickSz"],
                                      r["lotSz"], r["minSz"], "1", None, "7x24"))
        self._inst[kind] = (time.time(), out)
        return out

    def search_symbols(self, q, kind=None, limit=30):
        q = (q or "").strip().upper()
        res = []
        for k in ([kind] if kind else ["swap", "spot"]):
            if k not in self.kinds:
                continue
            rows = self._load(k)
            if q:
                exact = [s for s in rows if s.base == q]
                rest = [s for s in rows if q in s.symbol and s.base != q]
                if k == "spot":
                    rest = [s for s in rest if s.quote in ("USDT", "USDC")]
                rows = exact + rest
            else:
                rows = [s for s in rows if s.quote == "USDT"][:limit]
            res += rows[:limit]
        return res[:limit * 2]

    def get_symbol_spec(self, symbol, kind):
        return next((s for s in self._load(kind) if s.symbol == symbol), None)

    def last_prices(self, symbols, kind):
        hit = self._px.get(kind)
        if not hit or time.time() - hit[0] > 5:
            rows = self._req("GET", "/api/v5/market/tickers", {"instType": "SPOT" if kind == "spot" else "SWAP"}, auth=False)
            hit = (time.time(), {r["instId"]: _f(r.get("last")) for r in rows})
            self._px[kind] = hit
        return {s: hit[1][s] for s in symbols if s in hit[1]}

    # ---- 账户 ----
    def check_key(self):
        rows = self._req("GET", "/api/v5/account/config")
        a = rows[0] if rows else {}
        perm = str(a.get("perm", "")).lower()
        notes = []
        if not perm:
            notes.append("平台没有返回权限信息，请在 OKX 网页确认没有勾选「提现」")
        wd = ("withdraw" in perm) if perm else None
        tr = ("trade" in perm) if perm else None
        ip = bool(a.get("ip")) if "ip" in a else None
        if wd:
            notes.append("这把 Key 带提现权限，已拒绝。请重新创建，只勾选「交易」")
        if ip is False:
            notes.append("建议绑定 IP 白名单（OKX 未绑定 IP 的 Key 有效期有限）")
        self._posmode = a.get("posMode")
        return KeyCheck(ok=bool(tr) and not wd, can_trade=tr, can_withdraw=wd, ip_bound=ip, demo=True, notes=notes)

    def balances(self):
        rows = self._req("GET", "/api/v5/account/balance")
        out = []
        for d in (rows[0].get("details", []) if rows else []):
            out.append(Balance(d.get("ccy", ""), _f(d.get("eq")), _f(d.get("availBal") or d.get("availEq")), _f(d.get("frozenBal"))))
        return out

    def positions(self):
        out = []
        for r in self._req("GET", "/api/v5/account/positions", {"instType": "SWAP"}):
            n = _f(r.get("pos"))
            if not n:
                continue
            ps = r.get("posSide")
            side = ps if ps in ("long", "short") else ("long" if n > 0 else "short")
            out.append(Position(r["instId"], "swap", side, abs(n), _f(r.get("avgPx")), _f(r.get("markPx")) or None,
                                _f(r.get("upl")), _f(r.get("lever")) or None))
        return out

    def open_orders(self):
        return [{"order_id": r.get("ordId"), "client_id": r.get("clOrdId"), "symbol": r.get("instId"), "side": r.get("side"),
                 "size": r.get("sz"), "price": r.get("px"), "source": parse_client_id(r.get("clOrdId", ""))["source"]}
                for r in self._req("GET", "/api/v5/trade/orders-pending")]

    def fills(self, limit=50):
        return [{"symbol": r.get("instId"), "side": r.get("side"), "size": r.get("fillSz"), "price": r.get("fillPx"),
                 "ts": r.get("ts"), "client_id": r.get("clOrdId"), "source": parse_client_id(r.get("clOrdId", ""))["source"]}
                for r in self._req("GET", "/api/v5/trade/fills", {"limit": str(min(limit, 100))})]

    # ---- 交易 ----
    def place_order(self, req, client_id):
        body = {"instId": req.symbol, "side": req.side, "ordType": req.type, "sz": req.size, "clOrdId": client_id,
                "tag": client_id[2:5], "tdMode": "cash" if req.kind == "spot" else req.margin_mode}
        if req.type == "limit":
            if not req.price:
                return OrderResult(False, status="rejected", message="限价单需要价格")
            body["px"] = req.price
        if req.kind == "spot" and req.type == "market":
            body["tgtCcy"] = "base_ccy"
        if req.kind == "swap":
            if self._posmode is None:
                self._posmode = (self._req("GET", "/api/v5/account/config") or [{}])[0].get("posMode", "net_mode")
            if self._posmode == "long_short_mode":
                ps = req.pos_side or (("short" if req.side == "buy" else "long") if req.reduce_only
                                      else ("long" if req.side == "buy" else "short"))
                body["posSide"] = ps
            if req.reduce_only and self._posmode != "long_short_mode":
                body["reduceOnly"] = True
            if req.leverage:
                lv = {"instId": req.symbol, "lever": str(req.leverage), "mgnMode": req.margin_mode}
                if self._posmode == "long_short_mode":
                    lv["posSide"] = body["posSide"]
                self._req("POST", "/api/v5/account/set-leverage", body=lv)
        d = self._req("POST", "/api/v5/trade/order", body=body)
        r = d[0] if d else {}
        return OrderResult(True, r.get("ordId"), client_id, "placed")

    def cancel_order(self, symbol, order_id=None, client_id=None):
        body = {"instId": symbol}
        if order_id:
            body["ordId"] = order_id
        elif client_id:
            body["clOrdId"] = client_id
        else:
            return OrderResult(False, status="rejected", message="缺少订单号")
        d = self._req("POST", "/api/v5/trade/cancel-order", body=body)
        r = d[0] if d else {}
        return OrderResult(True, r.get("ordId"), r.get("clOrdId"), "cancelled")

    def amend_order(self, symbol, order_id=None, client_id=None, new_price=None, new_size=None):
        body = {"instId": symbol}
        if order_id:
            body["ordId"] = order_id
        elif client_id:
            body["clOrdId"] = client_id
        if new_price:
            body["newPx"] = new_price
        if new_size:
            body["newSz"] = new_size
        d = self._req("POST", "/api/v5/trade/amend-order", body=body)
        r = d[0] if d else {}
        return OrderResult(True, r.get("ordId"), r.get("clOrdId"), "amended")
