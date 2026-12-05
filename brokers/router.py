"""下单总闸：所有订单（系统信号、手机手动）都从这里走，统一做模式、急停、风控、去重、来源标记。
模式（每个账户一个三档开关）：
  auto   全自动：系统信号直接下单
  semi   半自动：系统信号先进「待确认」，你在手机上点确认才下
  manual 全手动：系统信号只提示（signal），不下单；手动单照常
急停 kill：系统单全部拒绝，已挂的系统单撤掉，手动也只能减仓。"""
from __future__ import annotations

from dataclasses import asdict
from decimal import Decimal, InvalidOperation
from typing import Callable

from . import reconcile as rc
from .base import (OrderRequest, OrderResult, BrokerError, SRC_SYSTEM, SRC_MANUAL, SRC_ADOPTED, make_client_id,
                   parse_client_id)
from .guard import DemoGuardError
from .store import Store


class Router:
    def __init__(self, store: Store, get_adapter: Callable):
        self.s = store
        self.adapter = get_adapter

    # ---------- 检查 ----------
    def _watch_spec(self, aid, req):
        key = f"{self.adapter(aid).venue}:{req.kind}:{req.symbol}"
        return next((x for x in self.s.watch(aid) if x["key"] == key), None)

    def _validate(self, aid, req: OrderRequest, ad):
        acc = self.s.account(aid)
        if acc.get("env") != "demo":
            return "只允许模拟盘账户"
        if req.side not in ("buy", "sell") or req.type not in ("market", "limit") or req.kind not in ("spot", "swap", "stock"):
            return "订单参数不对"
        spec = self._watch_spec(aid, req)
        if not spec:
            return "这个品种不在观察列表里，请先添加（点 +）"
        if spec.get("tradable_demo") is False or spec.get("status") not in (None, "live"):
            return "这个品种现在不能交易"
        if req.kind == "stock" and req.side == "sell" and not req.reduce_only:
            return "美股第一版只能先买入、再卖出平仓，不做空"
        why = ad.session_check(req)
        if why:
            return why
        try:
            size, lot, mn = Decimal(req.size), Decimal(spec["lot"]), Decimal(spec["min_size"])
        except (InvalidOperation, TypeError):
            return "数量格式不对"
        if size < mn or (lot > 0 and size % lot != 0):
            return f"数量要 ≥ {spec['min_size']} 且是 {spec['lot']} 的整数倍"
        if req.reduce_only:
            return None
        lim = acc["limits"]
        if req.leverage and req.leverage > min(lim["max_leverage"], spec.get("max_leverage") or 10 ** 6):
            return "杠杆超过上限"
        try:
            px = float(req.price) if req.type == "limit" and req.price else ad.last_prices([req.symbol], req.kind).get(req.symbol)
        except (BrokerError, ValueError, DemoGuardError, OSError):
            px = None
        if not px:
            return "拿不到价格，不能校验金额"
        notional = float(size) * float(spec.get("contract_value") or 1) * px
        if notional < float(spec.get("min_notional") or 0):
            return f"金额太小，这个品种最少要 {spec['min_notional']} {'USD' if req.kind == 'stock' else 'USDT'}"
        if notional > lim["max_order_usd"]:
            return f"单笔金额超过上限 {lim['max_order_usd']:.0f}"
        if req.kind in ("swap", "stock"):
            held = {(p.symbol, p.side) for p in ad.positions()}
            side = "long" if req.side == "buy" else "short"
            if (req.symbol, side) not in held and len(held) >= lim["max_open_positions"]:
                return "持仓个数已到上限"
        return None

    @staticmethod
    def _pos_side(req: OrderRequest):
        if req.pos_side:
            return req.pos_side
        if req.reduce_only:
            return "long" if req.side == "sell" else "short"
        return "long" if req.side == "buy" else "short"

    # ---------- 提交 ----------
    def submit(self, aid: str, req: OrderRequest, source: str, strategy: str = "00", signal_key: str = None) -> OrderResult:
        acc = self.s.account(aid)
        if not acc:
            return OrderResult(False, status="rejected", message="没有这个账户", source=source)
        if source == SRC_SYSTEM:
            if acc["kill"]:
                return OrderResult(False, status="rejected", message="急停中，系统单已停", source=source)
            if signal_key and self.s.seen_signal(aid, signal_key):
                return OrderResult(False, status="duplicate", message="这个信号已处理过，不重复下单", source=source)
            if req.kind in ("swap", "stock") and not rc.system_may_touch(self.s.ledger(aid), req.symbol, self._pos_side(req)):
                return OrderResult(False, status="rejected", message="这笔仓位已交还人工，系统不再动它", source=source)
            if acc["mode"] == "manual":
                if signal_key:
                    self.s.mark_signal(aid, signal_key)
                self.s.event(aid, "signal", f"{req.side} {req.symbol} {req.size}")
                return OrderResult(True, status="signal", message="全手动：只提示，不下单", source=source)
            if acc["mode"] == "semi":
                err = self._validate(aid, req, self.adapter(aid))
                if err:
                    return OrderResult(False, status="rejected", message=err, source=source)
                p = self.s.pending_add(aid, asdict(req), strategy, signal_key or "")
                if signal_key:
                    self.s.mark_signal(aid, signal_key)
                return OrderResult(True, order_id=p["id"], status="pending_confirm", message="等你在手机上确认", source=source)
        elif source == SRC_MANUAL:
            if acc["kill"] and not req.reduce_only:
                return OrderResult(False, status="rejected", message="急停中，只能减仓", source=source)
        else:
            return OrderResult(False, status="rejected", message="来源不对", source=source)
        res = self._execute(aid, req, source, strategy)
        if res.ok and source == SRC_SYSTEM and signal_key:
            self.s.mark_signal(aid, signal_key)
        return res

    def _execute(self, aid, req, source, strategy, confirmed=False) -> OrderResult:
        ad = self.adapter(aid)
        err = self._validate(aid, req, ad)
        if err:
            return OrderResult(False, status="rejected", message=err, source=source)
        cid = make_client_id(source, strategy)
        try:
            res = ad.place_order(req, cid)
        except (BrokerError, DemoGuardError) as e:
            return OrderResult(False, client_id=cid, status="rejected", message=str(e)[:160], source=source)
        res.source = source
        self.s.event(aid, "order", f"{source} {req.side} {req.symbol} {req.size} {res.status}")
        if res.ok and source == SRC_SYSTEM and req.kind in ("swap", "stock"):
            self._ledger_apply(aid, req, strategy)
        self.s.save()
        return res

    def _ledger_apply(self, aid, req, strategy):
        led, side = self.s.ledger(aid), self._pos_side(req)
        k, sz = rc.pos_key(req.symbol, side), float(req.size)
        e = led.get(k)
        if req.reduce_only:
            if e:
                e["size"] = max(0.0, e["size"] - sz)
                if e["size"] <= 0:
                    e["status"] = "closed"
        elif e and e.get("status") == "open":
            e["size"] += sz
        else:
            led[k] = {"symbol": req.symbol, "kind": req.kind, "side": side, "size": sz, "source": SRC_SYSTEM,
                      "status": "open", "strategy": strategy}

    # ---------- 半自动确认 ----------
    def confirm(self, pid: str) -> OrderResult:
        p = self.s.pending_get(pid)
        if not p or p["status"] != "pending":
            return OrderResult(False, status="rejected", message="这条待确认已处理或不存在")
        aid, acc = p["account"], self.s.account(p["account"])
        if acc["kill"]:
            self.s.pending_set(pid, "dismissed")
            return OrderResult(False, status="rejected", message="急停中，已作废")
        if acc["mode"] == "manual":
            return OrderResult(False, status="rejected", message="当前是全手动，系统单不下；请切到半自动/自动或自己手动下")
        req = OrderRequest(**p["req"])
        if req.kind in ("swap", "stock") and not rc.system_may_touch(self.s.ledger(aid), req.symbol, self._pos_side(req)):
            self.s.pending_set(pid, "dismissed")
            return OrderResult(False, status="rejected", message="这笔仓位已交还人工，已作废")
        self.s.pending_set(pid, "confirming")   # 先占位，避免连点两次下两单
        res = self._execute(aid, req, SRC_SYSTEM, p["strategy"], confirmed=True)
        self.s.pending_set(pid, "done" if res.ok else "pending")
        return res

    def dismiss(self, pid: str):
        p = self.s.pending_set(pid, "dismissed") if (self.s.pending_get(pid) or {}).get("status") == "pending" else None
        return bool(p)

    # ---------- 急停 ----------
    def kill(self, aid: str, flatten: bool = False) -> dict:
        self.s.set_kill(aid, True)
        for p in self.s.pending_list(aid):
            self.s.pending_set(p["id"], "dismissed")
        cancelled, errs = 0, []
        try:
            ad = self.adapter(aid)
            for o in ad.open_orders():
                if o["source"] == SRC_SYSTEM or o["source"] == SRC_ADOPTED:
                    try:
                        ad.cancel_order(o["symbol"], order_id=o["order_id"])
                        cancelled += 1
                    except (BrokerError, DemoGuardError) as e:
                        errs.append(str(e)[:80])
        except (BrokerError, DemoGuardError) as e:
            errs.append(str(e)[:80])
        # flatten（一键平掉系统仓位）故意不在骨架里实现：平仓要人确认，避免误操作
        return {"cancelled": cancelled, "errors": errs, "flatten": "not_implemented"}

    def resume(self, aid: str):
        self.s.set_kill(aid, False)

    # ---------- 对账 ----------
    def reconcile(self, aid: str) -> list:
        acc = self.s.account(aid)
        ps = self.adapter(aid).positions()
        led = self.s.ledger(aid)
        acts = rc.reconcile(led, ps, acc.get("policy", "detach"))
        rc.apply(led, ps, acts)
        for a in acts:
            if a["kind"] != "ok":
                self.s.event(aid, "reconcile", f"{a['kind']} {a['key']}")
        self.s.save()
        return acts

    def hand_back(self, aid: str, key: str) -> bool:
        """把已交还人工的仓位交回系统（客户手动点）。"""
        e = self.s.ledger(aid).get(key)
        if not e or e["status"] == "closed":
            return False
        e["status"], e["source"] = "open", SRC_ADOPTED
        self.s.event(aid, "adopt", key)
        self.s.save()
        return True

    def tagged_positions(self, aid: str) -> list:
        """持仓 + 来源标签（系统 / 手动 / 接管 / 已交还人工）。"""
        out = []
        led = self.s.ledger(aid)
        for p in self.adapter(aid).positions():
            e = led.get(rc.pos_key(p.symbol, p.side))
            d = asdict(p)
            d["source"] = (e or {}).get("source", "external") if e else "external"
            d["detached"] = bool(e and e.get("status") == "detached")
            out.append(d)
        return out
