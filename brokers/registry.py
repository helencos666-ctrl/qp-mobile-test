"""账户 → 适配器。密钥来源：客户粘贴（加密存储）优先，否则读环境变量里的 Demo Key。永不回显。"""
from __future__ import annotations

from .alpaca import AlpacaPaperAdapter
from .binance import BinanceDemoAdapter
from .bitget import BitgetDemoAdapter
from .okx import OkxDemoAdapter
from .creds import creds_from_env, decrypt_creds, VaultUnavailable
from .store import Store

ADAPTERS = {"okx": OkxDemoAdapter, "bitget": BitgetDemoAdapter, "binance": BinanceDemoAdapter, "alpaca": AlpacaPaperAdapter}


class Registry:
    def __init__(self, store: Store, transport=None, env_creds=True):
        self.s, self.tx, self.env_creds, self._cache = store, transport, env_creds, {}

    def creds(self, aid):
        acc = self.s.account(aid)
        if acc.get("creds_enc"):
            try:
                return decrypt_creds(acc["creds_enc"])
            except Exception:
                return None
        return creds_from_env(acc["venue"]) if self.env_creds else None

    def connected(self, aid):
        return self.creds(aid) is not None

    def adapter(self, aid):
        acc = self.s.account(aid)
        if not acc:
            raise KeyError(aid)
        sig = (acc["venue"], bool(acc.get("creds_enc")))
        hit = self._cache.get(aid)
        if hit and hit[0] == sig:
            return hit[1]
        ad = ADAPTERS[acc["venue"]](self.creds(aid), "demo", self.tx)
        self._cache[aid] = (sig, ad)
        return ad

    def drop(self, aid):
        self._cache.pop(aid, None)

    def build_unsaved(self, venue, creds):
        return ADAPTERS[venue](creds, "demo", self.tx)
