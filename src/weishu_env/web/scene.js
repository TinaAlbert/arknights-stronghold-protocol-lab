"use strict";
// Rendering stays in this local client. The simulator owns every action and resulting state.
const by = id => document.getElementById(id);
const esc = s => String(s ?? "未知").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const value = n => n == null ? "—" : typeof n==="number" ? n.toLocaleString("zh-CN",{maximumFractionDigits:2}) : String(n);
const icons = {
  import:"M12 16V3m-5 5 5-5 5 5M4 14v5q0 2 2 2h12q2 0 2-2v-5",
  layers:"m3 7 9-5 9 5-9 5-9-5ZM3 12l9 5 9-5M3 17l9 5 9-5",
  tune:"M4 6h4m4 0h8M4 12h8m4 0h4M4 18h3m4 0h9M12 6a2 2 0 1 0-4 0 2 2 0 1 0 4 0M16 12a2 2 0 1 0-4 0 2 2 0 1 0 4 0M11 18a2 2 0 1 0-4 0 2 2 0 1 0 4 0",
  down:"M6 9l6 6 6-6", check:"M4 12l5 5L20 6", find:"M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6",
  star:"M12 3l2.9 5.8 6.4.9-4.7 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.7-4.5 6.4-.9z",
  undo:"M4 10h10a6 6 0 0 1 0 12h-3M10 4l-6 6 6 6",
  shuffle:"M3 6h3c6 0 6 12 12 12h3m-4-4 4 4-4 4M3 18h3q2 0 4-3m4-6q2-3 4-3h3m-4-4 4 4-4 4",
  person:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2c0-7 16-7 16 0v2",
  folder:"M3 5h7l2 3h9v12H3zM3 11h18", more:"M5 12h1m5 0h1m5 0h1",
  compass:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M16 8l-2 6-6 2 2-6z",
  reset:"M4 11a8 8 0 1 1 2 7M4 4v7h7", pin:"M10 14 3 21M15 3l6 6-6 1-3 7-5-5 7-3z",
  plus:"M5 12h14M12 5v14", first:"M5 5v14M19 5L9 12l10 7Z", last:"M19 5v14M5 5l10 7-10 7Z",
  prev:"M16 5l-7 7 7 7",next:"M8 5l7 7-7 7",play:"M7 4l13 8-13 8Z",pause:"M6 5h4v14H6ZM14 5h4v14h-4Z",
  map:"M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16",
  cards:"M4 15l-2-9 10-2 1 4M7 20V9h14v11zM11 14h6",
  shop:"M4 11v9h16v-9M4 4h16l2 6q-2 4-5 0-2 4-5 0-2 4-5 0-3 4-5 0zM10 20v-5h4v5",
  activity:"M2 13h5l3-9 4 16 3-9h5",fork:"M6 5a2 2 0 1 0 .1 0M6 15V9M6 16a2 2 0 1 0 .1 0M18 4a2 2 0 1 0 .1 0M18 8q0 8-12 8",
  stack:"M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4",
  radar:"M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l8-8",
  refresh:"M20 6V2m0 4h-4M4 18v4m0-4h4M20 6a9 9 0 0 0-16 3m0 9a9 9 0 0 0 16-3",
  order:"M5 21V3m0 1h11l-2 4 5 4H5",
  arrow:"M5 12h14M14 7l5 5-5 5",
  close:"M6 6l12 12M6 18L18 6",save:"M5 3h11l4 4v14H4V3zM8 3v6h8V3M8 21v-7h8v7",
  info:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v6M12 7v.5",
  heart:"M12 20L4 12C-2 5 8 0 12 7c4-7 14-2 8 5Z",
  blade:"M4 20l4-4M5 13l6 6M8 13l9-10h4v4L11 16",
  resist:"M12 2l8 8-8 12-8-12zM4 10h16M12 2L9 10l3 12 3-12z",
  coin:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 8l4 4-4 4-4-4z",
  rank:"M4 19l8-5 8 5M4 13l8-5 8 5M4 7l8-5 8 5",
  grid:"M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z",
  shield:"M4 5l8-3 8 3v7q0 6-8 10-8-4-8-10Z M8 12l3 3 5-6",
  spawn:"M8 4H3v16h5M13 7l-5 5 5 5M8 12h13",
  diamond:"M12 3l9 9-9 9-9-9zM12 9l3 3-3 3-3-3z",
  box:"M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10",
};
function icon(key,size=17) {
  const fill = ["play","pause","first","last"].includes(key) ? "currentColor" : "none";
  return '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="'+fill+'" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="'+(icons[key]||icons.diamond)+'"/></svg>';
}
document.querySelectorAll("[data-i]").forEach(el=>{el.outerHTML=icon(el.dataset.i)});
const roles={
  "近卫":["WARRIOR","#ff997e"],"重装":["TANK","#8ebcff"],"先锋":["PIONEER","#fac46b"],
  "狙击":["SNIPER","#ff9bca"],"术师":["CASTER","#c0a0ff"],"医疗":["MEDIC","#7ce3ae"],
  "辅助":["SUPPORT","#6fdfdb"],"特种":["SPECIAL","#dfa6fb"],
};
const KIND = {
  pickBand:"选择开局",skipBand:"跳过开局选择",pickBondGroup:"选择盟约组",pickDiy:"干员配置",infoReady:"确认战场",pickCard:"选卡",
  pickCommand:"选择指令",pickReward:"晋升奖励",pickPersonalChoice:"个人奖励",end:"结束休整",buy:"购买",
  refresh:"刷新",freeze:"锁定 / 解锁",levelUp:"升级调度",useCommand:"使用指令",deploy:"部署",move:"移动",
  turn:"转向",withdraw:"撤回",sell:"出售",destroy:"销毁",equip:"装备",reorder:"整理手牌",layout:"调整站位"
};
const TYPE={spawn:"敌方入口",goal:"防守点",blocked:"禁区",path:"通路",floor:"地面通道",high:"高台",ground:"低地栅栏",
  portal:"传送出口",portal_in:"传送入口",infection:"感染地块",mire:"泥沼",grass:"草地",speedup:"加速地块",unknown:"地形待确认"};
const DEVICE={crate:"阻隔工事",platform:"射击台",mound:"障碍物",waterPlatform:"浮台"};
const FIELD={normal:"常规场",bossL:"首领左区",bossR:"首领右区"};
const ELEVATION={LOW:"低地",HIGH:"高地"};
const PASSAGE={ALL:"地面与飞行单位",FLY_ONLY:"仅飞行单位",NONE:"不可通行"};
const FACE={LEFT:"左",UP:"上",DOWN:"下",RIGHT:"右"};
// The engine exposes local action coordinates. Mirror both position and facing in the right arena.
const worldFacing=(field,dir)=>field==="bossR"&&dir==="RIGHT"?"LEFT":field==="bossR"&&dir==="LEFT"?"RIGHT":dir;
const orientedOffset=(dir,r,c)=>({UP:[c,-r],DOWN:[-c,r],LEFT:[-r,-c],RIGHT:[r,c]})[dir]||[r,c];
function facingLabel(field,dir) {
  if(!Object.hasOwn(FACE,dir))return "";
  const screen=worldFacing(field,dir);
  return "向"+FACE[screen]+(screen===dir?"":"（本席向"+FACE[dir]+"）");
}
const zoneName={board:"战场",hand:"手牌",temp:"临时区",shop:"商店",offer:"待选奖励"};
const sourceName={baseline:"固定策略",replay:"检查点回放",branch:"改选分支",model:"模型回放",trial:"模型试跑"};
const modeLabel=m=>m==="mode_single_funny"?"极速模拟":"单人 "+String(m).split("_").at(-1);
const $main=document.querySelector("main");
let game, cursor=0, timer=null, busy=false, compare=null, activeTab="active", toastTimer;
let pickerActions=[], filtered=[], page=0, jumpMarks=[], savedPath="";
const PAGE_SIZE=30;
const current=()=>game?.frames?.[cursor];
const atLimit=()=>cursor===game.steps;
const roleOf=p=>Object.hasOwn(roles,p.profession)?roles[p.profession]:["","#d9ba87"];
const row=(k,v,tone="")=>'<div class="row"><span>'+esc(k)+'</span><b class="'+tone+'">'+esc(v)+'</b></div>';
const tileKey=p=>p.row+","+p.col;
const labelOf=p=>p.name||"未知";
const tagName=p=>'<span class="name'+(labelOf(p).length>4?" long":"")+'">'+esc(labelOf(p))+'</span>';
const timeName=f=>f.round===0?"开局":"第 "+f.round+" 回合";
const money=n=>'<span class="coin">'+icon("coin")+esc(value(n))+'</span>';
function notice(message,error=false) {
  const toast=by("toast");
  toast.hidden=false;
  toast.className=error?"error":"";
  toast.textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{toast.hidden=true},error?6600:4200);
}
function locked(flag) {
  busy=flag;
  $main.setAttribute("aria-busy",String(flag));
  ["desk","welcome","timeline","config","picker"].forEach(id=>{by(id).inert=flag});
  by("generate").disabled=flag||!game;
  by("setup").disabled=flag||!game;
  by("openings").disabled=flag||!game;
  by("records").disabled=flag||!game;
  by("agent-open").disabled=flag||!game;
  if (flag) {stop();document.body.style.cursor="progress"}
  else document.body.style.cursor="";
}
async function api(url,data,timeout=60000) {
  const params=data!==undefined ?
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)} : {};
  const res=await fetch(url,{...params,cache:"no-store",signal:AbortSignal.timeout(timeout)});
  const body=await res.json();
  if(!res.ok||body.error)throw Object.assign(Error(body.error||"请求失败"),{status:res.status});
  return body;
}
async function task(f) {
  if(busy)return;
  locked(true);
  try {await f()}
  catch(error) {
    const msg=error.name==="TimeoutError"?"推演超时，请再试一次。":error instanceof TypeError?"无法读取本地服务，请确认查看器仍在运行。":error.message;
    if(!game) {
      by("status").innerHTML="<span>"+esc(msg)+'</span><button class="ghost" id="retry">重试</button>';
      by("retry").onclick=boot;
    }else {
      if(by("picker").open)by("picker").close();
      notice(msg,true);
    }
  }finally{locked(false)}
}
function fillSelect(id, pairs, selected) {
  by(id).replaceChildren(...pairs.map(([v,label])=>new Option(label,v,false,v===selected)));
}
// A new run starts at its first playable position. Explicit links can choose any frame.
function overview(state) {
  if(state.trial)return state.done?state.trial.firstStep??0:state.steps;
  if(state.branch)return Math.min(state.steps,state.branch.index+1);
  if(state.source!=="baseline")return 0;
  return state.frames.find(f=>!["band","info"].includes(f.phase)&&f.actionCount)?.index??0;
}
let homeSetup=null,pausedGame=null;
async function setupState(){
  if(homeSetup)return homeSetup;
  try{
    const state=await api("/api/setup");
    // Even a mismatched service must never turn a visit to / into a replay.
    if(state.source==="setup"&&state.id==null&&state.frames?.length===0)return state;
  }catch(err){if(err.status!==404)throw err}
  // Older local processes can serve today's web assets without a setup endpoint.
  const {modes,bands,sha256}=await api("/api/studio");
  const band=bands.find(x=>x.id==="band_bonus")||bands[0];
  return {source:"setup",id:null,frames:[],steps:0,band:band.id,bandName:band.name,
    mode:"mode_single_1",seed:1,bandPool:[band.id],preferences:{},bands,modes,operatorBook:{},
    ruleVersion:sha256,customRules:false,customPatch:null};
}
function welcome(state){
  homeSetup=state;
  if(game?.id){
    pausedGame={game,cursor};
    window.DirectPlay?.finish();window.CardDock?.close();window.FocusUI?.reset();
    window.BattleDesk?.hide();TempBar.hide();
    by("toast").hidden=true;
  }
  game=state;cursor=0;
  by("desk").hidden=by("timeline").hidden=by("home-link").hidden=true;
  by("welcome-resume").hidden=!pausedGame;
  by("version").textContent="";
  by("studio-link").href="/studio";
  fillSelect("mode",state.modes.map(m=>[m,modeLabel(m)]),state.mode);
  window.setupDesk?.sync(state,!!pausedGame);
  by("welcome-library").hidden=by("records").hidden;
  const target=by("welcome").querySelector("[data-monitor]");
  if(by("records").hidden&&target){
    target.href=by("training-link").href;
    target.querySelector("span").textContent=by("training-link").textContent;
  }
  by("status").hidden=true;by("welcome").hidden=false;
}
function clearRoute(){
  if(location.href.includes("#"))history.replaceState(history.state,"",location.pathname+location.search);
}
async function returnHome(){
  if(busy||!game?.id)return;
  await task(async()=>{
    const setup=await setupState();
    clearRoute();welcome(setup);
  });
  if(game.source==="setup"){
    window.scrollTo(0,0);
    by("welcome-start").focus({preventScroll:true});
  }
}
by("home-link").onclick=e=>{
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
  e.preventDefault();returnHome();
};
by("welcome-resume").onclick=()=>{
  if(busy||!pausedGame)return;
  setGame(pausedGame.game,pausedGame.cursor,true);
  by("home-link").focus({preventScroll:true});
};
by("welcome-library").onclick=()=>by("records").click();
by("welcome-settings").onclick=()=>by("setup").click();
function setGame(state,index,keepPlan=false,step=false) {
  window.ActionTree.connect(state,compare?.[1]===state?compare[0]:null);
  game=state;pausedGame=null;
  by("welcome").hidden=by("welcome-resume").hidden=true;by("home-link").hidden=false;
  fillSelect("mode",state.modes.map(m=>[m,modeLabel(m)]),state.mode);
  by("version").textContent=state.customRules?"· 自定义规则":"";
  window.setupDesk?.sync(state,keepPlan);
  if(by("trial-report"))by("trial-report").hidden=true;
  by("status").hidden=true;
  by("desk").hidden=by("timeline").hidden=false;
  by("scrub").max=state.steps;
  const seen = new Set();
  jumpMarks=state.frames.filter(f=>{
    if(seen.has(f.round)||f.done)return false;
    seen.add(f.round);
    return true;
  });
  by("marks").innerHTML=jumpMarks.map(f=>'<button title="'+timeName(f)+'" aria-label="跳到'+timeName(f)+'" data-go="'+f.index+'" style="left:'+(100*f.index/(state.steps||1))+'%">'+(f.round||"始")+'</button>').join("");
  show(index??overview(state),step);
  fitLabels();
}
const stepLink=/^#step=(0|[1-9]\d{0,5})(?:&tile=(\d{1,2}),(\d{1,2}))?$/;
const trialLink=/^#trial=([0-9a-f]{16})(?:&step=(0|[1-9]\d{0,5}))?$/;
window.addEventListener("hashchange",()=>{
  if(busy||document.querySelector("dialog:modal"))return;
  if(!location.hash&&game?.id)returnHome();
  else if(game?.source==="setup"&&(trialLink.test(location.hash)||stepLink.test(location.hash)))boot();
});
async function boot(){
  const anchor=location.hash.match(stepLink),replay=location.hash.match(trialLink);
  const review=!anchor&&!replay&&window.reviewRecords;
  await task(async()=>{
    // Only an explicit frame link can request the example when there is no current run.
    const initial=replay?api("/api/state?id="+replay[1]):anchor?api("/api/state").catch(async err=>{
      if(err.status!==404)throw err;
      const defaults=await setupState();
      return api("/api/run",{band:defaults.band,mode:defaults.mode,seed:defaults.seed});
    }):setupState();
    const [state]=await Promise.all([initial,PortraitView.ready(),window.TerrainUI?.prepare()]);
    if(state.source==="setup"){
      welcome(state);
      if(!review)await window.applyStartupProfile?.();
      return;
    }
    if(state.branch){
      if(state.branch.restored)savedPath="已从本机记录库恢复";
      const chain=[state],ids=new Set([state.id]);
      try{
        while(chain[0].branch){
          const id=chain[0].branch.baseId;
          if(ids.has(id))throw Error("分支关系重复");
          const parent=await api("/api/state?id="+encodeURIComponent(id));
          chain.unshift(parent);ids.add(id);
        }
      }catch{notice("部分早期记录已移出缓存，仍可查看现有分支。",true)}
      for(let i=0;i<chain.length;i++)ActionTree.connect(chain[i],chain[i-1]);
    }
    const step=anchor?Number(anchor[1]):replay?.[2]!=null?Number(replay[2]):null;
    setGame(state,step!=null&&step<=state.steps?step:undefined,Boolean(game));
    if((anchor||replay)&&step>state.steps)notice("这份回放没有第 "+step+" 步，已打开概览。");
  });
  if(game&&review)await review();
  else if(current()&&anchor?.[2]&&cursor===Number(anchor[1])){
    const index=current().board.findIndex(p=>p.row===Number(anchor[2])&&p.col===Number(anchor[3]));
    if(index>=0)inspect("board",index);
  }
}
function stat(glyph,label,n,sub,color) {
  const health=glyph==="heart"&&Number.isFinite(n)&&Number.isFinite(sub)&&sub>0;
  const line=health?';--life:'+Math.min(100,Math.max(0,100*n/sub))+'%':"";
  const note=health?' title="当前生命 '+esc(value(n))+' · 开局生命 '+esc(value(sub))+'"':"";
  return '<div class="metric'+(health?" life":"")+'" data-stat="'+glyph+'" style="--accent:'+color+line+'"'+note+'>'+icon(glyph)+'<div><label>'+label+'</label><b>'+esc(value(n))+'</b>'+
      (sub!=null?'<small>/ '+esc(value(sub))+'</small>':"")+'</div></div>';
}
function metrics(f) {
  const command=(f.uses_left==null?"":" · 剩余 "+value(f.uses_left)+" 次")+
    (f.command_cost==null?"":" · 费用 "+value(f.command_cost))+(f.done?" · 战前记录":"");
  const order=f.command?'<span id="map-foot" title="'+esc("当前指令 · "+f.command+command)+'">'+icon("order",15)+
    '<strong>'+esc(f.command)+'</strong><small>'+esc(command)+'</small></span>':"";
  by("metrics").innerHTML='<div class="hud-state"><div class="metric"><div><label>回合</label><b>'+String(f.round).padStart(2,"0")+'</b><small>/ '+esc(value(f.max_round))+'</small></div><span class="phase">'+esc(f.phase_label)+'</span></div>'+order+
    stat("heart","生命",!f.done&&f.round===0&&!f.lp?"待定":f.lp,!f.done&&f.round===0&&!f.lp?null:f.initial_lp,"var(--rose)")+
    stat("grid","已部署",f.board.length,f.deploy_cap,"var(--jade)")+'</div>';
  window.BattleDesk?.status(f);
  by("map").textContent=(f.map_name||"战场待揭晓").replace("(规程)","").replace("#"," #")+"  ·  "+(f.opening||game.bandName+"（预选）");
  window.TerrainUI?.title(f);
  by("source").textContent=game.continuation?"第 "+game.continuation.index+" 步续演":sourceName[game.source]||"离线记录";
  const m=game.model||game.modelOrigin,note=by("model-note");
  note.hidden=!m;
  if(m){
    const own=game.source==="model"&&!!game.model;
    note.textContent=(own?"":"原模型 · ")+m.modelVersion+" · 更新 "+m.update+(own&&m.truncated?" · 已截断":"")+"  ›";
    if(!own&&game.source==="branch")by("source").textContent="改选 · 固定续推";
    note.onclick=()=>details(own?"本局模型":"对照来源",
      row("实验",m.runId)+row("模型版本",m.modelVersion)+row("更新次数",m.update)+
      (own?row("模型决策",m.steps+" 次")+row("平均推理",value(m.meanMs)+" ms")+row("推理 P95",value(m.p95Ms)+" ms")+
        '<p class="note">'+(m.truncated?"已到步数上限，未正常结算。":"")+'仅统计模型选动作的时间，不含模拟推进、识图和实际操作。</p>':
        '<p class="note">这是保存的对照来源。人工改选之后由固定程序继续推演，不能计作模型表现。</p>')+
      (m.weightsSha256?'<details class="guide"><summary>权重摘要</summary><code>'+esc(m.weightsSha256)+'</code></details>':""));
  }
}
function card(p,zone,i,cls,html) {
  const role=roleOf(p);
  const coord=zone==="board"?"("+p.row+", "+p.col+")":"第 "+(p.slot+1)+" 格";
  const desc=[zoneName[zone],coord,p.name,p.tier!=null?p.tier+" 阶":"",
    p.price!=null&&!p.sold?"价格 "+p.price+" 金币":"",p.golden?"精锐":"普通",
    p.profession,p.skill_name,p.items?.length?"装备 "+p.items.length+" 件":"",p.sold?"已售":""].filter(Boolean).join(" · ");
  const item=p.kind==="item"&&["temp","hand","shop","offer"].includes(zone);
  const status=p.selectable==null?"":' data-available="'+p.selectable+'"';
  const identity=p.kind==="chess"?' data-chess-id="'+esc(p.base_id||p.id)+'"'+
    ' data-art-id="'+esc(window.WeishuFigure?.identity(p)||p.base_id||p.id)+'"'+
    (p.uid!=null?' data-unit-uid="'+esc(p.uid)+'"':""):"";
  const info=p.selectable===false&&!p.sold?desc+(zone==="shop"?" · 当前不可购买":" · 当前不可领取"):desc;
  return '<button class="'+cls+(p.golden?" golden":"")+'" style="--role:'+role[1]+'" data-zone="'+zone+'" data-index="'+i+'" aria-label="'+esc(info)+'"'+status+identity+(item?' data-gear=""':"")+'>'+html+'</button>';
}
// Terrain art is derived from public tile classes. It does not predict an enemy route.
const tileSymbols={
  high:"M3 9 12 4 21 9 12 14ZM3 13l9 5 9-5M3 17l9 5 9-5",
  ground:"M3 8h18M3 16h18M6 5v14m6-14v14m6-14v14",
  infection:"M12 2l5 10-5 10-5-10zM4 8l-2 4 3 6m15-10 2 4-3 6",
  grass:"M3 19h18m-12 0Q8 11 3 8q6 1 9 7Q11 7 16 3q-2 6-1 11 3-5 7-5-4 3-5 10",
  mire:"M2 7q2-3 5 0t5 0 5 0 5 0M2 12q2-3 5 0t5 0 5 0 5 0M2 17q2-3 5 0t5 0 5 0 5 0",
  speedup:"M3 5l7 7-7 7M12 5l7 7-7 7",
  portal:"M16 4a9 9 0 1 0 0 16M11 7l5 5-5 5M5 12h16",
  platform:"M3 13h18v4H3zM6 17v4m12-4v4M12 10V2m-4 4 4-4 4 4",
  crate:"M4 5h16v14H4zM5 6l14 12M19 6 5 18",
  boss:"M3 6l4 4 5-7 5 7 4-4-2 12H5zM7 21h10M12 10v4"
};
function terrainSymbol(kind) {
  if(kind==="goal"||kind==="spawn")return icon(kind==="goal"?"shield":"spawn",21);
  const path=tileSymbols[kind]||tileSymbols[{portal_in:"portal",waterPlatform:"platform",mound:"crate"}[kind]];
  return path?'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="'+path+'"/></svg>':"";
}
function boardTools(grid,legend) {
  if(by("terrain-toggle"))return;
  legend.innerHTML='<span id="map-field"></span>'+
    '<button id="ban-toggle" type="button" aria-controls="ban-panel" aria-expanded="false" title="查看本局可用与禁用的盟约">'+icon("find",15)+'盟约限制</button>'+
    '<button id="scout-toggle" type="button" aria-controls="scout" aria-expanded="false" title="按出怪口查看敌人、数量和出场时间">'+icon("radar",15)+'出怪</button>'+
    '<button id="terrain-toggle" type="button" aria-controls="board terrain-key" aria-pressed="false" title="点按切换，或按住临时查看地形">'+icon("map",14)+'看地形</button>';
  const toggle=by("terrain-toggle");
  Scout.bind();
  let hold=null,held=false;
  function release(){
    clearTimeout(hold);hold=null;
    grid.classList.remove("terrain-peek");
    Scout.doorHints();
  }
  toggle.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return;
    release();held=false;toggle.setPointerCapture(e.pointerId);
    hold=setTimeout(()=>{held=true;grid.classList.add("terrain-peek");Scout.doorHints()},250);
  };
  toggle.onpointerup=toggle.onpointercancel=toggle.onlostpointercapture=release;
  toggle.onclick=e=>{
    if(held&&e.detail){held=false;return}
    const on=grid.classList.toggle("terrain-only");
    Scout.doorHints();
    toggle.setAttribute("aria-pressed",String(on));
    toggle.innerHTML=icon("map",14)+(on?"看干员":"看地形");
    if(!on)window.TerrainUI?.clear();
  };
  grid.onkeydown=e=>{
    if(!e.target.matches(".cell"))return;
    if(e.key==="Escape"&&grid.classList.contains("terrain-only")){
      toggle.click();toggle.focus();return;
    }
    if(!grid.classList.contains("terrain-only"))return;
    const step={ArrowLeft:-1,ArrowRight:1,ArrowDown:11,ArrowUp:-11}[e.key];
    if(!step)return;
    e.stopPropagation();e.preventDefault();
    const cells=Array.from(grid.querySelectorAll(".cell")),index=cells.indexOf(e.target);
    if((step===1&&index%11===10)||(step===-1&&index%11===0))return;
    cells[index+step]?.focus();
  };
}
// A fork or undo changes the route object but keeps its tree. Never match a
// recycled unit id from an unrelated game, even if the opening was identical.
function sameTree(){
  return window.ActionTree.owns(previousShelf?.game);
}
function retainFigures(parent){
  if(!sameTree())return ()=>{};
  const selector=".ws-figure[data-rest]";
  const id=el=>[el.dataset.baked,el.dataset.rest,el.dataset.faceDir,el.dataset.view].join("@");
  const old=new Map([...parent.querySelectorAll(selector)].map(el=>[id(el),el]));
  return ()=>{
    for(const next of parent.querySelectorAll(selector)){
      const key=id(next),kept=old.get(key);
      if(kept){old.delete(key);next.replaceWith(kept)}
    }
  };
}
// Match only inputs to the visible field, including clickable door hints.
// Repainting the same frame explicitly (e.g. new artwork) must still work.
function sameField(f){
  if(!sameTree()||previousShelf.index===f.index)return false;
  const prior=previousShelf.game.frames[previousShelf.index];
  return ["map","deploy_field","round","phase","done","board","terrain","tiles","boss_starts","enemies"]
    .every(k=>prior[k]===f[k]||JSON.stringify(prior[k])===JSON.stringify(f[k]));
}
function board(f,prev,step) {
  const grid=by("board"),legend=by("legend"),field=f.deploy_field,mirror=field==="bossR";
  const old=new Map((prev?.board||[]).map(p=>[tileKey(p),p]));
  function changed(p){
    const u=old.get(tileKey(p));
    return !!prev&&!f.done&&(!u||u.uid!==p.uid||u.dir!==p.dir||u.golden!==p.golden||u.items.length!==p.items.length);
  }
  const stable=sameField(f);
  if(!stable||!step||Math.abs(previousShelf.index-f.index)!==1)window.WeishuFigure?.cancelDeploy?.();
  if(stable){
    // Leave the scene mounted. Even a detach/attach can interrupt a running
    // animation. The previous-step outline belongs to the current route.
    for(const cell of grid.querySelectorAll(".unit")){
      cell.classList.toggle("changed",changed(f.board[Number(cell.dataset.index)]));
    }
    return;
  }
  boardTools(grid,legend);
  const units=new Map(f.board.map((p,i)=>[tileKey(p),[p,i]]));
  const deploy=new Map(f.tiles.map(t=>[tileKey(t),t.position]));
  const boss=new Set((f.boss_starts||[]).map(tileKey));
  const area=FIELD[field]||"场地待确认";
  const terrain=f.terrain.slice().sort((a,b)=>b.row-a.row||(mirror?b.col-a.col:a.col-b.col));
  const kinds=new Set(),descriptions=[];
  grid.dataset.field=field||"unknown";
  grid.classList.toggle("has-margin",terrain.every(t=>t.col>=2||
    (t.kind==="blocked"&&!units.has(tileKey(t))&&!deploy.has(tileKey(t)))));
  grid.setAttribute("aria-label",area+" · 场上干员和地形");
  by("map-field").textContent=field==="normal"?"":area;
  let html='<span class="axis"></span>';
  for(let i=0;i<11;i++)html+='<span class="axis">'+(mirror?10-i:i)+'</span>';
  for(const t of terrain){
    if(t.col===(mirror?10:0))html+='<span class="axis">'+t.row+'</span>';
    const key=tileKey(t),kind=Object.hasOwn(TYPE,t.kind)?t.kind:"unknown";
    const device=Object.hasOwn(DEVICE,t.device)?t.device:null;
    const mark=boss.has(key)?"boss":device||kind;
    const label=mark==="boss"?"首领入口":DEVICE[mark]||TYPE[mark];
    const gate=["goal","spawn","portal","portal_in","boss"].includes(mark);
    const symbol=terrainSymbol(mark);
    if(symbol&&!gate)kinds.add(mark);
    const position=deploy.get(key);
    const availability=position==="ranged"?"仅限远程位":position==="melee"?"常规部署位":
       position||!field||!f.tiles.length?"部署信息未显示":"不在部署区";
    const placeable=position==="ranged"||position==="melee";
    const facts=[TYPE[kind],DEVICE[device],boss.has(key)?"首领入口":"",availability].filter(Boolean);
    const desc=["("+key+")",...facts].join(" · ");
    descriptions.push({desc,kind,position,facts,t});
    const cls="cell "+kind+(device?" device-"+device:"")+(boss.has(key)?" boss-start":"")+(placeable?" placeable":"");
    const marker=(window.TerrainUI?.surface(f,t,mark)||"")+'<span aria-hidden="true" class="terrain-mark'+(gate?" gate":"")+'">'+symbol+
      (symbol||mark==="path"||mark==="floor"?'<span>'+label+'</span>':"")+'</span>'+
      (placeable?'<span class="align" aria-hidden="true"></span><span class="align-end" aria-hidden="true"></span>':"");
    if(units.has(key)){
      const [p,i]=units.get(key),dir=worldFacing(field,p.dir);
      const sprite=window.WeishuFigure?.render(p,{facing:dir,elite:p.golden});
      const figure=sprite||'<span class="portrait">'+PortraitView.operator(p)+'</span>';
      const details=window.BattleDesk?BattleDesk.token(p,figure,dir):figure+tagName(p)+
        (Object.hasOwn(FACE,dir)?'<span aria-hidden="true" class="facing '+dir.toLowerCase()+'">▶</span>':"");
      html+=card(p,"board",i,cls+" unit"+(sprite?" has-sprite":"")+(changed(p)?" changed":""),marker+details);
    }else{
      html+='<button type="button" class="'+cls+'" tabindex="-1" aria-label="'+esc(desc)+'" title="'+esc(desc)+'">'+marker+'</button>';
    }
  }
  const restoreFigures=retainFigures(grid);
  grid.innerHTML=window.TerrainUI?.stage(f,html)??html;
  restoreFigures();
  const cells=grid.querySelectorAll(".cell");
  cells.forEach((cell,i)=>{
    const {desc,kind,position,t}=descriptions[i];
    cell.dataset.row=t.row;cell.dataset.col=t.col;
    cell.dataset.kind=kind;cell.dataset.position=position||"";
    if(cell.classList.contains("unit")){
      const dir=facingLabel(field,f.board[Number(cell.dataset.index)].dir);
      const text=[cell.getAttribute("aria-label"),dir,desc.slice(desc.indexOf(" · ")+3)].filter(Boolean).join(" · ");
      cell.removeAttribute("title");cell.setAttribute("aria-label",text);
    }
    cell.onclick=e=>{
      if(cell.classList.contains("unit")&&!grid.classList.contains("terrain-only"))return;
      e.stopPropagation();
      const {facts}=descriptions[i];
      const effect=window.TerrainUI?.effect(f,cell.dataset.material);
      const body=(effect?'<p class="terrain-effect">'+esc(effect)+'</p>':"")+
        row("场地",area)+row("本席坐标","("+t.row+", "+t.col+")")+
        row("地形",[facts[0],ELEVATION[t.height]].filter(Boolean).join(" · "))+
        (PASSAGE[t.passable]?row("底图通行",PASSAGE[t.passable]):"")+
        (DEVICE[t.device]?row("地图装置",DEVICE[t.device]):"")+
        (boss.has(tileKey(t))?row("敌方预告","首领入口"):"")+row("部署区域",facts.at(-1))+
        (units.has(tileKey(t))?row("当前干员",units.get(tileKey(t))[0].name):"");
      details(DEVICE[t.device]||TYPE[kind],body);
    };
  });
  // A single additional keyboard entry point keeps all terrain reachable without 44 tab stops.
  const firstEmpty=grid.querySelector(".cell.placeable:not(.unit)")||grid.querySelector(".cell:not(.unit)");
  if(firstEmpty)firstEmpty.tabIndex=0;
  if(window.TerrainUI)window.TerrainUI.decorate(f,grid);
  else by("terrain-key").innerHTML=Array.from(kinds,k=>'<span class="key-'+k+'">'+terrainSymbol(k)+(DEVICE[k]||TYPE[k])+'</span>').join("");
}
// Visible temporary slots are sparse. Their position and the array index are different IDs.
const TempBar=(()=>{
  const host=by("temp"),tip=by("gear-tip"),worn=new WeakMap();
  let anchor,delay,leave;
  function hide(){
    clearTimeout(delay);clearTimeout(leave);
    if(anchor)anchor.removeAttribute("aria-describedby");
    anchor=null;tip.hidden=true;
  }
  function place(){
    if(!anchor||!anchor.isConnected||document.querySelector("dialog:modal"))return hide();
    const box=anchor.getBoundingClientRect(),bounds=tip.getBoundingClientRect(),edge=9;
    const left=Math.max(edge,Math.min(innerWidth-bounds.width-edge,box.left+(box.width-bounds.width)/2));
    const rows=anchor.closest(".inventory,#direct-gear")?.getBoundingClientRect()||box;
    let top=rows.top-bounds.height-edge;
    if(top<edge)top=Math.min(rows.bottom+edge,innerHeight-bounds.height-edge);
    if(top<box.bottom&&top+bounds.height>box.top)top=box.top-bounds.height-edge;
    tip.style.left=Math.round(left)+"px";tip.style.top=Math.max(edge,Math.round(top))+"px";
  }
  function show(target,now){
    if(!target||busy||!game||target.classList.contains("card-picked"))return;
    const frame=current(),p=worn.get(target)||frame[target.dataset.zone]?.[target.dataset.index];
    if(p?.kind!=="item")return;
    hide();
    anchor=target;
    const reveal=()=>{
      if(busy||!target.isConnected||target.classList.contains("card-picked")||current()!==frame||anchor!==target)return hide();
      const item=p.item_detail;
      const note=[p.golden?"精锐":"普通",item?.usage].filter(Boolean).join(" · ");
      tip.classList.toggle("elite-gear",Boolean(p.golden));
      tip.innerHTML='<div><b>'+esc(p.name)+'</b><small>'+esc(note)+'</small></div>'+
        '<p>'+esc(item?.desc||"本版资料没有记录具体效果。")+'</p>'+
        (item?.bond_hint?'<p class="tip-hint">'+esc(item.bond_hint)+'</p>':"");
      tip.hidden=false;
      target.setAttribute("aria-describedby",tip.id);
      place();
    };
    if(now)reveal();else delay=setTimeout(reveal,110);
  }
  function bind(collection){
    collection.addEventListener("pointerover",e=>{
      if(e.pointerType==="touch"||e.buttons)return;
      const target=e.target.closest("[data-gear]");
      if(target&&!target.contains(e.relatedTarget))show(target,false);
    });
    collection.addEventListener("pointerout",e=>{
      if(!anchor||!anchor.contains(e.target)||anchor.contains(e.relatedTarget))return;
      if(tip.hidden)hide();else leave=setTimeout(hide,120);
    });
    collection.addEventListener("focusin",e=>{
      if(e.target.matches("[data-gear]:focus-visible"))show(e.target,true);
    });
    collection.addEventListener("focusout",e=>{if(anchor===e.target)hide()});
  }
  bind(host.closest(".collection"));
  tip.onpointerenter=()=>clearTimeout(leave);
  tip.onpointerleave=hide;
  for(const name of ["click","pointerdown","visibilitychange"])document.addEventListener(name,e=>{
    if(anchor&&!tip.contains(e.target))hide();
  },true);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&anchor){e.stopPropagation();hide()}
    else if(e.key==="Enter"||e.code==="Space")hide();
  },true);
  window.addEventListener("resize",hide);
  window.addEventListener("blur",hide);
  // Scrolling the history tree after a move does not move the gear.
  window.addEventListener("scroll",e=>{
    if(anchor&&(e.target===window||e.target.contains?.(anchor)))hide();
  },true);
  function render(f,prev,forward){
    hide();
    const cells=new Map(f.temp.map((p,i)=>[p.slot,[p,i]]));
    const size=Math.max(f.tempCapacity??0,...f.temp.map(p=>p.slot+1));
    by("temp-area").hidden=!size;
    by("temp-count").textContent=f.temp.length+(f.tempCapacity!=null?" / "+size:"");
    host.style.setProperty("--slots",Math.min(5,size)||1);
    host.innerHTML=Array.from({length:size},(_,slot)=>{
      if(!cells.has(slot))return '<span class="vacant" aria-label="第 '+(slot+1)+' 格空位"></span>';
      const [p,i]=cells.get(slot);
      const changed=prev&&!f.done&&!prev.temp.some(old=>p.uid===old.uid&&p.slot===old.slot);
      const art=PortraitView.operator(p);
      const fallback='<span class="gear-short" aria-hidden="true">'+esc(Array.from(p.name||"物品").slice(-2).join(""))+'</span>';
      return card(p,"temp",i,"stowed"+(changed?(forward?" changed arrived":" changed"):""),art+tierLabel(p)+fallback+
        '<span class="gear-name" aria-hidden="true">'+esc(p.name)+'</span>');
    }).join("");
  }
  function describe(target,item){
    if(!item)return;
    worn.set(target,{kind:"item",name:item.name,golden:item.golden,item_detail:item});
    target.setAttribute("data-gear","");
  }
  return {render,bind,describe,hide,describeEffect:el=>show(el,true)};
})();
// Rank belongs to the unit, not the current (possibly discounted) market price.
const TIER_GLYPHS=["","Ⅰ","Ⅱ","Ⅲ","Ⅳ","Ⅴ","Ⅵ"];
function tierLabel(p){
  const tier=p.tier;
  return Number.isSafeInteger(tier)&&tier>0?
    '<span class="card-tier" data-tier="'+tier+'" aria-hidden="true">'+(TIER_GLYPHS[tier]||tier)+'</span>':"";
}
let previousShelf,iceTimer,freezePreview=null,cancelledFreeze=null;
function shelfIce(frozen,animate){
  const shop=by("shop"),changed=shop.classList.contains("frozen")!==frozen;
  clearTimeout(iceTimer);
  shop.classList.remove("freezing","thawing");
  shop.classList.toggle("frozen",frozen);
  if(changed&&animate){
    shop.classList.add(frozen?"freezing":"thawing");
    iceTimer=setTimeout(()=>shop.classList.remove("freezing","thawing"),480);
  }
}
function stock(f,prev,step) {
  const offer=f.offer.length>0;
  const region=offer?"offer":"shop";
  const stock=f[region];
  const oldHand=new Set((prev?.hand||[]).map(p=>p.uid));
  const forward=!f.done&&previousShelf?.game===game&&previousShelf?.index===f.index-1;
  function held(p,zone,i) {
    const figure=window.WeishuFigure?.render(p,{facing:"right",reserve:true,elite:!!p.golden});
    const body='<span class="bench-unit" aria-hidden="true">'+(figure||PortraitView.operator(p))+'</span>';
    const profession=figure?PortraitView.profession(p):"";
    const heldItems=p.item_details?.length||p.items?.length||0;
    const kit=heldItems?'<span class="bench-kit" aria-hidden="true">'+icon("box",10)+heldItems+'</span>':"";
    // Keep the authoritative slot and array index separate. A gap in the hand
    // must never shift a neighbour or attach inspect/transfer to the wrong card.
    const changed=prev&&!oldHand.has(p.uid)&&zone==="hand";
    return card(p,zone,i,"reserve"+(changed?(forward?" changed arrived":" changed"):""),
      body+tierLabel(p)+profession+kit+tagName(p).replaceAll(".",".<wbr>"));
  }
  const hand=new Map(f.hand.map((p,i)=>[p.slot,held(p,"hand",i)]));
  const size=Math.max(10,...f.hand.map(p=>p.slot+1));
  // Retain the exact same actor node across purchases, refreshes and seeks.
  // A fresh slot or a changed manual override still receives the new markup.
  const handNode=by("hand");
  const restoreFigures=retainFigures(handNode);
  handNode.innerHTML=Array.from({length:size},(_,i)=>hand.get(i)||
    '<span class="hand-slot" data-slot="'+i+'" aria-label="第 '+(i+1)+' 格空位"></span>').join("");
  restoreFigures();
  by("hand-count").textContent=f.hand.length+" / "+size;
  TempBar.render(f,prev,forward);
  by("extra").hidden=!f.choices.length;
  by("extra").innerHTML=f.choices.map(s=>"<span>"+esc(s)+"</span>").join("");
  const offerLabel={merge:"晋升奖励",command:"指令奖励"}[f.offer_source]||"待选奖励";
  by("shop-title").textContent=offer?offerLabel:"商店";
  const capacity=Math.max(offer?0:f.shopSlotCount||0,...stock.map(p=>p.slot+1));
  by("shop-count").textContent=capacity?stock.filter(p=>!p.sold).length+" / "+capacity:"";
  const funds=by("shop-funds");
  funds.hidden=!Number.isFinite(f.funds);
  funds.innerHTML='<span>'+(f.done?"战前资金":"可用资金")+'</span>'+money(f.funds);
  if(!f.done&&Number.isFinite(f.pending_funds)&&f.pending_funds!==0){
    const pending=document.createElement("span");
    pending.id="shop-pending";
    pending.textContent="待结算 "+value(f.pending_funds);
    pending.title="尚未到账，暂不可用于购买";
    funds.append(pending);
  }
  funds.title=(f.done?"战前资金 ":"可用资金 ")+value(f.funds)+
    (f.pending_funds?" · 待结算 "+value(f.pending_funds)+" 不计入可用资金":"");
  renderUpgrade(f,prev);
  by("prices").textContent=f.done?"战前记录":offer?(f.canPickReward?"可领取 · 选择后查看商店":f.hand.length>=10?"手牌已满 · 暂不可领":"当前暂无合法领取动作"):"";
  by("prices").hidden=!by("prices").textContent;
  // Only animate a direct forward refresh. Seeking, going back, re-rendering the
  // frame or loading a recording must not look like a newly purchased roll.
  const direct=previousShelf?.game===game||compare&&previousShelf?.game===compare[0]&&game===compare[1]&&
    game.branch?.index===previousShelf.index;
  const refreshed=!!direct&&previousShelf?.index===f.index-1&&prev?.nextAction?.[0]==="refresh"&&!offer&&!f.done;
  const toggle=step&&(previousShelf?.index===f.index-1&&prev?.nextAction?.[0]==="freeze"||
    previousShelf?.index===f.index+1&&previousShelf.game.frames[f.index].nextAction?.[0]==="freeze");
  previousShelf={game,index:f.index};
  by("shop").classList.toggle("refreshed",refreshed);
  shelfIce(!!f.shop_frozen&&!offer&&!f.done,toggle&&!offer&&!f.done);
  renderRefresh(f,offer,refreshed);
  renderFreeze(f,offer);
  by("shop").style.setProperty("--count",Math.min(7,Math.max(3,capacity)));
  const previous=new Map((prev?.[region]||[]).map(p=>[p.slot,p]));
  const cards=new Map(stock.map((p,i)=>{
    const chars=Math.max(1,[...String(labelOf(p))].length);
    const changed=p.sold&&previous.get(p.slot)?.sold===false;
    const price=p.price==null||p.sold||offer&&p.price===0?"":money(p.price);
    const label=p.sold?'<span class="sold-label">已售出</span>':shopTraits(p);
    const face='<span class="pair'+(chars>5?" wide-name":"")+'" style="--name-length:'+chars+'">'+
      PortraitView.operator(p)+tierLabel(p)+price+tagName(p)+'</span>';
    const ice=offer||p.sold?"":'<span class="stock-ice" aria-hidden="true"></span>';
    return [p.slot,card(p,region,i,"shop-card"+(p.sold?" sold":"")+(changed?" changed":""),face+label+ice)];
  }));
  const expanded=!offer&&prev?.nextAction?.[0]==="levelUp"&&!prev.offer.length&&capacity>prev.shopSlotCount;
  by("shop").innerHTML=capacity?Array.from({length:capacity},(_,slot)=>{
    if(cards.has(slot))return cards.get(slot);
    const opened=expanded&&(slot>=prev.shopSlotCount||previous.has(slot));
    return '<span class="empty-slot'+(opened?' opened':'')+'">'+(opened?"新增空位":"空位")+'</span>';
  }).join(""):'<span class="blank">当前阶段未显示商店</span>';
}
// Let a narrow card wrap between full bond names instead of truncating the last one.
function shopTraits(p){
  const item=p.kind==="item";
  const text=item?(p.item_detail?.usage||"装备"):p.bonds.join("·")||p.profession||"—";
  const size=Math.max(1,[...String(text)].length);
  let label=esc(text);
  if(!item&&p.bonds.length>2&&size>10){
    const split=Math.floor(p.bonds.length/2);
    label='<span>'+esc(p.bonds.slice(0,split).join("·"))+'</span><i>·</i>'+
      '<span>'+esc(p.bonds.slice(split).join("·"))+'</span>';
  }
  return '<span class="traits" style="--trait-length:'+size+'">'+label+'</span>';
}
// The simulator authorizes each shortcut. Timeline navigation stays literal.
const SHOP_KEYS={freeze:"S",refresh:"D"};
window.addEventListener("keydown",event=>{
  if(event.defaultPrevented||event.repeat||event.isComposing||event.key==="Process"||
    event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||!game)return;
  if(!current()||current().done)return;
  const key=event.code==="KeyS"?"freeze":event.code==="KeyD"?"refresh":"";
  if(!key||(busy&&!(key==="freeze"&&freezePreview)))return;
  const target=event.target;
  if(!(target instanceof Element)||target.isContentEditable||
    target.closest("input,textarea,select,[contenteditable],[role=textbox],[role=combobox],a,[inert]")||
    target!==document.body&&!target.closest("#desk,#timeline"))return;
  if(document.querySelector("dialog[open],#board:is(.terrain-only,.terrain-peek),"+
    ":is(#scout,#ban-panel,#moments-sheet,#gear-tip,#bond-tip,#terrain-tip,#strategy-tip):not([hidden])"))return;
  const button=by("shop-"+key);
  if(!button||button.disabled||button.hidden||!button.getClientRects().length)return;
  event.preventDefault();
  button.click();
});
// Keep keyboard focus just above the fixed timeline, including at browser zoom.
new ResizeObserver(([entry])=>{
  const height=entry.borderBoxSize?.[0]?.blockSize;
  if(height>0)by("shop").closest(".shop-region").style.setProperty("--shop-footer",Math.ceil(height)+3+"px");
}).observe(by("timeline"));
function shopControl(f,offer,{id,permission,verb,glyph,badge="",hint="",reason,explain}){
  const button=by("shop-"+id);
  if(!button)return;
  const enabled=f[permission]===true&&!f.done;
  const replay=enabled&&f.nextAction?.[0]===id;
  const blocked=f.done?"已结算":offer?"请先选择奖励":f.phase==="card"?"请先选卡":
    f.phase!=="prep"?"尚未开放":reason;
  const undo=id==="freeze"&&window.ActionTree.canUndoFreeze();
  const action=!enabled?blocked:undo?"撤销上一步，回到切换前的局面":
    replay?"播放当前路线的下一步":"从当前步改选"+verb;
  button.hidden=f[permission]==null||(!enabled&&(offer||f.done||f.shop_level==null));
  button.disabled=!enabled;
  button.dataset.available=String(enabled);
  const description=[verb+"商店",hint,action].filter(Boolean).join(" · ");
  button.setAttribute("aria-keyshortcuts",SHOP_KEYS[id]);
  button.setAttribute("aria-label",description);
  button.title=description+"（"+SHOP_KEYS[id]+"）";
  button.removeAttribute("aria-haspopup");
  button.innerHTML=glyph+'<span>'+verb+'</span>'+badge;
  button.onpointerdown=stop;
  button.onclick=()=>{
    if(id==="freeze"&&freezePreview){freezePreview.toggle();return}
    if(busy||current()!==f||!enabled)return;
    playLegal(id);
  };
}
async function playLegal(kind,slot,inspectIfMissing){
  if(busy||!current()||current().done){inspectIfMissing?.();return}
  stop();
  const base=game,f=current();
  try{
    // The server already checked this exact, parameter-free action for the frame.
    if(kind==="freeze"&&f.canFreeze===true)return tryAction({kind,action:["freeze"]});
    const menu=await window.DirectPlay.actionsAt(base,f);
    if(busy||game!==base||current()!==f||menu.id!==base.id||menu.index!==cursor)return;
    const choice=menu.actions.find(a=>a.kind===kind&&(slot==null||a.action[1]===slot));
    if(!choice){if(inspectIfMissing)inspectIfMissing();else notice("当前无法执行这项操作");return}
    return tryAction(choice,{keepView:true});
  }catch(err){notice(err.message||"读取操作失败",true)}
}
// A new branch rolls out the rest of the game. Show the requested ice state
// immediately, but never mutate a frame or publish an unconfirmed route.
function previewFreeze(f){
  const desk=by("desk"),button=by("shop-freeze");
  // The desk is normally inert during a request. Leave only this switch live.
  const held=[...desk.querySelectorAll(
    ":scope > aside > *, .fieldstack > :not(.collection), .collection > :not(.shop-region), "+
    ".shop-region > :not(.shop-head), .shop-head > :not(#shop-freeze)"
  )].filter(el=>!el.inert);
  for(const el of held)el.inert=true;
  desk.inert=false;
  button.setAttribute("aria-busy","true");
  const preview=freezePreview={
    apply:false,
    toggle(){
      this.apply=!this.apply;
      const frozen=this.apply?!f.shop_frozen:f.shop_frozen;
      shelfIce(frozen,true);
      button.setAttribute("aria-pressed",String(frozen));
      button.querySelector("span").textContent=frozen?"解冻":"冻结";
      button.title=(frozen?"解冻":"冻结")+"商店（S）";
      button.setAttribute("aria-label",button.title);
    },
    finish(){
      freezePreview=null;
      for(const el of held)el.inert=false;
      button.removeAttribute("aria-busy");
      if(current()===f){
        shelfIce(!!f.shop_frozen,true);
        renderFreeze(f,false);
      }
    }
  };
  preview.toggle();
  return preview;
}
function renderFreeze(f,offer){
  const button=by("shop-freeze");
  if(!button)return;
  const frozen=f.shop_frozen===true;
  const snow='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" '+
    'stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
    [0,60,120].map(d=>'<path transform="rotate('+d+' 12 12)" d="M12 1.5v21M9 3.4l3 2.5 3-2.5M9 20.6l3-2.5 3 2.5"/>').join("")+'</svg>';
  button.setAttribute("aria-pressed",String(frozen));
  shopControl(f,offer,{
    id:"freeze",permission:"canFreeze",verb:frozen?"解冻":"冻结",glyph:snow,
    hint:frozen?"下轮照常换货":"保留未售商品至下轮",
    reason:"当前不可"+(frozen?"解冻":"冻结"),
    explain:()=>row("商店",frozen?"已冻结 → 解冻":"未冻结 → 冻结","teal")+
      row("下轮开始时",frozen?"正常换货":"保留未售商品，随后自动解冻")+
      (frozen?"":row("本轮主动刷新","同时解冻"))
  });
}
function renderRefresh(f,offer,refreshed){
  const button=by("shop-refresh"),cost=f.refresh_price,free=f.free_refreshes;
  const hasFree=free>0||cost===0;
  const price=free>0?"免费 "+value(free)+" 次":cost===0?"免费":cost==null?"费用未显示":value(cost)+" 金币";
  const badge=hasFree?'<b class="free-roll">FREE'+(free>0?" ×"+esc(value(free)):"")+'</b>':cost==null?"":money(cost);
  const glyph='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">'+
    '<path d="M2 5h12V1l8 6-8 6V9H2ZM22 15H10v-4l-8 6 8 6v-4h12Z"/></svg>';
  button.dataset.mode=hasFree?"free":"paid";
  button.classList.toggle("rolled",refreshed);
  shopControl(f,offer,{
    id:"refresh",permission:"canRefresh",verb:"刷新",glyph,badge,
    hint:price+(f.shop_frozen?" · 同时解冻":""),
    reason:!hasFree&&Number.isFinite(cost)&&Number.isFinite(f.funds)&&cost>f.funds?"资金不足":"当前不可刷新",
    explain:()=>{
      const after=Number.isFinite(f.funds)&&Number.isFinite(cost)?value(f.funds-(hasFree?0:cost)):"";
      // An active Miracle can replenish the last charge during this action.
      // Show the debit only. The resulting balance comes from the next frame.
      return row("本次费用",hasFree?"免费":price,hasFree?"teal":"")+
        (free>0?row("免费刷新","现有 "+value(free)+" 次，本次消耗 1 次"):"")+
        row("可用资金",value(f.funds)+(after&&!hasFree?" → "+after:""))+
        (f.shop_frozen?row("冻结状态","刷新后解冻"):"");
    }
  });
}
function upgradeView(f,prev) {
  const level=f.shop_level,max=f.maxShopLevel,price=f.upgrade_price;
  const capped=Number.isInteger(level)&&Number.isInteger(max)&&level>=max;
  const advanced=!f.done&&prev?.nextAction?.[0]==="levelUp"&&level>prev.shop_level;
  const next=!f.done&&!capped&&Number.isInteger(level)?level+1:null;
  const cost=next==null||price==null?null:price;
  const available=f.canLevelUp&&!f.done;
  const replay=available&&f.nextAction?.[0]==="levelUp";
  let status,tone="idle";
  if(f.done)status="已结算";
  else if(capped)status="已满级";
  else if(available){
    status=replay?"播放升级":"可升级";
    tone=replay?"replay":"ready";
  }else if(f.phase==="card")status="请先选卡";
  else if(f.phase!=="prep")status="尚未开放";
  else if(f.shopChoice==="command")status="请先选指令";
  else if(f.shopChoice==="personal")status="请先选奖励";
  else if(cost==null)status="费用未显示";
  else if(f.funds!=null&&f.funds<cost)status="资金不足";
  else status="暂不可升";
  const previousLevel=advanced?prev.shop_level:null;
  const previousSize=advanced&&!prev.offer.length&&!f.offer.length?prev.shopSlotCount:null;
  return {level,max,next,cost,available,replay,advanced,previousLevel,previousSize,status,tone};
}
function renderUpgrade(f,prev) {
  const button=by("shop-upgrade"),u=upgradeView(f,prev);
  const level=esc(value(u.level))+" 级";
  const ticks=Number.isInteger(u.max)&&u.max>0&&u.max<=12&&u.level!=null
    ?'<span class="upgrade-ticks" aria-hidden="true">'+Array.from({length:u.max},(_,i)=>'<i'+(i<u.level?' class="on"':'')+'></i>').join("")+'</span>':"";
  const cost=u.cost==null?"费用未显示":u.cost===0?'<span class="coin">免费</span>':money(u.cost);
  const label=["商店 "+value(u.level)+" 级",u.next!=null?"升至 "+u.next+" 级":"",
    u.next==null?"":u.cost==null?"费用未显示":u.cost===0?"免费":"花费 "+value(u.cost)+" 金币",u.status,
    u.advanced?"刚刚升级":"",u.replay?"前进到当前路线的下一步":"查看详情"].filter(Boolean).join("，");
  button.hidden=false;
  button.dataset.state=u.tone;
  button.setAttribute("aria-label",label);
  if(u.replay)button.removeAttribute("aria-haspopup");
  else button.setAttribute("aria-haspopup","dialog");
  button.classList.toggle("has-next",u.next!=null);
  button.classList.toggle("advanced",!!u.advanced);
  const resting=u.next==null?u.status:"升级";
  button.dataset.available=String(u.available);
  button.innerHTML='<span aria-hidden="true" class="upgrade-rail"><span class="upgrade-now">'+
    '<span class="upgrade-level">'+icon("rank",16)+'<b>'+level+'</b></span>'+ticks+
    '<span class="upgrade-caption">'+(u.replay?icon("play",11):"")+esc(resting)+'</span></span>'+
    (u.next==null?"":'<span class="upgrade-preview"><span class="upgrade-next">'+esc(u.level)+
      icon("arrow",14)+esc(u.next)+' 级</span><span class="upgrade-cost">'+cost+'</span></span>')+'</span>';
  button.onpointerdown=stop;
  button.onclick=()=>inspectUpgrade(f,u);
}
function inspectUpgrade(f,u) {
  if(busy||current()!==f)return;
  if(u.available){playLegal("levelUp");return}
  const level=value(u.level)+" 级"+(u.max!=null?" / "+value(u.max)+" 级":"");
  const layout=f.upgradeSlots;
  const body=row("商店等级",level)+
    (u.advanced?row("刚刚升级",value(u.previousLevel)+" 级 → "+value(u.level)+" 级","teal"):"")+
    (u.previousSize!=null?row("货架格数",u.previousSize===f.shopSlotCount?value(f.shopSlotCount)+" 格，未变":
        value(u.previousSize)+" 格 → "+value(f.shopSlotCount)+" 格"):"")+
    row("当前状态",u.status,u.available?"teal":"")+
    (u.next!=null?row("下一级",value(u.next)+" 级")+
      row("升级费用",u.cost==null?"未显示":u.cost===0?"免费":value(u.cost))+
      row("可用资金",value(f.funds))+
      (f.pending_funds?row("待结算（暂不可用）",value(f.pending_funds)):"")+
      (Number.isInteger(layout?.chess)&&Number.isInteger(layout.item)?
        row("下一级标准货架","干员 "+layout.chess+" 格 · 物品 "+layout.item+" 格"):""):"")+
    (f.done?'<p class="note">商店沿用结算前的记录，本局已结束。</p>':"");
  details("商店升级 · "+timeName(f),body);
}
function verdict(f) {
  if(!f.done)return "记录到此";
  if(f.result.victory===true)return "胜利";
  if(f.result.victory!==false)return "已结算";
  // A boss announcement or a preview alone is not evidence of entering combat.
  if(game?.frames.some(p=>p.boss_round!=null&&p.round===p.boss_round&&p.nextAction?.[0]==="end"))return "最终战落败";
  if(f.result.reason==="eliminated"||(f.boss_round!=null&&f.round<f.boss_round))return "道中落败";
  return "落败";
}
const endPanel=by("settlement");
function settleFrame(f){
  const terminal=f.done===true;
  const interrupted=by("interruption");
  endPanel.hidden=!terminal;
  for(const area of document.querySelectorAll(".fieldstack>.arena,.fieldstack>.collection")){
    area.inert=terminal;
  }
  interrupted.hidden=terminal||!atLimit();
  if(!interrupted.hidden){
    const t=game.trial;
    const title=t?({cancelled:"已手动停止",timeout:"试跑超时",limit:"达到步数上限",
      sequence_end:"操作序列用完",unavailable:"序列操作不可用",error:"模型运行异常"}[t.reason]||"试跑中止"):
      game.model?.truncated?"模型记录截断":"记录到此";
    interrupted.querySelector("strong").textContent=title+" · 未结算";
    const detail=t&&["unavailable","error"].includes(t.reason)?t.detail+" ":"";
    interrupted.querySelector("span").textContent=detail+(f.actionCount?"可从当前局面继续操作。":"可回到此前的决策。");
  }
  if(!terminal)return;
  const r=f.result;
  const title=verdict(f);
  endPanel.dataset.tone=r.victory===true?"win":r.victory===false?"loss":"closed";
  by("settlement-title").textContent=title;
  by("settlement-stage").textContent=[f.opening||game.bandName,modeLabel(game.mode)].filter(Boolean).join("  ·  ");
  const stats=[["通过回合",r.rounds_passed,"rank"],["击杀",r.kills,"radar"],["漏怪",r.leaks,"spawn"]];
  by("settlement-stats").innerHTML=stats.filter(([,n])=>Number.isFinite(n))
    .map(([label,n,glyph])=>"<div><dt>"+icon(glyph,16)+label+"</dt><dd>"+esc(value(n))+"</dd></div>").join("");
  const last=game.frames.findLastIndex(g=>!g.done&&g.actionCount>0&&g.nextAction);
  const first=last<0?-1:game.frames.findIndex(g=>g.round===game.frames[last].round&&g.actionCount>0);
  by("settlement-last").hidden=last<0;
  by("settlement-round").hidden=first<0||first>=last;
  by("settlement-last").onclick=()=>go(last);
  by("settlement-round").onclick=()=>go(first);
}
function decisions(f) {
  const changes=f.changes.length?f.changes.map(s=>{
    const diff=s.match(/(-?\d+(?:\.\d+)?) → (-?\d+(?:\.\d+)?)/);
    const tone=diff?(Number(diff[1])<Number(diff[2])?"rise":"fall"):"";
    const delta=diff?Number(diff[2])-Number(diff[1]):0;
    const display=diff?s.replace(diff[0],(delta>0?"+":"−")+Number(Math.abs(delta).toPrecision(10))):s;
    return '<span class="change '+tone+'">'+esc(display)+'</span>';
  }).join(""):'<span class="note">'+(f.index?"本步无关键数值变化":"尚未执行操作")+'</span>';
  const cut=game.trial&&!f.done&&atLimit(), text=cut?game.trial.detail:f.nextLabel||verdict(f);
  by("action").innerHTML='<h3>'+esc(f.action_label)+'</h3><div class="changes">'+changes+'</div>'+
      '<div class="next-action"><span>'+(f.done?"本局结果":cut?"试跑停止":atLimit()?"记录边界":f.actor==="agent"?(game.trial?.kind==="sequence"?"序列执行":"模型选择"):f.actor==="setup"?"赛前设置":"下一步")+'</span><b>'+esc(text)+'</b></div>';
  window.TrialDrive?.report(f);
  by("cta").hidden=f.done;
  by("direct-end").hidden=f.phase!=="prep"||!f.actionCount||f.offer.length>0;
  by("action-list").disabled=!f.actionCount;

  by("alternatives").textContent="共 "+value(f.actionCount)+" 个合法操作"+(f.nextAction?"，含当前路线":"");
}
function bonds(f) {
  BondView.render(f);
}
function wave(f) {
  const enemies=f.enemies;
  const total=enemies.length&&enemies.every(e=>e.count!=null)?enemies.reduce((s,e)=>s+e.count,0):null;
  by("viewWave").hidden=!enemies.length;
  if(f.result){
    const r=f.result;
    by("wave-title").innerHTML=icon("shield")+"防守表现";
    const stats=[["完美回合",r.perfect_rounds]];
    if(r.victory||verdict(f)==="最终战落败")stats.push(["首领伤害",r.boss_damage]);
    else if(f.boss_round!=null&&f.round<f.boss_round)stats.push(["距首领战",f.boss_round-f.round+" 回合"]);
    by("wave").innerHTML='<div class="result-stats">'+stats.filter(([,n])=>n!=null)
      .map(([label,n])=>"<div>"+label+"<b>"+esc(typeof n==="string"?n:value(n))+"</b></div>").join("")+"</div>";
    return;
  }
  by("wave-title").innerHTML=icon("radar")+"战斗信息";
  const last=f.last_battle;
  by("wave").innerHTML=row("已知首领",f.boss||"未揭晓")+
      row("敌方预告",total!=null?enemies.length+" 批 · "+value(total)+" 名":"未显示")+
      (last?row("第 "+last.round+" 回合",last.leaks==null?"未显示漏怪数":"漏怪 "+value(last.leaks)+(last.perfect?" · 完美防守":""),last.perfect?"teal":last.leaks?"rose":""):"");
}
function show(index,step=false) {
  const from=cursor;
  cancelledFreeze=null;
  window.DirectPlay?.finish();
  cursor=Math.max(0,Math.min(Number(index),game.steps));
  const f=current(),prev=game.frames[cursor-1];
  metrics(f);board(f,prev,step);stock(f,prev,step);decisions(f);bonds(f);wave(f);
  settleFrame(f);
  if(step&&cursor===from+1&&prev?.nextAction?.[0]==="useCommand"){
    const info=prev.strategyInfo;
    window.DirectPlay?.commandEffect(f,prev.nextAction,info?.commandBand||info?.id||game.band,prev);
  }
  if(step&&cursor===from+1&&["deploy","move","layout"].includes(prev?.nextAction?.[0])){
    // Compare actual destinations. An occupied target can displace a second
    // operator, and a turn or a field reorder has no new landing spot.
    const old=new Map(prev.board.map(p=>[p.uid,p]));
    const landed=[];
    for(const [i,p] of f.board.entries()){
      const before=old.get(p.uid);
      if(before&&before.row===p.row&&before.col===p.col)continue;
      const host=by("board").querySelector('.unit[data-index="'+i+'"] .ws-figure[data-baked]');
      if(host)landed.push(host);
    }
    if(landed.length)window.WeishuFigure?.enter?.(landed,timer===null?1:Number(by("speed").value));
  }
  Scout.render(f);
  window.MapAtlas?.frame(f);
  if(f.done)window.CardDock?.close();else window.CardDock?.sync(f);
  window.FocusUI?.sync(f);
  by("step-label").innerHTML='<strong>'+cursor+" / "+game.steps+"</strong> 步　"+esc(timeName(f))+" · "+esc(f.phase_label);
  const slider=by("scrub");
  slider.value=cursor;
  slider.setAttribute("aria-valuetext",by("step-label").textContent);
  slider.style.setProperty("--progress",cursor*100/(game.steps||1)+"%");
  by("first").disabled=by("prev").disabled=cursor===0;
  by("last").disabled=by("next").disabled=atLimit();
  by("play").disabled=game.steps===0;
  document.querySelectorAll("[data-go]").forEach((el,i)=>el.setAttribute("aria-current",String(jumpMarks[i].round===f.round)));
  if(atLimit())stop();
  // Following the newest entry reads the scroller's extent. Commit every
  // other panel first, so that read also serves the rest of this frame.
  ReplayHistory.render(f);
  window.DirectPlay?.prepare?.();
}
function fitLabels(){
  const marks=[...by("marks").children];
  if(!marks.length)return;
  const width=by("marks").clientWidth;
  if(!width)return;
  const x=marks.map(el=>parseFloat(el.style.left)*width/100);
  const gap=Math.min(25,(width-8)/Math.max(1,marks.length-1));
  for(let i=1;i<marks.length;i++)x[i]=Math.max(x[i],x[i-1]+gap);
  x[x.length-1]=Math.min(x.at(-1),width);
  for(let i=x.length-2;i>=0;i--)x[i]=Math.min(x[i],x[i+1]-gap);
  marks.forEach((el,i)=>{
    const shift=x[i]-parseFloat(el.style.left)*width/100;
    el.style.setProperty("--shift",shift+"px");
  });
}
// Button positions only change with a new replay or the track's width.
if(window.ResizeObserver)new ResizeObserver(fitLabels).observe(by("marks"));
else window.addEventListener("resize",fitLabels);
function stop(){
  if(timer!==null){clearInterval(timer);queueMicrotask(()=>window.DirectPlay?.prepare?.())}
  timer=null;
  by("play").innerHTML=icon("play");
  by("play").setAttribute("aria-label","播放");
}
function play(){
  if(timer!==null){stop();return}
  window.CardDock?.close();
  if(atLimit())show(0);
  by("play").innerHTML=icon("pause");
  by("play").setAttribute("aria-label","暂停");
  timer=setInterval(()=>show(cursor+1,true),1000/Number(by("speed").value));
}
function go(n,step=false){stop();show(n,step)}
function details(title,body){
  stop();
  window.CardDock?.close();
  by("detail-title").textContent=title;
  by("detail-body").innerHTML=body;
  by("details").showModal();
  by("details").scrollTop=by("detail-body").scrollTop=0;
}
function revealInDetail(node){
  requestAnimationFrame(()=>{
    const panel=by("detail-body");
    if(!by("details").open||!panel.contains(node)||node.hidden||node.open===false)return;
    const area=panel.getBoundingClientRect(),box=node.getBoundingClientRect();
    if(box.top<area.top||box.bottom>area.bottom){
      panel.scrollTop+=box.height>=area.height||box.top<area.top?box.top-area.top:box.bottom-area.bottom+3;
    }
  });
}
by("detail-body").addEventListener("toggle",event=>{
  if(event.target.open)revealInDetail(event.target);
},true);
function itemText(item){
  const hint=item.bond_hint;
  return '<div class="item-effect"><p>'+esc(item.desc||"本版资料没有记录具体效果。")+'</p>'+
    (hint?'<p class="item-hint">'+esc(hint)+'</p>':"")+
    (item.merge_count?'<small>'+esc(item.merge_count)+' 件可合成精锐版本</small>':"")+'</div>';
}
function equipment(p){
  const rows=p.item_details||[], slots=p.equip_capacity;
  if(!rows.length)return row("装备",p.items?.join("、")||(slots!=null?"未携带 · 0 / "+slots:"未显示"));
  return '<section class="gear"><h3>随身装备 <small>'+rows.length+(slots!=null?" / "+slots:"")+'</small></h3>'+
    rows.map(item=>{
      const meta=[item.golden?"精锐":"普通",item.tier!=null?item.tier+" 阶":"",item.usage].filter(Boolean);
      return '<details class="item-info'+(item.golden?" elite-gear":"")+'"><summary>'+PortraitView.picture(item.base_id)+
        '<span>'+esc(item.name)+'</span><small>'+esc(meta.join(" · "))+'</small>'+icon("down",15)+
        '</summary>'+itemText(item)+'</details>';
    }).join("")+'</section>';
}
function inspect(zone,i,follow=false,preview=false) {
  if(current()?.done)return;
  const p=current()[zone]?.[i]; if(!p)return;
  if(!follow&&busy)return;
  if(window.CardDock?.toggled(zone,i,follow,preview))return;
  const basic=(p.profession|| (p.kind==="item"?"装备":"卡片"))+(p.golden?" · 精锐":" · 普通");
  const position=zone==="board"?"("+p.row+", "+p.col+")　"+facingLabel(current().deploy_field,p.dir):"第 "+(p.slot+1)+" 格";
  const swap=p.sell_price!=null&&!current().done&&["board","hand","temp"].includes(zone)&&
    window.DirectPlay?.saleQuote(game,current(),p).swap;
  const prices=(p.price!=null?row("价格",value(p.price)+(p.sold?" · 已售出":"")):"")+
    (swap?row("出售效果","与商店换牌 · +0"):p.sell_price!=null?row("出售价格",value(p.sell_price)):"");
  const body=window.CardDock?CardDock.overview(p,prices):
    row(zoneName[zone],position)+row("类型",basic+(p.tier!=null?" · "+p.tier+" 阶":""))+
    (p.kind==="item"?(p.item_detail?.usage?row("使用方式",p.item_detail.usage):""):
      '<div id="card-bonds">'+row("盟约",p.bonds.join(" · ")||"未显示")+'</div>')+
    (p.kind==="chess"?row("携带技能",p.skill!=null?"技能 "+p.skill+"　"+(p.skill_name||""):"未显示")+
     row("模组",p.module||"未显示"):"")+
    prices+
    (p.kind==="chess"?equipment(p):p.item_detail?itemText(p.item_detail):"");
  if(window.CardDock)CardDock.show(p,zone,i,body,position,basic,follow,preview);
  else details(p.name,body);
  if(p.kind==="chess"||p.kind==="item")by("detail-title").insertAdjacentHTML("afterbegin",PortraitView.picture(p.base_id||p.id));
  if(current().done)by("detail-body").insertAdjacentHTML("afterbegin",
    '<p class="note">'+(zone==="board"?"结算阵容 · 配装和朝向沿用最后可核对的战前记录。":"结算前最后一次可见的记录。")+'</p>');
  if(p.kind==="chess"){
    BondView.onCard(p,current());
    window.setupDesk?.attachEffects(p);
    CardStats.attach(p);
  }
  if(p.uid!=null)by("detail-body").insertAdjacentHTML("beforeend",'<span class="card-identity">个体编号<b>'+esc(p.uid)+'</b></span>');
  PieceActions.attach(zone,p);
  window.CardDock?.finish();
}
function waveDetails(){
  Scout.allTimes(current());
}
function about(){
  const guide=(heading,text)=>'<details class="guide"><summary>'+esc(heading)+'</summary><p>'+esc(text)+'</p></details>';
  details("回放说明",'<p>离线模拟按决策点回放。战斗显示当时可见的预告和结算。请看「决策记录」区分模型、固定策略与人工改选。</p>'+
      guide("怎样看关键节点？","在时间轴点「关键节点」按掉血、晋升、商店升级和首领战筛选。按 [ 和 ] 前后跳转。按 F 进入或退出专注演示，保留当前进度。")+
      guide("怎么看干员和装备？","悬停预览，点击固定。技能范围改变时点小图切换场上标记。再点原卡、空地或按 Esc 收起。悬停商店干员会提示同名普通干员，能直接合成时商品会标注「可晋升」。")+
    guide("怎么选开局、改配装？","点顶部「开局」。选一种固定开局，选多种则每局从可用项等概率抽取。到「干员配装」查看所选技能和模组的效果。想下次沿用，可到「我的方案」保存并设为默认。")+
    guide("怎样看本局策略？","悬停或用 Tab 聚焦战场右上角的策略头像，查看开局效果和当前指令。点击头像固定提示，再点一次或按 Esc 收起。")+
    guide("哪些盟约能激活？","绿色圆环逆时针显示进度，Ⅰ 和 Ⅱ 表示已激活的档位。没有进阶档位的盟约不显示标记。悬停查看关联干员，暗色头像表示选池禁用。点「盟约限制」查看本局规则，选池受限的盟约仍可能激活。")+
    guide("敌人从哪来？","点「出怪」按入口查看，悬停看敌人资料，点按固定。可在详情里导入本地头像，或点 PRTS 图鉴打开外部资料。点击预告外的空白处收起。")+
    guide("怎样在场上操作？","点商品购买，拖动干员上场或交换位置，点原格转向。把装备拖到干员身上，有多个替换目标时选一件再确认。也可以先点选再点目标。点击方向箭头、按方向键或从圆心向外划动来确定朝向。Esc 逐层返回。")+
    guide("怎么出售干员？","休整期把手牌或场上的干员拖到商店右侧的资金区。金色亮起时看清卖价，松手提交，移开取消。也可点选干员后点资金区或底部出售按钮，再确认。若本次触发换牌，预览会显示换牌。")+
    guide("如何连续操作？","购买、拖动、换位或使用指令后可以立即继续。选择不同动作会自动分叉。按 Esc 取消当前选择。")+
    guide("如何改过去的一步？","在此前操作中悬停圆点查看动作。点圆点回到动作完成后的局面，再做其他操作。点上方分叉图标可返回上一个分歧处。")+
    guide("怎样保留分支？","此前操作旁的导出按钮会保存整棵树，包括全部分支和后续推演。旁边的保存键只把当前分支和直接来源加入本机记录库。刷新页面或开始新局前请先导出。")+
    guide("怎样看地块和商店等级？","点「看地形」会隐藏干员并展开图例，长按可以临时查看。地图编号旁的短名按本局布局归纳。商店最左边一格显示等级。鼠标移入或键盘聚焦可预览费用，点击可升级，资金不足时显示限制。")+
    guide("怎样留货或刷新？","按 S 冻结未售商品到下轮。紧接着再按 S，回到切换前的节点。中间买过商品，解冻会保留这笔购买。按 D 主动刷新会同时解冻。FREE 后的数字是免费刷新余次。")+
    guide("在哪里看训练和采集？","顶部「训练监控」查看训练器写入的指标，点「记录库」里的「采集进度」查看已落盘的局数。模型对局在记录库中单独分类。")+
    row("开始 / 暂停","空格")+row("前进 / 后退","→ / ←")+row("开局 / 结尾","Home / End")+
    row("冻结或解冻 / 刷新商店","S / D")+
    '<details class="guide" id="run-info"><summary>本局设置与版本</summary>'+
    row("开局策略",game.bandName)+row("单人模式",modeLabel(game.mode))+row("随机种子",game.seed)+
    (game.mapSelection?.pool?row("地图池",game.mapSelection.pool.map(id=>"#"+id.slice(-2)).join("、")):"")+
    (game.mapSelection?row(game.mapSelection.pool?"抽中地图":"指定地图",window.MapAtlas?.label(game.mapSelection.id)||game.mapSelection.id)+
      row("查找起始种子",game.mapSelection.requestedSeed):"")+
    (game.openingDraw?row("开局抽签",game.openingDraw.pool.length+" 选 1 · 种子 "+game.openingDraw.seed)+
      row("抽中",game.bands.find(b=>b.id===game.openingDraw.band)?.name+(game.openingDraw.overridden?"（之后改选）":""))+
      '<p class="note">候选顺序</p><p>'+esc(game.openingDraw.pool.map(id=>game.bands.find(b=>b.id===id)?.name||id).join("、"))+'</p>':"")+
    '<p class="note">规则版本</p><code>'+esc(game.ruleVersion)+'</code><p class="note">引擎版本</p><code>'+esc(game.engineVersion)+'</code></details>');
}
function optionIds([kind,first,second,third]){
  if(kind==="equip")return [first,second,third].filter(Number.isInteger);
  if(kind==="useCommand")return Number.isInteger(second?.uid)?[second.uid]:[];
  return ["turn","move","sell","destroy","withdraw","reorder","deploy"].includes(kind)&&Number.isInteger(first)?[first]:[];
}
function filterChoices(){
  const query=by("search").value.toLowerCase().replaceAll("＃","#");
  const ids=Array.from(query.matchAll(/#([0-9]+)/g),m=>Number(m[1]));
  const text=query.replace(/#[0-9]+|\s/g,"").replaceAll("，",",");
  const k=by("kind").value;
  filtered=pickerActions.filter(a=>(!k||a.kind===k)&&a.label.toLowerCase().replaceAll(" ","").includes(text)&&
    ids.every(id=>optionIds(a.action).includes(id)));
  renderPage(0);
}
function renderPage(n) {
  page=n;
  by("hits").textContent=filtered.length+" 个动作";
  const pages=Math.ceil(filtered.length/PAGE_SIZE);
  by("page").textContent=(pages?page+1:0)+" / "+pages;
  by("morePage").disabled=page+1>=pages;
  by("backPage").disabled=page===0;
  const start=page*PAGE_SIZE;
  const canUndo=window.ActionTree.canUndoFreeze();
  by("options").innerHTML=filtered.slice(start,start+PAGE_SIZE).map((a,i)=>{
    const undo=canUndo&&a.kind==="freeze";
    const hint=undo?"回到切换前":a.selected?"当前路线":"从此推演 →";
    return '<button data-option="'+(start+i)+'"'+(a.selected&&!undo?" disabled":"")+'><span>'+esc(a.label)+
      (optionIds(a.action).length?" · #"+optionIds(a.action).slice(0,2).join(" → #"):"")+
      '</span><small>'+hint+'</small></button>';
  }).join("")||'<p class="empty">未找到符合条件的动作</p>';
  by("options").scrollTop=0;
}
function choose() {
  const f=current();
  if(!f||f.done||!f.actionCount)return;
  task(async()=>{
    const result=await api("/api/actions?index="+cursor+"&id="+encodeURIComponent(game.id));
    if(result.id!==game.id||result.index!==cursor)throw Error("局面发生变化，请重新选择。");
    const counts=new Map();
    pickerActions=result.actions;
    for(const a of pickerActions)counts.set(a.kind,(counts.get(a.kind)||0)+1);
    fillSelect("kind",[["","全部类型"],...[...counts].map(([k,n])=>[k,(KIND[k]||k)+" ("+n+")"])],"");
    by("picker-summary").textContent=timeName(f)+" · 第 "+(cursor+1)+" 步　当前路线为 "+(f.nextLabel||"记录到此");

    by("search").value="";
    filterChoices();
    by("picker").inert=false;
    by("picker").showModal();
    by("search").focus();
  });
}
async function tryAction(a,{keepView=true}={}) {
  if(!a||busy||!current()||current().done)return;
  const index=cursor,base=game;
  const prior=by("board").getBoundingClientRect().top;
  let updated;
  by("picker").close();
  stop();
  const reused=window.ActionTree.reuse(a.action);
  if(reused)return reused;
  await task(async()=>{
    const freeze=a.kind==="freeze"&&current().canFreeze;
    const cached=freeze&&cancelledFreeze?.frame===current()?cancelledFreeze.state:null;
    const preview=freeze&&!cached?previewFreeze(current()):null;
    try{
      const state=cached||await api("/api/branch",{id:base.id,index,action:a.action});
      if(game!==base||cursor!==index)throw Error("当前已切换位置，未显示旧局的推演结果。");
      if(preview&&!preview.apply){
        // A double click before the response stays at the original node. Reuse
        // this one result only while still on that exact frame.
        cancelledFreeze={frame:current(),state};
        return;
      }
      compare=[base,state];savedPath="";
      setGame(state,index+1,true,true);
      updated=state;
    }finally{preview?.finish()}
    if(!keepView)window.scrollTo(0,0);
    else if(innerWidth>1020&&prior<0)window.scrollBy(0,by("board").getBoundingClientRect().top-prior);

  });
  return updated;
}
function saveBranch(){
  if(!compare||savedPath)return;
  task(async()=>{
    const record=await api("/api/save",{id:compare[1].id});
    if(!record.saved)throw Error("保存失败，原分支仍在。");
    window.ActionTree.markSaved(record.path);
    notice("项目内已保存到 "+savedPath);
  });
}
async function startGame(choice) {
  if(window.TrialDrive?.active())await TrialDrive.run(choice);
  else{
    const state=await api(choice.patch?"/api/custom":"/api/run",choice);
    compare=null;savedPath="";setGame(state,undefined,true);
    if(state.openingDraw)notice("本局开局 · "+state.bandName);
  }
  // A successful new game supersedes the old link, including on refresh.
  clearRoute();
}
by("first").onclick=()=>go(0);
by("last").onclick=()=>go(game.steps);
by("prev").onclick=()=>go(cursor-1);
by("next").onclick=()=>go(cursor+1,true);
by("play").onclick=play;
by("speed").onchange=()=>{if(timer!==null){stop();play()}};
by("scrub").oninput=e=>go(e.target.valueAsNumber);
by("marks").onclick=e=>{const target=e.target.closest("[data-go]");if(target)go(target.dataset.go)};
by("desk").onclick=e=>{
  if(current()?.done)return;
  const target=e.target.closest("[data-zone]");
  if(!target)return;
  const zone=target.dataset.zone,i=Number(target.dataset.index);
  const detail=()=>inspect(zone,i);
  if(zone==="shop"||zone==="offer"){
    const card=current()[zone]?.[i];
    if(card&&!card.sold&&!e.shiftKey){playLegal(zone==="shop"?"buy":"pickReward",card.slot,detail);return}
  }
  detail();
};
by("viewWave").onclick=waveDetails;
by("about").onclick=about;
by("bond-filter").onclick=e=>{
  if(e.target.dataset.group&&activeTab!==e.target.dataset.group){
    activeTab=e.target.dataset.group;bonds(current());by("bonds").scrollTop=0;
  }
};
document.querySelectorAll(".switch").forEach(group=>group.addEventListener("keydown",e=>{
  if(e.isComposing||e.ctrlKey||e.altKey||e.metaKey||e.defaultPrevented||busy)return;
  const choices=[...group.querySelectorAll("button:not(:disabled)")],i=choices.indexOf(e.target);
  const next={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:choices.length-1}[e.key];
  if(i<0||next==null)return;
  e.preventDefault();e.stopPropagation();
  const target=choices[(next+choices.length)%choices.length];
  target.focus({preventScroll:true});target.click();
}));
by("direct-end").onclick=()=>playLegal("end");
by("action-list").onclick=()=>{DirectPlay.finish();choose()};
by("search").oninput=filterChoices;
by("kind").onchange=filterChoices;
by("backPage").onclick=()=>renderPage(page-1);
by("morePage").onclick=()=>renderPage(page+1);
by("options").onclick=e=>{
  const opt=e.target.closest("[data-option]");
  if(opt)tryAction(filtered[Number(opt.dataset.option)]);
};
document.querySelectorAll("dialog").forEach(d=>{
  d.querySelector(".close").onclick=()=>d.close();
  d.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&!e.isComposing){e.preventDefault();d.close()}
  });
  d.onclick=e=>{
    if(e.target===d){
      const r=d.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
    }
  };
});
window.addEventListener("keydown",e=>{
  if(busy||!current()||e.ctrlKey||e.altKey||e.metaKey||document.querySelector("dialog:modal")||e.defaultPrevented)return;
  const tag=e.target.tagName;
  if(tag==="INPUT"||tag==="SELECT"||(tag==="BUTTON"&&e.code==="Space"))return;
  if(!e.repeat&&!e.isComposing&&(e.key==="?"||e.key==="？")){e.preventDefault();about();return}
  const handlers={Space:play,ArrowLeft:()=>go(cursor-1),ArrowRight:()=>go(cursor+1,true),Home:()=>go(0),End:()=>go(game.steps)};
  if(Object.hasOwn(handlers,e.code)){e.preventDefault();handlers[e.code]()}
});
document.addEventListener("visibilitychange",()=>{if(document.hidden)stop()});
document.addEventListener("DOMContentLoaded",boot,{once:true});
