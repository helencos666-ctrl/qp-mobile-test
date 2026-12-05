"""密钥容器：repr/str 永远不显示内容；加密存储用 Fernet（密钥来自环境变量 QP_KEYS_KEY，不设就拒绝存）。"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Creds:
    key: str
    secret: str
    passphrase: str = ""

    def __repr__(self):
        return "Creds(***)"

    __str__ = __repr__

    def ok(self):
        return bool(self.key and self.secret)


ENV_NAMES = {"okx": ("OKX_DEMO_API_KEY", "OKX_DEMO_API_SECRET", "OKX_DEMO_API_PASSPHRASE"),
             "bitget": ("BITGET_DEMO_API_KEY", "BITGET_DEMO_API_SECRET", "BITGET_DEMO_API_PASSPHRASE"),
             "binance": ("BINANCE_DEMO_API_KEY", "BINANCE_DEMO_API_SECRET", ""),
             "alpaca": ("ALPACA_PAPER_API_KEY", "ALPACA_PAPER_API_SECRET", "")}


def creds_from_env(venue: str):
    n = ENV_NAMES.get(venue)
    if not n:
        return None
    c = Creds(os.environ.get(n[0], ""), os.environ.get(n[1], ""), os.environ.get(n[2], "") if n[2] else "")
    return c if c.ok() else None


class VaultUnavailable(Exception):
    pass


def _fernet():
    k = os.environ.get("QP_KEYS_KEY", "")
    if not k:
        raise VaultUnavailable("未配置 QP_KEYS_KEY，不保存任何客户密钥")
    from cryptography.fernet import Fernet
    return Fernet(k.encode())


def encrypt_creds(c: Creds) -> str:
    return _fernet().encrypt(json.dumps({"k": c.key, "s": c.secret, "p": c.passphrase}).encode()).decode()


def decrypt_creds(tok: str) -> Creds:
    d = json.loads(_fernet().decrypt(tok.encode()))
    return Creds(d["k"], d["s"], d["p"])
