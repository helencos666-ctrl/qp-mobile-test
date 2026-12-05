"""终端密钥保险箱的持久化：密文（已用 QP_KEYS_KEY 再封一层）存到 data 分支的 vault.enc，
启动时拉取并恢复。明文密钥从不进 git、环境变量或日志。"""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.request

from .creds import VaultUnavailable, _fernet

DEFAULT_URL = "https://raw.githubusercontent.com/helencos666-ctrl/qp-mobile-test/data/data/vault.enc"
VERSION = 1


def vault_url():
    v = os.environ.get("QP_VAULT_URL", DEFAULT_URL)
    if v.strip().lower() in ("", "0", "off", "none", "false"):
        return None
    return v.strip()


def pack(store) -> bytes:
    """把账户（含 creds_enc）和观察列表再封一层 Fernet。返回的是密文字节，不是明文。"""
    payload = {"v": VERSION, "ts": int(time.time()), **store.export_vault_payload()}
    return _fernet().encrypt(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode())


def unpack(blob: bytes) -> dict:
    if not blob:
        raise ValueError("empty vault")
    return json.loads(_fernet().decrypt(blob))


def apply(store, blob: bytes):
    d = unpack(blob)
    if not isinstance(d, dict) or "accounts" not in d:
        raise ValueError("bad vault")
    store.import_vault_payload(d)
    return d


def b64(blob: bytes) -> str:
    return base64.b64encode(blob).decode()


def from_b64(s: str) -> bytes:
    return base64.b64decode(s.encode() if isinstance(s, str) else s)


def _read_local():
    path = os.environ.get("QP_VAULT_FILE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "vault.enc")
    try:
        with open(path, "rb") as f:
            b = f.read()
        return b if b else None
    except OSError:
        return None


def _fetch_remote(url: str, timeout: float = 8):
    req = urllib.request.Request(url + ("&" if "?" in url else "?") + "t=" + str(int(time.time() // 30)),
                                 headers={"User-Agent": "qp-term/0.1", "Accept": "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
    return b if b else None


def restore_on_boot(store) -> str:
    """本地已有密文就不动；否则读本地 vault.enc，再读 QP_VAULT_URL。失败不抛，返回原因标签。"""
    if store.has_creds():
        return "local"
    if not os.environ.get("QP_KEYS_KEY"):
        return "no_key"
    blob = _read_local()
    src = "file" if blob else None
    if not blob:
        url = vault_url()
        if not url:
            return "disabled"
        try:
            blob = _fetch_remote(url)
            src = "remote"
        except Exception:
            return "fetch_failed"
    if not blob:
        return "missing"
    try:
        apply(store, blob)
    except (VaultUnavailable, ValueError, Exception):
        return "bad_blob"
    return src or "ok"
