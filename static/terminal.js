/* 交易终端（MT5 思路，【模拟盘】）：一个入口，多个平台账户。
   简单优先：接入 = 粘贴一次 Key；下单方式 = 一个三档开关；加品种 = 搜索 + 点 +，规格自动填。 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const MODES = [["auto", "自动"], ["semi", "半自动"], ["manual", "手动"]];
  const MODE_TXT = {
    auto: "系统信号直接下单（仅模拟盘）。",
    semi: "系统出信号，你在这里点「确认」才下单。",
    manual: "系统只提示，不下单；你自己手动下。"
  };
  const SRC = { system: "系统", manual: "手动", adopted: "已接管", external: "手动" };
  let on = false, view = null, onBack = null, accts = [], vault = false, acct = null, watch = [], pf = null, mk = null, results = null, q = "", busy = false, msg = "", timer = null, usd = 100;
  const SHORT = { okx: "OKX", bitget: "Bitget", binance: "Binance", alpaca: "美股" };
  const isUS = () => !!cur() && cur().venue === "alpaca";

  const tok = () => (window.QPApp && window.QPApp.token && window.QPApp.token()) || "";
  async function api(path, body) {
    const o = { headers: { Authorization: "Bearer " + tok() } };
    if (body !== undefined) { o.method = "POST"; o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
    try { const r = await fetch("/api/t" + path, o); const j = await r.json().catch(() => ({})); return Object.assign({ _s: r.status }, j); }
    catch (e) { return { _s: 0, error: "network" }; }
  }
  const cur = () => accts.find(a => a.id === acct);
  function toast(t) { const el = $("#toast"); if (!el) return; el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, 3000); }
  const fx = (v, d) => (v == null || isNaN(v)) ? "--" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d == null ? 2 : d });

  async function loadAll() {
    const a = await api("/accounts");
    if (a._s === 401) { return; }
    accts = a.accounts || []; vault = !!a.vault;
    if (!acct && accts.length) acct = accts[0].id;
    await loadAcct(); paint();
  }
  async function loadAcct() {
    if (!acct) return;
    const [w, p, m] = await Promise.all([api("/watch?account=" + acct), api("/portfolio?account=" + acct), isUS() ? api("/market?account=" + acct) : Promise.resolve(null)]);
    watch = w.items || []; pf = p._s === 200 ? p : null; mk = m && m._s === 200 ? m : null;
  }

  function connectCard(a) {
    if (a.connected) return `<div class="card"><div class="row"><span><b>${esc(a.label)}</b> <span class="tag ok">已连接 ✓</span></span><button class="tm-lnk" data-act="disc">断开</button></div>
      <div class="mut small">只用「交易」权限，没有提现、划转功能。</div></div>`;
    return `<div class="card"><h3>${esc(a.label)} · 未连接</h3>
      <div class="mut small" style="line-height:1.55">粘贴一次模拟盘 API Key 就行。创建 Key 时只勾「交易」，<b class="gold">不要勾「提现」</b>。我们会检查，有提现权限的 Key 会被拒绝。</div>
      <button class="tm-btn" data-act="conn" style="margin-top:10px">粘贴 Key 连接</button></div>`;
  }
  function modeCard(a) {
    return `<div class="card"><h3>下单方式 <span class="tag warn">模拟盘</span></h3>
      <div class="seg" id="tm-mode">${MODES.map(m => `<button type="button" data-mode="${m[0]}" class="${a.mode === m[0] ? "on" : ""}">${m[1]}</button>`).join("")}</div>
      <div class="mut small">${MODE_TXT[a.mode]}</div>
      <button class="tm-kill ${a.kill ? "on" : ""}" data-act="kill">${a.kill ? "已急停 · 点这里恢复" : "紧急停止（系统单全部停下）"}</button></div>`;
  }
  function pendingCard() {
    const ps = (pf && pf.pending) || [];
    if (!ps.length) return "";
    return `<div class="card"><h3>等你确认 <span class="tag warn">${ps.length}</span></h3>${ps.map(p => `<div class="row"><span>${p.req.side === "buy" ? "买入" : "卖出"} <b>${esc(p.req.symbol)}</b> ${esc(p.req.size)}<div class="mut small">系统信号 · ${esc(p.strategy)}</div></span>
      <span><button class="tm-sm ok" data-act="cf" data-id="${esc(p.id)}">确认</button> <button class="tm-sm" data-act="dm" data-id="${esc(p.id)}">忽略</button></span></div>`).join("")}</div>`;
  }
  function posCard(a) {
    if (!a.connected) return "";
    const bal = ((pf && pf.balances) || [])[0], ps = (pf && pf.positions) || [];
    return `<div class="card"><h3>模拟盘资金与持仓</h3>
      ${bal ? `<div class="row"><span class="mut">权益</span><b>${fx(bal.equity)} ${esc(bal.ccy)}</b></div><div class="row"><span class="mut">可用</span><span>${fx(bal.available)}</span></div>` : `<div class="mut small">读取中…</div>`}
      ${ps.length ? ps.map(p => `<div class="row"><span><b>${esc(p.symbol)}</b> ${p.side === "long" ? "多" : "空"} <span class="tag ${p.detached ? "warn" : ""}">${p.detached ? "已交还人工" : esc(SRC[p.source] || "手动")}</span>
        <div class="mut small">${fx(p.size, 4)} @ ${fx(p.entry, 4)}</div></span><span>${p.detached ? `<button class="tm-sm" data-act="hb" data-key="${esc(p.symbol + "|" + p.side)}">交回系统</button>` : `<b class="${p.upl >= 0 ? "up" : "dn"}">${fx(p.upl)}</b>`}</span></div>`).join("") : `<div class="mut small" style="margin-top:6px">暂无持仓</div>`}</div>`;
  }
  function specLine(s) {
    if (s.kind === "stock") return `${esc(s.exchange || "")} · ${s.fractional ? "支持碎股" : "只能买整股"} · 最小 $1`;
    return `最小 ${esc(s.min_size)} · 步长 ${esc(s.lot)} · 报价 ${esc(s.tick)}` + (s.max_leverage ? ` · 最高 ${s.max_leverage}x` : "") + ` · ${esc(s.sessions || "")}`; }
  function watchCard() {
    const rows = watch.map(s => {
      const px = s.last == null ? "--" : (s.kind === "stock" ? "$" : "") + fx(s.last, s.last < 1 ? 5 : 2);
      return `<div class="row" data-act="sym" data-key="${esc(s.key)}"><span><b>${esc(s.symbol)}</b> <span class="tag">${s.kind === "swap" ? "永续" : s.kind === "stock" ? "美股" : "现货"}</span>${s.name ? `<div class="mut small">${esc(s.name)}</div>` : ""}<div class="mut small">${specLine(s)}</div></span><b>${px}</b></div>`;
    }).join("");
    return `<div class="card"><h3>市场观察 <span class="mut small">（${watch.length}）</span></h3>${watch.length ? rows : `<div class="mut small">还没有品种。在下面搜索，点「+」就加进来。</div>`}</div>`;
  }
  function marketCard() {
    if (!isUS()) return "";
    if (!mk) return `<div class="card"><div class="mut small">读取美股时段…</div></div>`;
    const cls = mk.session === "regular" ? "ok" : mk.session === "closed" ? "no" : "warn";
    const tip = mk.session === "regular" ? "可以市价或限价下单，支持碎股。" : mk.session === "closed" ? "休市中：下的单会排队，开盘后才成交。" : "盘前盘后：只能下限价单，而且要整股。";
    return `<div class="card"><div class="row"><span><b>美股时段</b> <span class="tag ${cls}">${esc(mk.session_label || "")}</span>${mk.detail ? ` <span class="mut small">${esc(mk.detail)}</span>` : ""}</span><span class="mut small">${esc(mk.et || "")}</span></div>
      <div class="mut small" style="line-height:1.5">${tip}<br>${esc(mk.sessions || "")}</div></div>`;
  }
  function searchCard(a) {
    let body;
    if (results == null) body = `<div class="mut small" style="padding:8px 0">${isUS() ? "输入股票代码或公司名，比如 AAPL、NVDA、tesla。" : "输入币名，比如 BTC、SOL、DOGE。"}</div>`;
    else if (!results.length) body = `<div class="mut small" style="padding:8px 0">没找到。</div>`;
    else body = results.map(s => `<div class="row"><span><b>${esc(s.symbol)}</b> <span class="tag">${s.kind === "swap" ? "永续" : s.kind === "stock" ? "美股" : "现货"}</span>${s.name ? `<div class="mut small">${esc(s.name)}</div>` : ""}<div class="mut small">${specLine(s)}</div></span>
      ${s.added ? `<span class="tag ok">已添加</span>` : `<button class="tm-plus" data-act="add" data-kind="${esc(s.kind)}" data-sym="${esc(s.symbol)}" aria-label="添加">+</button>`}</div>`).join("");
    return `<div class="card"><h3>添加品种</h3><input id="tm-q" class="tm-in" type="search" placeholder="${isUS() ? "搜索美股，如 AAPL" : "搜索币，如 BTC"}" value="${esc(q)}" autocomplete="off" autocapitalize="characters">${body}</div>`;
  }

  function paint() {
    if (!view) return;
    const a = cur();
    const y = view.scrollTop, focus = document.activeElement && document.activeElement.id === "tm-q";
    view.innerHTML = `<div id="tm"><div class="tm-top"><button class="tm-lnk" data-act="back">‹ 返回</button><b>交易终端</b><span class="tag warn">【模拟盘】</span></div>
      <div class="seg" id="tm-acct">${accts.map(x => `<button type="button" data-acct="${esc(x.id)}" class="${x.id === acct ? "on" : ""}">${esc(SHORT[x.venue] || x.label)}</button>`).join("")}</div>
      ${a ? connectCard(a) + marketCard() + modeCard(a) + pendingCard() + posCard(a) + watchCard() + searchCard(a) : `<div class="card mut">加载中…</div>`}
      <div class="mut small" style="padding:4px 2px 18px;line-height:1.5">${esc(msg)}仅模拟盘/纸上交易，不是真实交易；仅供参考，不构成投资建议。</div></div>`;
    view.scrollTop = y;
    if (focus) { const i = $("#tm-q"); if (i) { i.focus(); const n = i.value.length; try { i.setSelectionRange(n, n); } catch (e) {} } }
  }

  function sheet(html) { const sh = $("#sheet"), bx = $("#sheetbox"); bx.innerHTML = html; sh.hidden = false; sh.onclick = e => { if (e.target === sh) sh.hidden = true; }; }
  const closeSheet = () => { $("#sheet").hidden = true; };

  const HELP = {
    okx: "在 OKX「模拟盘」里创建 API Key，只勾「交易」，不要勾「提现」。",
    bitget: "在 Bitget「模拟盘」里创建 Demo API Key，只勾交易，不要勾提现。",
    binance: "在 demo.binance.com 的 API 管理里创建 Key，只勾读取和期货交易，不要勾「提现」。",
    alpaca: "在 Alpaca 控制台的 Paper Trading 页面生成 Key（只能下纸上交易单，没有提现功能）。"
  };
  function connectSheet() {
    const a = cur(); if (!a) return;
    const pass = a.venue === "okx" || a.venue === "bitget";
    const ask = a.venue === "bitget" || a.venue === "binance";      // 平台不告诉我们有没有提现权限：开始就请客户确认，一步到位
    const kl = a.venue === "alpaca" ? ["Key ID", "Secret Key"] : ["API Key", "Secret"];
    sheet(`<h4>连接 ${esc(a.label)}</h4>
      <p class="mut" style="font-size:13px">${esc(HELP[a.venue] || "")}</p>
      <input id="tc-k" class="tm-in" placeholder="${kl[0]}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <input id="tc-s" class="tm-in" placeholder="${kl[1]}" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
      ${pass ? `<input id="tc-p" class="tm-in" placeholder="Passphrase（口令）" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">` : ""}
      ${ask ? `<label class="tm-lbl"><input type="checkbox" id="tc-c"> 我确认创建 Key 时没有勾选「提现」</label>` : ""}
      <div id="tc-res" class="small" style="margin:8px 0;line-height:1.6"></div>
      <button class="tm-btn" id="tc-go">检查并连接</button>`);
    $("#tc-go").onclick = async () => {
      const b = $("#tc-go"); b.disabled = true; b.textContent = "检查中…";
      const r = await api("/connect", { account: acct, key: $("#tc-k").value, secret: $("#tc-s").value, passphrase: $("#tc-p") ? $("#tc-p").value : "", confirm_no_withdraw: !!($("#tc-c") && $("#tc-c").checked) });
      $("#tc-s").value = "";
      b.disabled = false; b.textContent = "检查并连接";
      const out = $("#tc-res");
      if (r._s === 403) { out.innerHTML = `<span class="dn">试用版只读，连接需要主人码。</span>`; return; }
      if (r.error === "vault_unavailable") { out.innerHTML = `<span class="gold">服务器还没开通密钥保险箱，暂时不能保存 Key（不会保存任何东西）。</span>`; return; }
      if (r.error) { out.innerHTML = `<span class="dn">${esc(r.message || "检查没通过")}</span>`; return; }
      const lines = [`${r.can_trade ? "✓" : "?"} 交易权限`, `${r.can_withdraw === false ? "✓ 没有提现权限" : r.can_withdraw ? "✗ 带提现权限（已拒绝）" : "? 请确认没有勾选提现"}`, `${r.ip_bound ? "✓ 已绑定 IP" : "· 建议绑定 IP 白名单"}`];
      out.innerHTML = lines.map(l => `<div class="${l.startsWith("✗") ? "dn" : l.startsWith("✓") ? "up" : "mut"}">${esc(l)}</div>`).join("") + (r.notes || []).map(n => `<div class="mut">${esc(n)}</div>`).join("");
      if (r.saved) { toast("已连接"); closeSheet(); await loadAll(); }
      else if (r.needs_confirm && !$("#tc-c")) { b.insertAdjacentHTML("beforebegin", `<label class="tm-lbl"><input type="checkbox" id="tc-c"> 我确认创建 Key 时没有勾选「提现」</label>`); }
    };
  }

  async function sendOrder(s, body, okText) {
    const r = await api("/order", Object.assign({ account: acct, kind: s.kind, symbol: s.symbol, type: "market" }, body));
    closeSheet(); toast(r.status === "placed" ? (r.message || okText) : (r.message || "没成功")); await loadAcct(); paint();
  }
  function symSheet(key) {
    const s = watch.find(x => x.key === key), a = cur(); if (!s) return;
    const stock = s.kind === "stock";
    const specRows = stock
      ? `<div class="row"><span class="mut">公司</span><b style="text-align:right">${esc(s.name || s.symbol)}</b></div><div class="row"><span class="mut">交易所</span><b>${esc(s.exchange || "")}</b></div>
         <div class="row"><span class="mut">碎股</span><b>${s.fractional ? "支持（最小 $1）" : "不支持，只能买整股"}</b></div><div class="row"><span class="mut">时段</span><b style="text-align:right;font-size:12px">${esc(s.sessions || "")}</b></div>`
      : `<div class="row"><span class="mut">最小下单</span><b>${esc(s.min_size)}</b></div><div class="row"><span class="mut">步长</span><b>${esc(s.lot)}</b></div>
         <div class="row"><span class="mut">报价精度</span><b>${esc(s.tick)}</b></div>${s.contract_value && s.contract_value !== "1" ? `<div class="row"><span class="mut">每张合约</span><b>${esc(s.contract_value)} ${esc(s.base)}</b></div>` : ""}
         ${s.max_leverage ? `<div class="row"><span class="mut">最高杠杆</span><b>${s.max_leverage}x</b></div>` : ""}<div class="row"><span class="mut">交易时段</span><b>${esc(s.sessions || "7x24")}</b></div>`;
    let act = "";
    if (a && a.connected && stock) {
      act = `<div class="mut small" style="margin:10px 0 6px">买入金额（美元，自动换算成股数）· 市价</div>
        <div class="seg" id="ts-usd">${[50, 100, 500].map(v => `<button type="button" data-usd="${v}" class="${usd === v ? "on" : ""}">$${v}</button>`).join("")}</div>
        <div class="seg"><button class="tm-buy" data-buy="1">买入</button><button class="tm-sell" data-close="1">卖出（整仓平掉）</button></div>`;
    } else if (a && a.connected) {
      act = `<div class="mut small" style="margin:10px 0 6px">手动下单 · 数量 ${esc(s.min_size)}（最小量）· 市价</div>
        <div class="seg"><button class="tm-buy" data-side="buy">买入 / 做多</button><button class="tm-sell" data-side="sell">卖出 / 做空</button></div>`;
    } else act = `<div class="mut small" style="margin:10px 0">连接 Key 后可手动下单。</div>`;
    sheet(`<h4>${esc(s.symbol)} <span class="tag">${s.kind === "swap" ? "永续" : stock ? "美股" : "现货"}</span></h4>${specRows}${act}
      <button class="tm-lnk" id="ts-rm" style="margin-top:6px">从观察列表移除</button>`);
    $("#ts-rm").onclick = async () => { await api("/watch/remove", { account: acct, key: s.key }); closeSheet(); await loadAcct(); paint(); };
    document.querySelectorAll("#ts-usd [data-usd]").forEach(b => b.onclick = () => { usd = Number(b.dataset.usd); document.querySelectorAll("#ts-usd button").forEach(x => x.classList.toggle("on", x === b)); });
    const buy = $("#sheetbox [data-buy]"); if (buy) buy.onclick = () => { buy.disabled = true; sendOrder(s, { side: "buy", usd }, "模拟盘下单成功（手动）"); };
    const cl = $("#sheetbox [data-close]"); if (cl) cl.onclick = () => { cl.disabled = true; sendOrder(s, { close: true }, "已提交平仓（模拟盘）"); };
    document.querySelectorAll("#sheetbox [data-side]").forEach(b => b.onclick = () => { b.disabled = true; sendOrder(s, { side: b.dataset.side, size: s.min_size }, "模拟盘下单成功（手动）"); });
  }

  let sTimer = null;
  async function doSearch() {
    if (!q.trim()) { results = null; paint(); return; }
    const r = await api("/search?account=" + acct + "&q=" + encodeURIComponent(q.trim()));
    results = r.results || []; if (r.error) { results = []; msg = (r.message || "搜索失败") + " · "; } else msg = ""; paint();
  }

  async function onClick(e) {
    const t = e.target.closest("[data-act],[data-mode],[data-acct]"); if (!t || !view.contains(t)) return;
    const d = t.dataset;
    if (d.acct) { acct = d.acct; results = null; q = ""; await loadAcct(); paint(); return; }
    if (d.mode) { const r = await api("/mode", { account: acct, mode: d.mode }); if (r._s === 403) toast("试用版只读，切换需要主人码"); else { cur().mode = d.mode; toast("已切换：" + (MODES.find(m => m[0] === d.mode) || [])[1]); } paint(); return; }
    switch (d.act) {
      case "back": stop(); onBack && onBack(); break;
      case "conn": connectSheet(); break;
      case "disc": await api("/disconnect", { account: acct }); await loadAll(); break;
      case "kill": { const a = cur(); const r = await api("/kill", { account: acct, on: !a.kill }); if (r._s === 403) toast("试用版只读"); else { a.kill = !a.kill; toast(a.kill ? "已急停" : "已恢复"); await loadAcct(); } paint(); break; }
      case "cf": { const r = await api("/pending/confirm", { id: d.id }); toast(r.status === "placed" ? "已下单（模拟盘）" : (r.message || "没成功")); await loadAcct(); paint(); break; }
      case "dm": await api("/pending/dismiss", { id: d.id }); await loadAcct(); paint(); break;
      case "hb": await api("/handback", { account: acct, key: d.key }); await loadAcct(); paint(); break;
      case "add": { t.disabled = true; const r = await api("/watch/add", { account: acct, kind: d.kind, symbol: d.sym }); if (r._s === 403) toast("试用版只读，添加需要主人码"); else if (r.ok) toast("已添加，规格已自动填好"); else toast(r.message || "添加失败"); await loadAcct(); const x = (results || []).find(s => s.symbol === d.sym && s.kind === d.kind); if (x && r.ok) x.added = true; paint(); break; }
      case "sym": symSheet(d.key); break;
    }
  }
  function onInput(e) { if (e.target.id !== "tm-q") return; q = e.target.value; clearTimeout(sTimer); sTimer = setTimeout(doSearch, 350); }
  function stop() { on = false; const bn = $(".banner"); if (bn && bn.dataset.o) bn.textContent = bn.dataset.o; clearInterval(timer); timer = null; if (view) { view.removeEventListener("click", onClick); view.removeEventListener("input", onInput); } closeSheet(); }

  window.QPTerm = {
    show(v, back) {
      stop(); on = true; view = v; onBack = back; msg = "";
      const bn = $(".banner"); if (bn) { bn.dataset.o = bn.dataset.o || bn.textContent; bn.textContent = "【模拟盘（交易所 Demo），不是真实交易】"; }
      view.addEventListener("click", onClick); view.addEventListener("input", onInput);
      paint(); loadAll();
      timer = setInterval(async () => { if (document.hidden || $("#sheet").hidden === false) return; await loadAcct(); paint(); }, 15000);
    },
    stop,
    active() { return on; }
  };
})();
