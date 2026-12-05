"""股票 / 券商适配器：只有接口占位，没有任何实现，不连任何券商。
候选（详见 docs/trading-integration-plan.md）：韩国投资证券 KIS Open API、Alpaca、Interactive Brokers、Futu/moomoo OpenAPI。"""
from __future__ import annotations

from .base import BrokerAdapter


class StockBrokerAdapter(BrokerAdapter):
    """所有方法都明确报「未实现」。股票特有的额外信息（交易时段、币种、整股/碎股、最小报价单位）放在 SymbolSpec.sessions 等字段里。"""
    venue, label, kinds = "stock", "股票（未开放）", ("stock",)

    def _na(self, *a, **k):
        raise NotImplementedError("股票接入尚未开发：只有接口占位")

    search_symbols = get_symbol_spec = last_prices = check_key = balances = positions = _na
    open_orders = fills = place_order = cancel_order = amend_order = _na
