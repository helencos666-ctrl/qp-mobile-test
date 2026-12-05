# -*- coding: utf-8 -*-
"""名人 / 喊单纸面跟踪。只读公开数据：Hyperliquid info API、本机已有的熬鹰账本。
链上地址仅收录多家公开报道共同归属的钱包，标注「公开报道归属、未经核实」。
不修改 /workspace/aoying-monitor 等外部例程。不是下单建议。"""
import json, os, time, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
AOYING_LEDGER = os.environ.get("QP_AOYING_LEDGER", "/workspace/aoying-monitor/ledger.json")
X_CALLERS_PATH = os.path.join(HERE, "data", "x_callers.json")  # 本应用自有，不写外部账本
_UA = "Mozilla/5.0 (compatible; qp-mobile-test/1.0; paper-sim)"
HL = "https://api.hyperliquid.xyz/info"
PAPER_NOTIONAL = 100.0  # 纸面估算默认每单名义（USDT）
LABEL_CHAIN = "链上公开数据。地址为公开报道归属，未经核实，不代表本人确认。"
LABEL_PAPER = "纸面估算、未核实。按每单固定名义用公开价模拟，不是真实盈亏。"

# 仅收录被多家公开来源指向同一地址的钱包。
ONCHAIN = [
    {
        "id": "machi", "name": "麻吉大哥", "name_en": "Machi Big Brother",
        "addr": "0x020ca66c30bec2c4fe3861a94e4db4a498a35872",
        "attr": "公开报道归属、未经核实",
        "sources": [
            {"name": "Arkham / JoinEm 转述", "url": "https://joinem.xyz/whale/machi-big-brother"},
            {"name": "DropsTab", "url": "https://news.dropstab.com/research/machi-big-brother-one-of-the-most-watched-on-chain-traders"},
            {"name": "MrNasDog", "url": "https://mrnasdog.com/top-portfolios/machi-big-brother"},
        ],
    },
    {
        "id": "wynn", "name": "James Wynn", "name_en": "James Wynn",
        "addr": "0x5078c2fbea2b2ad61bc840bc023e35fce56bedb6",
        "attr": "公开报道归属、未经核实",
        "sources": [
            {"name": "Arkham", "url": "https://arkm.com/explorer/address/0x5078c2fbea2b2ad61bc840bc023e35fce56bedb6"},
            {"name": "DL News / OptimistFi 转述", "url": "https://optimistfi.com/perps/traders/james-wynn"},
            {"name": "The Block（2025-05 报道同一地址）", "url": "https://optimistfi.com/perps/traders/james-wynn"},
        ],
    },
]


def _http_json(url, body=None, timeout=10):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"User-Agent": _UA, "Content-Type": "application/json", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _f(x, default=None):
    try:
        if x is None or x == "":
            return default
        return float(x)
    except (TypeError, ValueError):
        return default


def _kst(ms):
    if not ms:
        return None
    t = ms / 1000.0 if ms > 1e11 else float(ms)
    return time.strftime("%Y-%m-%d %H:%M", time.gmtime(t + 9 * 3600)) + " KST"


def _lev(raw):
    if isinstance(raw, dict):
        return _f(raw.get("value"))
    return _f(raw)


def _period_pnl(pf, key):
    for item in pf or []:
        if isinstance(item, (list, tuple)) and item and item[0] == key:
            h = (item[1] or {}).get("pnlHistory") or []
            return _f(h[-1][1]) if h else None
    return None


def fetch_hl(person):
    addr = person["addr"]
    st = _http_json(HL, {"type": "clearinghouseState", "user": addr})
    pf = _http_json(HL, {"type": "portfolio", "user": addr})
    fills = []
    try:
        fills = _http_json(HL, {"type": "userFills", "user": addr}) or []
    except Exception:
        fills = []
    positions, upnl = [], 0.0
    for ap in st.get("assetPositions") or []:
        p = ap.get("position") or {}
        sz = _f(p.get("szi"), 0) or 0
        if not sz:
            continue
        u = _f(p.get("unrealizedPnl"), 0) or 0
        upnl += u
        positions.append({
            "coin": p.get("coin") or "",
            "side": "long" if sz > 0 else "short",
            "qty": abs(sz),
            "entry": _f(p.get("entryPx")),
            "lev": _lev(p.get("leverage")),
            "usd": abs(_f(p.get("positionValue"), 0) or 0),
            "upnl": u,
            "liq": _f(p.get("liquidationPx")),
        })
    recent = []
    for f in (fills if isinstance(fills, list) else [])[:20]:
        dirn = f.get("dir") or ""
        action = "平仓" if "Close" in dirn else ("开仓" if "Open" in dirn else dirn)
        if "Long" in dirn:
            side = "long"
        elif "Short" in dirn:
            side = "short"
        else:
            side = "short" if f.get("side") == "A" else "long"
        recent.append({
            "time": _kst(f.get("time")),
            "ts": f.get("time"),
            "coin": f.get("coin") or "",
            "side": side,
            "action": action,
            "px": _f(f.get("px")),
            "usd": (_f(f.get("px"), 0) or 0) * (_f(f.get("sz"), 0) or 0),
            "closed_pnl": _f(f.get("closedPnl")),
            "liq": bool(f.get("liquidation")),
        })
    av = _f((st.get("marginSummary") or {}).get("accountValue"), 0) or 0
    return {
        "id": person["id"], "name": person["name"], "name_en": person.get("name_en") or "",
        "kind": "onchain", "venue": "Hyperliquid", "addr": addr,
        "attr": person["attr"], "sources": person.get("sources") or [],
        "account_value": av, "upnl": upnl,
        "realized": {
            "all": _period_pnl(pf, "perpAllTime") or _period_pnl(pf, "allTime"),
            "30d": _period_pnl(pf, "perpMonth") or _period_pnl(pf, "month"),
            "7d": _period_pnl(pf, "perpWeek") or _period_pnl(pf, "week"),
            "1d": _period_pnl(pf, "perpDay") or _period_pnl(pf, "day"),
        },
        "positions": positions, "recent": recent,
        "label": LABEL_CHAIN,
    }


def _src_url(ids):
    if not ids:
        return None
    i = str(ids[0])
    if i.startswith("http"):
        return i
    return "https://x.com/i/web/status/" + i


def _to_kst_iso(s):
    if not s:
        return None
    s = str(s).replace("T", " ")[:19]
    # ledger 多为 UTC
    try:
        import datetime as dt
        if s.endswith("Z") or "T" in str(s):
            pass
        raw = str(s).replace("Z", "")
        fmt = "%Y-%m-%d %H:%M:%S" if len(raw) >= 19 else "%Y-%m-%d %H:%M"
        t = dt.datetime.strptime(raw[:19].replace("T", " "), fmt)
        t = t.replace(tzinfo=dt.timezone.utc).astimezone(dt.timezone(dt.timedelta(hours=9)))
        return t.strftime("%Y-%m-%d %H:%M") + " KST"
    except Exception:
        return str(s)[:16]


def _status_cn(p):
    st = (p.get("status") or "").lower()
    reason = (p.get("close_reason") or "") + (p.get("claim") or "")
    if st == "open":
        return "持仓"
    if "止损" in reason:
        return "止损"
    if st == "closed":
        return "已平"
    return st or "—"


def _paper_item(p, name, pid):
    notion = _f(p.get("notional"), PAPER_NOTIONAL) or PAPER_NOTIONAL
    pct = _f(p.get("pnl"))
    usd = None if pct is None else round(notion * pct / 100.0, 2)
    return {
        "id": p.get("id") or "",
        "person": name, "person_id": pid,
        "symbol": (p.get("symbol") or "").split(" ")[0],
        "side": p.get("side") or "",
        "leverage": p.get("leverage") or None,
        "entry": _f(p.get("entry")),
        "exit": _f(p.get("exit") or p.get("last")),
        "opened": _to_kst_iso(p.get("opened") or p.get("opened_at")),
        "closed": _to_kst_iso(p.get("closed_at")),
        "status": _status_cn(p),
        "pnl_pct": pct, "pnl_usd": usd, "notional": notion,
        "claim": p.get("claim") or "",
        "source_url": _src_url(p.get("sources") or p.get("source_ids") or []),
        "kind": "x",
    }


def _paper_stats(calls):
    closed = [c for c in calls if c.get("status") in ("已平", "止损") and c.get("pnl_pct") is not None]
    open_c = [c for c in calls if c.get("status") == "持仓"]
    wins = sum(1 for c in closed if (c.get("pnl_pct") or 0) > 0)
    pnl_usd = sum(c.get("pnl_usd") or 0 for c in closed)
    open_usd = sum(c.get("pnl_usd") or 0 for c in open_c if c.get("pnl_usd") is not None)
    return {
        "n": len(calls), "n_closed": len(closed), "n_open": len(open_c),
        "wins": wins, "win_rate": (round(wins / len(closed) * 100, 1) if closed else None),
        "pnl_usd": round(pnl_usd, 2), "open_pnl_usd": round(open_usd, 2),
        "assumption": "每单按 %s USDT 名义、按公开价估算" % int(PAPER_NOTIONAL),
    }


def load_aoying():
    try:
        with open(AOYING_LEDGER) as f:
            d = json.load(f)
    except Exception:
        d = {}
    calls = [_paper_item(p, "熬鹰", "aoying") for p in (d.get("positions") or [])]
    # 最近平仓（多留一些供统计，列表再截）
    closed = [_paper_item(p, "熬鹰", "aoying") for p in (d.get("closed") or [])]
    all_calls = calls + closed
    stats = _paper_stats(all_calls)
    # 展示：持仓在前，平仓新到旧
    def key(c):
        return (0 if c["status"] == "持仓" else 1, c.get("closed") or c.get("opened") or "")
    shown = sorted(calls, key=key) + list(reversed(closed))[:20]
    return {
        "id": "aoying", "name": "熬鹰", "name_en": "",
        "kind": "x", "venue": "X 公开帖",
        "attr": "纸面估算、未核实",
        "sources": [],
        "stats": stats, "calls": shown,
        "label": LABEL_PAPER,
        "handle": None,
    }


def load_extra_x():
    """本应用自有的其他 X 喊单纸面账本（不写熬鹰例程目录）。"""
    try:
        with open(X_CALLERS_PATH) as f:
            d = json.load(f)
    except Exception:
        return []
    people = []
    for raw in d.get("people") or []:
        calls = [_paper_item(c, raw.get("name") or raw.get("id"), raw.get("id")) for c in (raw.get("calls") or [])]
        people.append({
            "id": raw.get("id"), "name": raw.get("name"), "name_en": raw.get("name_en") or "",
            "kind": "x", "venue": "X 公开帖", "handle": raw.get("handle"),
            "attr": "纸面估算、未核实",
            "sources": raw.get("sources") or [],
            "stats": _paper_stats(calls), "calls": calls,
            "label": LABEL_PAPER, "why": raw.get("why") or "",
        })
    return people


def build():
    people = []
    errors = {}
    with ThreadPoolExecutor(4) as ex:
        futs = {ex.submit(fetch_hl, p): p["id"] for p in ONCHAIN}
        futs[ex.submit(load_aoying)] = "aoying"
        futs[ex.submit(load_extra_x)] = "x_extra"
        for fut in as_completed(futs):
            k = futs[fut]
            try:
                val = fut.result(timeout=20)
                if k == "x_extra":
                    people.extend(val or [])
                elif val:
                    people.append(val)
            except Exception as e:
                errors[k] = type(e).__name__ + ":" + str(e)[:80]
                if k in ("machi", "wynn"):
                    src = next(p for p in ONCHAIN if p["id"] == k)
                    people.append({
                        "id": src["id"], "name": src["name"], "name_en": src.get("name_en") or "",
                        "kind": "onchain", "venue": "Hyperliquid", "addr": src["addr"],
                        "attr": src["attr"], "sources": src.get("sources") or [],
                        "account_value": None, "upnl": None, "realized": {"all": None, "30d": None, "7d": None, "1d": None},
                        "positions": [], "recent": [], "label": LABEL_CHAIN, "error": True,
                    })
    # 喊单排行：链上按 30 日已实现，纸面按累计估算，分组不混排成同一口径
    chain = [p for p in people if p.get("kind") == "onchain"]
    paper = [p for p in people if p.get("kind") == "x"]
    def chain_key(p):
        r = (p.get("realized") or {}).get("30d")
        return float("-inf") if r is None else r
    def paper_key(p):
        r = (p.get("stats") or {}).get("pnl_usd")
        return float("-inf") if r is None else r
    chain.sort(key=chain_key, reverse=True)
    paper.sort(key=paper_key, reverse=True)
    board = []
    for p in chain:
        board.append({"id": p["id"], "name": p["name"], "kind": "onchain",
                      "pnl": (p.get("realized") or {}).get("30d"), "span": "30日已实现",
                      "upnl": p.get("upnl"), "label": "链上公开数据"})
    for p in paper:
        st = p.get("stats") or {}
        board.append({"id": p["id"], "name": p["name"], "kind": "x",
                      "pnl": st.get("pnl_usd"), "span": "纸面累计",
                      "win_rate": st.get("win_rate"), "n": st.get("n_closed"),
                      "label": "纸面估算、未核实"})
    return {
        "source": "Hyperliquid 公开 info + 公开帖纸面账本",
        "label": "仅供参考，纸面观察，未经核实，不是下单建议。链上盈亏与纸面估算口径不同，不可直接比较。",
        "people": chain + paper,
        "board": board,
        "errors": errors,
        "paper_notional": PAPER_NOTIONAL,
    }
