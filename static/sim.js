/* 虚拟盘引擎（纯计算，无密钥、不下真实单）。【虚拟模拟，不是真实交易】
   与 ../sim.py 公式一致。浏览器挂到 window.QPSim，Node 用 module.exports。 */
(function (root) {
  "use strict";
  const TAKER_FEE = 0.0005, START_CASH = 10000, MAINT_RATE = 0.005;
  const ASSETS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"];
  const LEVERAGES = [1, 3, 5];
  const LABEL = "【虚拟模拟，不是真实交易】";
  const STORE = "qp_sim_book_v1", PX_STORE = "qp_sim_prices_v1";

  const r = (x, n) => { const p = 10 ** (n == null ? 10 : n); return Math.round((Number(x) + Number.EPSILON) * p) / p; };
  const blank = () => ({ label: LABEL, cash: START_CASH, positions: [], history: [], seq: 1 });
  const buyPx = p => Number((p && (p.ask || p.last)) || 0);
  const sellPx = p => Number((p && (p.bid || p.last)) || 0);
  function markPx(p) {
    if (!p) return 0;
    if (p.last) return Number(p.last);
    if (p.bid && p.ask) return (Number(p.bid) + Number(p.ask)) / 2;
    return Number(p.bid || p.ask || 0);
  }
  function liqPrice(entry, side, lev) {
    entry = Number(entry); lev = Number(lev);
    if (!(lev > 0)) return null;
    return r(side === "long" ? entry * (1 + MAINT_RATE - 1 / lev) : entry * (1 - MAINT_RATE + 1 / lev), 8);
  }
  const liqMovePct = (side, lev) => r((1 / Number(lev) - MAINT_RATE) * 100, 2);
  function upnl(pos, mark) {
    mark = Number(mark);
    if (pos.kind === "spot") return r((mark - pos.entry) * pos.qty);
    return r((mark - pos.entry) * pos.qty * (pos.side === "long" ? 1 : -1));
  }
  const maint = pos => pos.kind !== "perp" ? 0 : r(pos.entry * pos.qty * MAINT_RATE);
  function equity(book, prices) {
    let e = Number(book.cash);
    (book.positions || []).forEach(p => {
      const mk = markPx((prices || {})[p.asset]) || p.entry;
      e += p.kind === "spot" ? p.qty * mk : p.margin + upnl(p, mk);
    });
    return r(e, 8);
  }
  function needPx(prices, asset, side) {
    const p = (prices || {})[asset] || {};
    const px = side === "buy" ? buyPx(p) : sellPx(p);
    return [px > 0 ? px : 0, p];
  }
  function hist(book, rec) {
    rec = Object.assign({ id: book.seq, label: LABEL }, rec);
    book.seq += 1;
    book.history.unshift(rec);
    book.history = book.history.slice(0, 200);
  }
  function preview(book, order, prices) {
    const typ = order.type, asset = String(order.asset || "").toUpperCase();
    if (ASSETS.indexOf(asset) < 0) return { ok: false, error: "bad_asset" };
    if (typ === "spot_buy") {
      const amount = Number(order.amount_usdt || 0);
      if (!(amount > 0)) return { ok: false, error: "bad_amount" };
      const px = needPx(prices, asset, "buy")[0];
      if (!(px > 0)) return { ok: false, error: "no_price" };
      const notional = amount / (1 + TAKER_FEE), fee = r(notional * TAKER_FEE), qty = r(notional / px);
      if (book.cash + 1e-12 < amount) return { ok: false, error: "insufficient", need: amount, cash: book.cash };
      return { ok: true, type: typ, asset, px, qty, fee, notional: r(notional), cash_after: r(book.cash - notional - fee) };
    }
    if (typ === "spot_sell") {
      const held = book.positions.filter(p => p.kind === "spot" && p.asset === asset).reduce((s, p) => s + p.qty, 0);
      const qty = (order.qty == null || order.qty === "" || order.qty === "all") ? held : Number(order.qty || 0);
      if (!(qty > 0) || qty > held + 1e-12) return { ok: false, error: held <= 0 ? "no_position" : "bad_qty", held };
      const px = needPx(prices, asset, "sell")[0];
      if (!(px > 0)) return { ok: false, error: "no_price" };
      const notional = qty * px, fee = r(notional * TAKER_FEE);
      return { ok: true, type: typ, asset, px, qty: r(qty), fee, notional: r(notional), proceeds: r(notional - fee), cash_after: r(book.cash + notional - fee) };
    }
    if (typ === "open") {
      const side = order.side, lev = parseInt(order.leverage || 1, 10), margin = Number(order.margin || 0);
      if (side !== "long" && side !== "short" || LEVERAGES.indexOf(lev) < 0 || !(margin > 0)) return { ok: false, error: "bad_order" };
      const px = needPx(prices, asset, side === "long" ? "buy" : "sell")[0];
      if (!(px > 0)) return { ok: false, error: "no_price" };
      const notional = margin * lev, fee = r(notional * TAKER_FEE), need = margin + fee;
      if (book.cash + 1e-12 < need) return { ok: false, error: "insufficient", need, cash: book.cash };
      const qty = r(notional / px), liq = liqPrice(px, side, lev), move = liqMovePct(side, lev);
      const dir = side === "long" ? "下跌" : "上涨";
      const warning = lev + "倍" + (side === "long" ? "做多" : "做空") + "，价格大约" + dir + " " + move + "% 将触发模拟强平（另扣 0.05% 手续费）。【虚拟模拟，不是真实交易】";
      return { ok: true, type: typ, asset, side, px, qty, fee, margin, leverage: lev, notional: r(notional), liq, warning, cash_after: r(book.cash - need) };
    }
    return { ok: false, error: "bad_type" };
  }
  function applyOrder(book, order, prices, now) {
    const prev = preview(book, order, prices);
    if (!prev.ok) return prev;
    const b = JSON.parse(JSON.stringify(book)), typ = prev.type, asset = prev.asset;
    if (typ === "spot_buy") {
      b.cash = r(b.cash - prev.notional - prev.fee);
      const found = b.positions.find(p => p.kind === "spot" && p.asset === asset);
      if (found) {
        const tot = found.qty * found.entry + prev.notional;
        found.qty = r(found.qty + prev.qty);
        found.entry = found.qty ? r(tot / found.qty) : prev.px;
      } else {
        b.positions.push({ id: "S" + b.seq, kind: "spot", asset, side: "long", qty: prev.qty, entry: prev.px, leverage: 1, margin: 0, opened: now });
      }
      hist(b, { t: now, action: "买入", asset, side: "long", qty: prev.qty, px: prev.px, fee: prev.fee, pnl: null, lev: 1 });
    } else if (typ === "spot_sell") {
      let left = prev.qty;
      b.positions = b.positions.filter(p => {
        if (p.kind !== "spot" || p.asset !== asset || left <= 0) return true;
        const take = Math.min(p.qty, left);
        p.qty = r(p.qty - take); left = r(left - take);
        return p.qty > 1e-12;
      });
      b.cash = r(b.cash + prev.proceeds);
      hist(b, { t: now, action: "卖出", asset, side: "sell", qty: prev.qty, px: prev.px, fee: prev.fee, pnl: null, lev: 1 });
    } else if (typ === "open") {
      b.cash = r(b.cash - prev.margin - prev.fee);
      b.positions.push({ id: "P" + b.seq, kind: "perp", asset, side: prev.side, qty: prev.qty, entry: prev.px, leverage: prev.leverage, margin: prev.margin, liq: prev.liq, opened: now });
      hist(b, { t: now, action: prev.side === "long" ? "开多" : "开空", asset, side: prev.side, qty: prev.qty, px: prev.px, fee: prev.fee, pnl: null, lev: prev.leverage });
    }
    b.label = LABEL;
    prev.book = b;
    return prev;
  }
  function closePosition(book, pid, prices, now, reason) {
    reason = reason || "平仓";
    const b = JSON.parse(JSON.stringify(book));
    const pos = b.positions.find(p => p.id === pid);
    if (!pos) return { ok: false, error: "not_found" };
    const side = (pos.kind === "spot" || pos.side === "long") ? "sell" : "buy";
    const px = needPx(prices, pos.asset, side)[0];
    if (!(px > 0)) return { ok: false, error: "no_price" };
    const fee = r(pos.qty * px * TAKER_FEE);
    let pnl;
    if (pos.kind === "spot") {
      const proceeds = r(pos.qty * px - fee);
      pnl = r(proceeds - pos.qty * pos.entry);
      b.cash = r(b.cash + proceeds);
    } else {
      pnl = upnl(pos, px);
      b.cash = r(b.cash + pos.margin + pnl - fee);
    }
    b.positions = b.positions.filter(p => p.id !== pid);
    hist(b, { t: now, action: reason, asset: pos.asset, side: pos.side, qty: pos.qty, px, fee, pnl, lev: pos.leverage || 1 });
    return { ok: true, book: b, px, fee, pnl };
  }
  function checkLiquidations(book, prices, now) {
    let b = JSON.parse(JSON.stringify(book));
    const closed = [];
    b.positions.slice().forEach(pos => {
      if (pos.kind !== "perp") return;
      const mk = markPx((prices || {})[pos.asset] || {});
      if (!(mk > 0)) return;
      if (pos.margin + upnl(pos, mk) <= maint(pos) + 1e-9) {
        const res = closePosition(b, pos.id, prices, now, "强平");
        if (res.ok) { b = res.book; closed.push(pos.id); }
      }
    });
    return { book: b, closed };
  }
  function resetBook(now) {
    const b = blank();
    hist(b, { t: now, action: "重置", asset: "", side: null, qty: 0, px: 0, fee: 0, pnl: null, lev: null });
    return b;
  }
  function load() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(STORE);
      if (!raw) return blank();
      const b = JSON.parse(raw);
      if (typeof b.cash !== "number" || !Array.isArray(b.positions)) return blank();
      b.label = LABEL;
      return b;
    } catch (e) { return blank(); }
  }
  function save(book) {
    try { if (root.localStorage) root.localStorage.setItem(STORE, JSON.stringify(book)); } catch (e) {}
  }
  function loadPrices() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(PX_STORE);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function savePrices(px) {
    try { if (root.localStorage) root.localStorage.setItem(PX_STORE, JSON.stringify(px)); } catch (e) {}
  }

  const api = { TAKER_FEE, START_CASH, MAINT_RATE, ASSETS, LEVERAGES, LABEL, STORE,
    blank, buyPx, sellPx, markPx, liqPrice, liqMovePct, upnl, equity, preview, applyOrder,
    closePosition, checkLiquidations, resetBook, load, save, loadPrices, savePrices };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QPSim = api;
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
