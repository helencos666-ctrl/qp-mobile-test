/* 模拟交易页（OKX 风格）。【虚拟模拟，不是真实交易】账本只存在本机 localStorage；价格来自服务器代理的公开行情。 */
(function () {
"use strict";
const S = window.QPSim;
const $ = (s, r) => (r || document).querySelector(s);
const UI_KEY = "qp_tr_ui", META_KEY = "qp_tr_meta";
const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (x, d) => Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const TICK = { BTC: 0.1, ETH: 0.01, SOL: 0.01, BNB: 0.1, XRP: 0.0001, DOGE: 0.00001 };
const LOT = { BTC: 0.0001, ETH: 0.0001, SOL: 0.001, BNB: 0.001, XRP: 1, DOGE: 1 }; // 下单数量精度（BTC 最多 4 位）
const CTVAL = { BTC: 0.01, ETH: 0.1, SOL: 1, BNB: 0.01, XRP: 10, DOGE: 100 }; // 1 张合约面值（OKX 公开 ctVal 保底）
const VIS_MIN = 12, VIS_MAX = 180, VIS_DEF = 52;
const SNAP_PCTS = [0, 25, 50, 75, 100];
const TFS = [["15m", "15分"], ["1h", "1时"], ["4h", "4时"], ["1d", "1日"]];
const TF_MORE = [["1m", "1分"], ["5m", "5分"], ["30m", "30分"]];
const TF_MS = {"1m":60e3,"5m":300e3,"15m":900e3,"30m":1800e3,"1h":3600e3,"4h":14400e3,"1d":86400e3};
const decOf = step => { const s = String(step); return s.indexOf(".") < 0 ? 0 : s.split(".")[1].length; };
const pxDec = a => decOf(TICK[a] || 0.01);
const fp = (a, x) => (x > 0 ? nf(x, pxDec(a)) : "--");
const fs = x => x >= 1000 ? nf(x, 0) : x >= 1 ? nf(x, 2) : nf(x, 4);
const signed = (x, d) => (Math.abs(x) < 0.5 * Math.pow(10, -(d == null ? 2 : d)) ? nf(0, d == null ? 2 : d) : (x > 0 ? "+" : "") + nf(x, d == null ? 2 : d));
const cls = x => x > 0 ? "up" : x < 0 ? "dn" : "";
const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().replace("T", " ").slice(0, 19);
const hhmmss = ms => new Date(ms + 9 * 3600e3).toISOString().slice(11, 19);

let ui = Object.assign({ mkt: "perp", asset: "BTC", tf: "15m", dir: "open", spotSide: "buy", actSide: "long", unit: "coin", type: "market", lev: 3, qty: "", price: "", pct: 0, tpsl: false, tp: "", sl: "", btab: "pos", prec: 1, s07: true, inds: { vol: true, ma: true, ema: false, boll: false }, bkTab: "depth", fs: false, draws: [] },
  (() => { try { return JSON.parse(localStorage.getItem(UI_KEY) || "{}"); } catch (e) { return {}; } })());
let book = S.load();
let px = { prices: {}, source: "", as_of: 0, live: false };
const cachedPx = S.loadPrices(); if (cachedPx && cachedPx.prices) px = Object.assign({}, cachedPx, { live: false });
let meta = (() => { try { return JSON.parse(localStorage.getItem(META_KEY) || "null") || { funding: {}, levmax: {} }; } catch (e) { return { funding: {}, levmax: {} }; } })();
let bk = null, candles = [], periodC = [], tapes = [], sel = -1, off = 0, vis = VIS_DEF, lastDir = {}, root = null, timers = [], busy = false, bottomKey = "", firstLive = true, chartRaf = 0, drawMode = false;

if (!ui.inds) ui.inds = { vol: true, ma: true, ema: false, boll: false };
if (!ui.bkTab) ui.bkTab = "depth";
if (!Array.isArray(ui.draws)) ui.draws = [];
const saveUI = () => { try { const o = Object.assign({}, ui, { fs: false }); localStorage.setItem(UI_KEY, JSON.stringify(o)); } catch (e) {} };
const maxLevOf = a => S.maxLev(a, meta.levmax);
const lotOf = a => LOT[a] || 0.0001;
const lotDec = a => decOf(lotOf(a));
const ctVal = a => CTVAL[a] || 0.01;
function roundLot(a, x, mode) {
  const step = lotOf(a), n = Number(x);
  if (!(n > 0)) return 0;
  const q = mode === "round" ? Math.round(n / step) : Math.floor(n / step + 1e-12);
  return Math.max(0, +(q * step).toFixed(lotDec(a)));
}
function fmtLot(a, x) {
  const n = roundLot(a, x, "down");
  if (!(n > 0)) return "";
  return n.toFixed(lotDec(a)).replace(/\.?(0+)$/, "");
}
function fmtAmt(x) { if (!(x > 0)) return ""; return (Math.floor(x * 100 + 1e-9) / 100).toFixed(2).replace(/\.?(0+)$/, (m) => m.startsWith(".") ? "" : m); }
function actSide() {
  if (ui.mkt === "spot") return ui.spotSide;
  if (ui.dir === "close") {
    if (posQty(ui.asset, ui.actSide) > 0) return ui.actSide;
    if (posQty(ui.asset, "long") > 0) return "long";
    if (posQty(ui.asset, "short") > 0) return "short";
  }
  return ui.actSide === "short" ? "short" : "long";
}
function unitLabel() {
  if (ui.unit === "usdt") return ui.mkt === "perp" && ui.dir !== "close" ? "成本" : "金额";
  if (ui.unit === "cont") return "张";
  return ui.asset;
}
function cycleUnit() {
  const next = ui.unit === "coin" ? "usdt" : (ui.unit === "usdt" && ui.mkt === "perp" ? "cont" : "coin");
  ui.unit = next; saveUI(); paintQty(); derive();
}
function coinToUsdt(qty, price, side) {
  if (!(qty > 0 && price > 0)) return 0;
  if (ui.mkt === "perp" && ui.dir !== "close") return qty * price / ui.lev; // 开仓成本（保证金）
  return qty * price; // 现货金额 / 平仓名义
}
function usdtToCoin(amt, price) {
  if (!(amt > 0 && price > 0)) return 0;
  if (ui.mkt === "perp" && ui.dir !== "close") return amt * ui.lev / price;
  return amt / price;
}
function displayToCoin(raw) {
  const n = Number(String(raw).replace(/,/g, ""));
  if (!(n > 0)) return 0;
  const price = orderPrice(actSide());
  if (ui.unit === "usdt") return roundLot(ui.asset, usdtToCoin(n, price), "down");
  if (ui.unit === "cont") return roundLot(ui.asset, n * ctVal(ui.asset), "down");
  return roundLot(ui.asset, n, "down");
}
function coinToDisplay(qty) {
  if (!(qty > 0)) return "";
  const price = orderPrice(actSide());
  if (ui.unit === "usdt") return fmtAmt(coinToUsdt(qty, price));
  if (ui.unit === "cont") return String(Math.max(1, Math.floor(qty / ctVal(ui.asset) + 1e-12)));
  return fmtLot(ui.asset, qty);
}
function paintQty() { const i = $("#o-qty"); if (i && document.activeElement !== i) i.value = coinToDisplay(Number(ui.qty) || 0); const u = $("#o-unit"); if (u) u.textContent = unitLabel(); }
function maxOpen(side) {
  const a = ui.asset;
  if (ui.mkt === "perp" && ui.dir === "close") return posQty(a, side);
  return S.maxQty(book, ui.mkt, side, a, orderPrice(side), ui.lev);
}
function requestChart() {
  if (chartRaf) return;
  chartRaf = requestAnimationFrame(() => { chartRaf = 0; if (root) drawChart(); });
}
function resetChartView() { vis = VIS_DEF; off = 0; sel = -1; requestChart(); }
function chartPinch(scale, frac) {
  frac = frac == null ? 0.5 : frac;
  scale = Number(scale) || 1;
  if (!(scale > 0)) return;
  const mid = (candles.length - off) - vis * (1 - frac);
  vis = Math.max(VIS_MIN, Math.min(VIS_MAX, Math.round(vis / scale)));
  off = Math.max(0, Math.min(Math.max(0, candles.length - vis), Math.round(candles.length - (mid + vis * (1 - frac)))));
  requestChart();
}
function chartPan(dxPx) {
  const cv = $("#tr-chart"); if (!cv) return;
  const cw = (cv.clientWidth - 52) / vis;
  off = Math.max(0, Math.min(Math.max(0, candles.length - vis), Math.round(off + dxPx / cw)));
  requestChart();
}
const live = () => !!(px.live && px.prices && px.prices[ui.asset]);
const P = a => px.prices[a] || {};
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3200); }

/* ---------- 网络 ---------- */
async function api(path) {
  const tok = window.QPApp && window.QPApp.token();
  if (!tok) return null;
  try {
    const r = await fetch(path, { headers: { Authorization: "Bearer " + tok } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

/* ---------- 弹层（自定义，不用 <select>，iOS 独立 App 里更稳） ---------- */
function openSheet(build) {
  return new Promise(res => {
    const sh = $("#sheet"), box = $("#sheetbox");
    box.innerHTML = "";
    const toastEl = $("#toast"); if (toastEl) toastEl.hidden = true;
    const close = v => { sh.hidden = true; sh.onclick = null; res(v); };
    sh.onclick = e => { if (e.target === sh) close(undefined); };
    build(box, close);
    sh.hidden = false;
  });
}
const el = (tag, cls2, html) => { const e = document.createElement(tag); if (cls2) e.className = cls2; if (html != null) e.innerHTML = html; return e; };
function choiceSheet(title, opts, cur) {
  return openSheet((box, close) => {
    box.appendChild(el("h4", "", esc(title)));
    opts.forEach(o => {
      const b = el("button", "sh-opt" + (o.v === cur ? " on" : ""), `<span>${esc(o.label)}</span><span class="r2 ${o.cls || ""}">${esc(o.right || "")}</span>`);
      b.type = "button"; b.onclick = () => close(o.v); box.appendChild(b);
    });
    const c = el("button", "sh-btn no", "取消"); c.type = "button"; c.onclick = () => close(undefined); box.appendChild(c);
  });
}
function confirmSheet(title, text, okLabel, okCls) {
  return openSheet((box, close) => {
    box.appendChild(el("h4", "", esc(title)));
    box.appendChild(el("p", "", esc(text)));
    const ok = el("button", "sh-btn " + (okCls || "ok"), esc(okLabel || "确认")); ok.type = "button"; ok.onclick = () => close(true);
    const no = el("button", "sh-btn no", "取消"); no.type = "button"; no.onclick = () => close(false);
    box.appendChild(ok); box.appendChild(no);
  }).then(v => v === true);
}
function infoSheet(title, text) { return confirmSheet(title, text, "知道了", "ok"); }

/* ---------- 骨架 ---------- */
function skeleton() {
  return `<div id="tr">
  <div class="tr-top"><button type="button" class="mk" data-m="spot">现货</button><button type="button" class="mk" data-m="perp">合约</button><span class="grow"></span><button type="button" class="tr-ico" id="tr-gear" aria-label="设置">⚙</button></div>
  <div class="tr-eq" id="tr-eq">
    <div class="tr-eq-lab">总资金余额（USDT） <span class="tr-eq-tag">【虚拟模拟】</span></div>
    <div class="tr-eq-big" id="eq-total">--</div>
    <div class="tr-eq-row">
      <span>可用余额 <b id="eq-cash">--</b></span>
      <span>占用保证金 <b id="eq-mg">--</b></span>
      <span>未实现盈亏 <b id="eq-up">--</b></span>
      <span>今日盈亏 <b id="eq-day">--</b></span>
    </div>
  </div>
  <div class="tr-ref-note" id="tr-ref-note" hidden>仅供参考，不构成建议</div>
    <div class="tr-pairbar"><button type="button" id="tr-pair"><span id="tr-pname">BTC/USDT</span><span class="tr-tag" id="tr-ptag">永续</span><span style="font-size:12px;color:#8a8a90">▾</span></button></div>
  <div class="tr-stats">
    <div><div id="h-last" class="up">--</div><div class="vv" id="h-chg">--</div><div class="lb" id="h-mark">标记 --</div></div>
    <div><div class="lb">24小时最高</div><div class="vv" id="h-hi">--</div><div class="lb">24小时最低</div><div class="vv" id="h-lo">--</div></div>
    <div><div class="lb">24小时量</div><div class="vv" id="h-vol">--</div><div class="lb">24小时额(USDT)</div><div class="vv" id="h-volq">--</div></div>
  </div>
  <div class="tr-tf" id="tr-tf"></div>
  <div class="tr-ma" id="tr-ma"></div>
  <div class="tr-chart-wrap" id="tr-chart-wrap">
    <canvas id="tr-chart"></canvas>
    <button type="button" class="tr-fs" id="tr-fs" aria-label="放大K线">↗</button>
  </div>
  <div class="tr-fs-tools" id="tr-fs-tools">
    <button type="button" id="tr-draw">画图</button>
    <button type="button" id="tr-inds-btn">指标</button>
    <button type="button" id="tr-set">设置</button>
  </div>
  <div class="tr-inds" id="tr-inds"></div>
  <div class="tr-perf" id="tr-perf"></div>
  <div class="tr-cols">
    <div id="tr-panel"></div>
    <div class="bk">
      <div class="tr-bk-tabs" id="tr-bk-tabs"></div>
      <div class="bk-fund" id="bk-fund"></div>
      <div class="bk-h" id="bk-h"><span>价格<br>(USDT)</span><span style="text-align:right">数量<br>(<span id="bk-unit">BTC</span>)</span></div>
      <div id="bk-asks"></div>
      <div class="bk-mid"><div class="big2" id="bk-last">--</div><div class="sm" id="bk-sub">--</div></div>
      <div id="bk-bids"></div>
      <div class="bk-ratio"><div class="bb" id="bk-b">B 50%</div><div class="ss" id="bk-s">50% S</div></div>
      <div class="bk-prec"><button type="button" class="tr-sel" id="bk-prec"><span id="bk-prec-v">0.1</span><span class="ar">▼</span></button></div>
    </div>
  </div>
  <div class="tr-bt" id="tr-bt"></div>
  <div id="tr-bottom"></div>
  </div>`;
}

/* ---------- 显示/隐藏 ---------- */
function show(container) {
  if (root && root.isConnected && $("#tr", container)) return;
  hide();
  container.classList.add("trade"); container.innerHTML = skeleton(); root = $("#tr", container);
  buildStatic(); bind();
  clampLev(); renderAll(true);
  loop(); fetchMeta(); 
  timers.push(setInterval(loop, 3000), setInterval(candleLoop, 6000), setInterval(fundTick, 1000), setInterval(fetchMeta, 300000));
  candleLoop();
}
function hide() { timers.forEach(clearInterval); timers = []; setFs(false); root = null; const m = document.getElementById("view"); if (m) m.classList.remove("trade"); }
document.addEventListener("visibilitychange", () => {
  if (!root) return;
  if (document.hidden) { timers.forEach(clearInterval); timers = []; }
  else { timers.forEach(clearInterval); timers = [setInterval(loop, 3000), setInterval(candleLoop, 6000), setInterval(fundTick, 1000), setInterval(fetchMeta, 300000)]; loop(); candleLoop(); }
});

function buildStatic() {
  $("#tr-tf").innerHTML = TFS.map(([k, l]) => `<button type="button" data-tf="${k}">${l}</button>`).join("") + `<button type="button" id="tf-more">更多 ▾</button>`;
  $("#bk-asks").innerHTML = Array.from({ length: 10 }, () => `<div class="bk-r a"><span>--</span><span>--</span></div>`).join("");
  $("#bk-bids").innerHTML = Array.from({ length: 10 }, () => `<div class="bk-r b"><span>--</span><span>--</span></div>`).join("");
}

/* ---------- 事件（全部用委托，页面更新时不会丢点击） ---------- */
function bind() {
  root.addEventListener("click", async e => {
    const t = e.target.closest("button, .tr-chk, .bk-r, [data-act]");
    if (!t || !root.contains(t)) return;
    if (t.dataset.m) { ui.mkt = t.dataset.m; ui.dir = "open"; ui.qty = ""; ui.pct = 0; ui.price = ""; saveUI(); clampLev(); renderAll(true); return; }
    if (t.id === "tr-gear") return gearSheet();
    if (t.id === "tr-pair") return pairSheet();
    if (t.dataset.tf) { ui.tf = t.dataset.tf; saveUI(); sel = -1; off = 0; renderTf(); candles = []; drawChart(); candleLoop(); return; }
    if (t.id === "tr-fs") { setFs(!ui.fs); return; }
    if (t.id === "tr-draw") { drawMode = !drawMode; toast(drawMode ? "画图：点 K 线添加水平线，再点一次关闭" : "已退出画图"); return; }
    if (t.id === "tr-inds-btn") return indsSheet();
    if (t.id === "tr-set") return gearSheet();
    if (t.dataset.ind) { ui.inds[t.dataset.ind] = !ui.inds[t.dataset.ind]; saveUI(); renderInds(); requestChart(); return; }
    if (t.dataset.bkt) { ui.bkTab = t.dataset.bkt; saveUI(); renderBook(); return; }
    if (t.id === "tf-more") { const v = await choiceSheet("更多周期", TF_MORE.map(([k, l]) => ({ v: k, label: l })), ui.tf); if (v) { ui.tf = v; saveUI(); sel = -1; off = 0; renderTf(); candles = []; drawChart(); candleLoop(); } return; }
    if (t.id === "bk-prec") { const step = TICK[ui.asset] || 0.01; const opts = [1, 10, 100].map(m => ({ v: m, label: nf(step * m, decOf(step)) })); const v = await choiceSheet("价格精度", opts, ui.prec); if (v) { ui.prec = v; saveUI(); renderBook(); } return; }
    if (t.dataset.dir) { ui.dir = t.dataset.dir; ui.qty = ""; ui.pct = 0; saveUI(); renderPanel(); return; }
    if (t.dataset.ss) { ui.spotSide = t.dataset.ss; ui.qty = ""; ui.pct = 0; saveUI(); renderPanel(); return; }
    if (t.id === "o-type") { const v = await choiceSheet("委托类型", [{ v: "market", label: "市价委托" }, { v: "limit", label: "限价委托" }], ui.type); if (v) { ui.type = v; ui.price = ""; saveUI(); renderPanel(); } return; }
    if (t.id === "o-lev") return levSheet();
    if (t.id === "o-mm") return mmSheet();
    if (t.id === "o-unit") { cycleUnit(); return; }
    if (t.id === "o-qty-m") return stepQty(-1);
    if (t.id === "o-qty-p") return stepQty(1);
    if (t.id === "o-pct-m") { nudgePct(-1); return; }
    if (t.id === "o-pct-p") { nudgePct(1); return; }
    if (t.dataset.sp != null) { setPct(Number(t.dataset.sp)); return; }
    if (t.dataset.act) { ui.actSide = t.dataset.act; saveUI(); syncSlider(); derive(); return; }
    if (t.dataset.adj) return marginSheet(t.dataset.adj);
    if (t.id === "o-tpsl") { ui.tpsl = !ui.tpsl; saveUI(); renderPanel(); return; }
    if (t.dataset.go) { ui.actSide = t.dataset.go === "buy" || t.dataset.go === "long" ? (t.dataset.go === "buy" ? "buy" : "long") : (t.dataset.go === "sell" && ui.mkt === "spot" ? "sell" : "short"); saveUI(); return submit(t.dataset.go); }
    if (t.dataset.bt) { ui.btab = t.dataset.bt; saveUI(); renderBottom(true); return; }
    if (t.dataset.cancel) return cancel(t.dataset.cancel);
    if (t.id === "cancel-all") return cancelAllOrders();
    if (t.dataset.close) return closePos(t.dataset.close, 1);
    if (t.dataset.part) return partSheet(t.dataset.part);
    if (t.dataset.tpsl) return tpslSheet(t.dataset.tpsl);
    if (t.id === "reset") return resetFunds();
    if (t.classList.contains("bk-r") && ui.type === "limit") { const v = t.dataset.p; if (v) { ui.price = v; const i = $("#o-price"); if (i) { i.value = v; derive(); } } return; }
  });
  root.addEventListener("input", e => {
    const t = e.target;
    if (t.id === "o-qty") { ui.qty = String(displayToCoin(t.value) || ""); ui.pct = pctFromQty(); syncSlider(); derive(); }
    if (t.id === "o-pct") { setPct(t.value); }
    else if (t.id === "o-price") { ui.price = t.value; derive(); }
    else if (t.id === "o-tp") { ui.tp = t.value; derive(); }
    else if (t.id === "o-sl") { ui.sl = t.value; derive(); }
  });
  root.addEventListener("change", e => {
    if (e.target.id === "o-qty") { ui.qty = String(displayToCoin(e.target.value) || ""); e.target.value = coinToDisplay(Number(ui.qty) || 0); saveUI(); syncSlider(); derive(); }
    if (e.target.id === "o-pct") { setPct(e.target.value); }
  });
  bindSlider();
  bindChart($("#tr-chart"));
  window.addEventListener("resize", () => { if (root) requestChart(); });
}

function bindSlider() {
  const sl = $("#o-sld"); if (!sl || sl.dataset.bound) return;
  sl.dataset.bound = "1";
  let dragging = false;
  const loc = e => {
    const tr = $("#o-sld-track") || sl;
    const r = tr.getBoundingClientRect();
    const x = ("touches" in e && e.touches[0] ? e.touches[0].clientX : e.clientX);
    return Math.max(0, Math.min(100, (x - r.left) / r.width * 100));
  };
  const snap = p => Math.round(Math.max(0, Math.min(100, Number(p) || 0)));
  const move = e => { if (!dragging) return; e.preventDefault(); setPct(snap(loc(e)), true); };
  const end = e => { if (!dragging) return; dragging = false; sl.classList.remove("drag"); const ev=e.changedTouches ? e.changedTouches[0] || e : e; setPct(snap(loc(ev)), false); };
  const start = e => { if (e.target.closest("[data-sp]")) return; dragging = true; sl.classList.add("drag"); e.preventDefault(); try { sl.setPointerCapture && sl.setPointerCapture(e.pointerId); } catch (x) {} setPct(loc(e), true); };
  sl.addEventListener("pointerdown", start);
  sl.addEventListener("pointermove", move);
  sl.addEventListener("pointerup", end);
  sl.addEventListener("pointercancel", end);
  sl.addEventListener("touchstart", start, { passive: false });
  sl.addEventListener("touchmove", move, { passive: false });
  sl.addEventListener("touchend", end, { passive: false });
}

function bindChart(cv) {
  if (!cv || cv.dataset.bound) return;
  cv.dataset.bound = "1";
  const pts = new Map();
  let mode = null, st = null, lastTap = 0;
  const pt = (e, t) => ({ x: t.clientX, y: t.clientY, id: t.identifier != null ? t.identifier : e.pointerId });
  const list = e => e.touches ? Array.from(e.touches).map(t => pt(e, t)) : (pts.size ? Array.from(pts.values()) : [pt(e, e)]);
  function down(e) {
    e.preventDefault();
    if (e.touches) { pts.clear(); Array.from(e.touches).forEach(t => pts.set(t.identifier, pt(e, t))); }
    else { pts.set(e.pointerId, pt(e, e)); try { cv.setPointerCapture(e.pointerId); } catch (x) {} }
    const L = list(e);
    if (L.length >= 2) {
      mode = "pinch";
      const d = Math.hypot(L[0].x - L[1].x, L[0].y - L[1].y) || 1;
      const mid = (L[0].x + L[1].x) / 2;
      const r = cv.getBoundingClientRect();
      st = { vis, off, dist: d, frac: Math.max(0, Math.min(1, (mid - r.left) / Math.max(1, r.width - 52))) };
    } else {
      mode = "pan";
      st = { x: L[0].x, off, vis, moved: false, t: Date.now() };
    }
  }
  function move(e) {
    if (!mode) return;
    e.preventDefault();
    if (e.touches) { pts.clear(); Array.from(e.touches).forEach(t => pts.set(t.identifier, pt(e, t))); }
    else if (e.pointerId != null) pts.set(e.pointerId, pt(e, e));
    const L = list(e);
    if (mode === "pinch" && L.length >= 2 && st && st.dist) {
      const d = Math.hypot(L[0].x - L[1].x, L[0].y - L[1].y) || 1;
      vis = st.vis; off = st.off;
      chartPinch(d / st.dist, st.frac);
    } else if (mode === "pan" && L.length === 1 && st) {
      const dx = L[0].x - st.x;
      if (Math.abs(dx) > 6) st.moved = true;
      if (st.moved) { off = st.off; vis = st.vis; chartPan(dx); }
    }
  }
  function up(e) {
    e.preventDefault();
    if (e.changedTouches) Array.from(e.changedTouches).forEach(t => pts.delete(t.identifier));
    else pts.delete(e.pointerId);
    const left = e.touches ? e.touches.length : pts.size;
    if (mode === "pan" && st && !st.moved) {
      const now = Date.now();
      const cx = (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : e.clientX) - cv.getBoundingClientRect().left;
      const cy = (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : e.clientY) - cv.getBoundingClientRect().top;
      if (drawMode) {
        // 按点击位置的价格添加/清除水平线
        const I = ui.inds || { vol: true };
        const volH = I.vol ? 34 : 0, H = cv.clientHeight, ph = H - volH - 4;
        // 近似：用当前视窗高低反推（下一次 draw 更准，这里用 last 附近）
        if (candles.length) {
          const slice = candles.slice(Math.max(0, candles.length - off - vis), candles.length - off);
          let hi = -Infinity, lo = Infinity; slice.forEach(c => { if (c[2] > hi) hi = c[2]; if (c[3] < lo) lo = c[3]; });
          const padv = (hi - lo) * 0.06 || hi * 0.001; hi += padv; lo -= padv;
          const pxv = hi - (cy - 4) / Math.max(1, ph - 8) * (hi - lo);
          if (pxv > 0) { ui.draws = (ui.draws || []).concat([{ asset: ui.asset, px: pxv }]); saveUI(); toast("已添加水平线 " + nf(pxv, pxDec(ui.asset))); requestChart(); }
        }
        drawMode = false;
      } else if (now - lastTap < 320) { resetChartView(); lastTap = 0; }
      else {
        lastTap = now;
        const i = idxAt(cx);
        sel = (i === sel ? -1 : i); requestChart();
      }
    }
    if (left >= 2) return;
    if (left === 1) { const L = list(e); mode = "pan"; st = { x: L[0] ? L[0].x : 0, off, vis, moved: false, t: Date.now() }; }
    else { mode = null; st = null; pts.clear(); }
  }
  ["pointerdown", "touchstart"].forEach(ev => cv.addEventListener(ev, down, { passive: false }));
  ["pointermove", "touchmove"].forEach(ev => cv.addEventListener(ev, move, { passive: false }));
  ["pointerup", "pointercancel", "touchend", "touchcancel"].forEach(ev => cv.addEventListener(ev, up, { passive: false }));
}

/* ---------- 辅助 ---------- */
function clampLev() { const m = maxLevOf(ui.asset); ui.lev = Math.max(1, Math.min(m, Number(ui.lev) || 3)); }
function refPx(side) { const p = P(ui.asset); return side === "buy" || side === "long" ? S.askOf(p) : S.bidOf(p); }
function orderPrice(side) { if (ui.type === "limit") { const v = Number(ui.price); return v > 0 ? v : refPx(side); } return refPx(side); }
function setPct(p, live) {
  p = Math.round(Math.max(0, Math.min(100, Number(p) || 0)));
  const side = actSide(), mq = maxOpen(side), lot = lotOf(ui.asset);
  let q = p <= 0 || !(mq > 0) ? 0 : roundLot(ui.asset, mq * p / 100, "down");
  ui.pctHint = "";
  if (p > 0 && mq > 0 && q <= 0) {
    if (lot > mq) { ui.pctHint = "可用数量不足最小下单量 " + fmtLot(ui.asset, lot) + " " + ui.asset; q = 0; }
    else {
      q = lot;
      const real = Math.max(1, Math.min(100, Math.ceil(q / mq * 100 - 1e-9)));
      ui.pctHint = p + "% 不足最小下单量 " + fmtLot(ui.asset, lot) + " " + ui.asset + "，已按最小数量（约 " + real + "%）";
      p = real;
    }
  }
  ui.pct = p;
  ui.qty = q > 0 ? String(q) : "";
  paintQty(); syncSlider(live); paintPctHint(); if (!live) saveUI(); derive();
}
function nudgePct(d) { setPct((Number(ui.pct) || 0) + d); }
function paintPctHint() {
  const h = $("#o-sld-hint"); if (h) { h.textContent = ui.pctHint || ""; h.hidden = !ui.pctHint; }
  const i = $("#o-pct"); if (i && document.activeElement !== i) i.value = String(Math.round(Number(ui.pct) || 0));
}
function pctFromQty() {
  const mq = maxOpen(actSide()), q = Number(ui.qty) || 0;
  if (!(mq > 0) || !(q > 0)) return 0;
  return Math.max(0, Math.min(100, +(q / mq * 100).toFixed(1)));
}
function stepQty(dir) {
  const a = ui.asset, price = orderPrice(actSide());
  let q = Number(ui.qty) || 0;
  if (ui.unit === "cont") q = roundLot(a, q + dir * ctVal(a), "round");
  else if (ui.unit === "usdt") q = roundLot(a, usdtToCoin((coinToUsdt(q, price) || 0) + dir * (ui.mkt === "perp" && ui.dir !== "close" ? 1 : 10), price), "down");
  else q = roundLot(a, q + dir * lotOf(a), "round");
  const mq = maxOpen(actSide());
  if (q > mq) q = roundLot(a, mq, "down");
  ui.qty = q > 0 ? String(q) : "";
  ui.pct = pctFromQty();
  paintQty(); syncSlider(); saveUI(); derive();
}
function syncSlider(live) {
  if (!root) return;
  const pct = Number(ui.pct) || 0;
  const fill = $("#o-sld-fill"), knob = $("#o-sld-knob"), bub = $("#o-sld-bubble"), sl = $("#o-sld");
  if (fill) fill.style.width = pct + "%";
  if (knob) knob.style.left = pct + "%";
  if (bub) { bub.textContent = Math.round(pct) + "%"; bub.style.left = pct + "%"; }
  if (sl) sl.classList.add("show-bub");
  const ip = $("#o-pct"); if (ip && document.activeElement !== ip) ip.value = String(Math.round(pct));
  root.querySelectorAll("[data-sp]").forEach(b => b.classList.toggle("on", Number(b.dataset.sp) === Math.round(pct)));
}
function posQty(a, side) { return book.positions.filter(p => p.kind === "perp" && p.asset === a && p.side === side).reduce((s, p) => s + p.qty, 0); }
function errCN(e, r2) {
  const map = { no_price: "暂无行情，不能下单", insufficient: "可用资金不足", bad_amount: "请输入数量", bad_qty: "数量不对", no_position: "没有可平/可卖的持仓", bad_asset: "不支持该币种", bad_order: "参数不对",
    bad_price: "请输入限价", bad_tpsl: "止盈止损方向不对（多：止盈>现价>止损；空相反）", lev_too_high: "超过该品种最大杠杆 " + ((r2 && r2.max) || ""), not_found: "找不到该记录",
    mode_locked: "当前币对有持仓或委托，无法切换保证金模式", margin_floor: "再减会低于维持保证金（含缓冲）", cross_no_adjust: "全仓不能单独调整保证金", bad_mode: "保证金模式不对" };
  return map[e] || "无法完成";
}


const DAY_EQ_KEY="qp_sim_day_eq";
function kstDay(ms){ const d=new Date((ms||Date.now())+9*3600e3); return d.toISOString().slice(0,10); }
function dayAnchor(eq, reset){
  let rec={}; try{ rec=JSON.parse(localStorage.getItem(DAY_EQ_KEY)||"{}"); }catch(e){ rec={}; }
  const day=kstDay();
  if(reset || rec.day!==day || rec.eq==null || typeof rec.eq!=="number"){
    rec={day, eq: Number(eq)||0};
    try{ localStorage.setItem(DAY_EQ_KEY, JSON.stringify(rec)); }catch(e){}
    return 0;
  }
  return (Number(eq)||0) - rec.eq;
}
function patchEq(){
  if(!root || !$("#eq-total")) return;
  const eq=S.equity(book, px.prices);
  const up=book.positions.reduce((s,p)=>s+posView(p).pnl,0);
  const cash=book.cash, mg=S.marginUsed(book), day=dayAnchor(eq);
  const set=(id,t,c)=>{ const el=$(id); if(!el)return; el.textContent=t; if(c!=null) el.className=c; };
  set("#eq-total", nf(eq,2), cls(eq-S.START_CASH));
  set("#eq-cash", nf(cash,2));
  set("#eq-mg", nf(mg,2));
  set("#eq-up", signed(up), cls(up));
  set("#eq-day", signed(day), cls(day));
}
function renderAll(full) { renderTop(); renderTf(); renderInds(); renderPerf(); renderPanel(); renderBook(); renderBottom(true); drawChart(); updateHead(); patchEq(); }
function renderTop() {
  root.querySelectorAll(".mk").forEach(b => b.classList.toggle("on", b.dataset.m === ui.mkt));
  $("#tr-pname").textContent = ui.asset + (ui.mkt === "perp" ? "USDT" : "/USDT");
  $("#tr-ptag").hidden = ui.mkt !== "perp";
  $("#bk-unit").textContent = ui.asset;
}
function renderTf() {
  root.querySelectorAll("#tr-tf button[data-tf]").forEach(b => b.classList.toggle("on", b.dataset.tf === ui.tf));
  const extra = TF_MORE.find(x => x[0] === ui.tf); const m = $("#tf-more"); m.textContent = (extra ? extra[1] : "更多") + " ▾"; m.classList.toggle("on", !!extra);
}
function updateHead() {
  const p = P(ui.asset), last = S.markPx(p);
  const prev = lastDir[ui.asset];
  const chg = p.open24h ? (last / p.open24h - 1) * 100 : null;
  const hl = $("#h-last"); hl.textContent = fp(ui.asset, last); hl.className = last && (chg == null ? (prev >= 0 ? "up" : "dn") : (chg >= 0 ? "up" : "dn"));
  const mkp = S.markPx(p) || last;
  $("#h-chg").innerHTML = (chg == null ? "--" : `<span class="${cls(chg)}">${signed(chg)}%</span>`) + (last ? ` · <span class="mut">${nf(last, pxDec(ui.asset)<=2?2:4)} USD</span>` : "") + (!live() ? " · 上次行情" : "");
  const hm = $("#h-mark"); if (hm) hm.textContent = "标记价格 " + fp(ui.asset, mkp);
  $("#h-hi").textContent = fp(ui.asset, p.high24h); $("#h-lo").textContent = fp(ui.asset, p.low24h);
  $("#h-vol").textContent = p.vol24h ? fs(p.vol24h) + " " + ui.asset : "--"; $("#h-volq").textContent = p.volq24h ? fs(p.volq24h) : "--";
  const bl = $("#bk-last"); bl.textContent = fp(ui.asset, last); bl.className = "big2 " + (prev >= 0 ? "up" : "dn");
  $("#bk-sub").innerHTML = (chg == null ? "--" : `<span class="${cls(chg)}">${signed(chg)}%</span>`) + (px.as_of ? " · " + hhmmss(px.as_of * 1000) : "");
  fundTick();
}
function fundTick() {
  if (root && candles.length) requestChart();
  const f = $("#bk-fund"); if (!f) return;
  const fd = ui.mkt === "perp" && meta.funding && meta.funding[ui.asset];
  if (!fd) { f.textContent = ""; return; }
  let cd = ""; if (fd.next) { const s = Math.max(0, Math.floor((fd.next - Date.now()) / 1000)); cd = " / " + [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(x => String(x).padStart(2, "0")).join(":"); }
  f.textContent = "资金费率 " + nf(fd.rate * 100, 6) + "%" + cd;
}

/* 订单面板：结构只在点按时重建；输入/行情刷新只改文字，避免 iOS 键盘被收起 */
function renderPanel() {
  const a = ui.asset, u = a, perp = ui.mkt === "perp", close = perp && ui.dir === "close";
  const lim = ui.type === "limit" && !close;
  let h = "";
  if (perp) h += `<div class="tr-seg"><button type="button" data-dir="open" class="${ui.dir === "open" ? "on" : ""}">开仓</button><button type="button" data-dir="close" class="${close ? "on" : ""}">平仓</button></div>`;
  else h += `<div class="tr-seg ${ui.spotSide === "sell" ? "sell" : ""}"><button type="button" data-ss="buy" class="${ui.spotSide === "buy" ? "on" : ""}">买入</button><button type="button" data-ss="sell" class="s ${ui.spotSide === "sell" ? "on" : ""}">卖出</button></div>`;
  if (perp && !close) { const mm0 = S.getMarginMode(book, a); h += `<div class="tr-row"><button type="button" class="tr-sel" id="o-mm" style="flex:.9"><span id="o-mmv">${mm0 === "cross" ? "全仓" : "逐仓"}</span><span class="ar">▼</span></button><button type="button" class="tr-sel" id="o-lev" style="flex:1"><span id="o-levv">${ui.lev}x</span><span class="ar">▼</span></button></div>`; }
  if (!close) h += `<div class="tr-row"><button type="button" class="tr-sel" id="o-type"><span>${ui.type === "limit" ? "限价委托" : "市价委托"}</span><span class="ar">▼</span></button></div>`;
  if (lim) h += `<div class="tr-in"><input id="o-price" type="text" inputmode="decimal" autocomplete="off" placeholder="价格" value="${esc(ui.price)}"><span class="u">USDT</span></div>`;
  h += `<div class="tr-in qty"><button type="button" class="tr-step" id="o-qty-m" aria-label="减少">−</button>`
    + `<input id="o-qty" type="text" inputmode="decimal" autocomplete="off" placeholder="数量" value="${esc(coinToDisplay(Number(ui.qty) || 0))}">`
    + `<button type="button" class="tr-step" id="o-qty-p" aria-label="增加">+</button>`
    + `<button type="button" class="tr-unit" id="o-unit">${esc(unitLabel())}</button></div>`;
  h += `<div class="tr-sld show-bub" id="o-sld"><div class="tr-sld-track" id="o-sld-track"><div class="tr-sld-fill" id="o-sld-fill"></div><div class="tr-sld-knob" id="o-sld-knob"></div><div class="tr-sld-bubble" id="o-sld-bubble">0%</div></div>`
    + `<div class="tr-sld-row"><button type="button" id="o-pct-m" aria-label="减少 1%">−1%</button>`
    + `<label class="tr-pct-in">仓位 <input id="o-pct" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" value="${Math.round(Number(ui.pct)||0)}" aria-label="仓位百分比">%</label>`
    + `<button type="button" id="o-pct-p" aria-label="增加 1%">+1%</button></div>`
    + `<div class="tr-sld-marks">${[0,25,50,75,100].map(n => `<button type="button" data-sp="${n}">${n === 0 ? "0" : n + "%"}</button>`).join("")}</div>`
    + `<div class="tr-sld-hint" id="o-sld-hint" hidden></div></div>`;
  h += `<div class="tr-kv"><span>可用</span><span id="o-avail">--</span></div>`;
  if (perp && !close) {
    h += `<div class="tr-chk ${ui.tpsl ? "on" : ""}" id="o-tpsl"><i></i><span>止盈/止损</span></div>`;
    if (ui.tpsl) h += `<div class="tr-in"><input id="o-tp" type="text" inputmode="decimal" autocomplete="off" placeholder="止盈触发价" value="${esc(ui.tp)}"><span class="u">USDT</span></div><div class="tr-in"><input id="o-sl" type="text" inputmode="decimal" autocomplete="off" placeholder="止损触发价" value="${esc(ui.sl)}"><span class="u">USDT</span></div>`;
  }
  const blk = (side, label, klass) => `<div class="tr-kv" data-act="${side}"><span>${side === "long" || side === "buy" ? (close ? "可平多" : perp ? "可开多" : "可买") : (close ? "可平空" : perp ? "可开空" : "可卖")}</span><span id="o-max-${side}">--</span></div>` +
    (close ? "" : `<div class="tr-kv"><span>成本</span><span id="o-cost-${side}">--</span></div>`) +
    (perp && !close ? `<div class="tr-kv"><span>预估强平价</span><span id="o-liq-${side}">--</span></div>` : "") +
    `<button type="button" class="tr-btn ${klass}" data-go="${side}" id="o-go-${side}">${label}</button>`;
  if (perp && !close) h += blk("long", `开多 ${ui.lev}x`, "buy") + blk("short", `开空 ${ui.lev}x`, "sell");
  else if (close) h += blk("long", "平多", "sell") + blk("short", "平空", "buy");
  else h += ui.spotSide === "buy" ? blk("buy", "买入 " + a, "buy") : blk("sell", "卖出 " + a, "sell");
  const mmNote = perp ? (S.getMarginMode(book, a) === "cross" ? "全仓（共享可用余额）" : "逐仓（可调整保证金）") : "";
  h += `<div class="tr-err" id="o-err"></div><div class="tr-warn" id="o-warn"></div><div class="tr-note">【虚拟模拟，不是真实交易】手续费：市价 0.05%、限价成交 0.02%。${perp ? "合约价格按公开现货指数价模拟，"+mmNote+"。" : ""}限价/止盈止损只在 App 打开时按行情检查，重新打开会按 K 线补查。</div>`;
  $("#tr-panel").innerHTML = h;
  bindSlider();
  syncSlider();
  derive();
}
function curOrder(side) {
  const perp = ui.mkt === "perp";
  const o = { mode: ui.mkt, side, type: ui.type, asset: ui.asset, qty: roundLot(ui.asset, Number(ui.qty) || 0, "down"), price: Number(ui.price) || 0, leverage: ui.lev, mm: S.getMarginMode(book, ui.asset) };
  if (perp && ui.tpsl) { o.tp = Number(ui.tp) || 0; o.sl = Number(ui.sl) || 0; }
  return o;
}
function derive() {
  if (!root || !$("#o-avail")) return;
  const a = ui.asset, perp = ui.mkt === "perp", close = perp && ui.dir === "close", L = live();
  $("#o-avail").textContent = nf(book.cash, 2) + " USDT";
  const sides = close ? ["long", "short"] : perp ? ["long", "short"] : [ui.spotSide];
  let errTxt = "", warn = "";
  sides.forEach(side => {
    const isBuy = side === "buy" || side === "long";
    const price = close ? (side === "long" ? S.bidOf(P(a)) : S.askOf(P(a))) : orderPrice(side);
    const mx = $("#o-max-" + side);
    const mq = close ? posQty(a, side) : S.maxQty(book, ui.mkt, side, a, price, ui.lev);
    mx.textContent = (fmtLot(a, mq) || "0") + " " + a;
    const qty = Number(ui.qty) || 0;
    const btn = $("#o-go-" + side);
    if (close) { btn.disabled = !L || !(qty > 0) || qty > posQty(a, side) + 1e-12; return; }
    const cost = $("#o-cost-" + side), liq = $("#o-liq-" + side);
    if (perp) {
      const prev0 = qty > 0 ? S.preview(book, curOrder(side), px.prices, meta.levmax) : null;
      if (liq) liq.textContent = (prev0 && prev0.ok && prev0.liq > 0) ? nf(prev0.liq, pxDec(a)) : (S.getMarginMode(book, a) === "isolated" && price > 0 ? nf(S.liqPrice(price, side, ui.lev), pxDec(a)) : "--");
      cost.textContent = qty > 0 && price > 0 ? nf(qty * price / ui.lev, 2) + " USDT" : "--";
    } else cost.textContent = qty > 0 && price > 0 ? (isBuy ? nf(qty * price * (1 + S.FEE_TAKER), 2) : nf(qty * price * (1 - S.FEE_TAKER), 2)) + " USDT" : "--";
    const prev = qty > 0 ? S.preview(book, curOrder(side), px.prices, meta.levmax) : null;
    btn.disabled = !L || !prev || !prev.ok;
    if (prev && !prev.ok && qty > 0) errTxt = errCN(prev.error, prev);
  });
  root.querySelectorAll("[data-act]").forEach(el => el.classList.toggle("act", el.dataset.act === actSide()));
  if (perp && !close && ui.lev > 20) {
    const mm = S.getMarginMode(book, a);
    warn = mm === "cross" ? `⚠ ${ui.lev}x 全仓：强平价按账户权益计算，其他全仓浮动盈亏会计入。` : `⚠ ${ui.lev}x 杠杆：价格反向仅约 ${S.liqMovePct(ui.lev)}% 就会强平，亏光该仓保证金。`;
  }
  const e = $("#o-err"); if (e) e.textContent = !L ? "没有最新行情，只能查看，不能下单" : errTxt;
  const w = $("#o-warn"); if (w) w.textContent = warn;
}

/* ---------- 行情 / 盘口 / K 线 ---------- */
let seenSave = 0;
async function loop() {
  if (!root) return;
  const [t, b, tr] = await Promise.all([api("/api/m/tickers"), api("/api/m/book?asset=" + ui.asset), api("/api/m/trades?asset=" + ui.asset)]);
  if (!root) return;
  if (t && t.prices) {
    Object.keys(t.prices).forEach(k => { const o = px.prices[k], n2 = t.prices[k]; if (o && o.last && n2.last) lastDir[k] = n2.last >= o.last ? 1 : -1; else if (lastDir[k] == null) lastDir[k] = 1; });
    px = { prices: t.prices, source: t.source, as_of: t.as_of, live: !t.stale }; S.savePrices(px);
    if (firstLive) { firstLive = false; await catchUp(); }
    const res = S.onPrices(book, px.prices, kst());
    if (res.events.length) { book = res.book; S.save(book); res.events.forEach(ev => toast(({ fill: "限价单已成交", "止盈": "止盈已触发", "止损": "止损已触发", "强平": "已被模拟强平" }[ev.type] || ev.type) + " · " + ev.asset)); bottomKey = ""; }
    if (Date.now() - seenSave > 5000) { book.seen = Date.now(); S.save(book); seenSave = Date.now(); }
    patchLastCandle();
  } else { px.live = false; }
  if (b) { bk = b; }
  if (tr) { if (tr.trades && tr.trades.length) tapes = tr.trades; }
  updateHead(); renderBook(); derive(); renderBottom(false); patchEq(); renderPerf(); drawChart();
}
async function fetchMeta() { const m = await api("/api/m/meta"); if (m && m.levmax) { meta = { funding: m.funding || {}, levmax: m.levmax, lev_source: m.lev_source }; try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (e) {} if (root) { clampLev(); fundTick(); derive(); } } }
async function candleLoop() {
  if (!root) return;
  const a = ui.asset, tf = ui.tf;
  const [c, d1] = await Promise.all([
    api("/api/m/candles?asset=" + a + "&bar=" + tf),
    periodC.length && periodC._asset === a ? Promise.resolve(null) : api("/api/m/candles?asset=" + a + "&bar=1d")
  ]);
  if (!root || a !== ui.asset || tf !== ui.tf) return;
  if (c && c.candles) { candles = c.candles; requestChart(); }
  if (d1 && d1.candles) { periodC = d1.candles; periodC._asset = a; renderPerf(); }
}
async function catchUp() {
  const need = book.orders.length || book.positions.some(p => p.kind === "perp");
  if (!need || !book.seen) return;
  const gap = Date.now() - book.seen; if (gap < 90e3) return;
  const bar = gap < 3 * 3600e3 ? "1m" : gap < 48 * 3600e3 ? "15m" : "1h";
  const assets = Array.from(new Set(book.orders.map(o => o.asset).concat(book.positions.filter(p => p.kind === "perp").map(p => p.asset))));
  let n = 0;
  for (const a of assets) {
    const c = await api("/api/m/candles?asset=" + a + "&bar=" + bar);
    if (c && c.candles) { const r2 = S.replayCandles(book, a, c.candles, book.seen, kst()); book = r2.book; n += r2.events.length; }
  }
  S.save(book);
  if (n) toast("离开期间有 " + n + " 个委托/止盈止损/强平已处理");
}
function aggLevels(rows, step, isAsk) {
  const m = new Map();
  rows.forEach(([p, s]) => { const k = isAsk ? Math.ceil(p / step - 1e-9) * step : Math.floor(p / step + 1e-9) * step; const key = k.toFixed(10); m.set(key, (m.get(key) || 0) + s); });
  const arr = Array.from(m.entries()).map(([k, s]) => [Number(k), s]);
  arr.sort((x, y) => isAsk ? x[0] - y[0] : y[0] - x[0]);
  return arr.slice(0, 10);
}
function renderBook() {
  if (!root) return;
  const tabs = $("#tr-bk-tabs");
  if (tabs) {
    const cur = ui.bkTab || "depth";
    tabs.innerHTML = [["depth","深度图"],["tape","最新成交"],["ord","订单表"]].map(([k,l]) => `<button type="button" data-bkt="${k}" class="${cur===k?"on":""}">${l}</button>`).join("");
  }
  const a = ui.asset, step = (TICK[a] || 0.01) * ui.prec;
  const prec = $("#bk-prec-v"); if (prec) prec.textContent = nf(step, decOf(TICK[a] || 0.01));
  // 切换附加面板
  let extra = $("#bk-extra");
  if (!extra) { const bkEl = root.querySelector(".bk"); extra = document.createElement("div"); extra.id = "bk-extra"; bkEl.appendChild(extra); }
  const tab = ui.bkTab || "depth";
  const showDepth = tab === "depth";
  ["bk-asks","bk-bids","bk-mid","bk-ratio","bk-prec","bk-h","bk-fund"].forEach(id => { const e = $("#"+id); if (e) e.style.display = showDepth ? "" : "none"; });
  if (tab === "tape") {
    extra.style.display = "";
    extra.innerHTML = (tapes || []).slice(0, 16).map(t => {
      const px_ = t.px || t.price, sz = t.sz || t.qty, side = t.side || t.sk || "";
      const buy = side === "buy" || side === "B" || t.taker === "buy";
      return `<div class="bk-tape ${buy?"up":"dn"}"><span>${fp(a, px_)}</span><span>${sz != null ? fs(sz) : ""}</span></div>`;
    }).join("") || `<div class="mut small" style="padding:8px">暂无成交</div>`;
    return;
  }
  if (tab === "ord") {
    extra.style.display = "";
    const oo = (book.orders || []).filter(o => o.asset === a);
    extra.innerHTML = oo.map(o => `<div class="bk-tape"><span>${esc(o.side === "buy" || o.side === "long" ? "买/多" : "卖/空")} ${nf(o.price, pxDec(a))}</span><span>${nf(o.qty, 4)}</span></div>`).join("") || `<div class="mut small" style="padding:8px">暂无委托</div>`;
    return;
  }
  extra.style.display = "none";
  if (!bk || bk.asset !== a) { return; }
  const asks = aggLevels(bk.asks || [], step, true), bids = aggLevels(bk.bids || [], step, false);
  const mx = Math.max(1e-12, ...asks.map(x => x[1]), ...bids.map(x => x[1]));
  const A = Array.from($("#bk-asks").children), B = Array.from($("#bk-bids").children), d = pxDec(a);
  const dd = Math.max(d, decOf(step));
  asks.slice().reverse().forEach((r, i) => { const row = A[A.length - asks.length + i]; if (!row) return; row.children[0].textContent = nf(r[0], dd); row.children[1].textContent = fs(r[1]); row.style.backgroundSize = (r[1] / mx * 100).toFixed(0) + "% 100%"; row.dataset.p = r[0]; });
  for (let i = 0; i < A.length - asks.length; i++) { A[i].children[0].textContent = "--"; A[i].children[1].textContent = "--"; A[i].style.backgroundSize = "0 100%"; }
  bids.forEach((r, i) => { const row = B[i]; row.children[0].textContent = nf(r[0], dd); row.children[1].textContent = fs(r[1]); row.style.backgroundSize = (r[1] / mx * 100).toFixed(0) + "% 100%"; row.dataset.p = r[0]; });
  const sa = asks.reduce((s, x) => s + x[1], 0), sb = bids.reduce((s, x) => s + x[1], 0), tot = sa + sb || 1;
  $("#bk-b").textContent = "B " + Math.round(sb / tot * 100) + "%"; $("#bk-b").style.flex = String(sb / tot);
  $("#bk-s").textContent = Math.round(sa / tot * 100) + "% S"; $("#bk-s").style.flex = String(sa / tot);
}
function patchLastCandle() {
  if (!candles.length) return; const m = S.markPx(P(ui.asset)); if (!m) return;
  const c = candles[candles.length - 1]; c[4] = m; if (m > c[2]) c[2] = m; if (m < c[3]) c[3] = m;
}
function ma(arr, n, i) { if (i + 1 < n) return null; let s = 0; for (let k = i - n + 1; k <= i; k++) s += arr[k][4]; return s / n; }
function ema(arr, n, i) {
  if (i + 1 < n) return null;
  const k = 2 / (n + 1);
  let e = 0; for (let j = 0; j < n; j++) e += arr[j][4]; e /= n;
  for (let j = n; j <= i; j++) e = arr[j][4] * k + e * (1 - k);
  return e;
}
function boll(arr, n, i, k) {
  const m = ma(arr, n, i); if (m == null) return null;
  let s = 0; for (let j = i - n + 1; j <= i; j++) { const d = arr[j][4] - m; s += d * d; }
  const sd = Math.sqrt(s / n);
  return { mid: m, up: m + (k || 2) * sd, dn: m - (k || 2) * sd };
}
function kstToMs(t) {
  if (!t) return 0;
  if (typeof t === "number") return t > 1e12 ? t : t * 1000;
  const ms = Date.parse(String(t).replace(" ", "T") + "+09:00");
  return isNaN(ms) ? 0 : ms;
}
function fillSide(h) {
  const a = h.action || "", side = h.side || "";
  if (/买入|开多|限价买入|限价开多|平空/.test(a)) return "B";
  if (/卖出|开空|限价卖出|限价开空|平多/.test(a)) return "S";
  if (a.indexOf("平仓") >= 0) return side === "long" || side === "sell" ? "S" : "B";
  if (side === "buy" || side === "long") return "B";
  if (side === "sell" || side === "short") return "S";
  return null;
}
function fillsForChart() {
  const a = ui.asset, tf = TF_MS[ui.tf] || 900e3, out = [];
  (book.history || []).forEach(h => {
    if (h.asset !== a || !(h.px > 0)) return;
    if (/撤单|重置|保证金/.test(h.action || "")) return;
    const side = fillSide(h); if (!side) return;
    const ts = kstToMs(h.t); if (!ts) return;
    out.push({ ts, px: h.px, side, qty: h.qty, action: h.action });
  });
  return out;
}
function candleRemain() {
  if (!candles.length) return "";
  const tf = TF_MS[ui.tf] || 900e3, open = candles[candles.length - 1][0];
  const left = Math.max(0, Math.floor((open + tf - Date.now()) / 1000));
  const hh = Math.floor(left / 3600), mm = Math.floor((left % 3600) / 60), ss = left % 60;
  return (hh ? String(hh).padStart(2,"0")+":" : "") + String(mm).padStart(2,"0") + ":" + String(ss).padStart(2,"0");
}
function setFs(on) {
  ui.fs = !!on;
  const app = document.getElementById("app");
  if (app) app.classList.toggle("chart-fs", ui.fs);
  const b = $("#tr-fs"); if (b) { b.textContent = ui.fs ? "↙" : "↗"; b.setAttribute("aria-label", ui.fs ? "缩小K线" : "放大K线"); }
  requestChart();
  setTimeout(requestChart, 80);
  setTimeout(requestChart, 300);
}
function renderInds() {
  const box = $("#tr-inds"); if (!box) return;
  const I = ui.inds || {};
  box.innerHTML = [["vol","VOL"],["ma","MA"],["ema","EMA"],["boll","BOLL"]].map(([k,l]) => `<button type="button" data-ind="${k}" class="${I[k]?"on":""}">${l}</button>`).join("");
}
function renderPerf() {
  const box = $("#tr-perf"); if (!box) return;
  const last = (periodC.length ? periodC[periodC.length-1][4] : (candles.length ? candles[candles.length-1][4] : S.markPx(P(ui.asset)))) || 0;
  const closeAgo = (days) => {
    if (!periodC.length || !last) return null;
    const cut = Date.now() - days * 86400e3;
    let c = periodC[0];
    for (let i = 0; i < periodC.length; i++) if (periodC[i][0] <= cut) c = periodC[i];
    return c && c[4] ? (last / c[4] - 1) * 100 : null;
  };
  // 今日：当天 0 点 KST 开盘
  let today = null;
  if (last) {
    const start = Date.parse(kstDay() + "T00:00:00+09:00");
    const tod = periodC.filter(c => c[0] >= start);
    const open = tod.length ? tod[0][1] : (P(ui.asset).open24h);
    if (open) today = (last / open - 1) * 100;
  }
  const cells = [["今日", today],["7日", closeAgo(7)],["30日", closeAgo(30)],["90日", closeAgo(90)],["180日", closeAgo(180)]];
  box.innerHTML = cells.map(([l,v]) => `<div><div class="lb">${l}</div><div class="${v==null?"":cls(v)}">${v==null?"--":signed(v,2)+"%"}</div></div>`).join("");
}
function indsSheet() {
  const I = ui.inds || {};
  choiceSheet("指标", [
    { v: "vol", label: "VOL 成交量", right: I.vol ? "开" : "关" },
    { v: "ma", label: "MA 均线（20/60）", right: I.ma ? "开" : "关" },
    { v: "ema", label: "EMA 指数均线（20/60）", right: I.ema ? "开" : "关" },
    { v: "boll", label: "BOLL 布林带", right: I.boll ? "开" : "关" }
  ], "").then(v => {
    if (!v) return;
    ui.inds[v] = !ui.inds[v]; saveUI(); renderInds(); requestChart();
  });
}
function idxAt(x) { const cv = $("#tr-chart"); const cw = (cv.clientWidth - 52) / vis; const end = candles.length - off; const start = Math.max(0, end - vis); return Math.max(start, Math.min(end - 1, start + Math.floor(x / cw))); }
/* ---------- K 线上的持仓线：虚拟仓位（入场/止盈/止损/强平）、限价委托、可选 S07 纸面持仓 ---------- */
function chartLevels() {
  const a = ui.asset, out = [], d = pxDec(a);
  (book.positions || []).filter(p => p.asset === a).forEach(p => {
    if (p.kind === "spot") { out.push({ px: p.entry, t: "现货成本", col: "#4fc3e8", k: "pos" }); return; }
    const L = p.side === "long", c = L ? "up" : "dn";
    const v = (typeof posView === "function") ? posView(p) : { pnl: 0 };
    out.push({ px: p.entry, t: "收益额 " + signed(v.pnl) + " | " + (fmtLot(p.asset, p.qty) || nf(p.qty, 4)), col: c, k: "pos", solid: true, tag: true });
    if (p.tp) out.push({ px: p.tp, t: "止盈", col: "up", k: "tp" });
    if (p.sl) out.push({ px: p.sl, t: "止损", col: "dn", k: "sl" });
    const liq = S.liqOf(book, p, px.prices); if (liq) out.push({ px: liq, t: "强平", col: "#ffb020", k: "liq" });
  });
  (book.orders || []).filter(o => o.asset === a).forEach(o => out.push({ px: o.price, t: "委托 " + (o.side === "buy" || o.side === "long" ? "买" : "卖") + (o.mode === "perp" ? "(" + (o.side === "long" ? "多" : "空") + ")" : ""), col: "#9aa0ff", k: "ord" }));
  if (ui.s07 !== false && window.QPApp && window.QPApp._snap) {
    try {
      const sn = window.QPApp._snap(), ps = (sn && sn.signals && sn.signals.s07 && sn.signals.s07.positions) || [];
      ps.filter(p => p.asset === a).forEach(p => {
        out.push({ px: p.entry, t: "S07纸面 " + p.dir + " 入场", col: "#c58bff", k: "s07" });
        if (p.stop) out.push({ px: p.stop, t: "S07 止损", col: "#c58bff", k: "s07" });
      });
    } catch (e) {}
  }
  return out.filter(l => l.px > 0);
}
function drawLevels(g, W, H, Y, lo, hi, UP, DN, gut, d) {
  const lv = chartLevels(); if (!lv.length) return;
  g.save(); g.font = "10px sans-serif"; g.textAlign = "left";
  const used = [];
  lv.forEach(l => {
    const col = l.col === "up" ? UP : l.col === "dn" ? DN : l.col;
    let y = Y(l.px), edge = "";
    if (l.px > hi) { y = 9; edge = "▲"; } else if (l.px < lo) { y = H - 40; edge = "▼"; }
    while (used.some(u => Math.abs(u - y) < 12)) y += 12;  // 避免标签重叠
    used.push(y);
    g.strokeStyle = col; g.lineWidth = l.solid ? 1.4 : 1; g.setLineDash(l.solid ? [] : [5, 3]); g.globalAlpha = .9;
    const ly = edge ? y : Y(l.px); g.beginPath(); g.moveTo(0, ly); g.lineTo(W - gut, ly); g.stroke(); g.setLineDash([]);
    const txt = edge + l.t + " " + nf(l.px, d), tw = g.measureText(txt).width + 8;
    g.fillStyle = "rgba(10,10,12,.82)"; g.fillRect(4, y - 7, tw, 14); g.strokeStyle = col; g.lineWidth = 1; g.strokeRect(4.5, y - 6.5, tw - 1, 13);
    g.fillStyle = col; g.fillText(txt, 8, y + 3.5);
    g.fillStyle = col; g.fillRect(W - gut, y - 7, gut, 14); g.fillStyle = "#000"; g.fillText(nf(l.px, d), W - gut + 3, y + 3.5);
  });
  g.restore();
}
function drawChart() {
  const cv = $("#tr-chart"); if (!cv) return;
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.body), UP = css.getPropertyValue("--up").trim() || "#2fbf71", DN = css.getPropertyValue("--dn").trim() || "#e0476a";
  if (!candles.length) { g.fillStyle = "#6d6d73"; g.font = "13px sans-serif"; g.fillText("K 线加载中…", 12, 24); return; }
  const gut = 52, cw = (W - gut) / vis, end = candles.length - off, start = Math.max(0, end - vis), slice = candles.slice(start, end);
  let hi = -Infinity, lo = Infinity, vmax = 0;
  slice.forEach(c => { if (c[2] > hi) hi = c[2]; if (c[3] < lo) lo = c[3]; if (c[5] > vmax) vmax = c[5]; });
  for (let i = start; i < end; i++) { [20, 60].forEach(n => { const v = ma(candles, n, i); if (v) { if (v > hi) hi = v; if (v < lo) lo = v; } }); }
  const lastC = candles[end - 1] ? candles[end - 1][4] : hi;
  chartLevels().forEach(l => { if (Math.abs(l.px / lastC - 1) < 0.12) { if (l.px > hi) hi = l.px; if (l.px < lo) lo = l.px; } });
  const padv = (hi - lo) * 0.06 || hi * 0.001; hi += padv; lo -= padv;
  const I = ui.inds || { vol: true, ma: true };
  // 纳入均线/布林到视窗
  if (I.ema || I.boll) {
    for (let i = start; i < end; i++) {
      if (I.ema) { [20, 60].forEach(n => { const v = ema(candles, n, i); if (v) { if (v > hi) hi = v; if (v < lo) lo = v; } }); }
      if (I.boll) { const b = boll(candles, 20, i, 2); if (b) { if (b.up > hi) hi = b.up; if (b.dn < lo) lo = b.dn; } }
    }
  }
  const volH = I.vol ? 34 : 0, ph = H - volH - 4, Y = v => 4 + (hi - v) / (hi - lo) * (ph - 8);
  g.strokeStyle = "#17171b"; g.lineWidth = 1; g.fillStyle = "#7a7a80"; g.font = "10px sans-serif"; g.textAlign = "left";
  for (let k = 0; k < 5; k++) { const v = hi - (hi - lo) * k / 4, y = Y(v); g.beginPath(); g.moveTo(0, y); g.lineTo(W - gut, y); g.stroke(); g.fillText(nf(v, pxDec(ui.asset) > 2 ? 4 : v >= 100 ? 1 : 3), W - gut + 4, y + 3); }
  let hiIdx = 0, loIdx = 0, hiPx = -Infinity, loPx = Infinity;
  slice.forEach((c, i) => {
    const x = i * cw + cw / 2, up = c[4] >= c[1], col = up ? UP : DN;
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, Y(c[2])); g.lineTo(x, Y(c[3])); g.stroke();
    const top = Y(Math.max(c[1], c[4])), bot = Y(Math.min(c[1], c[4])); g.fillRect(x - cw * 0.34, top, cw * 0.68, Math.max(1, bot - top));
    if (I.vol) { g.globalAlpha = .45; const vh = vmax ? c[5] / vmax * (volH - 4) : 0; g.fillRect(x - cw * 0.34, H - vh, cw * 0.68, vh); g.globalAlpha = 1; }
    if (c[2] > hiPx) { hiPx = c[2]; hiIdx = i; }
    if (c[3] < loPx) { loPx = c[3]; loIdx = i; }
  });
  const plot = (fn, col, w) => { g.strokeStyle = col; g.lineWidth = w || 1.2; g.beginPath(); let st = false; for (let i = start; i < end; i++) { const v = fn(i); if (!v) continue; const x = (i - start) * cw + cw / 2, y = Y(v); if (!st) { g.moveTo(x, y); st = true; } else g.lineTo(x, y); } g.stroke(); };
  if (I.boll) {
    g.fillStyle = "rgba(79,195,232,.08)";
    g.beginPath(); let started = false;
    for (let i = start; i < end; i++) { const b = boll(candles, 20, i, 2); if (!b) continue; const x = (i - start) * cw + cw / 2; if (!started) { g.moveTo(x, Y(b.up)); started = true; } else g.lineTo(x, Y(b.up)); }
    for (let i = end - 1; i >= start; i--) { const b = boll(candles, 20, i, 2); if (!b) continue; g.lineTo((i - start) * cw + cw / 2, Y(b.dn)); }
    g.closePath(); g.fill();
    plot(i => (boll(candles, 20, i, 2) || {}).up, "#4fc3e8", 0.8);
    plot(i => (boll(candles, 20, i, 2) || {}).mid, "#8a8a90", 0.8);
    plot(i => (boll(candles, 20, i, 2) || {}).dn, "#4fc3e8", 0.8);
  }
  if (I.ma !== false) { plot(i => ma(candles, 20, i), "#4fc3e8"); plot(i => ma(candles, 60, i), "#f1c25a"); }
  if (I.ema) { plot(i => ema(candles, 20, i), "#62e0a4"); plot(i => ema(candles, 60, i), "#ff8a65"); }
  // 用户水平画线
  (ui.draws || []).filter(d => d.asset === ui.asset).forEach(d => {
    if (!(d.px > 0)) return;
    g.setLineDash([4, 3]); g.strokeStyle = "#cfd0d4"; g.beginPath(); g.moveTo(0, Y(d.px)); g.lineTo(W - gut, Y(d.px)); g.stroke(); g.setLineDash([]);
  });
  // 可见高低点标注
  const d = pxDec(ui.asset);
  g.fillStyle = "#cfd0d4"; g.font = "10px sans-serif";
  g.textAlign = hiIdx > vis / 2 ? "right" : "left";
  g.fillText(nf(hiPx, d), hiIdx * cw + cw / 2 + (hiIdx > vis / 2 ? -8 : 8), Y(hiPx) - 4);
  g.textAlign = loIdx > vis / 2 ? "right" : "left";
  g.fillText(nf(loPx, d), loIdx * cw + cw / 2 + (loIdx > vis / 2 ? -8 : 8), Y(loPx) + 12);
  // B/S 成交点
  const tf = TF_MS[ui.tf] || 900e3;
  fillsForChart().forEach(f => {
    const i = candles.findIndex((c, idx) => f.ts >= c[0] && (idx === candles.length - 1 || f.ts < candles[idx + 1][0]));
    if (i < start || i >= end) return;
    const x = (i - start) * cw + cw / 2, y = Y(f.px);
    const buy = f.side === "B";
    g.fillStyle = buy ? UP : DN;
    g.beginPath();
    if (buy) { g.moveTo(x, y + 7); g.lineTo(x - 6, y + 16); g.lineTo(x + 6, y + 16); }
    else { g.moveTo(x, y - 7); g.lineTo(x - 6, y - 16); g.lineTo(x + 6, y - 16); }
    g.closePath(); g.fill();
    g.font = "9px sans-serif"; g.textAlign = "center"; g.fillText(f.side, x, buy ? y + 26 : y - 18);
  });
  const li = end - 1, last = candles[li][4];
  g.setLineDash([3, 3]); g.strokeStyle = "#8a8a90"; g.beginPath(); g.moveTo(0, Y(last)); g.lineTo(W - gut, Y(last)); g.stroke(); g.setLineDash([]);
  const cd = candleRemain(), tagH = cd ? 26 : 16;
  g.fillStyle = "#26262c"; g.fillRect(W - gut, Y(last) - tagH / 2, gut, tagH);
  g.fillStyle = "#fff"; g.font = "10px sans-serif"; g.textAlign = "left";
  g.fillText(nf(last, d > 2 ? 4 : last >= 100 ? 1 : 3), W - gut + 3, Y(last) + (cd ? -2 : 3));
  if (cd) { g.fillStyle = "#8a8a90"; g.font = "9px sans-serif"; g.fillText(cd, W - gut + 3, Y(last) + 10); }
  drawLevels(g, W, H, Y, lo, hi, UP, DN, gut, d);
  let info = candles[li];
  if (sel >= start && sel < end) { const x = (sel - start) * cw + cw / 2; g.strokeStyle = "#8a8a90"; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.setLineDash([]); info = candles[sel]; }
  const li2 = candles.indexOf(info), m20 = ma(candles, 20, li2), m60 = ma(candles, 60, li2);
  const e20 = ema(candles, 20, li2), e60 = ema(candles, 60, li2);
  const lg = $("#tr-ma");
  if (lg) {
    let t = "";
    if (I.ma !== false) t += `<b style="color:#4fc3e8">MA20: ${m20 ? nf(m20, d) : "--"}</b> &nbsp;<b style="color:#f1c25a">MA60: ${m60 ? nf(m60, d) : "--"}</b>`;
    if (I.ema) t += ` &nbsp;<b style="color:#62e0a4">EMA20: ${e20 ? nf(e20, d) : "--"}</b> &nbsp;<b style="color:#ff8a65">EMA60: ${e60 ? nf(e60, d) : "--"}</b>`;
    if (sel >= 0) t += ` &nbsp;开${nf(info[1], d)} 高${nf(info[2], d)} 低${nf(info[3], d)} 收${nf(info[4], d)}`;
    lg.innerHTML = t;
  }
}

/* ---------- 弹层功能 ---------- */
async function pairSheet() {
  const opts = S.ASSETS.map(a => { const p = P(a), m = S.markPx(p), c = p.open24h ? (m / p.open24h - 1) * 100 : null; return { v: a, label: a + (ui.mkt === "perp" ? "USDT 永续" : "/USDT"), right: (m ? nf(m, pxDec(a)) : "--") + (c == null ? "" : "  " + signed(c) + "%"), cls: c == null ? "" : cls(c) }; });
  const v = await choiceSheet("选择品种", opts, ui.asset);
  if (v && v !== ui.asset) { ui.asset = v; ui.qty = ""; ui.pct = 0; ui.price = ""; saveUI(); clampLev(); bk = null; candles = []; periodC = []; sel = -1; off = 0; renderAll(true); loop(); candleLoop(); }
}

function mmSheet() {
  if (S.pairBusy(book, ui.asset)) { toast("当前币对有持仓或委托，无法切换保证金模式"); return; }
  const cur = S.getMarginMode(book, ui.asset);
  choiceSheet("保证金模式", [
    { v: "isolated", label: "逐仓", right: "保证金固定，可加/减" },
    { v: "cross", label: "全仓", right: "共享账户可用余额" }
  ], cur).then(v => {
    if (!v || v === cur) return;
    const r2 = S.setMarginMode(book, ui.asset, v);
    if (!r2.ok) { toast(errCN(r2.error)); return; }
    book = r2.book; S.save(book); renderPanel(); toast(v === "cross" ? "已切换为全仓" : "已切换为逐仓");
  });
}
function marginSheet(pid) {
  const pos0 = book.positions.find(p => p.id === pid);
  if (!pos0 || pos0.kind !== "perp") return;
  if (S.isCross(pos0)) { toast(errCN("cross_no_adjust")); return; }
  openSheet((box, close) => {
    box.appendChild(el("h4", "", "调整保证金 · " + pos0.asset + (pos0.side === "long" ? " 多 " : " 空 ") + pos0.leverage + "x"));
    box.appendChild(el("p", "", "【虚拟模拟，不是真实交易】减少时会保留维持保证金加 10% 缓冲。"));
    const tabs = el("div", "tr-seg"); tabs.style.margin = "8px 0";
    const bAdd = el("button", "on", "增加"), bRed = el("button", "", "减少");
    bAdd.type = bRed.type = "button"; tabs.appendChild(bAdd); tabs.appendChild(bRed); box.appendChild(tabs);
    const inp = el("input", "sh-in"); inp.type = "text"; inp.inputMode = "decimal"; inp.placeholder = "保证金 USDT"; box.appendChild(inp);
    const chips = el("div", "sh-chips"); box.appendChild(chips);
    const info = el("div", "tr-warn"); box.appendChild(info);
    const err = el("div", "tr-err"); box.appendChild(err);
    let tab = "add";
    const capOf = () => {
      const p = S.previewAdjust(book, pid, 0, px.prices);
      return tab === "add" ? (p.maxAdd || 0) : (p.maxReduce || 0);
    };
    const refresh = () => {
      bAdd.className = tab === "add" ? "on" : "";
      bRed.className = tab === "reduce" ? "on" : "";
      const cap = capOf(), raw = Number(inp.value);
      const amt = raw > 0 ? raw : 0;
      const delta = tab === "add" ? amt : -amt;
      const p = S.previewAdjust(book, pid, amt ? delta : 0, px.prices);
      const d = pxDec(pos0.asset);
      chips.innerHTML = "";
      [25, 50, 75, 100].forEach(n => {
        const b = el("button", "", n + "%"); b.type = "button";
        b.onclick = () => { inp.value = (Math.floor(cap * n / 100 * 100) / 100).toFixed(2); refresh(); };
        chips.appendChild(b);
      });
      if (!p.ok && amt) { err.textContent = errCN(p.error, p); info.innerHTML = ""; return; }
      err.textContent = "";
      const liq0 = p.liq, liq1 = amt && p.ok ? p.liqAfter : liq0;
      info.innerHTML = `当前保证金 <b>${nf(p.margin, 2)}</b> USDT → 调整后 <b>${nf(amt && p.ok ? p.marginAfter : p.margin, 2)}</b><br>`
        + `预估强平价 <b>${liq0 > 0 ? nf(liq0, d) : "--"}</b> → <b>${liq1 > 0 ? nf(liq1, d) : "--"}</b><br>`
        + `可${tab === "add" ? "增加" : "减少"}最多 <b>${nf(cap, 2)}</b> USDT · 可用 ${nf(book.cash, 2)}`;
    };
    bAdd.onclick = () => { tab = "add"; inp.value = ""; refresh(); };
    bRed.onclick = () => { tab = "reduce"; inp.value = ""; refresh(); };
    inp.oninput = refresh;
    refresh();
    const ok = el("button", "sh-btn ok", "确认调整"); ok.type = "button";
    ok.onclick = () => {
      const amt = Number(inp.value);
      if (!(amt > 0)) { err.textContent = errCN("bad_amount"); return; }
      const r2 = S.adjustMargin(book, pid, tab === "add" ? amt : -amt, px.prices, kst());
      if (!r2.ok) { err.textContent = errCN(r2.error, r2); return; }
      book = r2.book; S.save(book); bottomKey = ""; renderBottom(true); derive(); requestChart();
      toast(tab === "add" ? "已增加保证金" : "已减少保证金"); close(true);
    };
    const no = el("button", "sh-btn no", "取消"); no.type = "button"; no.onclick = () => close(false);
    box.appendChild(ok); box.appendChild(no);
  });
}
async function gearSheet() {
  const cur = window.QPApp.getUD();
  const v = await choiceSheet("设置", [{ v: "gu", label: "涨跌颜色：绿涨红跌（默认，同 OKX）" }, { v: "ru", label: "涨跌颜色：红涨绿跌" },
    { v: "s07", label: "K 线显示 S07 纸面持仓线：" + (ui.s07 !== false ? "开（点此关闭）" : "关（点此打开）") }], cur);
  if (v === "s07") { ui.s07 = ui.s07 === false; saveUI(); drawChart(); }
  else if (v) { window.QPApp.setUD(v); drawChart(); renderAll(); }
}
function levSheet() {
  const a = ui.asset, M = maxLevOf(a), picks = [1, 3, 5, 10, 20, 50, 100].filter(x => x < M).concat([M]);
  openSheet((box, close) => {
    let v = Math.min(ui.lev, M);
    box.appendChild(el("h4", "", `${esc(a)} 杠杆（最大 ${M}x${meta.lev_source === "okx-public" ? "，来自 OKX 公开数据" : "，保底值"}）`));
    const big = el("div", "sh-lev", v + "x"); box.appendChild(big);
    const rg = el("input"); rg.type = "range"; rg.min = 1; rg.max = M; rg.step = 1; rg.value = v; box.appendChild(rg);
    const chips = el("div", "sh-chips"); box.appendChild(chips);
    const info = el("div", "tr-warn"); box.appendChild(info);
    const refresh = () => {
      big.textContent = v + "x"; rg.value = v;
      chips.innerHTML = ""; picks.forEach(p => { const b = el("button", p === v ? "on" : "", p === M ? "最大" + p + "x" : p + "x"); b.type = "button"; b.onclick = () => { v = p; refresh(); }; chips.appendChild(b); });
      const entry = refPx("long") || S.markPx(P(a));
      info.innerHTML = `做多预估强平价 <b>${entry ? nf(S.liqPrice(entry, "long", v), pxDec(a)) : "--"}</b>（价格约下跌 ${S.liqMovePct(v)}%）<br>做空预估强平价 <b>${entry ? nf(S.liqPrice(entry, "short", v), pxDec(a)) : "--"}</b>` + (v > 20 ? `<br>⚠ 高杠杆：很小的反向波动就会强平，仅为虚拟盘练习。` : "");
    };
    rg.oninput = () => { v = Number(rg.value); refresh(); };
    refresh();
    const ok = el("button", "sh-btn ok", "确认"); ok.type = "button"; ok.onclick = () => { ui.lev = v; saveUI(); close(true); renderPanel(); };
    const no = el("button", "sh-btn no", "取消"); no.type = "button"; no.onclick = () => close(false);
    box.appendChild(ok); box.appendChild(no);
  });
}
async function partSheet(pid) {
  const v = await choiceSheet("部分平仓（市价）", [25, 50, 75].map(p => ({ v: p, label: "平掉 " + p + "%" })), 0);
  if (v) closePos(pid, v / 100);
}
function tpslSheet(pid) {
  const pos = book.positions.find(p => p.id === pid); if (!pos) return;
  openSheet((box, close) => {
    box.appendChild(el("h4", "", `${esc(pos.asset)} ${pos.side === "long" ? "做多" : "做空"} · 止盈/止损`));
    box.appendChild(el("p", "", `开仓价 ${nf(pos.entry, pxDec(pos.asset))}；${pos.side === "long" ? "止盈须高于现价，止损须低于现价" : "止盈须低于现价，止损须高于现价"}。留空=取消。`));
    const tp = el("input", "sh-in"); tp.type = "text"; tp.inputMode = "decimal"; tp.placeholder = "止盈触发价"; tp.value = pos.tp || "";
    const sl = el("input", "sh-in"); sl.type = "text"; sl.inputMode = "decimal"; sl.placeholder = "止损触发价"; sl.value = pos.sl || "";
    box.appendChild(tp); box.appendChild(sl);
    const err = el("div", "tr-err"); box.appendChild(err);
    const ok = el("button", "sh-btn ok", "保存"); ok.type = "button";
    ok.onclick = () => {
      const t = Number(tp.value) || null, s = Number(sl.value) || null, m = S.markPx(P(pos.asset));
      if (m && ((pos.side === "long" && ((t && t <= m) || (s && s >= m))) || (pos.side === "short" && ((t && t >= m) || (s && s <= m))))) { err.textContent = errCN("bad_tpsl"); return; }
      const r2 = S.setTpSl(book, pid, t, s); if (r2.ok) { book = r2.book; S.save(book); bottomKey = ""; renderBottom(true); } close(true);
    };
    const no = el("button", "sh-btn no", "取消"); no.type = "button"; no.onclick = () => close(false);
    box.appendChild(ok); box.appendChild(no);
  });
}

/* ---------- 下单 / 撤单 / 平仓 ---------- */
async function submit(side) {
  if (busy || !live()) return; busy = true;
  try {
    const a = ui.asset, perp = ui.mkt === "perp";
    if (perp && ui.dir === "close") {
      const have = posQty(a, side), q = Number(ui.qty) || 0;
      if (!(q > 0) || q > have + 1e-12) { toast(errCN("bad_qty")); return; }
      if (!await confirmSheet("确认平仓（市价）", `${a} ${side === "long" ? "平多" : "平空"} ${nf(q, 6)}\n手续费 0.05%\n【虚拟模拟，不是真实交易】`, "确认平仓", side === "long" ? "sell" : "buy")) return;
      const r2 = S.closeSide(book, a, side, px.prices, kst(), q / have);
      if (!r2.ok) { toast(errCN(r2.error)); return; }
      book = r2.book; S.save(book); ui.qty = ""; ui.pct = 0; bottomKey = ""; renderPanel(); renderBottom(true); toast("已平仓，盈亏 " + signed(r2.pnl) + " USDT"); return;
    }
    const prev = S.preview(book, curOrder(side), px.prices, meta.levmax);
    if (!prev.ok) { toast(errCN(prev.error, prev)); return; }
    const sd = { buy: "买入", sell: "卖出", long: "开多", short: "开空" }[side];
    let t = `${a} ${perp ? "永续 " : "现货 "}${sd}（${prev.rests ? "限价挂单" : prev.type === "limit" ? "限价·立即成交" : "市价"}）\n价格 ${nf(prev.px, pxDec(a))}　数量 ${nf(prev.qty, 6)} ${a}\n成交额 ${nf(prev.notional, 2)} USDT`;
    if (perp) t += `\n${prev.mm === "cross" ? "全仓" : "逐仓"} ${prev.leverage}x　保证金 ${nf(prev.margin, 2)} USDT\n预估强平价 ${nf(prev.liq, pxDec(a))}（约反向 ${prev.move_pct}%）`;
    t += `\n手续费 ${nf(prev.fee, 4)} USDT（${prev.rests ? "成交时按限价 0.02%" : "0.05%"}）`;
    if (prev.tp || prev.sl) t += `\n止盈 ${prev.tp ? nf(prev.tp, pxDec(a)) : "--"}　止损 ${prev.sl ? nf(prev.sl, pxDec(a)) : "--"}`;
    if (perp && prev.leverage > 20) t += `\n⚠ 高杠杆，很小的反向波动就会强平。`;
    t += `\n【虚拟模拟，不是真实交易】`;
    if (!await confirmSheet("确认下单", t, "确认" + sd, (side === "buy" || side === "long") ? "buy" : "sell")) return;
    const r2 = S.placeOrder(book, curOrder(side), px.prices, kst(), meta.levmax);
    if (!r2.ok) { toast(errCN(r2.error, r2)); return; }
    book = r2.book; S.save(book); ui.qty = ""; ui.pct = 0; saveUI(); bottomKey = "";
    if (r2.rests) ui.btab = "ord"; else ui.btab = "pos";
    renderPanel(); renderBottom(true); toast(r2.rests ? "限价单已挂出" : "已成交");
  } finally { busy = false; }
}
async function cancel(oid) {
  const r2 = S.cancelOrder(book, oid, kst()); if (!r2.ok) return;
  book = r2.book; S.save(book); bottomKey = ""; renderBottom(true); derive(); toast("已撤单");
}
async function cancelAllOrders() {
  if (!book.orders.length) return;
  if (!await confirmSheet("批量撤单", `撤销全部 ${book.orders.length} 个委托？冻结资金会退回。`, "全部撤销", "ok")) return;
  const r2 = S.cancelAll(book, kst()); book = r2.book; S.save(book); bottomKey = ""; renderBottom(true); derive();
}
async function closePos(pid, frac) {
  if (!live()) { toast(errCN("no_price")); return; }
  const pos = book.positions.find(p => p.id === pid); if (!pos) return;
  if (!await confirmSheet(frac < 1 ? "部分平仓" : "市价平仓", `${pos.asset} ${pos.kind === "spot" ? "现货" : (pos.side === "long" ? "做多" : "做空")} 平掉 ${Math.round(frac * 100)}%\n按当前买一/卖一价成交，手续费 0.05%\n【虚拟模拟，不是真实交易】`, "确认平仓", "sell")) return;
  const r2 = S.closePosition(book, pid, px.prices, kst(), "平仓", frac); if (!r2.ok) { toast(errCN(r2.error)); return; }
  book = r2.book; S.save(book); bottomKey = ""; renderBottom(true); derive(); toast("已平仓，盈亏 " + signed(r2.pnl) + " USDT");
}
async function resetFunds() {
  if (!await confirmSheet("重置资金", "清空持仓、委托和成交记录，可用资金恢复为 10,000 虚拟 USDT。只影响这台手机上的模拟盘。", "确认重置", "sell")) return;
  book = S.resetBook(kst()); S.save(book); dayAnchor(S.START_CASH, true); bottomKey = ""; renderBottom(true); derive(); patchEq(); toast("已重置为 10,000 USDT");
}

/* ---------- 底部：委托 / 仓位 / 历史 / 资产 ---------- */
function mk(a) { return S.markPx(P(a)) || 0; }
function posView(p) { const m = mk(p.asset) || p.entry, pnl = S.upnl(p, m), roe = S.roe(p, m); return { m, pnl, roe }; }
function renderBottom(force) {
  if (!root) return;
  const t = ui.btab;
  $("#tr-bt").innerHTML = [["ord", `委托(${book.orders.length})`], ["pos", `仓位(${book.positions.length})`], ["his", "历史成交"], ["ast", "资产"]].map(([k, l]) => `<button type="button" data-bt="${k}" class="${t === k ? "on" : ""}">${l}</button>`).join("");
  const key = t + "|" + book.orders.map(o => o.id).join(",") + "|" + book.positions.map(p => p.id + ":" + p.qty + ":" + p.tp + ":" + p.sl + ":" + p.margin + ":" + p.mm).join(",") + "|" + book.history.length + ":" + ((book.history[0] || {}).id || 0);
  const box = $("#tr-bottom");
  if (force || key !== bottomKey) { bottomKey = key; box.innerHTML = bottomHtml(t); drawChart(); }
  patchBottom();
}
function empty(msg, sub) { return `<div class="tr-empty"><div style="font-size:34px">◌</div><b>${msg}</b>${sub || ""}</div>`; }
function bottomHtml(t) {
  if (t === "ord") {
    if (!book.orders.length) return empty("暂无委托", "限价单会挂在这里，价格穿过就成交");
    return `<button type="button" class="tr-ghost" id="cancel-all" style="margin:0 0 10px;min-height:42px">批量撤单</button>` + book.orders.map(o => `<div class="tr-card"><div class="hd"><b>${esc(o.asset)} ${o.mode === "spot" ? (o.side === "buy" ? "买入" : "卖出") : (o.side === "long" ? "开多 " + o.leverage + "x" : "开空 " + o.leverage + "x")}</b><span style="color:#8a8a90;font-size:12px">限价</span></div>
      <div class="g"><div><span class="l">委托价</span>${nf(o.price, pxDec(o.asset))}</div><div><span class="l">数量</span>${nf(o.qty, 6)} ${o.asset}</div><div><span class="l">冻结</span>${nf(o.reserved || 0, 2)} USDT</div><div><span class="l">止盈/止损</span>${o.tp ? nf(o.tp, pxDec(o.asset)) : "--"} / ${o.sl ? nf(o.sl, pxDec(o.asset)) : "--"}</div></div>
      <div class="tr-acts"><button type="button" class="r" data-cancel="${esc(o.id)}">撤单</button></div></div>`).join("");
  }
  if (t === "pos") {
    if (!book.positions.length) return empty("暂无持仓", "起始虚拟本金 10,000 USDT，只存在这台手机上");
    return book.positions.map(p => { const spot = p.kind === "spot", cross = !spot && S.isCross(p);
      return `<div class="tr-card" data-pid="${esc(p.id)}"><div class="hd"><b>${esc(p.asset)} ${spot ? "现货" : (p.side === "long" ? "多 " : "空 ") + p.leverage + "x"}</b> ${spot ? "" : `<span class="tr-tag">${cross ? "全仓" : "逐仓"}</span>`}<b data-f="pnl">--</b></div>
      <div class="g"><div><span class="l">收益率</span><span data-f="roe">--</span></div><div><span class="l">${spot ? "成本" : "保证金"}(USDT)</span><span data-f="margin">${nf(spot ? p.qty * p.entry : p.margin, 2)}</span></div>
      <div><span class="l">数量</span>${fmtLot(p.asset, p.qty) || nf(p.qty, lotDec(p.asset))} ${esc(p.asset)}</div><div><span class="l">开仓均价</span>${nf(p.entry, pxDec(p.asset))}</div>
      <div><span class="l">标记价</span><span data-f="mark">--</span></div><div><span class="l">${spot ? "止盈/止损" : "强平价"}</span>${spot ? "--" : `<span data-f="liq">${p.liq ? nf(p.liq, pxDec(p.asset)) : "--"}</span>`}</div>
      ${spot ? "" : `<div style="grid-column:1/3"><span class="l">止盈 / 止损</span>${p.tp ? nf(p.tp, pxDec(p.asset)) : "--"} / ${p.sl ? nf(p.sl, pxDec(p.asset)) : "--"}</div>`}</div>
      <div class="tr-acts"><button type="button" class="r" data-close="${esc(p.id)}">市价平仓</button><button type="button" data-part="${esc(p.id)}">部分平仓</button>${spot ? "" : `<button type="button" data-tpsl="${esc(p.id)}">止盈止损</button>`}${!spot && !cross ? `<button type="button" data-adj="${esc(p.id)}">调整保证金</button>` : ""}</div></div>`; }).join("");
  }
  if (t === "his") {
    if (!book.history.length) return empty("还没有成交");
    return book.history.slice(0, 60).map(h => `<div class="tr-hrow"><div><b>${esc(h.action)}</b> ${esc(h.asset || "")}${h.lev > 1 ? " " + h.lev + "x" : ""}<div class="m">${esc(h.t || "")}${h.qty ? " · " + nf(h.qty, 6) + " @ " + nf(h.px, pxDec(h.asset || "BTC")) : ""} · 费 ${nf(h.fee || 0, 4)}</div></div>${h.pnl == null ? "<span></span>" : `<b class="${cls(h.pnl)}">${signed(h.pnl)}</b>`}</div>`).join("");
  }
  const spots = book.positions.filter(p => p.kind === "spot");
  return `<div class="tr-card"><div class="g"><div><span class="l">总权益(USDT)</span><b id="a-eq" style="font-size:18px">--</b></div><div><span class="l">较 10,000</span><b id="a-pl">--</b></div>
    <div><span class="l">可用</span><span id="a-cash">--</span></div><div><span class="l">保证金/冻结</span><span id="a-mg">--</span></div><div><span class="l">未实现盈亏</span><span id="a-up">--</span></div><div><span class="l">现货持仓</span>${spots.length || "无"}</div></div></div>
    ${spots.map(p => `<div class="tr-hrow"><div><b>${esc(p.asset)}</b><div class="m">${nf(p.qty, 6)} · 成本 ${nf(p.entry, pxDec(p.asset))}</div></div><span>${nf(p.qty * (mk(p.asset) || p.entry), 2)} USDT</span></div>`).join("")}
    <button type="button" class="tr-ghost" id="reset">重置资金（回到 10,000）</button>`;
}
function patchBottom() {
  const t = ui.btab, box = $("#tr-bottom"); if (!box) return;
  if (t === "pos") box.querySelectorAll("[data-pid]").forEach(c => {
    const p = book.positions.find(x => x.id === c.dataset.pid); if (!p) return; const v = posView(p), q = s => c.querySelector('[data-f="' + s + '"]');
    q("pnl").textContent = signed(v.pnl) + " USDT"; q("pnl").className = cls(v.pnl); q("roe").textContent = signed(v.roe) + "%"; q("roe").className = cls(v.roe); q("mark").textContent = nf(v.m, pxDec(p.asset));
    if (q("margin") && p.kind !== "spot") q("margin").textContent = nf(p.margin, 2);
    if (q("liq") && p.kind !== "spot") { const liq = S.liqOf(book, p, px.prices); q("liq").textContent = liq > 0 ? nf(liq, pxDec(p.asset)) : "--"; }
  });
  if (t === "ast") {
    const eq = S.equity(book, px.prices), up = book.positions.reduce((s, p) => s + posView(p).pnl, 0), q = i => $("#" + i);
    if (q("a-eq")) { q("a-eq").textContent = nf(eq, 2); q("a-pl").textContent = signed(eq - S.START_CASH) + " (" + signed((eq / S.START_CASH - 1) * 100) + "%)"; q("a-pl").className = cls(eq - S.START_CASH);
      q("a-cash").textContent = nf(book.cash, 2); q("a-mg").textContent = nf(S.marginUsed(book), 2); q("a-up").textContent = signed(up); q("a-up").className = cls(up); }
  }
}

function openPreset(p) {
  const raw = String((p && p.asset) || "").toUpperCase();
  const a = raw.replace(/-USDT-SWAP$/, "").replace(/-USDC-SWAP$/, "").replace(/USDT$/, "").replace(/USDC$/, "");
  const note = $("#tr-ref-note");
  if (!S.ASSETS.includes(a)) {
    if (note) { note.hidden = false; note.textContent = "模拟盘暂不支持 " + (a || raw) + " · 仅供参考，不构成建议"; }
    toast("模拟盘暂不支持 " + (a || raw) + " · 仅供参考，不构成建议");
    return false;
  }
  ui.mkt = "perp"; ui.asset = a; ui.dir = "open";
  ui.actSide = (p && (p.side === "short" || p.side === "sell")) ? "short" : "long";
  ui.qty = ""; ui.pct = 0; saveUI();
  candles = []; periodC = []; sel = -1; off = 0; bk = null;
  if (note) { note.hidden = false; note.textContent = "已切换到 " + a + " " + (ui.actSide === "short" ? "空" : "多") + " · 仅供参考，不构成建议"; }
  if (root) { renderAll(true); loop(); candleLoop(); }
  toast("已切换到 " + a + " " + (ui.actSide === "short" ? "空" : "多") + " · 仅供参考，不构成建议");
  return true;
}
window.QPTrade = { levels: chartLevels, show, hide, redraw: () => { if (root) { requestChart(); renderAll(); } }, chartVis: () => vis, chartOff: () => off, pinch: chartPinch, pan: chartPan, resetView: resetChartView, setFs, isFs: () => !!ui.fs, openPreset, qtyState: () => ({ qty: ui.qty, unit: ui.unit, display: ($("#o-qty") || {}).value || "", pct: ui.pct, lot: lotOf(ui.asset), hint: ui.pctHint || "" }), setPct, mm: () => S.getMarginMode(book, ui.asset),
  equity: () => ({ total: S.equity(book, px.prices), cash: book.cash, margin: S.marginUsed(book), upnl: book.positions.reduce((s,p)=>s+posView(p).pnl,0), day: dayAnchor(S.equity(book, px.prices)) }) };
})();
