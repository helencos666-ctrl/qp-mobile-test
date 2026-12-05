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
let senti=null, multi=null, liqs=null, callers=null, leads=null, sentiAt=0, callersAt=0, leadsAt=0, oiCoin=localStorage.getItem("qp_oi_coin")||"BTC", callerFilter=localStorage.getItem("qp_caller")||"ALL";
async function pullSenti(){
 const tok=localStorage.getItem(KEY); if(!tok||document.hidden||Date.now()-sentiAt<45000)return; sentiAt=Date.now();
 const H={headers:{Authorization:"Bearer "+tok}};
 try{ const [a,b,c]=await Promise.all([fetch("/api/m/sentiment",H),fetch("/api/m/multi",H),fetch("/api/m/liqs",H)]);
  if(a.ok)senti=await a.json(); if(b.ok)multi=await b.json(); if(c.ok)liqs=await c.json();
  paintSenti(); }catch(e){}
}
async function pullCallers(){
 const tok=localStorage.getItem(KEY); if(!tok||document.hidden)return;
 const H={headers:{Authorization:"Bearer "+tok}};
 const jobs=[];
 if(Date.now()-callersAt>=60000){ callersAt=Date.now(); jobs.push(fetch("/api/m/callers",H).then(async r=>{ if(r.ok)callers=await r.json(); }).catch(()=>{})); }
 if(Date.now()-leadsAt>=60000){ leadsAt=Date.now(); jobs.push(fetch("/api/m/leads",H).then(async r=>{ if(r.ok)leads=await r.json(); }).catch(()=>{})); }
 if(jobs.length){ await Promise.all(jobs); paintFeed(); }
}
function openTradeFromFeed(asset, side){
 const raw=String(asset||"").toUpperCase();
 const a=raw.replace(/-USDT-SWAP$/,"").replace(/-USDC-SWAP$/,"").replace(/USDT$/,"").replace(/USDC$/,"");
 tradePreset={asset:a, side:(side==="short"||side==="sell")?"short":"long"};
 tab="trade"; render();
}
function paintSenti(){ if(tab!=="home")return; const b=document.getElementById("senti-box"); if(b&&snap)b.innerHTML=sentiHtml(snap); }
const lastOf=a=>a&&a.length?a[a.length-1][1]:null;
const PAL={binance:"#f3ba2f",okx:"#e8e8ea",bybit:"#f7a600",bitget:"#1fb6c1",gate:"#3b6cff",htx:"#4aa3ff",kucoin:"#23af91",deribit:"#12c2e9"};
const FNG_SEG=[["#e5484d",0,25],["#f08a3c",25,45],["#f2c94c",45,55],["#9ccc4a",55,75],["#27d17f",75,100]];
function arcPath(cx,cy,r,a0,a1){ const p=a=>[cx+r*Math.cos(a*Math.PI/180),cy+r*Math.sin(a*Math.PI/180)]; const [x0,y0]=p(a0),[x1,y1]=p(a1); return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`; }
function fngLab(s){ return {"extreme fear":"极度恐慌","fear":"恐慌","neutral":"中性","greed":"贪婪","extreme greed":"极度贪婪"}[String(s||"").toLowerCase()]||s||""; }
function fngGauge(){
 const f=senti&&senti.fng;
 const extras=(senti&&senti.fng_sources||[]).filter(x=>x.id!=="alternative");
 const chips=extras.map(x=>{ if(x.value==null) return `<div class="fng-chip mut"><b>${esc(x.name)}</b><span>—</span></div>`;
  const col=(FNG_SEG.find(s=>x.value<=s[2])||FNG_SEG[4])[0];
  return `<div class="fng-chip"><b>${esc(x.name)}</b><span style="color:${col}">${x.value} ${esc(fngLab(x.label))}</span></div>`; }).join("");
 if(!f)return `<div class="card fng"><div class="fng-t">恐慌 / 贪婪指数</div><div class="mut small">${senti?"暂无数据":"加载中…"}</div>${chips?`<div class="fng-chips">${chips}</div>`:""}</div>`;
 const v=Math.max(0,Math.min(100,f.value)), ang=180+v*1.8, col=(FNG_SEG.find(s=>v<=s[2])||FNG_SEG[4])[0];
 const L=fngLab(f.label);
 const nx=150+86*Math.cos(ang*Math.PI/180), ny=148+86*Math.sin(ang*Math.PI/180);
 const segs=FNG_SEG.map(s=>`<path d="${arcPath(150,148,108,180+s[1]*1.8+(s[1]?1.2:0),180+s[2]*1.8-1.2)}" stroke="${s[0]}" stroke-width="26" fill="none"/>`).join("");
 return `<div class="card fng"><div class="fng-t">恐慌 / 贪婪指数</div>
 <div class="fng-g"><svg viewBox="0 0 300 168" class="fng-svg" aria-label="恐慌贪婪 ${v}">${segs}
  <line x1="150" y1="148" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="150" cy="148" r="6.5" fill="#fff"/>
  <text x="28" y="164" class="fng-e" fill="#e5484d">0</text><text x="272" y="164" text-anchor="end" class="fng-e" fill="#27d17f">100</text></svg>
 <div class="fng-mid"><div class="fng-num" style="color:${col}">${v}</div></div></div>
 <div class="fng-lab" style="color:${col}">${esc(L)}</div>
 <div class="fng-src mut">昨日 ${f.prev==null?"--":f.prev} · alternative.me · 仅供参考</div>${chips?`<div class="fng-chips">${chips}</div>`:""}</div>`; }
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
function money(x){ if(x==null||x==="")return "—"; const a=Math.abs(x); return a>=1e9?"$"+n(x/1e9,2)+"B":a>=1e6?"$"+n(x/1e6,2)+"M":a>=1e3?"$"+n(x/1e3,0)+"K":"$"+n(x,0); }
function liqCard(){
 const L=liqs, u=money;
 if(!L) return `<div class="card liq-card"><div class="oi-ct">可见爆仓金额</div><div class="mut small">加载中… · 仅供参考</div></div>`;
 const w=L.windows||{}, coin=oiCoin;
 const cell=(win,side)=>{ const W=w[win]; if(!W)return "—"; const c=(W.coins&&W.coins[coin]&&W.coins[coin].total)||{}; const v=c[side]; if(v==null)return "—"; return u(v); };
 const tot=(win)=>{ const W=w[win], c=W&&W.coins&&W.coins[coin]&&W.coins[coin].total; if(!c)return "—"; return u((c.long_usd||0)+(c.short_usd||0)); };
 const all=(win)=>{ const W=w[win], c=W&&W.coins&&W.coins.ALL&&W.coins.ALL.total; if(!c)return "—"; return u((c.long_usd||0)+(c.short_usd||0)); };
 const cov=L.coverage_note||"统计中";
 const covStart=L.coverage_start?new Date(L.coverage_start*1000+9*3600e3).toISOString().replace("T"," ").slice(5,16)+" KST":"—";
 const streams=L.streams||{};
 const st=Object.keys(streams).map(k=>`${k}${streams[k]==="ok"?"":(" "+(streams[k]==="stale"?"延迟":"未接"))}`).join(" · ");
 const exs=["binance","okx","bybit","gate"];
 const exRows=exs.map(ex=>{
   const W=w["1h"], c=W&&W.coins&&W.coins[coin]&&W.coins[coin].exchanges&&W.coins[coin].exchanges[ex];
   const rest=((L.rest_fallback||{})[coin]||{}), fb=ex==="okx"?rest.okx:ex==="gate"?rest.gate:null;
   if(c) return `<div class="liq-ex"><span class="nm">${esc(ex)}</span><span class="dn">多 ${u(c.long_usd)}</span><span class="up">空 ${u(c.short_usd)}</span></div>`;
   if(fb&&(fb.long_usd||fb.short_usd)) return `<div class="liq-ex"><span class="nm">${esc(ex)} <i>REST 兜底</i></span><span class="dn">多 ${u(fb.long_usd)}</span><span class="up">空 ${u(fb.short_usd)}</span></div>`;
   return `<div class="liq-ex mut"><span class="nm">${esc(ex)}</span><span>—</span></div>`;
 }).join("");
 return `<div class="card liq-card"><div class="oi-ct">可见爆仓金额（${esc(coin)}） <span class="tag warn">仅供参考</span></div>
  <div class="mut small">${esc(cov)} · 覆盖起点 ${esc(covStart)} · ${esc(st)}</div>
  <div class="liq-tbl"><div class="liq-h"><span></span><span>1小时${(w["1h"]&&w["1h"].note)?`<i>${esc(w["1h"].note)}</i>`:""}</span><span>4小时${(w["4h"]&&w["4h"].note)?`<i>${esc(w["4h"].note)}</i>`:""}</span><span>24小时${(w["24h"]&&w["24h"].note)?`<i>${esc(w["24h"].note)}</i>`:""}</span></div>
   <div class="liq-r"><span class="dn">多头</span><span>${cell("1h","long_usd")}</span><span>${cell("4h","long_usd")}</span><span>${cell("24h","long_usd")}</span></div>
   <div class="liq-r"><span class="up">空头</span><span>${cell("1h","short_usd")}</span><span>${cell("4h","short_usd")}</span><span>${cell("24h","short_usd")}</span></div>
   <div class="liq-r"><span>合计</span><span>${tot("1h")}</span><span>${tot("4h")}</span><span>${tot("24h")}</span></div></div>
  <div class="mut small" style="margin-top:6px">全市场可见合计（已接流） 1h ${all("1h")} · 4h ${all("4h")} · 24h ${all("24h")}</div>
  <div class="liq-exs">${exRows}</div>
  <div class="mut small">Binance 每秒每品种只推最新一笔，为可见下限，不是全网。Render 休眠会造成缺口。窗口不足时显示「统计中/数据不足」。OKX/Gate REST 仅作兜底。</div></div>`; }
function sentiHtml(d){
 const M=multi&&multi.coins&&multi.coins[oiCoin], ex=(multi&&multi.exchanges)||[], W=((d.feed&&d.feed.wv&&d.feed.wv.agg)||{})[oiCoin]||{}, S=(senti&&senti.coins&&senti.coins[oiCoin])||{};
 const u=x=>x>=1e9?"$"+n(x/1e9,2)+"B":x>=1e6?"$"+n(x/1e6,0)+"M":"$"+n(x/1e3,0)+"K";
 let h=`<div class="hero-row">${fngGauge()}${oiHero(M)}</div>`+oiList(M)+liqCard();
 if(M){
  // ring gauges
  const fr=M.funding_avg==null?null:M.funding_avg*100, chg=M.chg_all;
  const liqO=S.liq||{long_usd:0,short_usd:0}, lg=M.liq_gate||{long_usd:0,short_usd:0};
  const w24=liqs&&liqs.windows&&liqs.windows["24h"]&&liqs.windows["24h"].coins&&liqs.windows["24h"].coins[oiCoin];
  const lL=(w24&&w24.total&&(w24.total.long_usd||w24.total.short_usd))?w24.total.long_usd:(liqO.long_usd+lg.long_usd);
  const lS=(w24&&w24.total&&(w24.total.long_usd||w24.total.short_usd))?w24.total.short_usd:(liqO.short_usd+lg.short_usd);
  const rings=[
   ring({label:"资金费率(8h 均值)",num:fr==null?"--":(fr>0?"+":"")+n(fr,4)+"%",frac:fr==null?0:Math.abs(fr)/0.05,color:fr==null?"#555":fr>=0?"var(--up)":"var(--dn)",note:"按 OI 加权 · "+M.n_ok+"家"}),
   ring({label:"OI 24h 变化",num:chg==null?"--":(chg>0?"+":"")+n(chg,1)+"%",frac:chg==null?0:Math.abs(chg)/30,color:chg==null?"#555":chg>=0?"var(--up)":"var(--dn)",note:M.chg_n+" 家合计"}),
   ring({label:"多空账户比",num:M.acc_avg==null?"--":n(M.acc_avg,0)+"%",sub:M.acc_avg==null?"":"多头",split:M.acc_avg==null?null:[M.acc_avg,100-M.acc_avg],note:"等权平均 · "+M.acc_n+" 家"}),
   ring({label:"大户持仓多空",num:M.top_avg==null?"--":n(M.top_avg,0)+"%",sub:M.top_avg==null?"":"多头",split:M.top_avg==null?null:[M.top_avg,100-M.top_avg],note:"Binance/OKX 大户"}),
   ring({label:"追踪鲸鱼多头占",num:W.long_pct==null?"--":n(W.long_pct,0)+"%",sub:W.long_pct==null?"":"多头",split:W.long_pct==null?null:[W.long_pct,100-W.long_pct],note:"Hyperliquid "+((W.n_long||0)+(W.n_short||0))+" 个地址"}),
   ring({label:"可见爆仓 多/空",num:(lL+lS)?u(lL+lS):"--",sub:(lL+lS)?"多"+n(lL/(lL+lS)*100,0)+"%":"",split:(lL+lS)?[lS,lL]:null,note:(w24&&w24.total)?"可见爆仓 24h 下限":"Gate 24h + OKX 可见"})];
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
let ratio=null, leadsPlat=localStorage.getItem("qp_lead_plat")||"okx", tradePreset=null, feedUI={coin:"ALL",side:"ALL"};
async function pullRatio(){ const tok=localStorage.getItem(KEY); if(!tok)return; try{ const r=await fetch("/api/m/ratio",{headers:{Authorization:"Bearer "+tok}}); if(r.ok){ratio=await r.json(); paintFeed();} }catch(e){} }
function paintFeed(){ if(tab!=="feed"||!snap)return;
 const y=view.scrollTop, ly=($("#wv-list")||{}).scrollTop||0, by=($("#lead-list")||{}).scrollTop||0;
 const b=document.getElementById("feed-box");
 if(b){ b.innerHTML=feedBody(snap); bindFeed(); }
 else { view.innerHTML=feed(snap); bindFeed(); }
 view.scrollTop=y;
 const l=$("#wv-list"); if(l) l.scrollTop=ly;
 const e=$("#lead-list"); if(e) e.scrollTop=by;
}
const usd=x=>{x=Math.abs(x);return x>=1e9?"$"+n(x/1e9,2)+"B":x>=1e6?"$"+n(x/1e6,1)+"M":x>=1e3?"$"+n(x/1e3,0)+"K":"$"+n(x,0);};
function miniSpark(rows,color){ if(!rows||rows.length<2)return ""; const v=rows.map(r=>Array.isArray(r)?r[1]:r); const lo=Math.min(...v),hi=Math.max(...v),r=(hi-lo)||1,W=72,H=24;
 const pts=v.map((y,i)=>(i*W/(v.length-1)).toFixed(1)+","+(H-2-(y-lo)/r*(H-4)).toFixed(1)).join(" ");
 return `<svg class="mini-spark" viewBox="0 0 ${W} ${H}" width="72" height="24" preserveAspectRatio="none"><polyline fill="none" stroke="${color||"#8896a5"}" stroke-width="1.5" points="${pts}"/></svg>`; }
function tinyRing(pct, col){ const R=16,C=2*Math.PI*R, fr=Math.max(0,Math.min(100,pct||0))/100;
 return `<svg class="tiny-ring" viewBox="0 0 44 44"><g transform="rotate(-90 22 22)"><circle cx="22" cy="22" r="${R}" fill="none" stroke="#222c37" stroke-width="6"/><circle cx="22" cy="22" r="${R}" fill="none" stroke="${col}" stroke-width="6" stroke-dasharray="${(fr*C).toFixed(1)} ${C.toFixed(1)}"/></g><text x="22" y="25" text-anchor="middle" style="font-size:11px;font-weight:800;fill:#fff">${pct==null?"--":n(pct,0)}</text></svg>`; }
function whaleCard(c, wv){
 const a=wv.agg[c]||{}, lp=a.long_pct, sp=lp==null?null:100-lp;
 const R=ratio&&ratio.coins&&ratio.coins[c], last=a=>a&&a.length?a[a.length-1][1]:null, pct=x=>x==null?null:x/(1+x)*100;
 const acc=R&&last(R.account), tp=R&&last(R.top_pos), ta=R&&last(R.top_acc);
 const chip=(lab,val,rows,isPct)=>{ const p=isPct?val:pct(val); return `<div class="rchip"><div class="rchip-t">${tinyRing(p, p==null?"#555":"#27d17f")}${miniSpark(rows)}</div><div class="rchip-l">${esc(lab)}</div><div class="rchip-v">${val==null?"--":(isPct?n(val,1)+"%":n(val,2))}${isPct?"": (p==null?"":" · 多"+n(p,0)+"%")}</div></div>`; };
 const wr=(pct)=>{ const R=16,C=2*Math.PI*R, fr=Math.max(0,Math.min(100,pct||0))/100;
  return `<svg class="wv-ring" viewBox="0 0 44 44"><g transform="rotate(-90 22 22)"><circle cx="22" cy="22" r="${R}" fill="none" stroke="#222c37" stroke-width="6"/><circle cx="22" cy="22" r="${R}" fill="none" stroke="#27d17f" stroke-width="6" stroke-dasharray="${(fr*C).toFixed(1)} ${C.toFixed(1)}"/></g><text x="22" y="26" text-anchor="middle" style="font-size:12px;font-weight:800;fill:#fff">${pct==null?"--":n(pct,0)}</text></svg>`; };
 return `<div class="card wv-card"><div class="wv-hd"><b>${c}</b><span class="tag warn">未经核实</span></div>
  <div class="wv-main">${wr(lp)}
   <div class="wv-nums"><div class="up">多 ${lp==null?"--":n(lp,1)+"%"} · ${a.long_usd!=null?usd(a.long_usd):"—"}</div>
    <div class="dn">空 ${sp==null?"--":n(sp,1)+"%"} · ${a.short_usd!=null?usd(a.short_usd):"—"}</div>
    <div class="mut small">${a.n_long||0}多 / ${a.n_short||0}空 · ${wv.whales.length} 个地址</div></div></div>
  <div class="rchips">${chip("账户多空",acc,R&&R.account)}${chip("大户持仓",tp,R&&R.top_pos)}${chip("大户账户",ta,R&&R.top_acc)}</div></div>`; }
function ago(ts,now){ const m=Math.max(0,Math.round((now-ts)/60)); return m<60?m+" 分钟前":m<1440?Math.round(m/60)+" 小时前":Math.round(m/1440)+" 天前"; }
function signedUsd(x){ if(x==null)return "—"; const t=(x<0?"-":(x>0?"+":""))+usd(x); return t; }
function feed(d){ return `<div id="feed-box">${feedBody(d)}</div>`; }
function feedBody(d){
 const f=d.feed,wv=f.wv||{agg:{},whales:[],clusters:[],timeline:[]};
 const now=d.server_time||Math.floor(Date.now()/1000), asof=wv.as_of?new Date(wv.as_of*1000+9*3600e3).toISOString().replace("T"," ").slice(5,16):"--";
 const people=(callers&&callers.people)||[], board=(callers&&callers.board)||[];
 const onchain=people.filter(p=>p.kind==="onchain"&&!p.error);
 const paper=people.filter(p=>p.kind==="x");
 const allMoves=wv.timeline||[];
 const sum=wv.tl_sum||{};
 const mvFilt=allMoves.filter(x=>(feedUI.coin==="ALL"||x.coin===feedUI.coin)&&(feedUI.side==="ALL"||x.side===feedUI.side));
 const nL=mvFilt.filter(x=>x.side==="long").length, nS=mvFilt.filter(x=>x.side==="short").length;
 const usdL=mvFilt.filter(x=>x.side==="long").reduce((s,x)=>s+(x.notional||0),0), usdS=mvFilt.filter(x=>x.side==="short").reduce((s,x)=>s+(x.notional||0),0);
 const filt=callerFilter==="ALL"||onchain.some(p=>p.id===callerFilter)||paper.some(p=>p.id===callerFilter)?callerFilter:"ALL";
 const shownOn=filt==="ALL"?onchain:onchain.filter(p=>p.id===filt);
 const shownPaper=filt==="ALL"?paper:paper.filter(p=>p.id===filt);
 let h=`<div class="mut small" style="margin:0 2px 8px">公开链上与公开带单的纸面观察，未经核实，不是建议。点一行可打开模拟盘对应品种（不会自动下单）。大户时间 ${asof} KST</div>`;
 h+=`<div class="sec">大户</div><div class="wv-row">${whaleCard("BTC",wv)}${whaleCard("ETH",wv)}</div>`;
 h+=`<div class="card wv-moves"><div class="wv-moves-hd">
   <div class="oi-ct">最近大户动作 <span class="mut small">近24小时 · ${mvFilt.length} 笔</span></div>
   <div class="wv-sum mut small">多 ${nL} 笔 ${usdL?usd(usdL):"—"} · 空 ${nS} 笔 ${usdS?usd(usdS):"—"} · 用手滑动翻看 · 仅供参考</div>
   <div class="chips2 slim wv-filt">${[["ALL","全部"],["long","多"],["short","空"]].map(([k,l])=>`<button type="button" data-fs="${k}" class="${feedUI.side===k?"on":""}">${l}</button>`).join("")}${[["ALL","全部"],["BTC","BTC"],["ETH","ETH"]].map(([k,l])=>`<button type="button" data-fc="${k}" class="${feedUI.coin===k?"on":""}">${l}</button>`).join("")}</div>
  </div><div class="wv-moves-list" id="wv-list">${mvFilt.map(x=>`<button type="button" class="mv mv-tap" data-trade="${esc(x.coin)}" data-side="${esc(x.side||"")}">
    <span class="t">${esc((x.time||"").slice(5))}</span>
    <span>${esc(x.actor||"")} <b class="${x.side==="long"?"up":"dn"}">${esc(x.action)}${x.side==="long"?"多":"空"} ${esc(x.coin)}</b></span>
    <span class="mut">${x.notional?usd(x.notional):""}</span>
   </button>`).join("")||`<div class="mut" style="padding:8px">暂无符合条件的记录</div>`}</div></div>`;

 /* 平台带单：只要实时持仓接口成功的交易员 */
 const plats=(leads&&leads.platforms)||[];
 const platIds=["okx","binance","bybit","bitget"];
 const platNames={okx:"OKX",binance:"Binance",bybit:"Bybit",bitget:"Bitget"};
 let plat=leadsPlat;
 if(!plats.some(p=>p.id===plat)) plat= (plats.find(p=>p.ok)||plats[0]||{}).id||"okx";
 const cur=plats.find(p=>p.id===plat)||{id:plat,name:platNames[plat]||plat,ok:false,traders:[],error:leads?null:"加载中…"};
 const leadTime=cur.as_of?new Date(cur.as_of*1000+9*3600e3).toISOString().replace("T"," ").slice(5,16)+" KST":"--";
 h+=`<div class="sec">平台带单</div><div class="card leads-card">
  <div class="oi-ct">各大平台带单员 <span class="tag warn">未核实</span></div>
  <div class="mut small">只展示能拉到实时持仓（方向/杠杆/开仓价/未实现盈亏）的交易员。空仓会标明。点持仓打开模拟盘，不会自动下单。仅供参考，不构成建议。</div>
  <div class="chips2 slim lead-tabs">${platIds.map(id=>`<button type="button" data-lp="${id}" class="${plat===id?"on":""}">${platNames[id]}</button>`).join("")}</div>`;
 if(!leads) h+=`<div class="mut" style="padding:8px">加载中…</div>`;
 else if(!cur.ok) h+=`<div class="mut" style="padding:8px">— 该平台暂无可用的公开实时持仓接口${cur.error? "（"+esc(cur.error.slice(0,80))+"）":""}</div>`;
 else {
  h+=`<div class="mut small">${esc(cur.source||"")} · ${leadTime} · ${cur.traders.length} 人</div>`;
  h+=`<div class="lead-list" id="lead-list">${(cur.traders||[]).map(t=>{
    const wr=t.win_rate, roi7=t.roi_7d, roi30=t.roi_30d;
    const pos=(t.positions||[]).map(q=>`<button type="button" class="row pos-r mv-tap" data-trade="${esc(q.coin)}" data-side="${esc(q.side)}"><span><b>${esc(q.coin)}</b> <span class="${q.side==="long"?"up":"dn"}">${q.side==="long"?"多":"空"}</span> <span class="mut small">${q.lev?n(q.lev,0)+"x":""}</span></span><span>${q.usd?usd(q.usd):""} · 入场 ${fpx(q.entry)} · <span class="${cls(q.upnl)}">${signedUsd(q.upnl)}</span></span></button>`).join("");
    return `<div class="lead-t"><div class="row" style="padding-top:0"><div><b>${esc(t.name)}</b> <span class="mut small">${esc((t.platform||"").toUpperCase())}</span>${t.url?` · <a href="${esc(t.url)}" target="_blank" rel="noopener">来源</a>`:""}</div>
      <div class="pnl-sum"><div class="${cls(t.pnl_30d)}">30日 ${t.pnl_30d==null?"—":signedUsd(t.pnl_30d)}</div><div class="mut small">7日 ${t.pnl_7d==null?"—":signedUsd(t.pnl_7d)}</div></div></div>
      <div class="kv-row"><span>ROI 30日 ${roi30==null?"—":signed(roi30,1)+"%"}</span><span>7日 ${roi7==null?"—":signed(roi7,1)+"%"}</span><span>胜率 ${wr==null?"—":n(wr,1)+"%"}</span></div>
      <div class="kv-row"><span>跟单 ${t.copiers==null?"—":n(t.copiers,0)}</span><span>AUM ${t.aum==null?"—":usd(t.aum)}</span></div>
      ${pos||`<div class="mut small">当前空仓</div>`}
    </div>`;
  }).join("")||`<div class="mut" style="padding:8px">暂无完整实时持仓数据</div>`}</div>`;
 }
 h+=`</div>`;

 /* 名人仓位：仅链上实时清算数据 */
 h+=`<div class="sec">名人仓位</div>`;
 if(!callers) h+=`<div class="card mut">加载中…</div>`;
 else if(!onchain.length) h+=`<div class="card mut">暂无完整实时数据的名人仓位</div>`;
 else {
  const bd=onchain.map(p=>({id:p.id,name:p.name,kind:"onchain",pnl:(p.realized||{}).all,span:"已实现",label:"链上公开数据"}));
  h+=`<div class="card board"><div class="oi-ct">盈亏一览</div>
   <div class="mut small">链上公开数据，公开报道归属、未经核实。仅供参考，不构成建议。</div>
   ${bd.map(b=>`<div class="bd-r"><button type="button" data-cf="${esc(b.id)}" class="nm">${esc(b.name)}</button><span class="mut small">${esc(b.span)} · ${esc(b.label||"")}</span><b class="${b.pnl==null?"mut":cls(b.pnl)}">${b.pnl==null?"—":signedUsd(b.pnl)}</b></div>`).join("")}</div>`;
  h+=`<div class="chips2 slim">${[["ALL","全部"]].concat(onchain.map(p=>[p.id,p.name])).map(([k,l])=>`<button type="button" data-cf="${k}" class="${filt===k?"on":""}">${esc(l)}</button>`).join("")}</div>`;
  shownOn.forEach(p=>{
    const r=p.realized||{};
    const when=p.fetched_at?new Date(p.fetched_at*1000+9*3600e3).toISOString().replace("T"," ").slice(5,16)+" KST":"";
    h+=`<div class="card p-card" id="p-${p.id}"><div class="row" style="padding-top:0"><div><b>${esc(p.name)}</b> ${p.name_en?`<span class="mut small">${esc(p.name_en)}</span>`:""} <span class="tag">${esc(p.region||"未公开")}</span><div class="mut small">Hyperliquid · ${esc((p.addr||"").slice(0,6)+"…"+(p.addr||"").slice(-4))} · <span class="tag warn">公开报道归属、未经核实</span></div></div>
     <div class="pnl-sum"><div class="${cls(r["30d"])}">30日 ${signedUsd(r["30d"])}</div><div class="${cls(r.all)} mut small">累计 ${signedUsd(r.all)}</div></div></div>
     <div class="kv-row"><span>账户权益 ${p.account_value==null?"—":usd(p.account_value)}</span><span class="${cls(p.upnl)}">未实现 ${signedUsd(p.upnl)}</span><span class="mut">7日 ${signedUsd(r["7d"])}</span></div>
     <div class="mut small">链上公开数据（clearinghouse / portfolio）${when?" · "+when:""}。${(p.sources||[]).map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a>`).join(" · ")}</div>
     ${(p.positions||[]).map(q=>`<button type="button" class="row pos-r mv-tap" data-trade="${esc(q.coin)}" data-side="${esc(q.side)}"><span><b>${esc(q.coin)}</b> <span class="${q.side==="long"?"up":"dn"}">${q.side==="long"?"多":"空"}</span> <span class="mut small">${q.lev?n(q.lev,0)+"x":""}</span></span><span>${usd(q.usd)} · 入场 ${fpx(q.entry)} · <span class="${cls(q.upnl)}">${signedUsd(q.upnl)}</span></span></button>`).join("")||`<div class="mut small">当前空仓</div>`}
    </div>`;
  });
 }

 if(paper.length){
  h+=`<div class="sec">喊单（纸面估算）</div><div class="mut small" style="margin:0 2px 8px">公开帖纸面跟踪，不是实时仓位，未核实，不构成建议。</div>`;
  shownPaper.forEach(p=>{
    const st=p.stats||{};
    const calls=p.calls||[];
    h+=`<div class="card p-card" id="p-${p.id}"><div class="row" style="padding-top:0"><div><b>${esc(p.name)}</b><div class="mut small">X 公开帖 · <span class="tag warn">纸面估算、未核实</span></div></div>
     <div class="pnl-sum"><div class="${cls(st.pnl_usd)}">累计 ${st.pnl_usd==null?"—":signedUsd(st.pnl_usd)}</div><div class="mut small">${st.n_closed||0} 笔已平 · 胜率 ${st.win_rate==null?"—":st.win_rate+"%"}${st.open_pnl_usd!=null?" · 持仓估算 "+signedUsd(st.open_pnl_usd):""}</div></div></div>
     <div class="mut small">${esc(st.assumption||"每单按 100 USDT 名义、按公开价估算")}。不是真实盈亏。</div>
     ${calls.map(k=>{
       const coin=(k.symbol||"").replace("-USDT-SWAP","").replace("USDT","");
       return `<button type="button" class="call-r mv-tap" data-trade="${esc(coin)}" data-side="${esc(k.side||"")}"><div class="call-h"><span><b>${esc(coin)}</b> <span class="tag ${k.side==="long"?"ok":"no"}">${k.side==="long"?"多":"空"}</span> ${k.leverage?`<span class="mut small">${esc(k.leverage)}</span>`:""} <span class="tag warn">${esc(k.status||"")}</span></span><b class="${k.pnl_pct==null?"mut":cls(k.pnl_pct)}">${k.pnl_pct==null?"—":((k.pnl_pct>0?"+":"")+n(k.pnl_pct,2)+"%")}${k.pnl_usd==null?"":" · "+signedUsd(k.pnl_usd)}</b></div>
        <div class="mut small">${k.entry!=null?"入场 "+fpx(k.entry):""}${k.exit!=null?" · 出场 "+fpx(k.exit):""}${k.opened?" · "+esc(k.opened):""}${k.source_url?` · <a href="${esc(k.source_url)}" target="_blank" rel="noopener">来源</a>`:""}</div></button>`;
     }).join("")||`<div class="mut">暂无记录</div>`}</div>`;
  });
 }
 return h; }
function bindFeed(){
 document.querySelectorAll("[data-fc]").forEach(b=>b.onclick=()=>{feedUI.coin=b.dataset.fc; paintFeed();});
 document.querySelectorAll("[data-fs]").forEach(b=>b.onclick=()=>{feedUI.side=b.dataset.fs; paintFeed();});
 document.querySelectorAll("[data-lp]").forEach(b=>b.onclick=()=>{ leadsPlat=b.dataset.lp; try{localStorage.setItem("qp_lead_plat",leadsPlat);}catch(e){} paintFeed(); });
 document.querySelectorAll("[data-cf]").forEach(b=>b.onclick=()=>{ callerFilter=b.dataset.cf; try{localStorage.setItem("qp_caller",callerFilter);}catch(e){} paintFeed(); const el=document.getElementById("p-"+callerFilter); if(el) el.scrollIntoView({block:"start"}); });
 document.querySelectorAll("[data-trade]").forEach(b=>b.onclick=e=>{ if(e.target.closest("a"))return; openTradeFromFeed(b.dataset.trade, b.dataset.side); });
}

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
 <div class="card"><h3>交易终端 <span class="tag warn">模拟盘</span></h3><div class="mut small" style="line-height:1.5;margin-bottom:8px">像 MT5：连接平台、选下单方式、搜索添加币种。只连模拟盘。</div><button type="button" data-term="1" style="width:100%;min-height:46px;border:0;border-radius:12px;background:var(--gold);color:#1a1405;font-size:16px;font-weight:700">打开交易终端</button></div>
 <div class="card"><h3>说明</h3><div class="mut small" style="line-height:1.6">本 App 只提供纸面/模拟信号与本机虚拟盘，不是投资建议，不保证收益；不会向任何交易所的真实账户下单，不提现、不划转，也不会索要助记词；「交易终端」只接受模拟盘（Demo）API Key，带提现权限的 Key 会被拒绝。「交易」页的资金只存在这台手机上。数据快照时间：${esc(d.as_of)} KST。</div></div>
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
 if(tab==="trade"){ stopMarks(); $("#asof").textContent=""; window.QPTrade.show(view); if(tradePreset&&window.QPTrade.openPreset){ window.QPTrade.openPreset(tradePreset); tradePreset=null; } return; }
 if(window.QPTrade)window.QPTrade.hide();
 $("#asof").textContent=snapLabel();
 if(tab==="home"||tab==="sig")startMarks(); else stopMarks();
 if(tab==="home")pullSenti();
 if(!snap){view.innerHTML=`<div class="card mut">加载中…</div>`;return;}
 const f={home,sig,rank,feed,me}[tab]; view.innerHTML=f(snap); view.scrollTop=0;
 const o=$("#out"); if(o)o.onclick=()=>{localStorage.removeItem(KEY);localStorage.removeItem(CK);snap=null;showLock();};
 document.querySelectorAll("[data-ud]").forEach(b=>b.onclick=()=>{setUD(b.dataset.ud);render();});
 document.querySelectorAll("[data-term]").forEach(b=>b.onclick=()=>{ $("#ttl").textContent="交易终端"; window.QPTerm.show(view,()=>render()); });
 if(tab==="feed"){bindFeed();pullRatio();pullCallers();}
}

function showLock(msg){$("#lock").hidden=false;$("#err").textContent=msg||"";}
async function load(){
 const tok=localStorage.getItem(KEY); if(!tok){showLock();return;}
 try{const r=await fetch("/api/m/snapshot",{headers:{Authorization:"Bearer "+tok}});
  if(r.status===401){localStorage.removeItem(KEY);showLock("试用已到期或令牌无效，请重新输入试用码");return;}
  if(!r.ok)throw new Error(r.status); const ns=await r.json(); const changed=!snap||ns.as_of!==snap.as_of; snap=ns; localStorage.setItem(CK,JSON.stringify(snap)); if(changed&&!marks.live)snapMarks(); if(!changed&&tab!=="trade"){ $("#asof").textContent=snapLabel(); $("#lock").hidden=true; return; } }
 catch(e){const c=localStorage.getItem(CK); if(c){snap=JSON.parse(c);snap._stale=true;snapMarks();}else{view.innerHTML=`<div class="card dn">网络不可用，且没有缓存数据。</div>`;return;}}
 $("#lock").hidden=true; if(!(window.QPTerm&&window.QPTerm.active()))render();}
async function activate(){
 const code=$("#code").value; $("#err").textContent="";
 try{const r=await fetch("/api/activate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,token:localStorage.getItem(KEY)||""})});
  const j=await r.json();
  if(r.ok){localStorage.setItem(KEY,j.token);$("#code").value="";load();}
  else $("#err").textContent={bad_code:"试用码不对",code_expired:"试用码已失效",rate_limited:"尝试太多次，请稍后再试",not_configured:"服务未配置"}[j.error]||"出错了";
 }catch(e){$("#err").textContent="网络不可用";}}
$("#go").onclick=activate; $("#code").addEventListener("keydown",e=>{if(e.key==="Enter")activate();});
document.querySelectorAll("#tabs button").forEach(b=>b.onclick=()=>{if(window.QPTerm)window.QPTerm.stop();tab=b.dataset.t;render();});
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
