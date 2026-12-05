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
  if((tab==="sig"||tab==="home")&&Date.now()-lastTouch>400){ const y=view.scrollTop; const f=tab==="sig"?sig:home; view.innerHTML=f(snap); view.scrollTop=y; } }catch(e){}
}
function startMarks(){ stopMarks(); pullMarks(); marksTimer=setInterval(pullMarks,4000); }
function stopMarks(){ if(marksTimer){clearInterval(marksTimer);marksTimer=null;} }


/* ---------- 首页：衍生品情绪条（公开数据；爆仓只算 OKX 可见） ---------- */
let senti=null, sentiAt=0;
async function pullSenti(){
 const tok=localStorage.getItem(KEY); if(!tok||document.hidden||Date.now()-sentiAt<45000)return; sentiAt=Date.now();
 const H={headers:{Authorization:"Bearer "+tok}};
 try{ const [a,b]=await Promise.all([fetch("/api/m/sentiment",H),fetch("/api/m/ratio",H)]);
  if(a.ok)senti=await a.json(); if(b.ok)ratio=await b.json();
  if(tab==="home"){const y=view.scrollTop;view.innerHTML=home(snap);view.scrollTop=y;} }catch(e){}
}
const lastOf=a=>a&&a.length?a[a.length-1][1]:null;
function fng(){ const f=senti&&senti.fng; if(!f)return ""; const c=f.value<=25?"dn":f.value>=75?"up":"gold"; const L={"Extreme Fear":"极度恐慌","Fear":"恐慌","Neutral":"中性","Greed":"贪婪","Extreme Greed":"极度贪婪"}[f.label]||f.label;
 return `<span class="tag ${f.value<=25?"no":f.value>=75?"ok":"warn"}">恐慌贪婪 ${f.value} ${L}</span>`; }
function sentiBar(d){
 const wv=(d.feed&&d.feed.wv&&d.feed.wv.agg)||{}, now=Date.now();
 const coin=c=>{ const S=senti&&senti.coins&&senti.coins[c]||{}, R=ratio&&ratio.coins&&ratio.coins[c]||{}, W=wv[c]||{};
  const fr=S.funding==null?null:S.funding*100, acc=lastOf(R.account), tp=lastOf(R.top_pos);
  const liq=S.liq?`<span class="dn">多头 ${usd(S.liq.long_usd)}</span> / <span class="up">空头 ${usd(S.liq.short_usd)}</span> <span class="mut small">（OKX 可见，近 ${Math.max(1,Math.round((now-S.liq.since_ts)/60000))<90?Math.max(1,Math.round((now-S.liq.since_ts)/60000))+" 分钟":Math.round((now-S.liq.since_ts)/3600000)+" 小时"} ${S.liq.n} 笔）</span>`:`<span class="mut">--</span>`;
  return `<div class="card sbar"><div class="row" style="padding-top:0"><b>${c}</b><span class="mut small">永续 · 公开数据</span></div>
  <div class="grid2" style="margin:0">
   <div class="kv"><div class="k">资金费率（8h）</div><div class="v ${fr==null?"mut":fr>0?"up":fr<0?"dn":"mut"}">${fr==null?"--":(fr>0?"+":"")+n(fr,4)+"%"}</div></div>
   <div class="kv"><div class="k">持仓量 OI · ${S.oi_span_h||24}h</div><div class="v">${S.oi_usd==null?"--":usd(S.oi_usd)} <span class="small ${cls(S.oi_chg_pct)}">${S.oi_chg_pct==null?"":pc(S.oi_chg_pct,1)}</span></div></div>
   <div class="kv"><div class="k">全市场 多空比（账户）</div><div class="v">${acc==null?"--":n(acc,2)}</div></div>
   <div class="kv"><div class="k">OKX 大户 多空比（持仓）</div><div class="v">${tp==null?"--":n(tp,2)}</div></div></div>
  <div class="row" style="border:0;padding:6px 0 0"><span class="small mut">追踪鲸鱼多头占</span><span class="small">${W.long_pct==null?"--":n(W.long_pct,1)+"%"} <span class="mut">（${usd(W.long_usd||0)} 多 / ${usd(W.short_usd||0)} 空）</span></span></div>
  <div class="row" style="border:0;padding:3px 0 0;align-items:flex-start"><span class="small mut" style="white-space:nowrap">可见爆仓</span><span class="small" style="text-align:right">${liq}</span></div></div>`; };
 return `<div class="sec" style="margin-top:0">市场情绪 ${fng()}</div>${coin("BTC")}${coin("ETH")}
 <div class="mut small" style="margin:0 2px 10px">数据：OKX 公开接口、alternative.me；爆仓仅 OKX 可见部分，不是全网；纸面观察，不是下单建议。${senti?"":"（加载中…）"}</div>`; }

function home(d){const h=d.home,t=d.signals.trend_a;
 const eqs=h.sleeves.map(s=>sleeveEq(s)), tot=eqs.reduce((a,b)=>a+b,0), pnl=(tot/h.total_capital-1)*100;
 return sentiBar(d)+`<div class="card"><div class="mut small">纸面总权益（5 个策略账本合计，虚拟，随行情实时）</div>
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
