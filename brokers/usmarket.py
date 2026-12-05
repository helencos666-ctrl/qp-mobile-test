"""美股交易时段（美东时间 ET，自动处理夏令时）：盘前 04:00-09:30 / 盘中 09:30-16:00 / 盘后 16:00-20:00 / 休市。
休市日按 NYSE 规则计算（周六假日提前到周五、周日假日顺延到周一；元旦周六不提前）。提前收盘 13:00：感恩节次日、
7 月 3 日（7 月 4 日是周二到周五时）、12 月 24 日（工作日）。规则可能与交易所公告有出入，连上 Alpaca 后以它的 /v2/clock 为准。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
SESSION_CN = {"pre": "盘前", "regular": "盘中", "after": "盘后", "closed": "休市"}
SESSIONS_TEXT = "美东 盘前 04:00-09:30 · 盘中 09:30-16:00 · 盘后 16:00-20:00"


def _easter(y):
    a, b, c = y % 19, y // 100, y % 100
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    mo, dy = divmod(h + l - 7 * m + 114, 31)
    return date(y, mo, dy + 1)


def _nth_weekday(y, m, wd, n):
    d = date(y, m, 1)
    d += timedelta(days=(wd - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def _last_monday(y, m):
    d = date(y, m + 1, 1) - timedelta(days=1) if m < 12 else date(y, 12, 31)
    return d - timedelta(days=d.weekday())


def _observed(d, new_year=False):
    if d.weekday() == 5:
        return None if new_year else d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


def holidays(y):
    """{日期: 名称}，该年内休市日。"""
    h = {}
    for d, n, ny in [(date(y, 1, 1), "元旦", True), (date(y, 6, 19), "六月节", False), (date(y, 7, 4), "独立日", False),
                     (date(y, 12, 25), "圣诞节", False)]:
        o = _observed(d, ny)
        if o and o.year == y:
            h[o] = n
    h[_nth_weekday(y, 1, 0, 3)] = "马丁·路德·金纪念日"
    h[_nth_weekday(y, 2, 0, 3)] = "总统日"
    h[_easter(y) - timedelta(days=2)] = "耶稣受难日"
    h[_last_monday(y, 5)] = "阵亡将士纪念日"
    h[_nth_weekday(y, 9, 0, 1)] = "劳动节"
    h[_nth_weekday(y, 11, 3, 4)] = "感恩节"
    return h


def early_closes(y):
    s = {_nth_weekday(y, 11, 3, 4) + timedelta(days=1)}
    j3, j4 = date(y, 7, 3), date(y, 7, 4)
    if j4.weekday() in (1, 2, 3, 4):
        s.add(j3)
    d24 = date(y, 12, 24)
    if d24.weekday() < 5:
        s.add(d24)
    return s - set(holidays(y))


def to_et(now=None):
    now = now or datetime.now(timezone.utc)
    return now.astimezone(ET)


def status(now=None) -> dict:
    """{session: pre|regular|after|closed, label, detail, early_close}"""
    t = to_et(now)
    d, tm = t.date(), t.time()
    hol = holidays(d.year).get(d)
    if t.weekday() >= 5:
        return {"session": "closed", "label": "休市", "detail": "周末", "early_close": False, "et": t.strftime("%Y-%m-%d %H:%M ET")}
    if hol:
        return {"session": "closed", "label": "休市", "detail": hol, "early_close": False, "et": t.strftime("%Y-%m-%d %H:%M ET")}
    early = d in early_closes(d.year)
    close = time(13, 0) if early else time(16, 0)
    after_end = time(17, 0) if early else time(20, 0)
    if time(4, 0) <= tm < time(9, 30):
        s = "pre"
    elif time(9, 30) <= tm < close:
        s = "regular"
    elif close <= tm < after_end:
        s = "after"
    else:
        s = "closed"
    return {"session": s, "label": SESSION_CN[s], "detail": "提前收盘 13:00" if early and s != "closed" else "",
            "early_close": early, "et": t.strftime("%Y-%m-%d %H:%M ET")}
