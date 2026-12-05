"""统一数据结构 + 平台适配器接口 + 订单来源标签（类似 MT5 的 magic number）。"""
from __future__ import annotations

import abc
import os
import re
import time
from dataclasses import dataclass, asdict, field
from typing import Callable, Optional

LABEL = "【模拟盘】"

# ---------- 订单来源标签 ----------
# client id = "qp" + 来源(S 系统 / M 手动 / A 接管) + 策略码(2 位字母数字，默认 00) + 时间(base36) + 随机(4)
# 只含字母数字、总长 <= 32，OKX clOrdId / Bitget clientOid 都能用。
SRC_SYSTEM, SRC_MANUAL, SRC_ADOPTED = "system", "manual", "adopted"
_SRC_CODE = {SRC_SYSTEM: "S", SRC_MANUAL: "M", SRC_ADOPTED: "A"}
_CODE_SRC = {v: k for k, v in _SRC_CODE.items()}
_B36 = "0123456789abcdefghijklmnopqrstuvwxyz"


def _b36(n: int) -> str:
    s = ""
    while n:
        n, r = divmod(n, 36)
        s = _B36[r] + s
    return s or "0"


def make_client_id(source: str, strategy: str = "00") -> str:
    if source not in _SRC_CODE:
        raise ValueError("unknown source")
    st = re.sub(r"[^0-9A-Za-z]", "", strategy or "00")[:2].ljust(2, "0")
    return "qp" + _SRC_CODE[source] + st + _b36(int(time.time() * 1000)) + os.urandom(3).hex()[:4]


def parse_client_id(cid: str) -> dict:
    """返回 {'source': system|manual|adopted|external, 'strategy': '..'}。不带 qp 前缀 = 外部（人工在平台上下的单）。"""
    m = re.match(r"^qp([SMA])([0-9A-Za-z]{2})[0-9a-z]+$", cid or "")
    if not m:
        return {"source": "external", "strategy": None}
    return {"source": _CODE_SRC[m.group(1)], "strategy": m.group(2)}


# ---------- 数据结构 ----------
@dataclass
class SymbolSpec:
    venue: str
    symbol: str            # 平台原生代码，如 BTC-USDT-SWAP / BTCUSDT
    kind: str              # spot | swap | stock
    base: str
    quote: str
    tick: str              # 最小价格变动
    lot: str               # 下单数量步长
    min_size: str          # 最小下单量
    contract_value: str = "1"   # 每张合约对应多少币（现货为 1）
    max_leverage: Optional[int] = None
    sessions: Optional[str] = None   # 交易时段（加密 7x24；股票留给 stock 适配器）
    status: str = "live"
    tradable_demo: bool = True       # 这个品种能否在模拟盘下单
    min_notional: str = "0"          # 最小下单金额（USDT/USD），平台有要求时才有值（Bitget 5 USDT，美股碎股 1 USD）
    name: str = ""                   # 品种名称（股票的公司名）
    default_size: str = ""           # 手机上「一键手动单」的默认数量；空 = 用 min_size
    fractional: bool = False         # 股票：支持碎股
    exchange: str = ""               # 股票：NASDAQ / NYSE ...

    @property
    def key(self) -> str:
        return f"{self.venue}:{self.kind}:{self.symbol}"

    def to_dict(self):
        d = asdict(self)
        d["key"] = self.key
        return d


@dataclass
class Balance:
    ccy: str
    equity: float
    available: float
    frozen: float = 0.0


@dataclass
class Position:
    symbol: str
    kind: str
    side: str              # long | short
    size: float
    entry: float
    mark: Optional[float] = None
    upl: Optional[float] = None
    leverage: Optional[float] = None
    source: str = "external"   # 由 router/ledger 补上：system | manual | adopted | external


@dataclass
class OrderRequest:
    symbol: str
    kind: str              # spot | swap | stock
    side: str              # buy | sell
    size: str              # 字符串，避免浮点误差
    type: str = "market"   # market | limit
    price: Optional[str] = None
    reduce_only: bool = False
    leverage: Optional[int] = None
    pos_side: Optional[str] = None   # long | short（双向持仓时）
    margin_mode: str = "isolated"


@dataclass
class OrderResult:
    ok: bool
    order_id: Optional[str] = None
    client_id: Optional[str] = None
    status: str = ""       # placed | rejected | pending_confirm | signal | duplicate | ...
    message: str = ""
    source: Optional[str] = None


@dataclass
class KeyCheck:
    """「粘贴 Key 后的引导检查」结果。can_withdraw=True 一律拒绝；None 表示平台没给出权限信息，需要人工确认。"""
    ok: bool
    can_trade: Optional[bool]
    can_withdraw: Optional[bool]
    ip_bound: Optional[bool]
    demo: bool = True
    notes: list = field(default_factory=list)


class BrokerError(Exception):
    pass


# ---------- 适配器接口 ----------
class BrokerAdapter(abc.ABC):
    """所有平台（加密交易所、券商）实现同一组方法。数量/价格一律用字符串传递。"""
    venue: str = ""
    label: str = ""
    kinds: tuple = ()
    env: str = "demo"

    # 行情 / 品种（公开接口，不需要密钥）
    @abc.abstractmethod
    def search_symbols(self, q: str, kind: Optional[str] = None, limit: int = 30) -> list: ...
    @abc.abstractmethod
    def get_symbol_spec(self, symbol: str, kind: str) -> Optional[SymbolSpec]: ...
    @abc.abstractmethod
    def last_prices(self, symbols: list, kind: str) -> dict: ...

    # 账户（私有接口）
    @abc.abstractmethod
    def check_key(self) -> KeyCheck: ...
    @abc.abstractmethod
    def balances(self) -> list: ...
    @abc.abstractmethod
    def positions(self) -> list: ...
    @abc.abstractmethod
    def open_orders(self) -> list: ...
    @abc.abstractmethod
    def fills(self, limit: int = 50) -> list: ...

    # 交易
    @abc.abstractmethod
    def place_order(self, req: OrderRequest, client_id: str) -> OrderResult: ...
    @abc.abstractmethod
    def cancel_order(self, symbol: str, order_id: Optional[str] = None, client_id: Optional[str] = None) -> OrderResult: ...
    @abc.abstractmethod
    def amend_order(self, symbol: str, order_id: Optional[str] = None, client_id: Optional[str] = None,
                    new_price: Optional[str] = None, new_size: Optional[str] = None) -> OrderResult: ...

    def session_check(self, req: "OrderRequest") -> Optional[str]:
        """下单前按交易时段/品种规则做检查，返回中文原因或 None。默认不限（加密货币 7x24）。"""
        return None

    # 推送：骨架阶段不连 websocket，先用轮询对比（router.poll_updates）。真实实现见 docs 的「实时推送」一节。
    def subscribe_updates(self, on_event: Callable[[dict], None]):
        raise NotImplementedError("websocket 推送尚未实现；骨架用轮询对比持仓")
