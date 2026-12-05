/* 虚拟盘引擎 v2（纯计算，无密钥、不下真实单）。【虚拟模拟，不是真实交易】
   现货 + 永续合约（逐仓/全仓），市价/限价、止盈止损、加/减保证金、强平；价格只来自公开行情。
   浏览器挂到 window.QPSim，Node 用 module.exports。 */
(function (root) {
  "use strict";
  const FEE_TAKER = 0.0005, FEE_MAKER = 0.0002, START_CASH = 10000, MAINT_RATE = 0.005;
  const ASSETS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"];
  // OKX 公开数据拿不到时的保底最大杠杆（仅手动虚拟盘；与 S07 策略的 5x 上限无关）
  const DEFAULT_MAX_LEV = { BTC: 100, ETH: 100, SOL: 50, BNB: 50, XRP: 50, DOGE: 50 };
  const HARD_MAX_LEV = 125;
  const LABEL = "【虚拟模拟，不是真实交易】";
  const STORE = "qp_sim_book_v1", PX_STORE = "qp_sim_prices_v1";

  const r = (x, n) => { const p = 10 ** (n == null ? 10 : n); return Math.round((Number(x) + Number.EPSILON) * p) / p; };
  const blank = () => ({ label: LABEL, v: 3, cash: START_CASH, positions: [], orders: [], history: [], seq: 1, seen: 0, marginModes: {} });
  const askOf = p => Number((p && (p.ask || p.last)) || 0);
  const bidOf = p => Number((p && (p.bid || p.last)) || 0);
  function markPx(p) {
    if (!p) return 0;
    if (p.last) return Number(p.last);
    if (p.bid && p.ask) return (Number(p.bid) + Number(p.ask)) / 2;
    return Number(p.bid || p.ask || 0);
  }
  function maxLev(asset, levMap) {
    const m = Number(((levMap || {})[asset]) || DEFAULT_MAX_LEV[asset] || 20);
    return Math.max(1, Math.min(HARD_MAX_LEV, Math.floor(m)));
  }
  function liqPrice(entry, side, lev) {
    entry = Number(entry); lev = Number(lev);
    if (!(lev > 0)) return null;
    return r(side === "long" ? entry * (1 + MAINT_RATE - 1 / lev) : entry * (1 - MAINT_RATE + 1 / lev), 8);
  }
  const liqMovePct = lev => r((1 / Number(lev) - MAINT_RATE) * 100, 2);
  const ADJ_BUFFER = 0.1; // 减少保证金时保留维持保证金的 10% 缓冲
  const isPerp = p => p && p.kind === "perp";
  const isCross = p => isPerp(p) && p.mm === "cross";
  const isIso = p => isPerp(p) && p.mm !== "cross";
  const pairBusy = (book, asset) =>
    (book.positions || []).some(p => isPerp(p) && p.asset === asset) ||
    (book.orders || []).some(o => o.mode === "perp" && o.asset === asset);
  function getMarginMode(book, asset) {
    return ((book.marginModes || {})[asset] === "cross") ? "cross" : "isolated";
  }
  function setMarginMode(book, asset, mode) {
    if (mode !== "cross" && mode !== "isolated") return { ok: false, error: "bad_mode" };
    if (pairBusy(book, asset)) return { ok: false, error: "mode_locked" };
    const b = clone(book);
    b.marginModes = Object.assign({}, b.marginModes || {});
    b.marginModes[asset] = mode;
    return { ok: true, book: b };
  }
  const maintOf = pos => r(MAINT_RATE * Number(pos.qty) * Number(pos.entry), 8);
  /* 逐仓强平：保证金 + 未实现盈亏 = 维持保证金（沿用入场名义金额 × MAINT_RATE） */
  function isolatedLiqPrice(pos) {
    const qty = Number(pos.qty);
    if (!(qty > 0)) return null;
    const delta = (maintOf(pos) - Number(pos.margin)) / qty;
    const liq = pos.side === "long" ? Number(pos.entry) + delta : Number(pos.entry) - delta;
    return liq > 0 ? r(liq, 8) : 0;
  }
  /* 全仓权益 = 可用现金 + 全部全仓保证金 + 其他全仓仓位浮动盈亏（不含本仓） */
  function crossWallet(book, prices, excludeId) {
    let e = Number(book.cash);
    (book.positions || []).forEach(p => {
      if (!isCross(p)) return;
      e += Number(p.margin);
      if (p.id !== excludeId) {
        const mk = markPx((prices || {})[p.asset]) || p.entry;
        e += upnl(p, mk);
      }
    });
    return r(e, 8);
  }
  function crossMaint(book) {
    return r((book.positions || []).filter(isCross).reduce((s, p) => s + maintOf(p), 0), 8);
  }
  function crossLiqPrice(book, pos, prices) {
    const qty = Number(pos.qty);
    if (!(qty > 0) || !isCross(pos)) return null;
    const C = crossWallet(book, prices, pos.id), MM = crossMaint(book);
    const dir = pos.side === "long" ? 1 : -1;
    const mark = Number(pos.entry) + (MM - C) / (dir * qty);
    return mark > 0 ? r(mark, 8) : 0;
  }
  function liqOf(book, pos, prices) {
    if (!isPerp(pos)) return null;
    return isCross(pos) ? crossLiqPrice(book, pos, prices) : isolatedLiqPrice(pos);
  }
  function absorbNegativeCash(b) {
    if (!(b.cash < 0)) return;
    let need = -b.cash;
    const others = (b.positions || []).filter(isCross);
    const total = others.reduce((s, p) => s + Number(p.margin), 0);
    if (total <= 1e-12) { b.cash = 0; return; }
    if (need >= total) { others.forEach(p => { p.margin = 0; }); b.cash = 0; return; }
    others.forEach(p => {
      const take = r(need * (p.margin / total), 8);
      p.margin = r(Math.max(0, p.margin - take), 8);
    });
    b.cash = 0;
  }
  function upnl(pos, mark) {
    mark = Number(mark);
    if (pos.kind === "spot") return r((mark - pos.entry) * pos.qty);
    return r((mark - pos.entry) * pos.qty * (pos.side === "long" ? 1 : -1));
  }
  function roe(pos, mark) {
    if (pos.kind === "perp") return pos.margin > 0 ? r(upnl(pos, mark) / pos.margin * 100, 2) : 0;
    return pos.entry > 0 ? r((mark / pos.entry - 1) * 100, 2) : 0;
  }
  function equity(book, prices) {
    let e = Number(book.cash);
    (book.orders || []).forEach(o => { e += o.reserved || 0; });
    (book.positions || []).forEach(p => {
      const mk = markPx((prices || {})[p.asset]) || p.entry;
      e += p.kind === "spot" ? p.qty * mk : p.margin + upnl(p, mk);
    });
    return r(e, 8);
  }
  const marginUsed = book => r((book.positions || []).filter(p => p.kind === "perp").reduce((s, p) => s + p.margin, 0) +
    (book.orders || []).reduce((s, o) => s + (o.reserved || 0), 0), 8);
  function heldSpot(book, asset) { return (book.positions || []).filter(p => p.kind === "spot" && p.asset === asset).reduce((s, p) => s + p.qty, 0); }
  function reservedSell(book, asset) { return (book.orders || []).filter(o => o.mode === "spot" && o.side === "sell" && o.asset === asset).reduce((s, o) => s + o.qty, 0); }
  const availSell = (book, asset) => Math.max(0, r(heldSpot(book, asset) - reservedSell(book, asset), 12));

  function hist(book, rec) {
    rec = Object.assign({ id: book.seq, label: LABEL }, rec);
    book.seq += 1;
    book.history.unshift(rec);
    book.history = book.history.slice(0, 300);
  }
  const clone = o => JSON.parse(JSON.stringify(o));

  function crosses(order, p) {
    if (order.side === "buy" || order.side === "long") return askOf(p) > 0 && askOf(p) <= order.price;
    return bidOf(p) > 0 && bidOf(p) >= order.price;
  }

  /* 下单预览：不改账本。order = {mode:'spot'|'perp', side:'buy'|'sell'|'long'|'short', type:'market'|'limit',
     asset, qty, price?, leverage?, tp?, sl?} */
  function preview(book, order, prices, levMap) {
    const mode = order.mode, side = order.side, type = order.type || "market", asset = String(order.asset || "").toUpperCase();
    if (ASSETS.indexOf(asset) < 0) return { ok: false, error: "bad_asset" };
    if (mode !== "spot" && mode !== "perp") return { ok: false, error: "bad_order" };
    if (mode === "spot" && side !== "buy" && side !== "sell") return { ok: false, error: "bad_order" };
    if (mode === "perp" && side !== "long" && side !== "short") return { ok: false, error: "bad_order" };
    if (type !== "market" && type !== "limit") return { ok: false, error: "bad_order" };
    const qty = Number(order.qty || 0);
    if (!(qty > 0)) return { ok: false, error: "bad_amount" };
    const p = (prices || {})[asset] || {};
    const isBuy = side === "buy" || side === "long";
    const mkt = isBuy ? askOf(p) : bidOf(p);
    if (!(mkt > 0)) return { ok: false, error: "no_price" };
    let px = mkt, rests = false, feeRate = FEE_TAKER;
    if (type === "limit") {
      const lp = Number(order.price || 0);
      if (!(lp > 0)) return { ok: false, error: "bad_price" };
      const crossNow = isBuy ? lp >= mkt : lp <= mkt;
      if (crossNow) px = mkt; else { px = lp; rests = true; }
    }
    const lev = mode === "perp" ? Math.max(1, parseInt(order.leverage || 1, 10)) : 1;
    if (mode === "perp" && lev > maxLev(asset, levMap)) return { ok: false, error: "lev_too_high", max: maxLev(asset, levMap) };
    const notional = qty * px;
    const fee = r(notional * FEE_TAKER);
    const base = { ok: true, mode, side, type, asset, qty: r(qty), px, rests, leverage: lev, notional: r(notional), fee };
    if (mode === "spot") {
      if (side === "buy") {
        const cost = r(notional + fee);
        if (book.cash + 1e-9 < cost) return { ok: false, error: "insufficient", need: cost, cash: book.cash };
        return Object.assign(base, { cost, margin: 0, reserve: cost, cash_after: r(book.cash - cost), liq: null });
      }
      const av = availSell(book, asset);
      if (qty > av + 1e-12) return { ok: false, error: av <= 0 ? "no_position" : "bad_qty", held: av };
      return Object.assign(base, { cost: 0, margin: 0, reserve: 0, proceeds: r(notional - fee), cash_after: r(book.cash + notional - fee), liq: null });
    }
    const margin = r(notional / lev, 8), need = r(margin + fee, 8);
    if (book.cash + 1e-9 < need) return { ok: false, error: "insufficient", need, cash: book.cash };
    const tp = order.tp ? Number(order.tp) : 0, sl = order.sl ? Number(order.sl) : 0;
    if (tp || sl) {
      if (side === "long" && ((tp && tp <= px) || (sl && sl >= px))) return { ok: false, error: "bad_tpsl" };
      if (side === "short" && ((tp && tp >= px) || (sl && sl <= px))) return { ok: false, error: "bad_tpsl" };
    }
    const mm = (order.mm === "cross" || order.mm === "isolated") ? order.mm : getMarginMode(book, asset);
    if (pairBusy(book, asset) && getMarginMode(book, asset) !== mm) return { ok: false, error: "mode_locked" };
    const fake = { id: "__new", kind: "perp", mm, asset, side, qty: r(qty), entry: px, margin, leverage: lev };
    const b = clone(book);
    b.cash = r(book.cash - margin);
    const found = (b.positions || []).find(p => p.kind === "perp" && p.asset === asset && p.side === side && (p.mm || "isolated") === mm);
    let liqPos = fake;
    if (found) {
      const tot = found.qty * found.entry + qty * px;
      found.qty = r(found.qty + qty, 12);
      found.entry = found.qty ? r(tot / found.qty) : px;
      found.margin = r((found.margin || 0) + margin, 8);
      found.leverage = found.margin ? r((found.qty * found.entry) / found.margin, 4) : lev;
      liqPos = found;
    } else {
      b.positions = (b.positions || []).concat([fake]);
    }
    const liq = mm === "cross" ? crossLiqPrice(b, liqPos, prices) : isolatedLiqPrice(liqPos);
    const move = (liq && px) ? r(Math.abs(liq / px - 1) * 100, 2) : liqMovePct(lev);
    const dir = side === "long" ? "下跌" : "上涨";
    let warning = (mm === "cross" ? "全仓" : "逐仓") + " " + lev + "倍" + (side === "long" ? "做多" : "做空") + "：价格约" + dir + " " + move + "% 将触发模拟强平，预估强平价 " + liq;
    if (lev > 20) warning = "⚠ 高杠杆 " + lev + "x：" + warning;
    return Object.assign(base, { cost: margin, margin, reserve: need, cash_after: r(book.cash - need), liq, move_pct: move, warning, tp: tp || null, sl: sl || null, mm });
  }
  /* 最多还能开/买多少（币数量），用于百分比按钮 */
  function maxQty(book, mode, side, asset, px, lev) {
    px = Number(px);
    if (!(px > 0)) return 0;
    if (mode === "spot" && side === "sell") return availSell(book, asset);
    const rate = mode === "perp" ? (1 / Math.max(1, lev) + FEE_TAKER) : (1 + FEE_TAKER);
    return Math.max(0, Math.floor(book.cash / (px * rate) * 1e8) / 1e8);
  }

  function addPosition(b, o, px, now, feeRate, label) {
    const notional = o.qty * px, fee = r(notional * feeRate);
    if (o.mode === "spot") {
      b.cash = r(b.cash - notional - fee);
      const found = b.positions.find(p => p.kind === "spot" && p.asset === o.asset);
      if (found) {
        const tot = found.qty * found.entry + notional;
        found.qty = r(found.qty + o.qty, 12);
        found.entry = found.qty ? r(tot / found.qty) : px;
      } else {
        b.positions.push({ id: "S" + b.seq, kind: "spot", asset: o.asset, side: "long", qty: r(o.qty, 12), entry: px, leverage: 1, margin: 0, opened: now });
      }
      hist(b, { t: now, action: label || "买入", asset: o.asset, side: "long", qty: o.qty, px, fee, pnl: null, lev: 1 });
      return fee;
    }
    const lev = o.leverage, margin = r(notional / lev, 8);
    const mm = (o.mm === "cross" || o.mm === "isolated") ? o.mm : getMarginMode(b, o.asset);
    b.cash = r(b.cash - margin - fee);
    const found = (b.positions || []).find(p => p.kind === "perp" && p.asset === o.asset && p.side === o.side && (p.mm || "isolated") === mm);
    let pos = found;
    if (found) {
      // 同品种+同方向+同保证金模式：合并为一笔（数量相加，开仓价按数量加权，保证金相加，重算强平价）
      const tot = found.qty * found.entry + notional;
      found.qty = r(found.qty + o.qty, 12);
      found.entry = found.qty ? r(tot / found.qty) : px;
      found.margin = r((found.margin || 0) + margin, 8);
      found.leverage = found.margin ? r((found.qty * found.entry) / found.margin, 4) : lev;
      if (o.tp) found.tp = o.tp;
      if (o.sl) found.sl = o.sl;
    } else {
      pos = { id: "P" + b.seq, kind: "perp", mm, asset: o.asset, side: o.side, qty: r(o.qty, 12), entry: px, leverage: lev, margin,
        tp: o.tp || null, sl: o.sl || null, opened: now };
      b.positions.push(pos);
    }
    pos.liq = liqOf(b, pos, null) || isolatedLiqPrice(pos);
    b.marginModes = Object.assign({}, b.marginModes || {});
    b.marginModes[o.asset] = mm;
    hist(b, { t: now, action: label || (o.side === "long" ? "开多" : "开空"), asset: o.asset, side: o.side, qty: o.qty, px, fee, pnl: null, lev, mm });
    return fee;
  }

  function placeOrder(book, order, prices, now, levMap) {
    const prev = preview(book, order, prices, levMap);
    if (!prev.ok) return prev;
    const b = clone(book);
    const o = { mode: prev.mode, side: prev.side, asset: prev.asset, qty: prev.qty, leverage: prev.leverage, tp: prev.tp, sl: prev.sl, mm: prev.mm };
    if (prev.rests) {
      // 限价挂单：先冻结资金（现货卖出冻结持仓数量），成交时按 maker 费率结算并退差额
      const rec = { id: "O" + b.seq, mode: o.mode, side: o.side, type: "limit", asset: o.asset, qty: o.qty, price: prev.px,
        leverage: o.leverage, tp: o.tp, sl: o.sl, mm: o.mm, reserved: 0, created: now };
      b.seq += 1;
      if (!(o.mode === "spot" && o.side === "sell")) {
        rec.reserved = prev.reserve;
        b.cash = r(b.cash - prev.reserve);
      }
      b.orders.push(rec);
      prev.order = rec;
    } else if (o.mode === "spot" && o.side === "sell") {
      const fee = prev.fee; let left = o.qty;
      b.positions = b.positions.filter(p => {
        if (p.kind !== "spot" || p.asset !== o.asset || left <= 1e-12) return true;
        const take = Math.min(p.qty, left); p.qty = r(p.qty - take, 12); left = r(left - take, 12);
        return p.qty > 1e-12;
      });
      b.cash = r(b.cash + prev.px * o.qty - fee);
      hist(b, { t: now, action: "卖出", asset: o.asset, side: "sell", qty: o.qty, px: prev.px, fee, pnl: null, lev: 1 });
    } else {
      addPosition(b, o, prev.px, now, FEE_TAKER);
    }
    b.label = LABEL;
    prev.book = b;
    return prev;
  }

  function cancelOrder(book, oid, now) {
    const b = clone(book);
    const i = b.orders.findIndex(o => o.id === oid);
    if (i < 0) return { ok: false, error: "not_found" };
    const o = b.orders[i];
    b.cash = r(b.cash + (o.reserved || 0));
    b.orders.splice(i, 1);
    hist(b, { t: now, action: "撤单", asset: o.asset, side: o.side, qty: o.qty, px: o.price, fee: 0, pnl: null, lev: o.leverage || 1 });
    return { ok: true, book: b };
  }
  function cancelAll(book, now) {
    let b = book; const ids = (book.orders || []).map(o => o.id);
    ids.forEach(id => { const x = cancelOrder(b, id, now); if (x.ok) b = x.book; });
    return { ok: true, book: b, n: ids.length };
  }

  /* 内部：以指定价格平掉 pos 的一部分（qty），feeRate 费率，reason 文案 */
  function closeInternal(b, pos, qty, px, feeRate, now, reason, forcePnl) {
    qty = Math.min(qty, pos.qty);
    const frac = qty / pos.qty, fee = forcePnl != null ? 0 : r(qty * px * feeRate);
    let pnl;
    if (pos.kind === "spot") {
      const proceeds = r(qty * px - fee);
      pnl = r(proceeds - qty * pos.entry);
      b.cash = r(b.cash + proceeds);
    } else {
      const m = r(pos.margin * frac, 8);
      pnl = forcePnl != null ? forcePnl : r((px - pos.entry) * qty * (pos.side === "long" ? 1 : -1));
      if (isCross(pos) && forcePnl == null) {
        b.cash = r(b.cash + m + pnl - fee);
        absorbNegativeCash(b);
        pnl = r(pnl - fee);
      } else {
        b.cash = r(b.cash + Math.max(0, m + pnl) - fee);
        pnl = forcePnl != null ? forcePnl : r(pnl - fee);
      }
      pos.margin = r(pos.margin - m, 8);
    }
    pos.qty = r(pos.qty - qty, 12);
    if (pos.qty <= 1e-12) b.positions = b.positions.filter(p => p.id !== pos.id);
    hist(b, { t: now, action: reason, asset: pos.asset, side: pos.side, qty, px, fee, pnl, lev: pos.leverage || 1 });
    return { pnl, fee };
  }

  /* 市价平仓（fraction: 0~1，默认全部） */
  function closePosition(book, pid, prices, now, reason, fraction) {
    reason = reason || "平仓"; fraction = fraction == null ? 1 : Math.max(0, Math.min(1, Number(fraction)));
    const b = clone(book), pos = b.positions.find(p => p.id === pid);
    if (!pos) return { ok: false, error: "not_found" };
    if (!(fraction > 0)) return { ok: false, error: "bad_qty" };
    const p = (prices || {})[pos.asset] || {};
    const px = (pos.kind === "spot" || pos.side === "long") ? bidOf(p) : askOf(p);
    if (!(px > 0)) return { ok: false, error: "no_price" };
    const qty = fraction >= 0.999999 ? pos.qty : pos.qty * fraction;
    const res = closeInternal(b, pos, qty, px, FEE_TAKER, now, fraction >= 0.999999 ? reason : "部分" + reason, null);
    return { ok: true, book: b, px, fee: res.fee, pnl: res.pnl };
  }
  /* 按资产+方向平仓（平仓面板用，FIFO，fraction 0~1） */
  function closeSide(book, asset, side, prices, now, fraction) {
    let b = book, n = 0, pnl = 0;
    book.positions.filter(p => p.kind === "perp" && p.asset === asset && p.side === side).forEach(p => {
      const x = closePosition(b, p.id, prices, now, "平仓", fraction);
      if (x.ok) { b = x.book; n++; pnl += x.pnl; }
    });
    return n ? { ok: true, book: b, n, pnl: r(pnl) } : { ok: false, error: "no_position" };
  }
  function setTpSl(book, pid, tp, sl) {
    const b = clone(book), pos = b.positions.find(p => p.id === pid);
    if (!pos || pos.kind !== "perp") return { ok: false, error: "not_found" };
    tp = tp ? Number(tp) : null; sl = sl ? Number(sl) : null;
    pos.tp = tp; pos.sl = sl;
    return { ok: true, book: b };
  }

  /* 行情更新：限价单成交、止盈止损、强平。prices[asset] = {last,bid,ask}。返回 {book, events} */
  function onPrices(book, prices, now) {
    let b = clone(book); const events = [];
    // 1) 限价单：价格穿过限价，按限价成交（maker 费率）
    b.orders.slice().forEach(o => {
      const p = (prices || {})[o.asset]; if (!p || !crosses(o, p)) return;
      const idx = b.orders.findIndex(x => x.id === o.id); if (idx < 0) return;
      b.orders.splice(idx, 1);
      if (o.mode === "spot" && o.side === "sell") {
        let left = o.qty;
        b.positions = b.positions.filter(pp => {
          if (pp.kind !== "spot" || pp.asset !== o.asset || left <= 1e-12) return true;
          const take = Math.min(pp.qty, left); pp.qty = r(pp.qty - take, 12); left = r(left - take, 12);
          return pp.qty > 1e-12;
        });
        const fee = r(o.qty * o.price * FEE_MAKER);
        b.cash = r(b.cash + o.qty * o.price - fee);
        hist(b, { t: now, action: "限价卖出", asset: o.asset, side: "sell", qty: o.qty, px: o.price, fee, pnl: null, lev: 1 });
      } else {
        b.cash = r(b.cash + (o.reserved || 0));  // 先退回冻结，再按成交重新扣
        addPosition(b, o, o.price, now, FEE_MAKER, o.mode === "spot" ? "限价买入" : (o.side === "long" ? "限价开多" : "限价开空"));
      }
      events.push({ type: "fill", id: o.id, asset: o.asset, side: o.side });
    });
    // 2) 止盈止损（按触发价成交，taker 费率）
    b.positions.slice().forEach(pos => {
      if (pos.kind !== "perp" || !(pos.tp || pos.sl)) return;
      const p = (prices || {})[pos.asset]; if (!p) return;
      const ref = pos.side === "long" ? bidOf(p) : askOf(p); if (!(ref > 0)) return;
      let hit = null;
      if (pos.side === "long") { if (pos.sl && ref <= pos.sl) hit = ["止损", pos.sl]; else if (pos.tp && ref >= pos.tp) hit = ["止盈", pos.tp]; }
      else { if (pos.sl && ref >= pos.sl) hit = ["止损", pos.sl]; else if (pos.tp && ref <= pos.tp) hit = ["止盈", pos.tp]; }
      if (hit) { closeInternal(b, pos, pos.qty, hit[1], FEE_TAKER, now, hit[0], null); events.push({ type: hit[0], id: pos.id, asset: pos.asset }); }
    });
    // 3) 强平：标记价穿过（动态）强平价。逐仓亏光该仓保证金；全仓按该价实现盈亏，不足时从其他全仓保证金吸收。
    let guard = 0;
    while (guard++ < 24) {
      let victim = null, how = null, worst = 0;
      b.positions.forEach(pos => {
        if (!isPerp(pos)) return;
        const mk = markPx((prices || {})[pos.asset]); if (!(mk > 0)) return;
        const liq = liqOf(b, pos, prices);
        pos.liq = liq;
        if (liq == null) return;
        const hit = pos.side === "long" ? (liq <= 0 || mk <= liq) : (liq > 0 && mk >= liq);
        if (!hit) return;
        const dist = liq > 0 ? Math.abs(mk / liq - 1) : 99;
        if (!victim || dist >= worst) { victim = pos; how = liq > 0 ? liq : mk; worst = dist; }
      });
      if (!victim) break;
      if (isCross(victim)) closeInternal(b, victim, victim.qty, how, 0, now, "强平", null);
      else closeInternal(b, victim, victim.qty, how, 0, now, "强平", -victim.margin);
      events.push({ type: "强平", id: victim.id, asset: victim.asset });
    }
    return { book: b, events };
  }
  /* 回放 K 线极值（重新打开 App 时补成交）。candles: [[ts,o,h,l,c],...] 升序；since: 毫秒 */
  function replayCandles(book, asset, candles, since, now) {
    let b = book; const events = [];
    (candles || []).forEach(c => {
      if (Number(c[0]) + 1 < since) return;
      const o = Number(c[1]), h = Number(c[2]), l = Number(c[3]);
      const seq = (Number(c[4]) >= o) ? [l, h] : [h, l];   // 阳线先低后高，阴线先高后低（保守假设）
      seq.forEach(px => {
        const res = onPrices(b, { [asset]: { last: px, bid: px, ask: px } }, now);
        b = res.book; res.events.forEach(e => events.push(e));
      });
    });
    return { book: b, events };
  }
  function maxReduce(pos, mark) {
    const u = upnl(pos, mark);
    const minM = Math.max(0, r(maintOf(pos) * (1 + ADJ_BUFFER) - u, 8));
    return r(Math.max(0, Number(pos.margin) - minM), 8);
  }
  function previewAdjust(book, pid, delta, prices) {
    const pos = (book.positions || []).find(p => p.id === pid);
    if (!pos || !isPerp(pos)) return { ok: false, error: "not_found" };
    if (isCross(pos)) return { ok: false, error: "cross_no_adjust" };
    const mk = markPx((prices || {})[pos.asset]) || pos.entry;
    if (!(mk > 0)) return { ok: false, error: "no_price" };
    const maxAdd = r(Math.max(0, book.cash), 8);
    const maxRed = maxReduce(pos, mk);
    delta = r(Number(delta) || 0, 8);
    const out = { ok: true, maxAdd, maxReduce: maxRed, margin: pos.margin, liq: isolatedLiqPrice(pos), cash: book.cash, mark: mk, maint: maintOf(pos) };
    if (!(delta > 0) && !(delta < 0)) return Object.assign(out, { marginAfter: pos.margin, liqAfter: out.liq, cashAfter: book.cash, delta: 0 });
    if (delta > 0 && delta > maxAdd + 1e-9) return { ok: false, error: "insufficient", need: delta, cash: book.cash, maxAdd, maxReduce: maxRed };
    if (delta < 0 && -delta > maxRed + 1e-9) return { ok: false, error: "margin_floor", maxReduce: maxRed, maxAdd };
    const marginAfter = r(pos.margin + delta, 8);
    const liqAfter = isolatedLiqPrice(Object.assign({}, pos, { margin: marginAfter }));
    if (delta < 0) {
      const hit = pos.side === "long" ? mk <= liqAfter : (liqAfter > 0 && mk >= liqAfter);
      if (hit) return { ok: false, error: "margin_floor", maxReduce: maxRed, maxAdd };
    }
    return Object.assign(out, { ok: true, marginAfter, liqAfter, cashAfter: r(book.cash - delta, 8), delta });
  }
  function adjustMargin(book, pid, delta, prices, now) {
    const prev = previewAdjust(book, pid, delta, prices);
    if (!prev.ok) return prev;
    if (!(Math.abs(prev.delta) > 1e-12)) return { ok: false, error: "bad_amount", maxAdd: prev.maxAdd, maxReduce: prev.maxReduce };
    const b = clone(book);
    const pos = b.positions.find(p => p.id === pid);
    pos.margin = prev.marginAfter;
    pos.liq = prev.liqAfter;
    b.cash = prev.cashAfter;
    hist(b, { t: now, action: prev.delta > 0 ? "增加保证金" : "减少保证金", asset: pos.asset, side: pos.side, qty: Math.abs(prev.delta), px: prev.liqAfter, fee: 0, pnl: null, lev: pos.leverage, mm: "isolated" });
    return Object.assign(prev, { ok: true, book: b });
  }
  function resetBook(now) {
    const b = blank();
    hist(b, { t: now, action: "重置", asset: "", side: null, qty: 0, px: 0, fee: 0, pnl: null, lev: null });
    return b;
  }
  /* 旧账本无损迁移：已有仓位一律视为逐仓，不丢仓、不加杠杆。 */
  function migrate(b) {
    if (!b || typeof b.cash !== "number" || !Array.isArray(b.positions)) return blank();
    if (!Array.isArray(b.orders)) b.orders = [];
    if (!Array.isArray(b.history)) b.history = [];
    if (!b.marginModes || typeof b.marginModes !== "object") b.marginModes = {};
    const keep = [];
    const seen = {};
    b.positions.forEach(p => {
      if (p.tp === undefined) p.tp = null;
      if (p.sl === undefined) p.sl = null;
      if (!isPerp(p)) { keep.push(p); return; }
      if (p.mm !== "cross") p.mm = "isolated";
      if (!b.marginModes[p.asset]) b.marginModes[p.asset] = p.mm;
      const k = p.asset + "|" + p.side + "|" + p.mm;
      if (!seen[k]) { seen[k] = p; keep.push(p); return; }
      const f = seen[k];
      const tot = f.qty * f.entry + p.qty * p.entry;
      f.qty = r(f.qty + p.qty, 12);
      f.entry = f.qty ? r(tot / f.qty) : f.entry;
      f.margin = r((f.margin || 0) + (p.margin || 0), 8);
      f.leverage = f.margin ? r((f.qty * f.entry) / f.margin, 4) : f.leverage;
      if (!f.tp && p.tp) f.tp = p.tp;
      if (!f.sl && p.sl) f.sl = p.sl;
      if (p.opened && (!f.opened || p.opened < f.opened)) f.opened = p.opened;
    });
    b.positions = keep;
    b.positions.forEach(p => { if (isPerp(p) && p.mm === "isolated") p.liq = isolatedLiqPrice(p); });
    b.orders.forEach(o => { if (o.mode === "perp" && o.mm !== "cross") o.mm = "isolated"; });
    b.v = 3; b.label = LABEL; if (!b.seq) b.seq = b.history.length + b.positions.length + 1; if (!b.seen) b.seen = 0;
    return b;
  }
  function load() {
    try {
      const raw = root.localStorage && root.localStorage.getItem(STORE);
      return raw ? migrate(JSON.parse(raw)) : blank();
    } catch (e) { return blank(); }
  }
  function save(book) { try { if (root.localStorage) root.localStorage.setItem(STORE, JSON.stringify(book)); } catch (e) {} }
  function loadPrices() { try { const raw = root.localStorage && root.localStorage.getItem(PX_STORE); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }
  function savePrices(px) { try { if (root.localStorage) root.localStorage.setItem(PX_STORE, JSON.stringify(px)); } catch (e) {} }

  const api = { FEE_TAKER, FEE_MAKER, START_CASH, MAINT_RATE, ADJ_BUFFER, ASSETS, DEFAULT_MAX_LEV, HARD_MAX_LEV, LABEL, STORE,
    blank, askOf, bidOf, markPx, maxLev, liqPrice, liqMovePct, isolatedLiqPrice, crossLiqPrice, liqOf, maintOf,
    getMarginMode, setMarginMode, pairBusy, isCross, isIso, upnl, roe, equity, marginUsed, heldSpot, availSell,
    preview, maxQty, placeOrder, cancelOrder, cancelAll, closePosition, closeSide, setTpSl, onPrices, replayCandles,
    previewAdjust, adjustMargin, resetBook, migrate, load, save, loadPrices, savePrices };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QPSim = api;
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
