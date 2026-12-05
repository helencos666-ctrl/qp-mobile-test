"""手机端用的接口 /api/t/*。查询：任何已登录用户可看；改动（连接、模式、观察列表、下单、急停）：仅主人码。
没有任何提现/划转接口。【模拟盘】标签随每个响应返回。"""
from __future__ import annotations

import os
from dataclasses import asdict

from flask import Blueprint, jsonify, request

from .base import LABEL, BrokerError, OrderRequest, SRC_MANUAL, SRC_SYSTEM
from .creds import Creds, VaultUnavailable, encrypt_creds
from .guard import DemoGuardError
from .registry import Registry
from .router import Router
from .store import Store, MODES


def make_blueprint(authed, limited, store: Store, registry: Registry = None, router: Router = None):
    bp = Blueprint("terminal", __name__, url_prefix="/api/t")
    reg = registry or Registry(store)
    rt = router or Router(store, reg.adapter)

    def _auth():
        t = authed()
        if not t:
            return None, (jsonify(error="unauthorized"), 401)
        return t, None

    def _owner():
        t, e = _auth()
        if e:
            return None, e
        if t.get("plan") != "owner":
            return None, (jsonify(error="owner_only", message="试用版只读，改动需要主人码"), 403)
        return t, None

    def _acct(aid):
        return store.account(aid) if aid else None

    def _wrap(fn):
        def inner(*a, **k):
            try:
                return fn(*a, **k)
            except DemoGuardError as e:
                return jsonify(error="demo_guard", message=str(e), label=LABEL), 403
            except BrokerError as e:
                return jsonify(error="broker", message=str(e), label=LABEL), 502
            except OSError:
                return jsonify(error="network", message="连不上平台", label=LABEL), 502
        inner.__name__ = fn.__name__
        return inner

    def _view(aid, acc):
        return {"id": aid, "venue": acc["venue"], "label": acc["label"], "env": "demo", "mode": acc["mode"],
                "kill": acc["kill"], "connected": reg.connected(aid), "limits": acc["limits"],
                "kinds": list(reg.adapter(aid).kinds)}

    @bp.get("/accounts")
    def accounts():
        _, e = _auth()
        if e:
            return e
        return jsonify(label=LABEL, accounts=[_view(a, c) for a, c in store.accounts().items()],
                       stocks={"available": False, "note": "股票接入准备中"},
                       vault=bool(os.environ.get("QP_KEYS_KEY")))

    @bp.post("/mode")
    def mode():
        _, e = _owner()
        if e:
            return e
        j = request.get_json(silent=True) or {}
        if not _acct(j.get("account")) or j.get("mode") not in MODES:
            return jsonify(error="bad_request"), 400
        store.set_mode(j["account"], j["mode"])
        return jsonify(ok=True, mode=j["mode"], label=LABEL)

    @bp.post("/kill")
    @_wrap
    def kill():
        _, e = _owner()
        if e:
            return e
        j = request.get_json(silent=True) or {}
        if not _acct(j.get("account")):
            return jsonify(error="bad_request"), 400
        if j.get("on", True):
            return jsonify(ok=True, label=LABEL, **rt.kill(j["account"]))
        rt.resume(j["account"])
        return jsonify(ok=True, label=LABEL)

    @bp.post("/connect")
    @_wrap
    def connect():
        """粘贴一次 Key → 引导检查（必须是模拟盘 Key、不能有提现权限）→ 加密保存。响应里永远不含密钥。"""
        _, e = _owner()
        if e:
            return e
        if limited("tconn", 12):
            return jsonify(error="rate_limited"), 429
        j = request.get_json(silent=True) or {}
        aid, acc = j.get("account"), _acct(j.get("account"))
        if not acc:
            return jsonify(error="bad_request"), 400
        c = Creds(str(j.get("key", "")).strip(), str(j.get("secret", "")).strip(), str(j.get("passphrase", "")).strip())
        if not c.ok():
            return jsonify(error="missing_fields", message="三项都要填"), 400
        if not os.environ.get("QP_KEYS_KEY"):
            return jsonify(error="vault_unavailable", message="服务器还没开通密钥保险箱，暂不保存任何 Key", label=LABEL), 503
        try:
            chk = reg.build_unsaved(acc["venue"], c).check_key()
        except BrokerError:
            return jsonify(error="check_failed", label=LABEL,
                           message="检查没通过：Key 无效，或者不是模拟盘（Demo）Key。实盘 Key 会被拒绝。"), 400
        d = asdict(chk)
        # 平台没告诉我们有没有提现权限（can_withdraw=None）：必须客户明确勾选「我确认没勾提现」才保存
        ask = bool(chk.ok and chk.can_withdraw is None and not j.get("confirm_no_withdraw"))
        if not chk.ok or ask:
            return jsonify(label=LABEL, saved=False, needs_confirm=ask, **d)
        try:
            store.set_creds(aid, encrypt_creds(c))
        except VaultUnavailable:
            return jsonify(error="vault_unavailable"), 503
        reg.drop(aid)
        return jsonify(label=LABEL, saved=True, needs_confirm=False, **d)

    @bp.post("/disconnect")
    def disconnect():
        _, e = _owner()
        if e:
            return e
        aid = (request.get_json(silent=True) or {}).get("account")
        if not _acct(aid):
            return jsonify(error="bad_request"), 400
        store.set_creds(aid, None)
        reg.drop(aid)
        return jsonify(ok=True)

    @bp.get("/search")
    @_wrap
    def search():
        _, e = _auth()
        if e:
            return e
        if limited("tsearch", 120):
            return jsonify(error="rate_limited"), 429
        aid = request.args.get("account")
        if not _acct(aid):
            return jsonify(error="bad_request"), 400
        rows = reg.adapter(aid).search_symbols(request.args.get("q", ""), request.args.get("kind") or None, 20)
        have = {x["key"] for x in store.watch(aid)}
        return jsonify(label=LABEL, results=[dict(r.to_dict(), added=r.key in have) for r in rows])

    @bp.get("/watch")
    @_wrap
    def watch():
        _, e = _auth()
        if e:
            return e
        aid = request.args.get("account")
        if not _acct(aid):
            return jsonify(error="bad_request"), 400
        items = [dict(x) for x in store.watch(aid)]
        ad = reg.adapter(aid)
        for kind in {x["kind"] for x in items}:
            try:
                px = ad.last_prices([x["symbol"] for x in items if x["kind"] == kind], kind)
            except (BrokerError, OSError, DemoGuardError):
                px = {}
            for x in items:
                if x["kind"] == kind:
                    x["last"] = px.get(x["symbol"])
        return jsonify(label=LABEL, items=items)

    @bp.post("/watch/add")
    @_wrap
    def watch_add():
        """只收 平台+类型+代码，规格由服务器从平台品种表读取并自动填好，客户端不用填任何参数。"""
        _, e = _owner()
        if e:
            return e
        j = request.get_json(silent=True) or {}
        aid = j.get("account")
        if not _acct(aid) or j.get("kind") not in ("spot", "swap"):
            return jsonify(error="bad_request"), 400
        spec = reg.adapter(aid).get_symbol_spec(str(j.get("symbol", "")), j["kind"])
        if not spec:
            return jsonify(error="not_found", message="平台上没有这个品种"), 404
        store.watch_add(aid, spec.to_dict())
        return jsonify(ok=True, spec=spec.to_dict(), label=LABEL)

    @bp.post("/watch/remove")
    def watch_remove():
        _, e = _owner()
        if e:
            return e
        j = request.get_json(silent=True) or {}
        if not _acct(j.get("account")):
            return jsonify(error="bad_request"), 400
        store.watch_remove(j["account"], str(j.get("key", "")))
        return jsonify(ok=True)

    @bp.get("/portfolio")
    @_wrap
    def portfolio():
        _, e = _auth()
        if e:
            return e
        aid = request.args.get("account")
        if not _acct(aid):
            return jsonify(error="bad_request"), 400
        if not reg.connected(aid):
            return jsonify(label=LABEL, connected=False, balances=[], positions=[], pending=[])
        ad = reg.adapter(aid)
        return jsonify(label=LABEL, connected=True, balances=[asdict(b) for b in ad.balances()],
                       positions=rt.tagged_positions(aid), pending=store.pending_list(aid),
                       events=[x for x in store.d["events"] if x["account"] == aid][-8:])

    @bp.post("/order")
    @_wrap
    def order():
        """手机上的手动单（来源 = manual）。只接受 观察列表里的品种，数量必须合规。"""
        _, e = _owner()
        if e:
            return e
        if limited("torder", 30):
            return jsonify(error="rate_limited"), 429
        j = request.get_json(silent=True) or {}
        aid = j.get("account")
        if not _acct(aid):
            return jsonify(error="bad_request"), 400
        try:
            req = OrderRequest(symbol=str(j["symbol"]), kind=str(j["kind"]), side=str(j["side"]), size=str(j["size"]),
                               type=str(j.get("type", "market")), price=j.get("price"),
                               reduce_only=bool(j.get("reduce_only")), leverage=j.get("leverage"))
        except KeyError:
            return jsonify(error="bad_request"), 400
        if not reg.connected(aid):
            return jsonify(ok=False, status="rejected", message="还没连接模拟盘 Key", label=LABEL), 409
        r = rt.submit(aid, req, SRC_MANUAL)
        return jsonify(label=LABEL, **asdict(r)), (200 if r.ok else 422)

    @bp.post("/pending/confirm")
    @_wrap
    def pending_confirm():
        _, e = _owner()
        if e:
            return e
        r = rt.confirm(str((request.get_json(silent=True) or {}).get("id", "")))
        return jsonify(label=LABEL, **asdict(r)), (200 if r.ok else 422)

    @bp.post("/pending/dismiss")
    def pending_dismiss():
        _, e = _owner()
        if e:
            return e
        return jsonify(ok=rt.dismiss(str((request.get_json(silent=True) or {}).get("id", ""))))

    @bp.post("/reconcile")
    @_wrap
    def do_reconcile():
        _, e = _owner()
        if e:
            return e
        aid = (request.get_json(silent=True) or {}).get("account")
        if not _acct(aid) or not reg.connected(aid):
            return jsonify(error="bad_request"), 400
        return jsonify(label=LABEL, actions=[a for a in rt.reconcile(aid) if a["kind"] != "ok"])

    @bp.post("/handback")
    def handback():
        _, e = _owner()
        if e:
            return e
        j = request.get_json(silent=True) or {}
        if not _acct(j.get("account")):
            return jsonify(error="bad_request"), 400
        return jsonify(ok=rt.hand_back(j["account"], str(j.get("key", ""))))

    @bp.post("/signal")
    @_wrap
    def signal():
        """测试用：手动注入一条「系统信号」，看三档模式分别怎么处理。默认关闭（QP_ALLOW_TEST_SIGNAL=1 才开）。系统不会自己发信号。"""
        _, e = _owner()
        if e:
            return e
        if os.environ.get("QP_ALLOW_TEST_SIGNAL") != "1":
            return jsonify(error="disabled"), 403
        j = request.get_json(silent=True) or {}
        aid = j.get("account")
        if not _acct(aid) or not reg.connected(aid):
            return jsonify(error="bad_request"), 400
        req = OrderRequest(symbol=str(j["symbol"]), kind=str(j["kind"]), side=str(j["side"]), size=str(j["size"]),
                           reduce_only=bool(j.get("reduce_only")))
        r = rt.submit(aid, req, SRC_SYSTEM, str(j.get("strategy", "00")), j.get("signal_key"))
        return jsonify(label=LABEL, **asdict(r))

    return bp
