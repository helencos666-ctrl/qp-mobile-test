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

/* ---------- 实时标记价（OKX 公开永续 ticker，与账本同源） ---------- */
let marks={px:{},time:"",live:false};
function snapMarks(){ marks={px:Object.assign({},(snap&&snap.marks&&snap.marks.px)||{}),time:(snap&&snap.marks&&snap.marks.time)||"",live:false}; }
function allInsts(){ const set={}; if(snap) snap.home.sleeves.forEach(s=>s.pos.forEach(q=>{if(q.inst)set[q.inst]=1;})); return Object.keys(set); }
// 与账本 harness.Sleeve.equity 完全相同：现金 + Σ(保证金 + 方向×数量×(现价−入场价))
function upnlOf(q,px){ return q.dir*q.qty*(px-q.entry); }
function sleeveEq(s){ let e=s.cash; s.pos.forEach(q=>{ const px=marks.px[q.inst]; e+=q.margin+(px==null?0:upnlOf(q,px)); }); return e; }
function sleeveUp(s){ let u=0; s.pos.forEach(q=>{ const px=marks.px[q.inst]; if(px!=null)u+=upnlOf(q,px); }); return u; }
window.QPLive={upnlOf,equity:(st,px)=>st.cash+st.pos.reduce((e,q)=>e+q.margin+(px[q.inst]==null?0:upnlOf(q,px[q.inst])),0)};
const fpx=x=>x==null?"--":n(x,x>=1000?2:x>=1?3:5);
function liveLabel(){ return marks.live?`更新于 ${marks.time}（实时，OKX 公开价）`:`快照价 ${marks.time||"--"}（等待实时行情…）`; }
let marksTimer=null;
async function pullMarks(){
 if(!snap||document.hidden||(tab!=="sig"&&tab!=="home"))return;
 if(tab==="home")pullSenti();
 const tok=localStorage.getItem(KEY),ins=allInsts(); if(!tok||!ins.length)return;
 try{ const r=await fetch("/api/m/marks?insts="+ins.join(","),{headers:{Authorization:"Bearer "+tok}}); if(!r.ok)return; const j=await r.json();
  Object.keys(j.marks||{}).forEach(k=>{ if(j.marks[k].last>0)marks.px[k]=j.marks[k].last; });
  const d=new Date(Date.now()+9*3600e3); marks.time=d.toISOString().slice(11,19); marks.live=!j.stale;
  if(Date.now()-lastTouch>400){ if(tab==="home"){ const hl=document.getElementById("home-live"); if(hl)hl.innerHTML=homeLive(snap); } else if(tab==="sig"){ const y=view.scrollTop; view.innerHTML=sig(snap); view.scrollTop=y; } } }catch(e){}
}
function startMarks(){ stopMarks(); pullMarks(); marksTimer=setInterval(pullMarks,4000); }
function stopMarks(){ if(marksTimer){clearInterval(marksTimer);marksTimer=null;} }


/* ---------- 首页：情绪仪表 + 多交易所持仓（各家免费公开接口，仅供参考） ---------- */
let senti=null, multi=null, sentiAt=0, oiCoin=localStorage.getItem("qp_oi_coin")||"BTC";
async function pullSenti(){
 const tok=localStorage.getItem(KEY); if(!tok||document.hidden||Date.now()-sentiAt<45000)return; sentiAt=Date.now();
 const H={headers:{Authorization:"Bearer "+tok}};
 try{ const [a,b]=await Promise.all([fetch("/api/m/sentiment",H),fetch("/api/m/multi",H)]);
  if(a.ok)senti=await a.json(); if(b.ok)multi=await b.json();
  paintSenti(); }catch(e){}
}
function paintSenti(){ if(tab!=="home")return; const b=document.getElementById("senti-box"); if(b&&snap)b.innerHTML=sentiHtml(snap); }
const lastOf=a=>a&&a.length?a[a.length-1][1]:null;
const PAL={binance:"#f3ba2f",okx:"#e8e8ea",bybit:"#f7a600",bitget:"#1fb6c1",gate:"#3b6cff",htx:"#4aa3ff",kucoin:"#23af91",deribit:"#12c2e9"};
const FNG_SEG=[["#e5484d",0,25],["#f08a3c",25,45],["#f2c94c",45,55],["#9ccc4a",55,75],["#27d17f",75,100]];
function arcPath(cx,cy,r,a0,a1){ const p=a=>[cx+r*Math.cos(a*Math.PI/180),cy+r*Math.sin(a*Math.PI/180)]; const [x0,y0]=p(a0),[x1,y1]=p(a1); return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`; }
function fngGauge(){
 const f=senti&&senti.fng;
 if(!f)return `<div class="card fng"><div class="fng-t">恐慌 / 贪婪指数</div><div class="mut small">${senti?"暂无数据":"加载中…"}</div></div>`;
 const v=Math.max(0,Math.min(100,f.value)), ang=180+v*1.8, col=(FNG_SEG.find(s=>v<=s[2])||FNG_SEG[4])[0];
 const L={"Extreme Fear":"极度恐慌","Fear":"恐慌","Neutral":"中性","Greed":"贪婪","Extreme Greed":"极度贪婪"}[f.label]||f.label;
 const nx=150+86*Math.cos(ang*Math.PI/180), ny=148+86*Math.sin(ang*Math.PI/180);
 const segs=FNG_SEG.map(s=>`<path d="${arcPath(150,148,108,180+s[1]*1.8+(s[1]?1.2:0),180+s[2]*1.8-1.2)}" stroke="${s[0]}" stroke-width="26" fill="none"/>`).join("");
 return `<div class="card fng"><div class="fng-t">恐慌 / 贪婪指数</div>
 <div class="fng-g"><svg viewBox="0 0 300 168" class="fng-svg" aria-label="恐慌贪婪 ${v}">${segs}
  <line x1="150" y1="148" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="150" cy="148" r="6.5" fill="#fff"/>
  <text x="28" y="164" class="fng-e" fill="#e5484d">0</text><text x="272" y="164" text-anchor="end" class="fng-e" fill="#27d17f">100</text></svg>
 <div class="fng-mid"><div class="fng-num" style="color:${col}">${v}</div></div></div>
 <div class="fng-lab" style="color:${col}">${esc(L)}</div>
 <div class="fng-src mut">昨日 ${f.prev==null?"--":f.prev} · 仅供参考 · alternative.me</div></div>`; }
/* 圆环：frac 0~1；split=[a,b] 两段（多/空）；中心大字 */
function ring(o){ const R=34,C=2*Math.PI*R; let arcs="";
 if(o.split){ const [a,b]=o.split, t=(a+b)||1, la=a/t*C, lb=b/t*C; arcs=`<circle cx="50" cy="50" r="${R}" class="rg-bg"/><circle cx="50" cy="50" r="${R}" class="rg-a" style="stroke:var(--up);stroke-dasharray:${la.toFixed(1)} ${(C-la).toFixed(1)}"/><circle cx="50" cy="50" r="${R}" class="rg-a" style="stroke:var(--dn);stroke-dasharray:${lb.toFixed(1)} ${(C-lb).toFixed(1)};stroke-dashoffset:${(-la).toFixed(1)}"/>`; }
 else { const fr=Math.max(0,Math.min(1,o.frac||0)); arcs=`<circle cx="50" cy="50" r="${R}" class="rg-bg"/><circle cx="50" cy="50" r="${R}" class="rg-a" style="stroke:${o.color||"var(--gold)"};stroke-dasharray:${(fr*C).toFixed(1)} ${C.toFixed(1)}"/>`; }
 return `<div class="rg"><svg viewBox="0 0 100 100"><g transform="rotate(-90 50 50)">${arcs}</g><text x="50" y="${o.sub?48:54}" class="rg-n" style="fill:${o.numColor||"#fff"}">${esc(o.num)}</text>${o.sub?`<text x="50" y="64" class="rg-s">${esc(o.sub)}</text>`:""}</svg><div class="rg-l">${esc(o.label)}</div><div class="rg-d">${esc(o.note||"")}</div></div>`; }
function donut(M){ const R=68,C=2*Math.PI*R, ex=(multi&&multi.exchanges)||[]; let off=0, segs="";
 const rows=ex.map(e=>({e,v:M.exchanges[e.id]})).filter(x=>x.v);
 rows.forEach(x=>{ const len=x.v.oi_usd/M.total_usd*C; segs+=`<circle cx="100" cy="100" r="${R}" fill="none" stroke="${PAL[x.e.id]||"#888"}" stroke-width="26" stroke-dasharray="${Math.max(0,len-1.2).toFixed(1)} ${(C-Math.max(0,len-1.2)).toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}"/>`; off+=len; });
 const chg=M.chg_all; const u=x=>x>=1e9?"$"+n(x/1e9,2)+"B":"$"+n(x/1e6,0)+"M";
 return `<svg viewBox="0 0 200 200" class="donut" aria-label="${oiCoin} 永续 OI ${u(M.total_usd)}"><g transform="rotate(-90 100 100)">${segs}</g><text x="100" y="98" class="dn-n">${u(M.total_usd)}</text><text x="100" y="120" class="dn-c" style="fill:${chg==null?"#8896a5":chg>=0?"var(--up)":"var(--dn)"}">${chg==null?"24h --":"24h "+(chg>0?"+":"")+n(chg,1)+"%"}</text></svg>`; }
function oiHero(M){
 const tog=`<span class="oi-tog">${["BTC","ETH"].map(c=>`<button type="button" data-oi="${c}" class="${oiCoin===c?"on":""}">${c}</button>`).join("")}</span>`;
 if(!M) return `<div class="card oi-hero"><div class="oi-hd"><span class="t">${oiCoin} 永续 OI</span>${tog}</div><div class="mut small">${multi?"暂无数据":"加载中…"}</div></div>`;
 return `<div class="card oi-hero"><div class="oi-hd"><span class="t">${oiCoin} 永续 OI</span>${tog}</div>${donut(M)}</div>`; }
function oiList(M){
 const ex=(multi&&multi.exchanges)||[];
 const u=x=>x>=1e9?"$"+n(x/1e9,2)+"B":x>=1e6?"$"+n(x/1e6,0)+"M":"$"+n(x/1e3,0)+"K";
 if(!M) return `<div class="card mut">${multi?"暂无数据":"加载中…"}</div>`;
 const rows=ex.map(e=>{const v=M.exchanges[e.id]; return v?`<div class="oi-r"><i style="background:${PAL[e.id]}"></i><span class="nm">${esc(e.name)}</span><span class="vl">${u(v.oi_usd)}</span><span class="sh">${n(v.oi_usd/M.total_usd*100,1)}%</span><span class="ch ${v.chg==null?"mut":cls(v.chg)}">${v.chg==null?"—":(v.chg>0?"+":"")+n(v.chg,1)+"%"}</span></div>`:`<div class="oi-r mut"><i style="background:#444"></i><span class="nm">${esc(e.name)}</span><span class="vl">—</span><span class="sh">—</span><span class="ch">—</span></div>`;}).join("");
 return `<div class="card oi-card"><div class="oi-ct">多交易所持仓</div>
  <div class="oi-h"><span></span><span class="nm">交易所</span><span class="vl">OI(USD)</span><span class="sh">占比</span><span class="ch">24h</span></div>
  <div class="oi-list">${rows}</div>
  <div class="mut small" style="margin-top:6px">${M.n_ok}/${M.n_all} 家取到数据（失败显示 —）。USDT 本位+币本位合计；24h 变化只含有历史接口的 ${M.chg_n} 家（Binance/OKX/Bybit），其余 —。Bybit 按单边计，避免重复计算。</div></div>`; }
function sentiHtml(d){
 const M=multi&&multi.coins&&multi.coins[oiCoin], ex=(multi&&multi.exchanges)||[], W=((d.feed&&d.feed.wv&&d.feed.wv.agg)||{})[oiCoin]||{}, S=(senti&&senti.coins&&senti.coins[oiCoin])||{};
 const u=x=>x>=1e9?"$"+n(x/1e9,2)+"B":x>=1e6?"$"+n(x/1e6,0)+"M":"$"+n(x/1e3,0)+"K";
 let h=`<div class="hero-row">${fngGauge()}${oiHero(M)}</div>`+oiList(M);
 if(M){
  // ring gauges
  const fr=M.funding_avg==null?null:M.funding_avg*100, chg=M.chg_all;
  const liqO=S.liq||{long_usd:0,short_usd:0}, lg=M.liq_gate||{long_usd:0,short_usd:0}, lL=liqO.long_usd+lg.long_usd, lS=liqO.short_usd+lg.short_usd;
  const rings=[
   ring({label:"资金费率(8h 均值)",num:fr==null?"--":(fr>0?"+":"")+n(fr,4)+"%",frac:fr==null?0:Math.abs(fr)/0.05,color:fr==null?"#555":fr>=0?"var(--up)":"var(--dn)",note:"按 OI 加权 · "+M.n_ok+"家"}),
   ring({label:"OI 24h 变化",num:chg==null?"--":(chg>0?"+":"")+n(chg,1)+"%",frac:chg==null?0:Math.abs(chg)/30,color:chg==null?"#555":chg>=0?"var(--up)":"var(--dn)",note:M.chg_n+" 家合计"}),
   ring({label:"多空账户比",num:M.acc_avg==null?"--":n(M.acc_avg,0)+"%",sub:M.acc_avg==null?"":"多头",split:M.acc_avg==null?null:[M.acc_avg,100-M.acc_avg],note:"等权平均 · "+M.acc_n+" 家"}),
   ring({label:"大户持仓多空",num:M.top_avg==null?"--":n(M.top_avg,0)+"%",sub:M.top_avg==null?"":"多头",split:M.top_avg==null?null:[M.top_avg,100-M.top_avg],note:"Binance/OKX 大户"}),
   ring({label:"追踪鲸鱼多头占",num:W.long_pct==null?"--":n(W.long_pct,0)+"%",sub:W.long_pct==null?"":"多头",split:W.long_pct==null?null:[W.long_pct,100-W.long_pct],note:"Hyperliquid "+((W.n_long||0)+(W.n_short||0))+" 个地址"}),
   ring({label:"可见爆仓 多/空",num:(lL+lS)?u(lL+lS):"--",sub:(lL+lS)?"多"+n(lL/(lL+lS)*100,0)+"%":"",split:(lL+lS)?[lS,lL]:null,note:"Gate 24h + OKX 可见"})];
  h+=`<div class="sec" style="margin:14px 0 8px">${oiCoin} 指标仪表</div><div class="card"><div class="rgs">${rings.join("")}</div>
  <div class="mut small" style="margin-top:8px">圆环：多头 <b class="up">绿</b> / 空头 <b class="dn">红</b>（可在「我的」切换颜色方向）。爆仓圆环：红 = 多头被强平、绿 = 空头被强平，中心为合计金额；Binance / Bybit / Bitget 没有公开爆仓接口，未计入。</div></div>`;
  // per-exchange ratios
  const rt=Object.keys(M.ratios||{}).map(k=>[k,M.ratios[k]]);
  h+=`<div class="card"><h3 style="margin-top:0">各交易所 多空比（多头占比）</h3>${rt.map(([k,x])=>`<div class="ls-r"><span class="nm">${esc(x.label)}</span><div class="ls-b"><i class="l" style="width:${x.long_pct}%"></i><i class="s" style="width:${100-x.long_pct}%"></i></div><span class="pc">${n(x.long_pct,1)}%</span></div>`).join("")||`<div class="mut">暂无</div>`}
   <div class="mut small" style="margin-top:6px">账户比 = 持多/持空的账户数；大户 = 头部账户持仓。口径各家不同，OI 加权的是资金费率，其余为等权，仅供参考。</div></div>
  <div class="card"><h3 style="margin-top:0">可见爆仓（近段）</h3>
   <div class="row" style="padding:5px 0"><span>OKX 可见 ${S.liq?"近 "+Math.max(1,Math.round((Date.now()-S.liq.since_ts)/60000))+" 分钟 "+S.liq.n+" 笔":""}</span><span><span class="dn">多 ${u(liqO.long_usd)}</span> / <span class="up">空 ${u(liqO.short_usd)}</span></span></div>
   <div class="row" style="padding:5px 0"><span>Gate 近 ${lg.span_h||24} 小时</span><span><span class="dn">多 ${u(lg.long_usd)}</span> / <span class="up">空 ${u(lg.short_usd)}</span></span></div>
   <div class="mut small">Binance、Bybit、Bitget、HTX、KuCoin、Deribit 无免费公开爆仓历史，因此此项是「部分交易所」，不是全网。</div></div>`;
 }
 h+=`<div class="mut small" style="margin:0 2px 10px">数据：Binance / OKX / Bybit / Bitget / Gate / HTX / KuCoin / Deribit 免费公开接口 + alternative.me；仅供参考，纸面观察，不是下单建议。</div>`;
 return h; }

function home(d){ return `<div id="senti-box">${sentiHtml(d)}</div><div id="home-live">${homeLive(d)}</div>`; }
function homeLive(d){const h=d.home,t=d.signals.trend_a;
 const eqs=h.sleeves.map(s=>sleeveEq(s)), tot=eqs.reduce((a,b)=>a+b,0), pnl=(tot/h.total_capital-1)*100;
 return `<div class="card"><div class="mut small">纸面总权益（5 个策略账本合计，虚拟，随行情实时）</div>
 <div class="big">${n(tot)} <span class="small mut">USDT</span></div>
 <div class="${cls(pnl)} mid">${pc(pnl)}</div><div class="mut small">虚拟本金 ${n(h.total_capital,0)} · ${liveLabel()}</div></div>
 <div class="grid2"><div class="kv"><div class="k">最大回撤（最差账本）</div><div class="v dn">-${n(h.max_dd_pct)}%</div></div>
 <div class="kv"><div class="k">当前回撤（最差账本）</div><div class="v ${h.cur_dd_pct>0?"dn":"mut"}">-${n(h.cur_dd_pct)}%</div></div></div>
 <div class="card" style="margin-top:12px"><h3>今日信号</h3>
 <div class="row"><span>趋势集成 A <span class="tag ok">主信号</span></span><b class="gold">${esc(h.today.trend_a)}</b></div>
 <div class="row"><span>S07 动量 <span class="tag warn">观察中</span></span><b>${esc(h.today.s07_summary)}</b></div>
 <div class="mut small" style="margin-top:6px">趋势 A 收盘日 ${esc(t.bar)}；全部空仓 = 避险。</div></div>
 <div class="sec">各策略账本（虚拟）</div>
 ${h.sleeves.map((s,i)=>{const eq=eqs[i],up=sleeveUp(s),p=(eq/s.capital-1)*100;return `<div class="card"><div class="row" style="padding-top:0"><b>${esc(s.name)}</b><span class="${cls(p)}">${pc(p)}</span></div>
 <div class="row"><span class="mut">权益（实时）</span><span>${n(eq)}</span></div>
 <div class="row"><span class="mut">浮动盈亏</span><span class="${cls(up)}">${up>=0?"+":""}${n(up)}</span></div>
 <div class="row"><span class="mut">最大回撤 / 当前回撤</span><span>-${n(s.max_dd_pct)}% / -${n(s.cur_dd_pct)}%</span></div>
 ${spark(s.curve,p>=0?"#27d17f":"#ff5b5b")}</div>`;}).join("")}`;}

function sig(d){const t=d.signals.trend_a,s=d.signals.s07, sl=d.home.sleeves.find(x=>x.id==="S07");
 let tu=0,tm=0; const rows=s.positions.map(p=>{ const q={dir:p.dirn,qty:p.qty,entry:p.entry,margin:p.margin}; const px=marks.px[p.inst]; const up=px==null?null:upnlOf(q,px); if(up!=null){tu+=up;} tm+=p.margin; const roe=up==null?null:up/p.margin*100;
  return `<div class="row" style="align-items:flex-start"><div style="min-width:0"><b>${esc(p.asset)}</b> <span class="${p.dir==="多"?"up":"dn"}">${esc(p.dir)}</span> <span class="mut small">${esc(p.lever)}x</span>
  <div class="mut small">入场 ${fpx(p.entry)} · 止损 ${fpx(p.stop)} · 保证金 ${n(p.margin)}</div></div>
  <div style="text-align:right"><div>${fpx(px)}</div><div class="${up==null?"mut":cls(up)}"><b>${up==null?"--":(up>=0?"+":"")+n(up)}</b> <span class="small">${roe==null?"":(roe>=0?"+":"")+n(roe,1)+"%"}</span></div></div></div>`; }).join("")||`<div class="mut">空仓</div>`;
 const eq=sl?sleeveEq(sl):null;
 return `<div class="card"><h3>${esc(t.name)}</h3><div class="mut small">${esc(t.note)} 收盘日 ${esc(t.bar)}</div>
 <div class="row"><span class="mut">纸面权益</span><b>${n(t.equity)}</b></div>
 <div class="row"><span class="mut">总敞口</span><b>${n(t.exposure_pct,1)}%</b></div>
 <table class="tbl"><tr><th>币种</th><th>方向</th><th>目标权重</th></tr>${t.rows.map(r=>`<tr><td>${esc(r.asset)}</td><td class="${r.dir==="多"?"up":"mut"}">${esc(r.dir)}</td><td>${n(r.weight_pct,1)}%</td></tr>`).join("")}</table></div>
 <div class="card"><h3>${esc(s.name)}</h3><div class="mut small">${esc(s.note)}</div>
 <div class="mut small" style="margin:4px 0">${liveLabel()}</div>
 ${rows}
 <div class="row" style="border-top:1px solid var(--line)"><b>合计浮盈</b><b class="${cls(tu)}">${tu>=0?"+":""}${n(tu)} USDT</b></div>
 <div class="row"><b>账户权益</b><b>${eq==null?"--":n(eq)} USDT</b></div>
 <div class="mut small" style="margin-top:6px">权益 = 现金 + Σ(保证金 + 方向×数量×(现价−入场价))，与纸面账本同一算法；现价为 OKX 公开永续价。目标由服务器端计算，纸面账本，不是真实交易。</div></div>`;}

function rtable(rows,v2){return `<div class="scroll"><table class="tbl"><tr><th>策略</th><th>分</th><th>结果</th><th>夏普</th><th>回撤</th><th>收益</th></tr>
 ${rows.map(x=>{const ok=v2?x.reached18:x.passed;return `<tr><td>${esc(x.strategy)}</td><td><b>${x.total}</b></td><td><span class="tag ${ok?"ok":"no"}">${v2?(ok?"≥18":"未达"):(ok?"通过":"淘汰")}</span></td><td>${esc(x.oos_sharpe)}</td><td>${esc(x.oos_mdd)}</td><td class="${x.oos_ret[0]==="-"?"dn":"up"}">${esc(x.oos_ret)}</td></tr>`;}).join("")}</table></div>`;}
function rank(d){const r=d.rank,g=r.gate,p=Math.min(100,g.elapsed/g.days*100),v2=r.v2;
 return `<div class="card"><h3>30 天实时纸面门槛</h3>
 <div class="row" style="border:0;padding:0"><span class="mid">第 ${n(Math.max(1,Math.ceil(g.elapsed)),0)} 天 / ${g.days}</span><span class="tag warn">未完成</span></div>
 <div class="bar"><i style="width:${p.toFixed(1)}%"></i></div>
 <div class="mut small">开始 ${esc(g.start)} KST · 预计 ${esc(g.end)} 结束</div><div class="mut small" style="margin-top:6px">${esc(g.rule)}</div></div>
 <div class="sec">夜间策略评分（${esc(r.night)}，满 25 分，≥18 通过；样本外回测）</div>
 <div class="card">${rtable(r.rows,false)}
 <div class="mut small" style="margin-top:8px">回测不代表未来，可能亏损；同期持有 BTC 对照见每夜报告。</div></div>
 ${v2&&v2.rows&&v2.rows.length?`<div class="sec">${esc(v2.title||"改进版（观察中）")}</div><div class="card">${rtable(v2.rows,true)}<div class="mut small" style="margin-top:8px">${esc(v2.note||"")}</div></div>`:""}`;}

/* ---------- 大户 / 喊单 ---------- */
let ratio=null, feedUI={coin:"ALL",act:"ALL",open:false};
async function pullRatio(){ const tok=localStorage.getItem(KEY); if(!tok)return; try{ const r=await fetch("/api/m/ratio",{headers:{Authorization:"Bearer "+tok}}); if(r.ok){ratio=await r.json(); if(tab==="feed"){const y=view.scrollTop;view.innerHTML=feed(snap);view.scrollTop=y;bindFeed();}} }catch(e){} }
const usd=x=>{x=Math.abs(x);return x>=1e9?"$"+n(x/1e9,2)+"B":x>=1e6?"$"+n(x/1e6,1)+"M":x>=1e3?"$"+n(x/1e3,0)+"K":"$"+n(x,0);};
function lsBar(longPct,l,s){ if(longPct==null)return `<div class="mut small">暂无</div>`; const sp=100-longPct;
 return `<div class="lsbar"><i class="l" style="width:${longPct}%"></i><i class="s" style="width:${sp}%"></i></div><div class="row" style="border:0;padding:2px 0"><span class="up small">多 ${n(longPct,1)}%${l!=null?" · "+usd(l):""}</span><span class="dn small">${n(sp,1)}%${s!=null?" · "+usd(s):""} 空</span></div>`; }
function trendSpark(rows){ if(!rows||rows.length<2)return ""; return spark(rows.map(r=>r[1]),"#8896a5"); }
function ratioBlock(c){ const R=ratio&&ratio.coins&&ratio.coins[c]; if(!R)return `<div class="mut small">全市场多空比：${ratio?"暂无数据":"加载中…"}</div>`;
 const last=a=>a&&a.length?a[a.length-1][1]:null, pct=x=>x==null?null:x/(1+x)*100, tm=a=>a&&a.length?new Date(a[a.length-1][0]+9*3600e3).toISOString().slice(11,16):"";
 const acc=last(R.account), tp=last(R.top_pos), ta=last(R.top_acc);
 return `<div class="mut small" style="margin-top:6px">全市场多空比（OKX 公开 rubik，${tm(R.account||R.top_pos)} KST，近 12 小时）</div>
 <div class="row" style="border:0;padding:3px 0"><span class="small">账户多空比</span><b>${acc==null?"--":n(acc,2)} <span class="mut small">多头占 ${acc==null?"--":n(pct(acc),0)}%</span></b></div>${trendSpark(R.account)}
 <div class="row" style="border:0;padding:3px 0"><span class="small">大户持仓多空比</span><b>${tp==null?"--":n(tp,2)} <span class="mut small">多头占 ${tp==null?"--":n(pct(tp),0)}%</span></b></div>${trendSpark(R.top_pos)}
 <div class="row" style="border:0;padding:3px 0"><span class="small">大户账户多空比</span><b>${ta==null?"--":n(ta,2)}</b></div>`; }
function ago(ts,now){ const m=Math.max(0,Math.round((now-ts)/60)); return m<60?m+" 分钟前":m<1440?Math.round(m/60)+" 小时前":Math.round(m/1440)+" 天前"; }
function feed(d){const f=d.feed,wv=f.wv||{agg:{},whales:[],clusters:[],timeline:[]};
 const now=d.server_time||Math.floor(Date.now()/1000), asof=wv.as_of?new Date(wv.as_of*1000+9*3600e3).toISOString().replace("T"," ").slice(5,16):"--";
 const card=c=>{const a=wv.agg[c]||{};return `<div class="card"><h3>${c} 大户多空比 <span class="tag warn">未经核实</span></h3>${lsBar(a.long_pct,a.long_usd,a.short_usd)}
  <div class="mut small">${a.n_long||0} 个大户持多 · ${a.n_short||0} 个持空（追踪的 ${wv.whales.length} 个 Hyperliquid 地址，按持仓名义金额）</div>${ratioBlock(c)}</div>`;};
 const tl=(wv.timeline||[]).filter(x=>(feedUI.coin==="ALL"||x.coin===feedUI.coin)&&(feedUI.act==="ALL"||x.action===feedUI.act));
 return `<div class="mut small" style="margin:0 2px 8px">大户数据时间 ${asof} KST（公开链上数据，纸面观察，未经核实，不是建议）</div>
 ${card("BTC")}${card("ETH")}
 <div class="sec">同时同向信号</div>
 <div class="card" style="border-color:#6a5420">${(wv.clusters||[]).map(c=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b class="${c.side==="long"?"up":"dn"}">${c.n} 名大户同时${c.side==="long"?"加多":"加空"} ${esc(c.coin)}</b><br><span class="mut small">合计约 ${usd(c.notional)} · ${esc((c.who||[]).join("、"))}</span></div><span class="mut small" style="white-space:nowrap">${esc((c.time||"").slice(5))}</span></div>`).join("")||`<div class="mut">暂无</div>`}</div>
 <div class="sec">大户持仓（按总持仓排序）</div>
 ${wv.whales.map(w=>`<div class="card"><div class="row" style="padding-top:0"><b>${esc(w.name)}</b><span class="mut small">${esc(w.addr)} · 合计 ${usd(w.total_usd)}</span></div>
 ${w.positions.map(p=>`<div class="row" style="padding:5px 0"><span><b>${esc(p.coin)}</b> <span class="${p.side==="long"?"up":"dn"}">${p.side==="long"?"多":"空"}</span> <span class="mut small">${n(p.lev,0)}x</span></span><span class="small">${usd(p.usd)} · 入场 ${fpx(p.entry)} · <span class="${cls(p.upnl)}">${p.upnl>=0?"+":""}${usd(p.upnl)}</span></span></div>`).join("")}
 ${w.n_positions>w.positions.length?`<div class="mut small">另有 ${w.n_positions-w.positions.length} 个较小持仓</div>`:""}
 <div class="mut small" style="margin-top:6px">最近：${w.last?esc(w.last.text)+" · "+esc((w.last.time||"").slice(5))+"（"+ago(w.last.ts,now)+"）":"暂无动作记录"}<br>近 1 小时 加仓 ${w.c1h.add} / 减仓 ${w.c1h.reduce} · 近 4 小时 加仓 ${w.c4h.add} / 减仓 ${w.c4h.reduce}</div></div>`).join("")}
 <div class="sec">KOL 喊单（纸面跟踪） <span class="tag warn">自述·未经核实</span></div>
 <div class="card"><div class="mut small">以公开价模拟每单 $100 名义；KOL 说法未核实，不是真实交易。</div>
 ${f.kol.open.map(k=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b>${esc(k.symbol)}</b> ${k.side==="long"?"多":"空"}<br><span class="mut small">${esc(k.claim)}</span></div><b class="${cls(k.pnl)}">${k.pnl==null?"—":pc(k.pnl,2).replace("%","")}</b></div>`).join("")||`<div class="mut">暂无持仓</div>`}
 ${f.kol.closed.length?`<div class="sec">最近平仓</div>`+f.kol.closed.map(k=>`<div class="row" style="align-items:flex-start"><div class="feedtxt"><b>${esc(k.symbol)}</b> ${k.side==="long"?"多":"空"}<br><span class="mut small">${esc(k.claim)}</span></div><b class="${cls(k.pnl)}">${k.pnl==null?"—":pc(k.pnl,2).replace("%","")}</b></div>`).join(""):""}</div>
 <div class="sec"><button type="button" id="fd-toggle" class="seg-link">${feedUI.open?"▼":"▶"} 明细（${tl.length} 条）</button></div>
 ${feedUI.open?`<div class="chips2">${[["ALL","全部"],["BTC","BTC"],["ETH","ETH"]].map(([k,l])=>`<button type="button" data-fc="${k}" class="${feedUI.coin===k?"on":""}">${l}</button>`).join("")}<span style="width:8px"></span>${[["ALL","全部"],["加仓","加仓"],["减仓","减仓"]].map(([k,l])=>`<button type="button" data-fa="${k}" class="${feedUI.act===k?"on":""}">${l}</button>`).join("")}</div>
 <div class="card">${tl.slice(0,80).map(x=>`<div class="row" style="align-items:flex-start;padding:7px 0"><div class="feedtxt">${esc(x.actor)} <b class="${x.side==="long"?"up":"dn"}">${esc(x.action)}${x.side==="long"?"多":"空"} ${esc(x.coin)}</b> <span class="mut small">≈${usd(x.notional)}</span></div><span class="mut small" style="white-space:nowrap">${esc((x.time||"").slice(5))}</span></div>`).join("")||`<div class="mut">没有符合条件的记录</div>`}</div>`:""}`;}
function bindFeed(){ const t=$("#fd-toggle"); if(t)t.onclick=()=>{feedUI.open=!feedUI.open;const y=view.scrollTop;view.innerHTML=feed(snap);view.scrollTop=y;bindFeed();};
 document.querySelectorAll("[data-fc]").forEach(b=>b.onclick=()=>{feedUI.coin=b.dataset.fc;const y=view.scrollTop;view.innerHTML=feed(snap);view.scrollTop=y;bindFeed();});
 document.querySelectorAll("[data-fa]").forEach(b=>b.onclick=()=>{feedUI.act=b.dataset.fa;const y=view.scrollTop;view.innerHTML=feed(snap);view.scrollTop=y;bindFeed();}); }

function me(d){const l=d.license,m=d.me,exp=new Date(l.expires_at*1000),owner=l.kind==="owner";
 return `<div class="card"><h3>授权状态</h3>
 <div class="row"><span class="mut">当前</span><b class="gold">${esc(l.plan)}</b></div>
 ${owner?`<div class="row"><span class="mut">有效期</span><b>长期</b></div>`:`<div class="row"><span class="mut">剩余</span><b>${n(l.days_left,1)} 天</b></div>
 <div class="row"><span class="mut">到期</span><span>${exp.getFullYear()}-${String(exp.getMonth()+1).padStart(2,"0")}-${String(exp.getDate()).padStart(2,"0")}</span></div>`}</div>
 <div class="card"><h3>价格</h3><div class="row"><span>月付</span><b>29 USDT / 30 天</b></div>
 <div class="row"><span>免费试用</span><b>${m.trial_days} 天</b></div>
 <div class="mut small" style="margin-top:6px">${esc(m.promo)}</div><div class="mut small">${esc(m.refund)}</div>
 <div class="card" style="background:#0f151c;margin:10px 0 0"><div class="small gold">${esc(m.pay)}</div></div></div>
 <div class="card"><h3>涨跌颜色</h3><div class="seg"><button type="button" data-ud="gu" class="${getUD()==="gu"?"on":""}">绿涨红跌</button><button type="button" data-ud="ru" class="${getUD()==="ru"?"on":""}">红涨绿跌</button></div><div class="mut small">默认与 OKX 一致：绿涨红跌。</div></div>
 <div class="card"><h3>说明</h3><div class="mut small" style="line-height:1.6">本 App 只提供纸面/模拟信号与本机虚拟盘，不是投资建议，不保证收益；不会向任何交易所下真实订单，不提现、不划转，也不会索要密钥或助记词。「交易」页的资金只存在这台手机上。数据快照时间：${esc(d.as_of)} KST。</div></div>
 <button id="out" style="width:100%;padding:13px;border-radius:12px;border:1px solid var(--line);background:none;color:var(--mut);font-size:15px">退出（清除本机令牌）</button>`;}


/* ---------- 涨跌颜色（OKX 默认：绿涨红跌；可切换红涨绿跌） ---------- */
const UD_KEY="qp_updown";
function getUD(){ return localStorage.getItem(UD_KEY)==="ru"?"ru":"gu"; }
function setUD(v){ localStorage.setItem(UD_KEY,v==="ru"?"ru":"gu"); applyUD(); if(window.QPTrade&&window.QPTrade.redraw)window.QPTrade.redraw(); }
function applyUD(){ document.body.classList.toggle("ru",getUD()==="ru"); }
applyUD();
window.QPApp={getUD,setUD,token:()=>localStorage.getItem(KEY),_snap:()=>snap,_render:()=>render()};

function snapLabel(){ return snap?("数据快照 "+snap.as_of.slice(11)+" KST"+(snap._stale?" · 离线缓存":"")):""; }
function render(){ $("#ttl").textContent=TITLES[tab];
 document.querySelectorAll("#tabs button").forEach(b=>b.classList.toggle("on",b.dataset.t===tab));
 $("#app").classList.toggle("trading",tab==="trade");
 if(tab==="trade"){ stopMarks(); $("#asof").textContent=""; window.QPTrade.show(view); return; }
 if(window.QPTrade)window.QPTrade.hide();
 $("#asof").textContent=snapLabel();
 if(tab==="home"||tab==="sig")startMarks(); else stopMarks();
 if(tab==="home")pullSenti();
 if(!snap){view.innerHTML=`<div class="card mut">加载中…</div>`;return;}
 const f={home,sig,rank,feed,me}[tab]; view.innerHTML=f(snap); view.scrollTop=0;
 const o=$("#out"); if(o)o.onclick=()=>{localStorage.removeItem(KEY);localStorage.removeItem(CK);snap=null;showLock();};
 document.querySelectorAll("[data-ud]").forEach(b=>b.onclick=()=>{setUD(b.dataset.ud);render();});
 if(tab==="feed"){bindFeed();pullRatio();}
}

function showLock(msg){$("#lock").hidden=false;$("#err").textContent=msg||"";}
async function load(){
 const tok=localStorage.getItem(KEY); if(!tok){showLock();return;}
 try{const r=await fetch("/api/m/snapshot",{headers:{Authorization:"Bearer "+tok}});
  if(r.status===401){localStorage.removeItem(KEY);showLock("试用已到期或令牌无效，请重新输入试用码");return;}
  if(!r.ok)throw new Error(r.status); const ns=await r.json(); const changed=!snap||ns.as_of!==snap.as_of; snap=ns; localStorage.setItem(CK,JSON.stringify(snap)); if(changed&&!marks.live)snapMarks(); if(!changed&&tab!=="trade"){ $("#asof").textContent=snapLabel(); $("#lock").hidden=true; return; } }
 catch(e){const c=localStorage.getItem(CK); if(c){snap=JSON.parse(c);snap._stale=true;snapMarks();}else{view.innerHTML=`<div class="card dn">网络不可用，且没有缓存数据。</div>`;return;}}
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
view.addEventListener("click",e=>{ const b=e.target.closest("[data-oi]"); if(!b)return; oiCoin=b.dataset.oi; try{localStorage.setItem("qp_oi_coin",oiCoin);}catch(x){} paintSenti(); });
setInterval(()=>{ if(!document.hidden&&localStorage.getItem(KEY)&&snap&&tab!=="trade"){ const y=view.scrollTop; load().then(()=>{ if(tab!=="trade")view.scrollTop=y; }); } },60000);
let lastTouch=0; document.addEventListener("pointerdown",()=>{lastTouch=Date.now();},{passive:true});
document.addEventListener("visibilitychange",()=>{
  if(document.hidden)return;
  if(localStorage.getItem(KEY)&&tab!=="trade")load();
  if(navigator.serviceWorker&&navigator.serviceWorker.getRegistration)navigator.serviceWorker.getRegistration().then(r=>r&&r.update()).catch(()=>{});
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
