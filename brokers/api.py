"""手机端用的接口 /api/t/*。查询：任何已登录用户可看；改动（连接、模式、观察列表、下单、急停）：仅主人码。
没有任何提现/划转接口。【模拟盘】标签随每个响应返回。"""
from __future__ import annotations

import os
from dataclasses import asdict
from decimal import Decimal, ROUND_DOWN, InvalidOperation

from flask import Blueprint, jsonify, request

from .base import LABEL, BrokerError, OrderRequest, SRC_MANUAL, SRC_SYSTEM
from .creds import Creds, VaultUnavailable, encrypt_creds
from . import vaultsync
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

    def _fmt(d: Decimal) -> str:
        t = format(d, "f")
        return t.rstrip("0").rstrip(".") if "." in t else t

    def _resolve_size(aid, req, j):
        """让客户少填东西：close=整仓平掉；usd=按美元金额买（碎股）。返回错误文字或 None。"""
        ad = reg.adapter(aid)
        if j.get("close"):
            ps = [p for p in ad.positions() if p.symbol == req.symbol]
            if len(ps) != 1:
                return "没有找到这个品种的持仓" if not ps else "这个品种多空两边都有仓，请在持仓里选"
            p = ps[0]
            req.side = "sell" if p.side == "long" else "buy"
            req.size, req.reduce_only = _fmt(Decimal(str(p.size))), True
            return None
        if j.get("usd") and req.kind in ("stock", "spot"):
            spec = rt._watch_spec(aid, req)
            if not spec:
                return "这个品种不在观察列表里，请先添加（点 +）"
            try:
                usd, lot = Decimal(str(j["usd"])), Decimal(spec["lot"])
                px = req.price and Decimal(str(req.price)) or Decimal(str(ad.last_prices([req.symbol], req.kind).get(req.symbol) or 0))
            except (InvalidOperation, BrokerError, OSError, DemoGuardError):
                return "拿不到价格，不能按金额下单"
            if px <= 0 or usd <= 0:
                return "拿不到价格，不能按金额下单"
            q = (usd / px / lot).to_integral_value(rounding=ROUND_DOWN) * lot
            if q <= 0:
                return "这点金额买不到一股；这只股票不支持碎股，请加大金额"
            req.size = _fmt(q)
        return None

    @bp.get("/accounts")
    def accounts():
        _, e = _auth()
        if e:
            return e
        return jsonify(label=LABEL, accounts=[_view(a, c) for a, c in store.accounts().items()],
                       vault=bool(os.environ.get("QP_KEYS_KEY")))

    @bp.get("/market")
    @_wrap
    def market():
        """美股时段（盘前/盘中/盘后/休市）。连上 Key 时附带 Alpaca 官方时钟。"""
        _, e = _auth()
        if e:
            return e
        aid = request.args.get("account") or "alpaca-paper"
        if not _acct(aid) or _acct(aid)["venue"] != "alpaca":
            return jsonify(error="bad_request"), 400
        ad = reg.adapter(aid)
        out = ad.market_status()
        if reg.connected(aid):
            try:
                out["clock"] = ad.clock()
            except (BrokerError, OSError, DemoGuardError):
                pass
        out["session_label"] = out.pop("label", "")
        return jsonify(label=LABEL, **out)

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
        if not _acct(aid) or j.get("kind") not in ("spot", "swap", "stock"):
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
            req = OrderRequest(symbol=str(j["symbol"]), kind=str(j["kind"]), side=str(j.get("side", "buy")),
                               size=str(j.get("size", "0")), type=str(j.get("type", "market")), price=j.get("price"),
                               reduce_only=bool(j.get("reduce_only")), leverage=j.get("leverage"))
        except KeyError:
            return jsonify(error="bad_request"), 400
        if reg.connected(aid):
            bad = _resolve_size(aid, req, j)
            if bad:
                return jsonify(ok=False, status="rejected", message=bad, label=LABEL), 422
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


    @bp.get("/vault-blob")
    def vault_blob():
        """主人码拉取已加密的保险箱（再封一层 Fernet）。响应里只有密文，没有明文 Key。供盒子上的快照循环写到 data 分支。"""
        _, e = _owner()
        if e:
            return e
        if limited("tvault", 30):
            return jsonify(error="rate_limited"), 429
        if not os.environ.get("QP_KEYS_KEY"):
            return jsonify(error="vault_unavailable"), 503
        try:
            blob = vaultsync.pack(store)
        except VaultUnavailable:
            return jsonify(error="vault_unavailable"), 503
        return jsonify(label=LABEL, blob=vaultsync.b64(blob), bytes=len(blob), has_creds=store.has_creds())

    @bp.post("/vault-restore")
    def vault_restore():
        """主人码把密文保险箱写回本机（部署/重启后由盒子或启动拉取使用）。请求体只有密文。"""
        _, e = _owner()
        if e:
            return e
        if limited("tvaultw", 12):
            return jsonify(error="rate_limited"), 429
        if not os.environ.get("QP_KEYS_KEY"):
            return jsonify(error="vault_unavailable"), 503
        j = request.get_json(silent=True) or {}
        try:
            blob = vaultsync.from_b64(str(j.get("blob") or ""))
            vaultsync.apply(store, blob)
        except (VaultUnavailable, ValueError, Exception):
            return jsonify(error="bad_blob", message="保险箱密文无效"), 400
        for aid in list(store.accounts()):
            reg.drop(aid)
        return jsonify(ok=True, label=LABEL, has_creds=store.has_creds(),
                       connected={aid: reg.connected(aid) for aid, acc in store.accounts().items() if acc.get("creds_enc")})

    return bp
