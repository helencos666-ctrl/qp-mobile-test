"""韩国量化大叔 · 手机版（测试实例）。只读数据快照 + 7 天试用码访问。
【纸面模拟，不是真实交易】无下单/提现/划转代码，不读任何交易所密钥，策略逻辑不在本服务里。
环境变量：QP_SECRET（令牌签名密钥，必填）、QP_CODE_SHA256（试用码的 sha256，必填）、
QP_CODE_EXPIRES（试用码整体失效日期 YYYY-MM-DD，可选，只约束试用码）、QP_DATA_KEY（解密 data/snapshot.enc 的密钥）、
QP_OWNER_ACCESS_CODE 或 QP_OWNER_CODE_SHA256（主人码，长期有效，不限设备；比较时忽略大小写、空格和横杠）。
不要把主人码写入日志或响应。没有 QP_ADMIN_TOKEN，也没有 /admin。
公开行情代理 /api/m/tickers 只拉 OKX/Binance 公开 ticker，不带任何密钥。"""
import base64, hashlib, hmac, json, os, secrets, time, urllib.error, urllib.request
from collections import defaultdict, deque
from flask import Flask, request, jsonify, send_from_directory, abort, make_response

HERE = os.path.dirname(os.path.abspath(__file__))
SNAP = os.path.join(HERE, "data", "snapshot.json")      # 本机/测试用明文（不进仓库）
SNAP_ENC = os.path.join(HERE, "data", "snapshot.enc")  # 部署用：Fernet 加密，密钥在环境变量 QP_DATA_KEY
TRIAL_SECONDS = 7 * 86400
OWNER_SECONDS = 10 * 365 * 86400  # 主人码：长期有效（10 年），不是 7 天试用
LABEL = "【纸面模拟，不是真实交易】"


def _sha256_hex(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def normalize_owner_code(s):
    """忽略首尾空白、中间空格/横杠，大小写不敏感，方便手机输入。"""
    return "".join(str(s).split()).replace("-", "").casefold()


def matches_owner(code):
    """用哈希比较，避免明文出现在异常信息里。环境变量里的值也不回显。"""
    got = normalize_owner_code(code)
    if not got:
        return False
    got_h = _sha256_hex(got)
    raw = os.environ.get("QP_OWNER_ACCESS_CODE", "")
    want_h = (os.environ.get("QP_OWNER_CODE_SHA256") or "").strip().lower()
    ok = False
    if raw:
        want = normalize_owner_code(raw)
        if want:
            ok = hmac.compare_digest(got_h, _sha256_hex(want))
    if want_h and len(want_h) == 64 and all(c in "0123456789abcdef" for c in want_h):
        ok = ok or hmac.compare_digest(got_h, want_h)
    return ok



# 公开行情（无密钥）。仅 ticker，绝不请求下单/账户接口。
TICKER_ASSETS = (("BTC", "BTC-USDT", "BTCUSDT"), ("ETH", "ETH-USDT", "ETHUSDT"),
                 ("SOL", "SOL-USDT", "SOLUSDT"), ("BNB", "BNB-USDT", "BNBUSDT"),
                 ("XRP", "XRP-USDT", "XRPUSDT"), ("DOGE", "DOGE-USDT", "DOGEUSDT"))
_UA = "Mozilla/5.0 (compatible; qp-mobile-test/1.0; paper-sim)"


def _http_json(url, timeout=6):
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def _pack(asset, last, bid, ask, ts):
    last = float(last or 0) or None
    bid = float(bid or 0) or last
    ask = float(ask or 0) or last
    if not last and bid and ask:
        last = (bid + ask) / 2
    if not last:
        return None
    return {"last": last, "bid": bid, "ask": ask, "ts": ts}


def fetch_okx_public():
    data = _http_json("https://www.okx.com/api/v5/market/tickers?instType=SPOT")
    rows = {x["instId"]: x for x in (data.get("data") or [])}
    out = {}
    for name, inst, _ in TICKER_ASSETS:
        x = rows.get(inst)
        if not x:
            continue
        packed = _pack(name, x.get("last"), x.get("bidPx"), x.get("askPx"), x.get("ts"))
        if packed:
            out[name] = packed
    return out if len(out) == len(TICKER_ASSETS) else (out or None)


def fetch_binance_public():
    data = _http_json("https://api.binance.com/api/v3/ticker/bookTicker")
    rows = {x["symbol"]: x for x in data}
    out = {}
    for name, _, sym in TICKER_ASSETS:
        x = rows.get(sym)
        if not x:
            continue
        packed = _pack(name, None, x.get("bidPrice"), x.get("askPrice"), None)
        if packed:
            out[name] = packed
    return out if len(out) == len(TICKER_ASSETS) else (out or None)


def fetch_public_tickers():
    try:
        got = fetch_okx_public()
        if got and len(got) == len(TICKER_ASSETS):
            return {"source": "okx-public", "prices": got}
    except Exception:
        got = None
    try:
        got = fetch_binance_public()
        if got:
            return {"source": "binance-public", "prices": got}
    except Exception:
        pass
    return None


def create_app(fetch_tickers=None):
    app = Flask(__name__, static_folder=None)
    hits = defaultdict(deque)
    get_tickers = fetch_tickers or fetch_public_tickers
    ticker_cache = {"t": 0, "data": None}


    def limited(bucket, n, per=300):
        k = (bucket, request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip())
        dq = hits[k]; now = time.time()
        while dq and now - dq[0] > per:
            dq.popleft()
        dq.append(now)
        return len(dq) > n

    def secret():
        return os.environ.get("QP_SECRET", "").encode()

    def sign(payload):
        return hmac.new(secret(), payload.encode(), hashlib.sha256).hexdigest()[:40]


    def parse_token(tok):
        try:
            p, sig = tok.split(".", 1)
            if not secret() or not hmac.compare_digest(sig, sign(p)):
                return None
            d = json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))
            return d if d["exp"] > time.time() else None
        except Exception:
            return None

    def code_deadline():
        e = os.environ.get("QP_CODE_EXPIRES", "")
        if not e:
            return None
        try:
            return time.mktime(time.strptime(e, "%Y-%m-%d")) + 86400
        except ValueError:
            return None

    def load_snapshot():
        key = os.environ.get("QP_DATA_KEY", "")
        try:
            if key and os.path.exists(SNAP_ENC):
                from cryptography.fernet import Fernet
                with open(SNAP_ENC, "rb") as f:
                    return json.loads(Fernet(key.encode()).decrypt(f.read()))
            with open(SNAP) as f:
                return json.load(f)
        except Exception:
            return None

    def authed():
        h = request.headers.get("Authorization", "")
        return parse_token(h[7:]) if h.startswith("Bearer ") else None

    @app.after_request
    def hdr(r):
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers["Referrer-Policy"] = "no-referrer"
        r.headers["X-Robots-Tag"] = "noindex, nofollow"
        if request.path.startswith("/api/"):
            r.headers["Cache-Control"] = "no-store"
        return r

    @app.route("/")
    def index():
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "index.html"))
        r.headers["Cache-Control"] = "no-cache"
        return r

    @app.route("/robots.txt")
    def robots():
        return "User-agent: *\nDisallow: /\n", 200, {"Content-Type": "text/plain"}

    @app.route("/manifest.webmanifest")
    def manifest():
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "manifest.webmanifest",
                                              mimetype="application/manifest+json"))
        r.headers["Cache-Control"] = "no-cache"
        return r

    @app.route("/sw.js")
    def sw():  # 放在根路径，作用域覆盖全站
        r = make_response(send_from_directory(os.path.join(HERE, "static"), "sw.js", mimetype="application/javascript"))
        r.headers["Cache-Control"] = "no-cache"
        r.headers["Service-Worker-Allowed"] = "/"
        return r

    @app.route("/static/<path:p>")
    def static_files(p):
        r = make_response(send_from_directory(os.path.join(HERE, "static"), p))
        r.headers["Cache-Control"] = "public, max-age=3600"
        return r

    @app.route("/healthz")
    def healthz():
        return jsonify(ok=True)

    def make_token(iat, exp, plan="trial"):
        p = base64.urlsafe_b64encode(json.dumps({"iat": iat, "exp": exp, "plan": plan, "jti": secrets.token_hex(8)}).encode()).decode().rstrip("=")
        return p + "." + sign(p)

    @app.route("/api/activate", methods=["POST"])
    def activate():
        if limited("act", 30):
            return jsonify(error="rate_limited"), 429
        if not secret():
            return jsonify(error="not_configured"), 503
        want = os.environ.get("QP_CODE_SHA256", "").lower()
        owner_configured = bool(os.environ.get("QP_OWNER_ACCESS_CODE") or os.environ.get("QP_OWNER_CODE_SHA256"))
        if not want and not owner_configured:
            return jsonify(error="not_configured"), 503
        body = request.get_json(silent=True) or {}
        raw_code = str(body.get("code", ""))
        now = time.time()
        old = parse_token(str(body.get("token", "")))

        if matches_owner(raw_code):
            if old and old.get("plan") == "owner":
                tok, exp = body["token"], old["exp"]
            else:
                exp = now + OWNER_SECONDS
                tok = make_token(int(now), int(exp), "owner")
            return jsonify(token=tok, expires_at=int(exp), plan="owner", label=LABEL)

        # 试用码：保持原规范化（去空格、转大写），与已存哈希兼容
        code = raw_code.strip().upper().replace(" ", "")
        if not want or not hmac.compare_digest(_sha256_hex(code), want):
            return jsonify(error="bad_code"), 403
        dl = code_deadline()
        if dl and now > dl:
            return jsonify(error="code_expired"), 403
        if old and old.get("plan") != "owner":
            tok, exp = body["token"], old["exp"]
        else:
            exp = now + TRIAL_SECONDS
            if dl:
                exp = min(exp, dl)
            tok = make_token(int(now), int(exp), "trial")
        return jsonify(token=tok, expires_at=int(exp), plan="trial", label=LABEL)

    @app.route("/api/m/snapshot")
    def snapshot():
        t = authed()
        if not t:
            return jsonify(error="unauthorized"), 401
        if limited("snap", 240, 60):
            return jsonify(error="rate_limited"), 429
        d = load_snapshot()
        if d is None:
            return jsonify(error="no_snapshot"), 503
        kind = t.get("plan") or "trial"
        if kind == "owner":
            d["license"] = {"plan": "长期访问", "kind": "owner", "issued_at": t["iat"], "expires_at": t["exp"],
                            "days_left": None}
        else:
            d["license"] = {"plan": "7 天试用", "kind": "trial", "issued_at": t["iat"], "expires_at": t["exp"],
                            "days_left": max(0, round((t["exp"] - time.time()) / 86400, 1))}
        return jsonify(d)


    @app.route("/api/m/tickers")
    def tickers():
        t = authed()
        if not t:
            return jsonify(error="unauthorized"), 401
        if limited("tick", 240, 60):
            return jsonify(error="rate_limited"), 429
        now = time.time()
        if ticker_cache["data"] and now - ticker_cache["t"] < 2:
            body = ticker_cache["data"]
        else:
            got = get_tickers()
            if not got or not got.get("prices"):
                if ticker_cache["data"]:
                    body = dict(ticker_cache["data"])
                    body["stale"] = True
                else:
                    return jsonify(error="no_price", label="【虚拟模拟，不是真实交易】"), 503
            else:
                body = {"label": "【虚拟模拟，不是真实交易】", "source": got.get("source") or "public",
                        "as_of": int(now), "prices": got["prices"], "stale": False}
                ticker_cache["t"] = now
                ticker_cache["data"] = body
        return jsonify(body)

    @app.route("/admin")
    @app.route("/admin/<path:p>")
    def no_admin(p=None):
        abort(404)

    return app


app = create_app()
if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 8790)))
