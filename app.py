"""韩国量化大叔 · 手机版（测试实例）。只读数据快照 + 7 天试用码访问。
【纸面模拟，不是真实交易】无下单/提现/划转代码，不读任何交易所密钥，策略逻辑不在本服务里。
环境变量：QP_SECRET（令牌签名密钥，必填）、QP_CODE_SHA256（试用码的 sha256，必填）、
QP_CODE_EXPIRES（试用码整体失效日期 YYYY-MM-DD，可选）、QP_DATA_KEY（解密 data/snapshot.enc 的密钥）。没有 QP_ADMIN_TOKEN，也没有 /admin。"""
import base64, hashlib, hmac, json, os, time
from collections import defaultdict, deque
from flask import Flask, request, jsonify, send_from_directory, abort, make_response

HERE = os.path.dirname(os.path.abspath(__file__))
SNAP = os.path.join(HERE, "data", "snapshot.json")      # 本机/测试用明文（不进仓库）
SNAP_ENC = os.path.join(HERE, "data", "snapshot.enc")  # 部署用：Fernet 加密，密钥在环境变量 QP_DATA_KEY
TRIAL_SECONDS = 7 * 86400
LABEL = "【纸面模拟，不是真实交易】"


def create_app():
    app = Flask(__name__, static_folder=None)
    hits = defaultdict(deque)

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

    def make_token(iat, exp):
        p = base64.urlsafe_b64encode(json.dumps({"iat": iat, "exp": exp}).encode()).decode().rstrip("=")
        return p + "." + sign(p)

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

    @app.route("/api/activate", methods=["POST"])
    def activate():
        if limited("act", 8):
            return jsonify(error="rate_limited"), 429
        want = os.environ.get("QP_CODE_SHA256", "").lower()
        if not want or not secret():
            return jsonify(error="not_configured"), 503
        body = request.get_json(silent=True) or {}
        code = str(body.get("code", "")).strip().upper().replace(" ", "")
        if not hmac.compare_digest(hashlib.sha256(code.encode()).hexdigest(), want):
            return jsonify(error="bad_code"), 403
        now = time.time()
        dl = code_deadline()
        if dl and now > dl:
            return jsonify(error="code_expired"), 403
        old = parse_token(str(body.get("token", "")))
        if old:  # 同一设备重复输入不续期
            tok, exp = body["token"], old["exp"]
        else:
            exp = now + TRIAL_SECONDS
            if dl:
                exp = min(exp, dl)
            tok = make_token(int(now), int(exp))
        return jsonify(token=tok, expires_at=int(exp), label=LABEL)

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
        d["license"] = {"plan": "7 天试用", "issued_at": t["iat"], "expires_at": t["exp"],
                        "days_left": max(0, round((t["exp"] - time.time()) / 86400, 1))}
        return jsonify(d)

    @app.route("/admin")
    @app.route("/admin/<path:p>")
    def no_admin(p=None):
        abort(404)

    return app


app = create_app()
if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 8790)))
