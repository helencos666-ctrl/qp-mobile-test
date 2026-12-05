(function(){
"use strict";
const $=s=>document.querySelector(s), view=$("#view");
const KEY="qp_token", CK="qp_snap";
let snap=null, tab="home";
const esc=s=>String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const n=(x,d=2)=>Number(x).toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
const pc=(x,d=2)=>(x>0?"+":"")+n(x,d)+"%";
const cls=x=>x>0?"up":x<0?"dn":"mut";
function spark(v,color){ if(!v||v.length<2) return ""; const lo=Math.min(...v),hi=Math.max(...v),r=(hi-lo)||1,W=300,H=64;
 const pts=v.map((y,i)=>(i*W/(v.length-1)).toFixed(1)+","+(H-4-(y-lo)/r*(H-8)).toFixed(1)).join(" ");
 return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="${color||"#27d17f"}" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`;}
const TITLES={home:"首页总览",sig:"信号",rank:"策略榜",feed:"大户 / 喊单",me:"我的"};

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
 <div class="card"><h3>说明</h3><div class="mut small" style="line-height:1.6">本 App 只提供纸面/模拟信号与数据，不是投资建议，不保证收益；没有下单、提现、划转功能，也不会索要密钥或助记词。数据快照时间：${esc(d.as_of)} KST。</div></div>
 <button id="out" style="width:100%;padding:13px;border-radius:12px;border:1px solid var(--line);background:none;color:var(--mut);font-size:15px">退出（清除本机令牌）</button>`;}

function render(){ $("#ttl").textContent=TITLES[tab]; $("#asof").textContent=snap?("数据快照 "+snap.as_of+" KST"+(snap._stale?" · 离线缓存":"")):"";
 document.querySelectorAll("#tabs button").forEach(b=>b.classList.toggle("on",b.dataset.t===tab));
 if(!snap){view.innerHTML=`<div class="card mut">加载中…</div>`;return;}
 const f={home,sig,rank,feed,me}[tab]; view.innerHTML=f(snap); view.scrollTop=0;
 const o=$("#out"); if(o)o.onclick=()=>{localStorage.removeItem(KEY);localStorage.removeItem(CK);snap=null;showLock();};}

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
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&localStorage.getItem(KEY))load();});
if("serviceWorker" in navigator)window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));
render(); load();
})();
