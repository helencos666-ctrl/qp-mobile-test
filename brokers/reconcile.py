"""对账：系统账本 vs 平台真实持仓。人工在平台/手机上改过仓位时，系统不会重复下单。
默认策略 detach（交还人工）：人动过的仓位，系统不再管它，页面上给「交回系统」按钮。
账本条目：{"symbol","kind","side","size","source": system|manual|adopted,"status": open|detached|closed,"strategy"}"""
from __future__ import annotations

TOL = 1e-9


def pos_key(symbol, side):
    return f"{symbol}|{side}"


def reconcile(ledger: dict, exchange_positions: list, policy: str = "detach") -> list:
    """纯函数：返回动作列表，不改任何东西。
    动作 kind：
      ok              账本和平台一致
      closed_external 系统以为开着，平台上已经没有（人工平了）→ 账本标记 closed，系统不补单
      reduced / grown 数量被人工改过 → policy=adopt 则账本改成平台数量；detach 则交还人工
      foreign         平台上有、账本里没有（人工开的）→ 记为 manual，系统永不触碰
    """
    acts = []
    ex = {pos_key(p.symbol, p.side): p for p in exchange_positions}
    for k, e in ledger.items():
        if e.get("status") != "open" or e.get("source") == "manual":
            continue
        p = ex.get(k)
        if p is None:
            acts.append({"kind": "closed_external", "key": k, "action": "mark_closed"})
        elif abs(p.size - e["size"]) > max(TOL, 1e-9 * e["size"]):
            kind = "reduced" if p.size < e["size"] else "grown"
            acts.append({"kind": kind, "key": k, "action": "adopt" if policy == "adopt" else "detach",
                         "ledger_size": e["size"], "exchange_size": p.size})
        else:
            acts.append({"kind": "ok", "key": k, "action": "none"})
    for k, p in ex.items():
        e = ledger.get(k)
        if e is None or e.get("status") == "closed":
            acts.append({"kind": "foreign", "key": k, "action": "record_manual", "size": p.size})
    return acts


def apply(ledger: dict, exchange_positions: list, acts: list) -> None:
    ex = {pos_key(p.symbol, p.side): p for p in exchange_positions}
    for a in acts:
        k, e = a["key"], ledger.get(a["key"])
        if a["action"] == "mark_closed":
            e["status"] = "closed"
        elif a["action"] == "adopt":
            e["size"] = a["exchange_size"]
            e["source"] = "adopted"
        elif a["action"] == "detach":
            e["status"] = "detached"
            e["size"] = a["exchange_size"]
        elif a["action"] == "record_manual":
            p = ex[k]
            ledger[k] = {"symbol": p.symbol, "kind": p.kind, "side": p.side, "size": p.size, "source": "manual",
                         "status": "open", "strategy": None}


def system_may_touch(ledger: dict, symbol: str, side: str) -> bool:
    """系统下单前的门：人工开的 / 已交还人工的仓位，系统不碰。"""
    e = ledger.get(pos_key(symbol, side))
    return not (e and e.get("status") in ("detached",) or (e and e.get("source") == "manual" and e.get("status") == "open"))
