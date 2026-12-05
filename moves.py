# -*- coding: utf-8 -*-
"""滚动保存近 24 小时大户动作，快照被截断或实例重启后仍能凑满一天。"""
import json, os, time, threading

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, "data", "whale_moves.json")
WINDOW = 24 * 3600
KEEP = WINDOW + 3600  # 略留余量
_lock = threading.Lock()


def _key(r):
    return (int(r.get("ts") or 0), r.get("actor") or "", r.get("coin") or "",
            r.get("side") or "", r.get("action") or "", int(r.get("notional") or 0))


def _load():
    try:
        d = json.load(open(PATH, "r", encoding="utf-8"))
        rows = d.get("rows") if isinstance(d, dict) else d
        return list(rows or [])
    except Exception:
        return []


def _save(rows):
    os.makedirs(os.path.dirname(PATH), exist_ok=True)
    tmp = PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"written_at": int(time.time()), "rows": rows}, f, ensure_ascii=False)
    os.replace(tmp, PATH)


def merge_timeline(incoming, now=None):
    """并入新快照里的动作，去掉超过窗口的记录，返回按时间新到旧的 24h 列表。"""
    now = int(now or time.time())
    cut = now - WINDOW
    keep_from = now - KEEP
    with _lock:
        cur = _load()
        seen = {_key(r) for r in cur}
        for r in incoming or []:
            ts = int(r.get("ts") or 0)
            if ts < keep_from:
                continue
            k = _key(r)
            if k in seen:
                continue
            seen.add(k)
            cur.append({
                "time": r.get("time"), "ts": ts, "actor": r.get("actor"),
                "coin": r.get("coin"), "side": r.get("side"),
                "action": r.get("action"), "notional": int(r.get("notional") or 0),
            })
        cur = [r for r in cur if int(r.get("ts") or 0) >= keep_from]
        cur.sort(key=lambda r: int(r.get("ts") or 0), reverse=True)
        try:
            _save(cur)
        except Exception:
            pass
        return [r for r in cur if int(r.get("ts") or 0) >= cut]


def summarize(rows):
    n = len(rows or [])
    long_n = short_n = 0
    long_usd = short_usd = 0
    for r in rows or []:
        usd = int(r.get("notional") or 0)
        if (r.get("side") or "") == "long":
            long_n += 1
            long_usd += usd
        else:
            short_n += 1
            short_usd += usd
    return {"n": n, "n_long": long_n, "n_short": short_n, "long_usd": long_usd, "short_usd": short_usd, "hours": 24}
