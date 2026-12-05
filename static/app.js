(function(){
"use strict";
const $=s=>document.querySelector(s), view=$("#view");
const KEY="qp_token", CK="qp_snap";
let snap=null, tab="home";
const esc=s=>String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const n=(x,d=2)=>Number(x).toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
const pc=(x,d=2)=>(x>0?"+":"")+n(x,d)+"%";
const cls=x=>x>0?"up":x<0?"dn":"mut";
const signed=(x,d=2)=> (Math.abs(x)<0.5*10**(-d)?n(0,d):(x>0?"+":"")+n(x,d));
function spark(v,color){ if(!v||v.length<2) return ""; const lo=Math.min(...v),hi=Math.max(...v),r=(hi-lo)||1,W=300,H=64;
 const pts=v.map((y,i)=>(i*W/(v.length-1)).toFixed(1)+","+(H-4-(y-lo)/r*(H-8)).toFixed(1)).join(" ");
 return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="${color||"#27d17f"}" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`;}
const TITLES={home:"首页总览",sig:"信号",rank:"策略榜",feed:"大户 / 喊单",trade:"模拟交易",me:"我的"};

function home(d){const h=d.home,t=d.signals.trend_a;
 const main=h.sleeves.find(s=>s.id==="S07");
 return `<div class="card"><div class="mut small">纸面总权益（5 个策略账本合计，虚拟）</div>
 <div class="big">${n(h.total_equity)} <span class="small mut">USDT</span></div>
 <div class="${cls(h.pnl_pct)} mid">${pc(h.pnl_pct)}</div><div class="mut small">虚拟本金 ${n(h.total_capital,0)}</div></div>
 <div class="grid2"><div class="kv"><div class="k">最大回撤（最差账本）</div><div class="v dn">-${n(h.max_dd_pct)}%</div></div>
 <div class="kv"><div class="k">当前回撤（最差账本）</div><div class="v ${h.cur_dd_pct>0?"dn":"mut"}">-${n(h.cur_dd_pct)}%</div></div></div>
 <div class="card" style="margin-top:12px"><h3>今日信号</h3>
 <div class="row"><span>趋势集成 A <span class="tag ok">主信号</span></span><b class="gold">${esc(h.today.trend_a)}</b></div>
 <div class="row"><span>S07 动量 <span class="tag warn">观察中</span></span><b>${esc(h.today.s07_summary)}</b></div>
 <div class="mut small" style="margin-top:6px">趋势 A 收盘日 ${esc(t.bar)}；全部空仓 = 避险。</div></div>
 <div class="sec">各策略账本（虚拟）</div>
 ${h.sleeves.map(s=>`<div class="card"><div class="row" style="padding-top:0"><b>${esc(s.name)}</b><span class="${cls(s.pnl_pct)}">${pc(s.pnl_pct)}</span></div>
 <div class="row"><span class="mut">权益</span><span>${n(s.equity)}</span></div>
 <div class="row"><span class="mut">最大回撤 / 当前回撤</span><span>-${n(s.max_dd_pct)}% / -${n(s.cur_dd_pct)}%</span></div>
 ${spark(s.curve,s.pnl_pct>=0?"#27d17f":"#ff5b5b")}</div>`).join("")}`;}

function sig(d){const t=d.signals.trend_a,s=d.signals.s07;
 return `<div class="card"><h3>${esc(t.name)}</h3><div class="mut small">${esc(t.note)} 收盘日 ${esc(t.bar)}</div>
 <div class="row"><span class="mut">纸面权益</span><b>${n(t.equity)}</b></div>
 <div class="row"><span class="mut">总敞口</span><b>${n(t.exposure_pct,1)}%</b></div>
 <table class="tbl"><tr><th>币种</th><th>方向</th><th>目标权重</th></tr>${t.rows.map(r=>`<tr><td>${esc(r.asset)}</td><td class="${r.dir==="多"?"up":"mut"}">${esc(r.dir)}</td><td>${n(r.weight_pct,1)}%</td></tr>`).join("")}</table></div>
 <div class="card"><h3>${esc(s.name)}</h3><div class="mut small">${esc(s.note)}</div>
 <div class="scroll"><table class="tbl"><tr><th>品种</th><th>方向</th><th>杠杆</th><th>入场</th><th>止损</th></tr>
 ${s.positions.map(p=>`<tr><td>${esc(p.asset)}</td><td class="${p.dir==="多"?"up":"dn"}">${esc(p.dir)}</td><td>${esc(p.lever)}x</td><td>${n(p.entry,p.entry<10?4:2)}</td><td>${n(p.stop,p.stop<10?4:2)}</td></tr>`).join("")||`<tr><td colspan=5 class="mut">空仓</td></tr>`}</table></div>
 <div class="mut small" style="margin-top:6px">目标由服务器端计算，这里只显示结果。纸面账本，不是真实交易。</div></div>`;}

function rank(d){const r=d.rank,g=r.gate,p=Math.min(100,g.elapsed/g.days*100);
 return `<div class="card"><h3>30 天实时纸面门槛</h3>
 <div class="row" style="border:0;padding:0"><span class="mid">第 ${n(Math.max(1,Math.ceil(g.elapsed)),0)} 天 / ${g.days}</span><span class="tag warn">未完成</span></div>
 <div class="bar"><i style="width:${p.toFixed(1)}%"></i></div>
 <div class="mut small">开始 ${esc(g.start)} KST · 预计 ${esc(g.end)} 结束</div><div class="mut small" style="margin-top:6px">${esc(g.rule)}</div></div>
 <div class="sec">夜间策略评分（${esc(r.night)}，满 25 分，≥18 通过；样本外回测）</div>
 <div class="card"><div class="scroll"><table class="tbl"><tr><th>策略</th><th>分</th><th>结果</th><th>夏普</th><th>回撤</th><th>收益</th></tr>
 ${r.rows.map(x=>`<tr><td>${esc(x.strategy)}</td><td><b>${x.total}</b></td><td><span class="tag ${x.passed?"ok":"no"}">${x.passed?"通过":"淘汰"}</span></td><td>${esc(x.oos_sharpe)}</td><td>${esc(x.oos_mdd)}</td><td class="${x.oos_ret[0]==="-"?"dn":"up"}">${esc(x.oos_ret)}</td></tr>`).join("")}</table></div>
 <div class="mut small" style="margin-top:8px">回测不代表未来，可能亏损；同期持有 BTC 对照见每夜报告。</div></div>`;}

function feed(d){const f=d.feed;
 return `<div class="card"><h3>大户异动 <span class="tag warn">未经核实</span></h3><div class="mut small">公开链上数据，纸面观察，不是建议。</div>
 ${f.whales.map(w=>`<div class="row" style="align-items:flex-start"><div class="feedtxt">${esc(w.text)}</div><div class="mut small" style="white-space:nowrap">${esc((w.time||"").slice(5))}</div></div>`).join("")||`<div class="mut">暂无</div>`}</div>
 <div class="card"><h3>KOL 喊单（纸面跟踪） <span class="tag warn">自述·未经核实</span></h3>
 <div class="mut small">以公开价模拟每单 $100 名义；KOL 说法未核实，不是真实交易。</div>
 <div class="sec">持仓中</div>
 ${f.kol.open.map(k=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b>${esc(k.symbol)}</b> ${k.side==="long"?"多":"空"}<br><span class="mut small">${esc(k.claim)}</span></div><b class="${cls(k.pnl)}">${k.pnl==null?"—":pc(k.pnl,2).replace("%","")}</b></div>`).join("")||`<div class="mut">暂无</div>`}
 <div class="sec">最近平仓</div>
 ${f.kol.closed.map(k=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b>${esc(k.symbol)}</b> ${k.side==="long"?"多":"空"}<br><span class="mut small">${esc(k.claim)}</span></div><b class="${cls(k.pnl)}">${k.pnl==null?"—":pc(k.pnl,2).replace("%","")}</b></div>`).join("")}</div>`;}

function me(d){const l=d.license,m=d.me,exp=new Date(l.expires_at*1000),owner=l.kind==="owner";
 return `<div class="card"><h3>授权状态</h3>
 <div class="row"><span class="mut">当前</span><b class="gold">${esc(l.plan)}</b></div>
 ${owner?`<div class="row"><span class="mut">有效期</span><b>长期</b></div>`:`<div class="row"><span class="mut">剩余</span><b>${n(l.days_left,1)} 天</b></div>
 <div class="row"><span class="mut">到期</span><span>${exp.getFullYear()}-${String(exp.getMonth()+1).padStart(2,"0")}-${String(exp.getDate()).padStart(2,"0")}</span></div>`}</div>
 <div class="card"><h3>价格</h3><div class="row"><span>月付</span><b>29 USDT / 30 天</b></div>
 <div class="row"><span>免费试用</span><b>${m.trial_days} 天</b></div>
 <div class="mut small" style="margin-top:6px">${esc(m.promo)}</div><div class="mut small">${esc(m.refund)}</div>
 <div class="card" style="background:#0f151c;margin:10px 0 0"><div class="small gold">${esc(m.pay)}</div></div></div>
 <div class="card"><h3>说明</h3><div class="mut small" style="line-height:1.6">本 App 只提供纸面/模拟信号与本机虚拟盘，不是投资建议，不保证收益；不会向任何交易所下真实订单，不提现、不划转，也不会索要密钥或助记词。「交易」页的资金只存在这台手机上。数据快照时间：${esc(d.as_of)} KST。</div></div>
 <button id="out" style="width:100%;padding:13px;border-radius:12px;border:1px solid var(--line);background:none;color:var(--mut);font-size:15px">退出（清除本机令牌）</button>`;}


/* ---------- 模拟交易（本机账本，公开行情） ---------- */
const S = window.QPSim;
let book = S.load(), pxState = S.loadPrices() || {prices:{}, source:"", as_of:0, stale:true, live:false};
let tradeUI = {asset:"BTC", mode:"buy", lev:1, amount:""};
let pxTimer = null, lastTradeHtml = "";

function kstNow(){ return new Date(Date.now()+9*3600*1000).toISOString().replace("T"," ").slice(0,19); }
function pxDec(a,x){ x=Number(x); if(x>=1000)return 2; if(x>=1)return 4; return 6; }
function fmtPx(a,x){ return n(x, pxDec(a,x)); }
function errCN(e){ return {no_price:"暂无行情，无法下单",insufficient:"可用资金不足",bad_amount:"请输入金额",bad_qty:"数量不对",no_position:"没有可卖的持仓",bad_asset:"不支持该币种",bad_order:"参数不对",not_found:"找不到该仓位"}[e]||"无法完成"; }
function heldSpot(asset){ return book.positions.filter(p=>p.kind==="spot"&&p.asset===asset).reduce((s,p)=>s+p.qty,0); }
function markOf(a){ return S.markPx((pxState.prices||{})[a]||{}); }
function equityNow(){ return S.equity(book, pxState.prices||{}); }
function upnlSum(){
  return book.positions.reduce((s,p)=>{ const mk=markOf(p.asset)||p.entry; return s+(p.kind==="spot"? (mk-p.entry)*p.qty : S.upnl(p,mk)); },0);
}
function hasLivePx(){ return !!(pxState.live && pxState.prices && Object.keys(pxState.prices).length); }
function applyLiq(){
  const r=S.checkLiquidations(book, pxState.prices||{}, kstNow());
  if(r.closed && r.closed.length){ book=r.book; S.save(book); }
}

async function pullPrices(){
  const tok=localStorage.getItem(KEY);
  if(!tok) return;
  try{
    const r=await fetch("/api/m/tickers",{headers:{Authorization:"Bearer "+tok}});
    if(!r.ok) throw new Error("tick");
    const j=await r.json();
    pxState={prices:j.prices||{}, source:j.source||"", as_of:j.as_of||Date.now()/1000, stale:!!j.stale, live:true};
    S.savePrices(pxState);
    applyLiq();
  }catch(e){
    const cached=S.loadPrices();
    if(cached && cached.prices) pxState={...cached, live:false, stale:true};
    else pxState={...pxState, live:false, stale:true};
  }
  if(tab==="trade") paintTrade(false);
}

function startPxLoop(){
  stopPxLoop();
  pullPrices();
  pxTimer=setInterval(pullPrices, 4000);
}
function stopPxLoop(){ if(pxTimer){ clearInterval(pxTimer); pxTimer=null; } }

function currentOrder(){
  const asset=tradeUI.asset, mode=tradeUI.mode, amt=Number(tradeUI.amount);
  if(mode==="buy") return {type:"spot_buy", asset, amount_usdt:amt};
  if(mode==="sell") return {type:"spot_sell", asset, qty: amt>0 ? amt : "all"};
  return {type:"open", asset, side: mode==="long"?"long":"short", margin:amt, leverage:tradeUI.lev};
}
function previewNow(){ return S.preview(book, currentOrder(), pxState.prices||{}); }

function tradeHtml(){
  applyLiq();
  const eq=equityNow(), u=upnlSum(), live=hasLivePx(), stale=pxState.stale||!live;
  const src=pxState.source? (pxState.source.replace("-public","")+" 公开行情"):"行情";
  const tstr=pxState.as_of? new Date(pxState.as_of*1000+9*3600*1000).toISOString().replace("T"," ").slice(5,19)+" KST":"—";
  const modes=[["buy","买入","buy"],["sell","卖出","sell"],["long","做多","buy"],["short","做空","sell"]];
  const amtLabel=tradeUI.mode==="sell"?"卖出数量（留空=全部）":(tradeUI.mode==="buy"?"买入金额（USDT）":"保证金（USDT）");
  const prev= (tradeUI.amount || tradeUI.mode==="sell") ? previewNow() : null;
  const can= !!(prev && prev.ok && live);
  const warn= (prev && prev.ok && prev.warning) ? prev.warning : (!live?"当前没有最新行情，只能查看上次价格，不能下单。":"");
  const levRow = (tradeUI.mode==="long"||tradeUI.mode==="short") ?
    `<div class="sec">杠杆</div><div class="seg" id="sim-levs">${[1,3,5].map(l=>`<button type="button" id="sim-lev-${l}" data-lev="${l}" class="${tradeUI.lev===l?"on":""}">${l}x</button>`).join("")}</div>` : "";
  const quote = prev && prev.ok ? `<div class="mut small" style="margin-top:8px">约 ${fmtPx(tradeUI.asset,prev.px)} × ${n(prev.qty,6)} · 手续费 ${n(prev.fee,4)} USDT${prev.liq? " · 参考强平 "+fmtPx(tradeUI.asset,prev.liq):""}</div>` : (prev && !prev.ok && tradeUI.amount ? `<div class="neg small" style="margin-top:8px">${errCN(prev.error)}</div>` : "");
  const prices = S.ASSETS.map(a=>{
    const p=(pxState.prices||{})[a], mk=p?S.markPx(p):0;
    return `<div class="pxrow"><b>${a}</b><span>${mk?fmtPx(a,mk):"—"}</span></div>`;
  }).join("");
  const posHtml = book.positions.length? book.positions.map(p=>{
    const mk=markOf(p.asset)||p.entry, pnl=p.kind==="spot"?(mk-p.entry)*p.qty:S.upnl(p,mk);
    const side = p.kind==="spot"?"现货":(p.side==="long"?"做多":"做空");
    const lev = p.kind==="perp"? ` ${p.leverage}x`:"";
    return `<div class="card" data-pos="${esc(p.id)}"><div class="row" style="padding-top:0"><b>${esc(p.asset)} ${side}${lev}</b><b class="${cls(pnl)}">${signed(pnl)}</b></div>
      <div class="row"><span class="mut">数量 / 开仓价</span><span>${n(p.qty,6)} / ${fmtPx(p.asset,p.entry)}</span></div>
      <div class="row"><span class="mut">标记价${p.liq?" / 强平":""}</span><span>${fmtPx(p.asset,mk)}${p.liq?" / "+fmtPx(p.asset,p.liq):""}</span></div>
      <button type="button" class="btn-close" data-close="${esc(p.id)}" ${live?"":"disabled"}>平仓</button></div>`;
  }).join("") : `<div class="card mut">暂无持仓。起始虚拟本金 10,000 USDT，只在这台手机上记账。</div>`;
  const hist = (book.history||[]).slice(0,30).map(h=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b>${esc(h.action)}</b> ${esc(h.asset||"")} ${h.lev?h.lev+"x":""}<br><span class="mut small">${esc(h.t||"")} · ${h.qty?n(h.qty,6)+" @ "+fmtPx(h.asset||"BTC",h.px||0):""} · 费 ${n(h.fee||0,4)}</span></div>${h.pnl==null?"<span></span>":`<b class="${cls(h.pnl)}">${signed(h.pnl)}</b>`}</div>`).join("") || `<div class="mut">还没有成交</div>`;
  const btnLabel = {buy:"买入",sell:"卖出",long:"做多",short:"做空"}[tradeUI.mode];
  return `<div class="card"><div class="mut small">虚拟权益</div>
    <div class="big" id="sim-equity">${n(eq)} <span class="small mut">USDT</span></div>
    <div class="${cls(eq-S.START_CASH)} mid">${signed(eq-S.START_CASH)} · ${signed((eq/S.START_CASH-1)*100)}%</div>
    <div class="grid2" style="margin-top:10px"><div class="kv"><div class="k">可用</div><div class="v">${n(book.cash)}</div></div>
    <div class="kv"><div class="k">未实现盈亏</div><div class="v ${cls(u)}">${signed(u)}</div></div></div>
    <div class="mut small" style="margin-top:8px">${stale?"上次行情 "+tstr+"（离线或未刷新）":src+" · "+tstr} · 手续费 0.05%</div>
    <div class="mut small">【虚拟模拟，不是真实交易】不会对接到任何交易所。</div></div>
    <div class="card"><h3>行情</h3>${prices}</div>
    <div class="card"><h3>下单</h3>
      <div class="chips" id="sim-assets">${S.ASSETS.map(a=>`<button type="button" id="sim-asset-${a}" data-asset="${a}" class="${tradeUI.asset===a?"on":""}">${a}</button>`).join("")}</div>
      <div class="seg" id="sim-modes">${modes.map(([m,l,c])=>`<button type="button" id="sim-mode-${m}" data-mode="${m}" class="${c} ${tradeUI.mode===m?"on":""}">${l}</button>`).join("")}</div>
      ${levRow}
      <div class="sec">${amtLabel}</div>
      <input id="sim-amount" type="text" inputmode="decimal" placeholder="${tradeUI.mode==="sell"?"全部":"例如 100"}" value="${esc(tradeUI.amount)}" autocomplete="off">
      <div id="sim-quote">${quote}</div>
      <div class="mut small" id="sim-warn" style="margin-top:8px">${esc(warn)}</div>
      <button type="button" class="btn-main ${tradeUI.mode==="sell"||tradeUI.mode==="short"?"sell":""}" id="sim-submit" ${can?"":"disabled"}>${btnLabel}</button>
    </div>
    <div class="sec">持仓</div>${posHtml}
    <div class="sec">成交记录</div><div class="card">${hist}</div>
    <button type="button" class="btn-ghost" id="sim-reset">重置资金（回到 10,000）</button>`;
}

function confirmSheet(text){
  return new Promise(resolve=>{
    const sh=$("#sheet"), ok=$("#sheet-ok"), cancel=$("#sheet-cancel");
    $("#sheet-text").textContent=text; sh.hidden=false;
    const done=v=>{ sh.hidden=true; ok.onclick=cancel.onclick=null; resolve(v); };
    ok.onclick=()=>done(true); cancel.onclick=()=>done(false);
  });
}
function bindTrade(){
  const amt=$("#sim-amount");
  if(amt){ amt.oninput=()=>{ tradeUI.amount=amt.value; paintTrade(true); }; }
  document.querySelectorAll("#sim-assets button").forEach(b=>b.onclick=()=>{ tradeUI.asset=b.dataset.asset; paintTrade(true); });
  document.querySelectorAll("#sim-modes button").forEach(b=>b.onclick=()=>{ tradeUI.mode=b.dataset.mode; paintTrade(true); });
  document.querySelectorAll("#sim-levs button").forEach(b=>b.onclick=()=>{ tradeUI.lev=Number(b.dataset.lev); paintTrade(true); });
  const sub=$("#sim-submit"); if(sub) sub.onclick=submitOrder;
  document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>closePos(b.dataset.close));
  const rst=$("#sim-reset"); if(rst) rst.onclick=resetFunds;
}
function paintTrade(keepScroll){
  const y=keepScroll?view.scrollTop:0;
  // Keep focus/caret if editing amount
  const active=document.activeElement && document.activeElement.id==="sim-amount";
  const caret=active?document.activeElement.selectionStart:null;
  const html=tradeHtml();
  if(html!==lastTradeHtml){ view.innerHTML=html; lastTradeHtml=html; bindTrade();
    if(active && $("#sim-amount")){ const el=$("#sim-amount"); el.focus(); if(caret!=null) try{el.setSelectionRange(caret,caret);}catch(e){} }
  }
  if(keepScroll) view.scrollTop=y;
  $("#asof").textContent = (hasLivePx()?"公开行情 ":"上次行情 ")+(pxState.as_of? new Date(pxState.as_of*1000+9*3600*1000).toISOString().replace("T"," ").slice(5,19)+" KST":"");
}
async function submitOrder(){
  if(!hasLivePx()) return;
  const prev=previewNow();
  if(!prev.ok){ await confirmSheet(errCN(prev.error)); return; }
  let msg=`【虚拟模拟，不是真实交易】\n确认${{buy:"买入",sell:"卖出",long:"做多",short:"做空"}[tradeUI.mode]} ${tradeUI.asset}`;
  if(prev.qty) msg+=`，约 ${n(prev.qty,6)} @ ${fmtPx(tradeUI.asset,prev.px)}，手续费 ${n(prev.fee,4)} USDT`;
  if(prev.warning) msg+="\n"+prev.warning;
  if(!await confirmSheet(msg)) return;
  const res=S.applyOrder(book, currentOrder(), pxState.prices||{}, kstNow());
  if(!res.ok){ await confirmSheet(errCN(res.error)); return; }
  book=res.book; S.save(book); tradeUI.amount=""; lastTradeHtml=""; paintTrade(true);
}
async function closePos(id){
  if(!hasLivePx()) return;
  if(!await confirmSheet("【虚拟模拟，不是真实交易】确认按当前标记价平仓？")) return;
  const res=S.closePosition(book,id,pxState.prices||{},kstNow(),"平仓");
  if(!res.ok){ await confirmSheet(errCN(res.error)); return; }
  book=res.book; S.save(book); lastTradeHtml=""; paintTrade(true);
}
async function resetFunds(){
  if(!await confirmSheet("将清空持仓和可用资金，恢复为 10,000 虚拟 USDT。此操作只影响这台手机上的模拟盘。确认重置？")) return;
  book=S.resetBook(kstNow()); S.save(book); lastTradeHtml=""; paintTrade(true);
}

function render(){ $("#ttl").textContent=TITLES[tab];
 document.querySelectorAll("#tabs button").forEach(b=>b.classList.toggle("on",b.dataset.t===tab));
 if(tab==="trade"){
   if(tab==="trade") startPxLoop();
   lastTradeHtml=""; paintTrade(false); return;
 }
 stopPxLoop();
 $("#asof").textContent=snap?("数据快照 "+snap.as_of+" KST"+(snap._stale?" · 离线缓存":"")):"";
 if(!snap){view.innerHTML=`<div class="card mut">加载中…</div>`;return;}
 const f={home,sig,rank,feed,me}[tab]; view.innerHTML=f(snap); view.scrollTop=0;
 const o=$("#out"); if(o)o.onclick=()=>{localStorage.removeItem(KEY);localStorage.removeItem(CK);snap=null;showLock();};
}


function showLock(msg){$("#lock").hidden=false;$("#err").textContent=msg||"";}
async function load(){
 const tok=localStorage.getItem(KEY); if(!tok){showLock();return;}
 try{const r=await fetch("/api/m/snapshot",{headers:{Authorization:"Bearer "+tok}});
  if(r.status===401){localStorage.removeItem(KEY);showLock("试用已到期或令牌无效，请重新输入试用码");return;}
  if(!r.ok)throw new Error(r.status); snap=await r.json(); localStorage.setItem(CK,JSON.stringify(snap));}
 catch(e){const c=localStorage.getItem(CK); if(c){snap=JSON.parse(c);snap._stale=true;}else{view.innerHTML=`<div class="card dn">网络不可用，且没有缓存数据。</div>`;return;}}
 $("#lock").hidden=true; render();}
async function activate(){
 const code=$("#code").value; $("#err").textContent="";
 try{const r=await fetch("/api/activate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,token:localStorage.getItem(KEY)||""})});
  const j=await r.json();
  if(r.ok){localStorage.setItem(KEY,j.token);$("#code").value="";load();}
  else $("#err").textContent={bad_code:"试用码不对",code_expired:"试用码已失效",rate_limited:"尝试太多次，请稍后再试",not_configured:"服务未配置"}[j.error]||"出错了";
 }catch(e){$("#err").textContent="网络不可用";}}
$("#go").onclick=activate; $("#code").addEventListener("keydown",e=>{if(e.key==="Enter")activate();});
document.querySelectorAll("#tabs button").forEach(b=>b.onclick=()=>{tab=b.dataset.t;render();});
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){ stopPxLoop(); return; }
  if(localStorage.getItem(KEY)) load();
  if(tab==="trade") startPxLoop();
  if(navigator.serviceWorker && navigator.serviceWorker.getRegistration)
    navigator.serviceWorker.getRegistration().then(r=>r && r.update()).catch(()=>{});
});
if("serviceWorker" in navigator){
  const had=!!navigator.serviceWorker.controller;
  window.addEventListener("load",()=>{
    navigator.serviceWorker.register("/sw.js").then(reg=>{
      reg.update().catch(()=>{});
      setInterval(()=>reg.update().catch(()=>{}), 60*1000);
    }).catch(()=>{});
  });
  navigator.serviceWorker.addEventListener("controllerchange",()=>{ if(had) location.reload(); });
}

render(); load();
})();
