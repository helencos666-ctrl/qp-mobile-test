"""【模拟盘】硬防线：任何不是模拟盘/纸上交易的请求都在发出前被拒绝。
规则（全部必须满足）：
  1. 账户环境必须是 demo；
  2. https，主机只能是白名单：
     OKX www.okx.com；Bitget api.bitget.com；Binance demo-fapi.binance.com（期货模拟盘，另有旧测试网 testnet.binancefuture.com）；
     Alpaca 交易 paper-api.alpaca.markets（纸上交易）+ 行情 data.alpaca.markets（只读）。实盘主机 api.alpaca.markets、fapi.binance.com、api.binance.com 一律不在名单；
  3. OKX / Bitget 请求头必须带模拟盘标记（x-simulated-trading: 1 / paptrading: 1）；Binance / Alpaca 没有这种头，主机本身就是标记；
  4. 路径必须在该主机的白名单里，且不含提现/划转/子账户/充值/兑换/借贷等字样；
  5. 方法按平台限制；DELETE 只允许撤单（不允许「撤销全部」「平掉全部」）。
这里不读取、不记录任何密钥。"""
from __future__ import annotations

import json
import os
import socket
import urllib.error
import urllib.parse
import urllib.request


class DemoGuardError(Exception):
    pass


HOSTS = {"okx": {"www.okx.com"}, "bitget": {"api.bitget.com"},
         "binance": {"demo-fapi.binance.com", "testnet.binancefuture.com"},
         "alpaca": {"paper-api.alpaca.markets", "data.alpaca.markets"}}
DEMO_HEADER = {"okx": ("x-simulated-trading", "1"), "bitget": ("paptrading", "1")}
METHODS = {"okx": ("GET", "POST"), "bitget": ("GET", "POST"), "binance": ("GET", "POST", "PUT", "DELETE"),
           "alpaca": ("GET", "POST", "PATCH", "DELETE")}
# DELETE 只允许这些前缀（撤单）；Alpaca 要求后面还要有订单号
DELETE_OK = {"binance": ("/fapi/v1/order",), "alpaca": ("/v2/orders/",)}
FORBIDDEN = ("withdraw", "transfer", "sub-account", "subaccount", "deposit", "convert", "fiat", "loan",
             "borrow", "savings", "staking", "asset/", "wallet", "sapi", "copytrading", "address", "ach_", "/v2/account/activities",
             "allopenorders", "listenkey")
_DATA = ("/v2/stocks/trades/latest", "/v2/stocks/snapshots")
_PAPER = ("/v2/account", "/v2/assets", "/v2/orders", "/v2/positions", "/v2/clock", "/v2/calendar")
ALLOW = {
    "okx": {"www.okx.com": ("/api/v5/public/instruments", "/api/v5/market/tickers", "/api/v5/market/ticker",
                            "/api/v5/account/balance", "/api/v5/account/positions", "/api/v5/account/config",
                            "/api/v5/account/set-leverage",
                            "/api/v5/trade/order", "/api/v5/trade/cancel-order", "/api/v5/trade/amend-order",
                            "/api/v5/trade/orders-pending", "/api/v5/trade/fills")},
    "bitget": {"api.bitget.com": ("/api/v2/mix/market/contracts", "/api/v2/mix/market/tickers", "/api/v2/mix/market/ticker",
                                  "/api/v2/spot/account/info",
                                  "/api/v2/mix/account/accounts", "/api/v2/mix/account/account", "/api/v2/mix/account/set-leverage",
                                  "/api/v2/mix/position/all-position",
                                  "/api/v2/mix/order/place-order", "/api/v2/mix/order/cancel-order", "/api/v2/mix/order/modify-order",
                                  "/api/v2/mix/order/orders-pending", "/api/v2/mix/order/fills")},
}
_BN = ("/fapi/v1/exchangeInfo", "/fapi/v1/ticker/price", "/fapi/v2/account", "/fapi/v2/balance", "/fapi/v2/positionRisk",
       "/fapi/v1/order", "/fapi/v1/openOrders", "/fapi/v1/userTrades", "/fapi/v1/leverage", "/fapi/v1/positionSide/dual")
ALLOW["binance"] = {h: _BN for h in HOSTS["binance"]}
ALLOW["alpaca"] = {"paper-api.alpaca.markets": _PAPER, "data.alpaca.markets": _DATA}


def check_request(venue: str, env: str, method: str, url: str, headers: dict):
    if env != "demo":
        raise DemoGuardError("只允许模拟盘（demo）账户，拒绝其他环境")
    if venue not in HOSTS:
        raise DemoGuardError("未知平台")
    u = urllib.parse.urlparse(url)
    host = u.hostname or ""
    if u.scheme != "https" or host not in HOSTS[venue]:
        raise DemoGuardError("拒绝：主机不在模拟盘白名单")
    if venue in DEMO_HEADER:
        hk, hv = DEMO_HEADER[venue]
        got = {k.lower(): str(v) for k, v in (headers or {}).items()}
        if got.get(hk) != hv:
            raise DemoGuardError("拒绝：请求缺少模拟盘标记头")
    path = u.path.lower()
    if any(b in path for b in FORBIDDEN):
        raise DemoGuardError("拒绝：禁止的接口类别（提现/划转等）")
    if not any(u.path.startswith(p) for p in ALLOW[venue].get(host, ())):
        raise DemoGuardError("拒绝：接口不在白名单")
    m = method.upper()
    if m not in METHODS[venue]:
        raise DemoGuardError("拒绝：请求方法")
    if m == "DELETE":
        ok = [p for p in DELETE_OK.get(venue, ()) if u.path.startswith(p)]
        if not ok or (venue == "alpaca" and len(u.path) <= len("/v2/orders/")):
            raise DemoGuardError("拒绝：DELETE 只允许撤单")
    if m in ("PUT", "PATCH") and not (u.path.startswith("/fapi/v1/order") or u.path.startswith("/v2/orders/")):
        raise DemoGuardError("拒绝：改单以外的 PUT/PATCH")


def _broker_timeout(timeout):
    if timeout is not None:
        return float(timeout)
    try:
        return float(os.environ.get("QP_BROKER_TIMEOUT", "8"))
    except (TypeError, ValueError):
        return 8.0


def urllib_transport(method: str, url: str, headers: dict, body: str | None, timeout: float | None = None):
    """默认传输层：返回 (HTTP 状态码, 解析后的 JSON)。网络错误抛 OSError。
    默认超时 8 秒（可用 QP_BROKER_TIMEOUT 改），避免上游挂死卡住 gunicorn 线程。"""
    req = urllib.request.Request(url, data=body.encode() if body else None, headers=headers, method=method)
    tmo = _broker_timeout(timeout)
    try:
        with urllib.request.urlopen(req, timeout=tmo) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except Exception:
            return e.code, {}
    except (TimeoutError, socket.timeout) as e:
        raise OSError("平台超时") from e
    except urllib.error.URLError as e:
        reason = e.reason
        if isinstance(reason, (TimeoutError, socket.timeout)):
            raise OSError("平台超时") from e
        raise OSError("连不上平台") from e
