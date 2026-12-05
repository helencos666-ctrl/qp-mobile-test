"""账户设置 / 观察列表 / 待确认信号 / 系统持仓账本，存成一个 JSON 文件（原子写）。
默认放在 data/state/（已在 .gitignore）。Render 免费实例磁盘是临时的，重启会清空；加密后的账户/观察列表由 vaultsync 在启动时从 data 分支的 vault.enc 恢复（明文 Key 不进 git/环境变量/日志）。"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid

MODES = ("auto", "semi", "manual")
DEFAULT_LIMITS = {"max_order_usd": 2000.0, "max_open_positions": 5, "max_leverage": 10}
DEFAULT_ACCOUNTS = {
    "okx-demo": {"venue": "okx", "label": "OKX 模拟盘"},
    "bitget-demo": {"venue": "bitget", "label": "Bitget 模拟盘"},
    "binance-demo": {"venue": "binance", "label": "Binance 模拟盘"},
    "alpaca-paper": {"venue": "alpaca", "label": "美股 纸上交易"},
}


class Store:
    def __init__(self, path: str):
        self.path = path
        self.lock = threading.RLock()
        self.d = {"accounts": {}, "watch": {}, "pending": [], "ledger": {}, "seen": {}, "events": []}
        try:
            with open(path) as f:
                self.d.update(json.load(f))
        except (OSError, ValueError):
            pass
        for aid, base in DEFAULT_ACCOUNTS.items():
            self.d["accounts"].setdefault(aid, {**base, "env": "demo", "mode": "manual", "kill": False,
                                                "policy": "detach", "limits": dict(DEFAULT_LIMITS), "creds_enc": None})

    def save(self):
        with self.lock:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            tmp = self.path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(self.d, f, ensure_ascii=False)
            os.replace(tmp, self.path)

    # 账户
    def account(self, aid):
        return self.d["accounts"].get(aid)

    def accounts(self):
        return self.d["accounts"]

    def set_mode(self, aid, mode):
        if mode not in MODES:
            raise ValueError("bad mode")
        with self.lock:
            self.d["accounts"][aid]["mode"] = mode
            self.event(aid, "mode", mode)
            self.save()

    def set_kill(self, aid, on):
        with self.lock:
            self.d["accounts"][aid]["kill"] = bool(on)
            self.event(aid, "kill", "on" if on else "off")
            self.save()

    def set_creds(self, aid, token):
        with self.lock:
            self.d["accounts"][aid]["creds_enc"] = token
            self.event(aid, "connect" if token else "disconnect", "")
            self.save()

    # 观察列表（Market Watch）
    def watch(self, aid):
        return self.d["watch"].get(aid, [])

    def watch_add(self, aid, spec: dict):
        with self.lock:
            lst = self.d["watch"].setdefault(aid, [])
            if not any(x["key"] == spec["key"] for x in lst):
                lst.append(spec)
            self.save()

    def watch_remove(self, aid, key):
        with self.lock:
            self.d["watch"][aid] = [x for x in self.d["watch"].get(aid, []) if x["key"] != key]
            self.save()

    # 待确认（半自动）
    def pending_add(self, aid, req: dict, strategy: str, signal_key: str):
        with self.lock:
            p = {"id": uuid.uuid4().hex[:10], "account": aid, "req": req, "strategy": strategy, "signal_key": signal_key,
                 "ts": int(time.time()), "status": "pending"}
            self.d["pending"].append(p)
            self.d["pending"] = self.d["pending"][-100:]
            self.save()
            return p

    def pending_list(self, aid=None, status="pending"):
        return [p for p in self.d["pending"] if (aid is None or p["account"] == aid) and (status is None or p["status"] == status)]

    def pending_get(self, pid):
        return next((p for p in self.d["pending"] if p["id"] == pid), None)

    def pending_set(self, pid, status):
        with self.lock:
            p = self.pending_get(pid)
            if p:
                p["status"] = status
                self.save()
            return p

    # 信号去重
    def seen_signal(self, aid, key):
        return key in self.d["seen"].get(aid, [])

    def mark_signal(self, aid, key):
        with self.lock:
            lst = self.d["seen"].setdefault(aid, [])
            lst.append(key)
            self.d["seen"][aid] = lst[-500:]
            self.save()

    # 系统持仓账本：key = "symbol|side"
    def ledger(self, aid):
        return self.d["ledger"].setdefault(aid, {})

    def event(self, aid, kind, msg):
        self.d["events"].append({"ts": int(time.time()), "account": aid, "kind": kind, "msg": str(msg)[:200]})
        self.d["events"] = self.d["events"][-200:]

    def has_creds(self):
        return any(a.get("creds_enc") for a in self.d["accounts"].values())

    def export_vault_payload(self):
        accs = {}
        for aid, acc in self.d["accounts"].items():
            accs[aid] = {k: acc.get(k) for k in ("venue", "label", "env", "mode", "kill", "policy", "limits", "creds_enc")}
        return {"accounts": accs, "watch": self.d.get("watch") or {}}

    def import_vault_payload(self, payload: dict):
        with self.lock:
            for aid, acc in (payload.get("accounts") or {}).items():
                if not isinstance(acc, dict):
                    continue
                if aid not in self.d["accounts"]:
                    self.d["accounts"][aid] = {**acc, "env": acc.get("env") or "demo"}
                else:
                    for k in ("creds_enc", "mode", "kill", "policy", "limits"):
                        if k in acc:
                            self.d["accounts"][aid][k] = acc[k]
            if isinstance(payload.get("watch"), dict):
                self.d["watch"] = payload["watch"]
            self.save()
