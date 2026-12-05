"""【模拟盘】硬防线：任何不是模拟盘的请求都在发出前被拒绝。
规则（全部必须满足）：
  1. 账户环境必须是 demo；
  2. https，主机只能是白名单（OKX: www.okx.com；Bitget: api.bitget.com）；
  3. 请求头必须带模拟盘标记（OKX: x-simulated-trading: 1；Bitget: paptrading: 1）；
  4. 路径必须在白名单前缀里，且不含提现/划转/子账户/充值/兑换/借贷等字样；
  5. Bitget 的 SUSDT 之类「演示币」不用，保持与现有模拟盘脚本一致（USDT-FUTURES + paptrading）。
这里不读取、不记录任何密钥。"""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request


class DemoGuardError(Exception):
    pass


HOSTS = {"okx": {"www.okx.com"}, "bitget": {"api.bitget.com"}}
DEMO_HEADER = {"okx": ("x-simulated-trading", "1"), "bitget": ("paptrading", "1")}
FORBIDDEN = ("withdraw", "transfer", "sub-account", "subaccount", "deposit", "convert", "fiat", "loan",
             "borrow", "savings", "staking", "asset/", "wallet", "sapi", "copytrading", "address")
ALLOW = {
    "okx": ("/api/v5/public/instruments", "/api/v5/market/tickers", "/api/v5/market/ticker",
            "/api/v5/account/balance", "/api/v5/account/positions", "/api/v5/account/config",
            "/api/v5/account/set-leverage",
            "/api/v5/trade/order", "/api/v5/trade/cancel-order", "/api/v5/trade/amend-order",
            "/api/v5/trade/orders-pending", "/api/v5/trade/fills"),
    "bitget": ("/api/v2/mix/market/contracts", "/api/v2/mix/market/tickers", "/api/v2/mix/market/ticker",
               "/api/v2/spot/account/info",
               "/api/v2/mix/account/accounts", "/api/v2/mix/account/account", "/api/v2/mix/account/set-leverage",
               "/api/v2/mix/position/all-position",
               "/api/v2/mix/order/place-order", "/api/v2/mix/order/cancel-order", "/api/v2/mix/order/modify-order",
               "/api/v2/mix/order/orders-pending", "/api/v2/mix/order/fills"),
}


def check_request(venue: str, env: str, method: str, url: str, headers: dict):
    if env != "demo":
        raise DemoGuardError("只允许模拟盘（demo）账户，拒绝其他环境")
    if venue not in HOSTS:
        raise DemoGuardError("未知平台")
    u = urllib.parse.urlparse(url)
    if u.scheme != "https" or (u.hostname or "") not in HOSTS[venue]:
        raise DemoGuardError("拒绝：主机不在模拟盘白名单")
    hk, hv = DEMO_HEADER[venue]
    got = {k.lower(): str(v) for k, v in (headers or {}).items()}
    if got.get(hk) != hv:
        raise DemoGuardError("拒绝：请求缺少模拟盘标记头")
    path = u.path.lower()
    if any(b in path for b in FORBIDDEN):
        raise DemoGuardError("拒绝：禁止的接口类别（提现/划转等）")
    if not any(u.path.startswith(p) for p in ALLOW[venue]):
        raise DemoGuardError("拒绝：接口不在白名单")
    if method.upper() not in ("GET", "POST"):
        raise DemoGuardError("拒绝：请求方法")


def urllib_transport(method: str, url: str, headers: dict, body: str | None, timeout: float = 12):
    """默认传输层：返回 (HTTP 状态码, 解析后的 JSON)。网络错误抛 OSError。"""
    req = urllib.request.Request(url, data=body.encode() if body else None, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except Exception:
            return e.code, {}
