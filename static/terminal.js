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
  let on = false, view = null, onBack = null, accts = [], vault = false, acct = null, watch = [], pf = null, results = null, q = "", kind = "crypto", busy = false, msg = "", timer = null;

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
    const [w, p] = await Promise.all([api("/watch?account=" + acct), api("/portfolio?account=" + acct)]);
    watch = w.items || []; pf = p._s === 200 ? p : null;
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
  function specLine(s) { return `最小 ${esc(s.min_size)} · 步长 ${esc(s.lot)} · 报价 ${esc(s.tick)}` + (s.max_leverage ? ` · 最高 ${s.max_leverage}x` : "") + ` · ${esc(s.sessions || "")}`; }
  function watchCard() {
    return `<div class="card"><h3>市场观察 <span class="mut small">（${watch.length}）</span></h3>${watch.length ? watch.map(s => `<div class="row" data-act="sym" data-key="${esc(s.key)}"><span><b>${esc(s.symbol)}</b> <span class="tag">${s.kind === "swap" ? "永续" : "现货"}</span><div class="mut small">${specLine(s)}</div></span><b>${fx(s.last, s.last < 1 ? 5 : 2)}</b></div>`).join("") : `<div class="mut small">还没有品种。在下面搜索，点「+」就加进来。</div>`}</div>`;
  }
  function searchCard(a) {
    let body;
    if (kind === "stock") body = `<div class="mut small" style="padding:10px 0">股票功能准备中，暂未开放。开放后同样是：搜索 → 点 + 。</div>`;
    else if (results == null) body = `<div class="mut small" style="padding:8px 0">输入币名，比如 BTC、SOL、DOGE。</div>`;
    else if (!results.length) body = `<div class="mut small" style="padding:8px 0">没找到。</div>`;
    else body = results.map(s => `<div class="row"><span><b>${esc(s.symbol)}</b> <span class="tag">${s.kind === "swap" ? "永续" : "现货"}</span><div class="mut small">${specLine(s)}</div></span>
      ${s.added ? `<span class="tag ok">已添加</span>` : `<button class="tm-plus" data-act="add" data-kind="${esc(s.kind)}" data-sym="${esc(s.symbol)}" aria-label="添加">+</button>`}</div>`).join("");
    return `<div class="card"><h3>添加品种</h3><div class="seg"><button type="button" data-kind="crypto" class="${kind === "crypto" ? "on" : ""}">加密货币</button><button type="button" data-kind="stock" class="${kind === "stock" ? "on" : ""}">股票</button></div>
      ${kind === "crypto" ? `<input id="tm-q" class="tm-in" type="search" placeholder="搜索币，如 BTC" value="${esc(q)}" autocomplete="off" autocapitalize="characters">` : ""}${body}</div>`;
  }

  function paint() {
    if (!view) return;
    const a = cur();
    const y = view.scrollTop, focus = document.activeElement && document.activeElement.id === "tm-q";
    view.innerHTML = `<div id="tm"><div class="tm-top"><button class="tm-lnk" data-act="back">‹ 返回</button><b>交易终端</b><span class="tag warn">【模拟盘】</span></div>
      <div class="seg" id="tm-acct">${accts.map(x => `<button type="button" data-acct="${esc(x.id)}" class="${x.id === acct ? "on" : ""}">${esc(x.label)}</button>`).join("")}</div>
      ${a ? connectCard(a) + modeCard(a) + pendingCard() + posCard(a) + watchCard() + searchCard(a) : `<div class="card mut">加载中…</div>`}
      <div class="mut small" style="padding:4px 2px 18px;line-height:1.5">${esc(msg)}仅模拟盘，不是真实交易；仅供参考，不构成投资建议。</div></div>`;
    view.scrollTop = y;
    if (focus) { const i = $("#tm-q"); if (i) { i.focus(); const n = i.value.length; try { i.setSelectionRange(n, n); } catch (e) {} } }
  }

  function sheet(html) { const sh = $("#sheet"), bx = $("#sheetbox"); bx.innerHTML = html; sh.hidden = false; sh.onclick = e => { if (e.target === sh) sh.hidden = true; }; }
  const closeSheet = () => { $("#sheet").hidden = true; };

  function connectSheet(extra) {
    const a = cur(); if (!a) return;
    sheet(`<h4>连接 ${esc(a.label)}</h4>
      <p class="mut" style="font-size:13px">粘贴 <b>模拟盘（Demo）</b> API Key。只勾「交易」，不要勾「提现」。</p>
      <input id="tc-k" class="tm-in" placeholder="API Key" autocomplete="off" autocapitalize="off" spellcheck="false">
      <input id="tc-s" class="tm-in" placeholder="Secret" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
      <input id="tc-p" class="tm-in" placeholder="Passphrase（口令）" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
      ${extra ? `<div class="tm-chk">${extra}</div>` : ""}
      ${extra ? `<label class="tm-lbl"><input type="checkbox" id="tc-c"> 我确认创建 Key 时没有勾选「提现」</label>` : ""}
      <div id="tc-res" class="small" style="margin:8px 0;line-height:1.6"></div>
      <button class="tm-btn" id="tc-go">检查并连接</button>`);
    $("#tc-go").onclick = async () => {
      const b = $("#tc-go"); b.disabled = true; b.textContent = "检查中…";
      const r = await api("/connect", { account: acct, key: $("#tc-k").value, secret: $("#tc-s").value, passphrase: $("#tc-p").value, confirm_no_withdraw: !!($("#tc-c") && $("#tc-c").checked) });
      $("#tc-s").value = "";
      b.disabled = false; b.textContent = "检查并连接";
      const out = $("#tc-res");
      if (r._s === 403) { out.innerHTML = `<span class="dn">试用版只读，连接需要主人码。</span>`; return; }
      if (r.error === "vault_unavailable") { out.innerHTML = `<span class="gold">服务器还没开通密钥保险箱，暂时不能保存 Key（不会保存任何东西）。</span>`; return; }
      if (r.error) { out.innerHTML = `<span class="dn">${esc(r.message || "检查没通过")}</span>`; return; }
      const lines = [`${r.can_trade ? "✓" : "?"} 交易权限`, `${r.can_withdraw === false ? "✓ 没有提现权限" : r.can_withdraw ? "✗ 带提现权限（已拒绝）" : "? 平台没告诉我们提现权限，请确认"}`, `${r.ip_bound ? "✓ 已绑定 IP" : "· 建议绑定 IP 白名单"}`];
      out.innerHTML = lines.map(l => `<div class="${l.startsWith("✗") ? "dn" : l.startsWith("✓") ? "up" : "mut"}">${esc(l)}</div>`).join("") + (r.notes || []).map(n => `<div class="mut">${esc(n)}</div>`).join("");
      if (r.saved) { toast("已连接"); closeSheet(); await loadAll(); }
      else if (r.needs_confirm) { connectSheetKeep(r); }
    };
  }
  function connectSheetKeep(r) { if (!$("#tc-c")) { const g = $("#tc-go"); g.insertAdjacentHTML("beforebegin", `<label class="tm-lbl"><input type="checkbox" id="tc-c"> 我确认创建 Key 时没有勾选「提现」</label>`); } }

  function symSheet(key) {
    const s = watch.find(x => x.key === key), a = cur(); if (!s) return;
    sheet(`<h4>${esc(s.symbol)} <span class="tag">${s.kind === "swap" ? "永续" : "现货"}</span></h4>
      <div class="row"><span class="mut">最小下单</span><b>${esc(s.min_size)}</b></div><div class="row"><span class="mut">步长</span><b>${esc(s.lot)}</b></div>
      <div class="row"><span class="mut">报价精度</span><b>${esc(s.tick)}</b></div>${s.contract_value && s.contract_value !== "1" ? `<div class="row"><span class="mut">每张合约</span><b>${esc(s.contract_value)} ${esc(s.base)}</b></div>` : ""}
      ${s.max_leverage ? `<div class="row"><span class="mut">最高杠杆</span><b>${s.max_leverage}x</b></div>` : ""}<div class="row"><span class="mut">交易时段</span><b>${esc(s.sessions || "7x24")}</b></div>
      ${a && a.connected ? `<div class="mut small" style="margin:10px 0 6px">手动下单（模拟盘）· 数量 ${esc(s.min_size)}（最小量）· 市价</div>
        <div class="seg"><button class="tm-buy" data-side="buy">买入 / 做多</button><button class="tm-sell" data-side="sell">卖出 / 做空</button></div>` : `<div class="mut small" style="margin:10px 0">连接模拟盘 Key 后可手动下单。</div>`}
      <button class="tm-lnk" id="ts-rm" style="margin-top:6px">从观察列表移除</button>`);
    $("#ts-rm").onclick = async () => { await api("/watch/remove", { account: acct, key: s.key }); closeSheet(); await loadAcct(); paint(); };
    document.querySelectorAll("#sheetbox [data-side]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      const r = await api("/order", { account: acct, kind: s.kind, symbol: s.symbol, side: b.dataset.side, size: s.min_size, type: "market" });
      closeSheet(); toast(r.status === "placed" ? "模拟盘下单成功（手动）" : (r.message || "没成功")); await loadAcct(); paint();
    });
  }

  let sTimer = null;
  async function doSearch() {
    if (!q.trim()) { results = null; paint(); return; }
    const r = await api("/search?account=" + acct + "&q=" + encodeURIComponent(q.trim()));
    results = r.results || []; if (r.error) { results = []; msg = (r.message || "搜索失败") + " · "; } else msg = ""; paint();
  }

  async function onClick(e) {
    const t = e.target.closest("[data-act],[data-mode],[data-acct],[data-kind]"); if (!t || !view.contains(t)) return;
    const d = t.dataset;
    if (d.acct) { acct = d.acct; results = null; q = ""; await loadAcct(); paint(); return; }
    if (d.mode) { const r = await api("/mode", { account: acct, mode: d.mode }); if (r._s === 403) toast("试用版只读，切换需要主人码"); else { cur().mode = d.mode; toast("已切换：" + (MODES.find(m => m[0] === d.mode) || [])[1]); } paint(); return; }
    if (d.kind && !d.act) { kind = d.kind; results = null; paint(); return; }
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
