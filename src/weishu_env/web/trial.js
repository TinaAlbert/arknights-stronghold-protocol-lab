"use strict";

// The imported policy lives only in this tab. Preferences remain a separate input.
window.TrialDrive=(()=>{
  const panel=by("agent-panel"), open=by("agent-open"), file=by("agent-file"), pick=by("agent-pick");
  const reuse=by("agent-restore"), limit=256*1024;
  const kinds={sequence:"操作序列",dense:"评分网络",adapter:"本地适配器"};
  let loaded=null, pending=null, working=false, epoch=0;
  let blocked=false;
  const studio=by("agent-help")?.querySelector("a");
  if(studio)studio.onclick=e=>{
    studio.href="/studio";
    if(!pending||working||blocked)return;
    if(!window.BroadcastChannel||!crypto.randomUUID){
      e.preventDefault();error("当前浏览器不能跨页传递文件，请在模型试跑页重新导入。");return;
    }
    const item=pending;
    const payload=item.origin?{...item.agent,opening:item.origin}:item.agent;
    const file=new File([JSON.stringify(payload)],"快速导入.json",{type:"application/json"});
    const settings=setupDesk.trialSettings(reuse.checked&&item.origin);
    const id=crypto.randomUUID().replaceAll("-","");
    const channel=new BroadcastChannel("weishu-policy-"+id);
    const timer=setTimeout(()=>channel.close(),15000);
    channel.onmessage=event=>{
      if(event.data!=="receive")return;
      clearTimeout(timer);
      try{channel.postMessage({file,settings})}finally{channel.close()}
    };
    studio.href="/studio#handoff="+id;
  };
  const transfer=document.createElement("div");
  transfer.id="agent-transfer";transfer.setAttribute("role","status");transfer.hidden=true;
  by("agent-error").after(transfer);

  // A replay is a checked sequence tied to one starting position. Offer the
  // independent studio without disturbing an already selected live policy.
  function offerRecording(file){
    if(by("studio-link").hidden)throw Error("这是原局回放。请启动新版对局实验室，在「模型试跑」中导入。");
    const note=document.createElement("p"),link=document.createElement("a");
    const name=document.createElement("strong"),back=document.createElement("button");
    const canSend=typeof BroadcastChannel==="function"&&typeof crypto.randomUUID==="function";
    name.textContent=file.name;
    note.textContent=canSend?"原局回放会在新页面核对，保留当前对局。":
      "这是原局回放。请在试跑页点「导入文件」，重新选择这份 JSON。";
    back.textContent="返回";back.type="button";back.className="link";
    back.onclick=()=>{error();(pending?by("agent-replace"):pick).focus()};
    link.id="agent-send";link.href="/studio";link.target="_blank";link.rel="noopener";
    link.textContent=canSend?"带到模型试跑 ↗":"打开模型试跑 ↗";
    if(canSend)link.onclick=()=>{
      // One short-lived rendezvous on the same origin. Never put the file or
      // its path in storage, URLs, a server-side queue or the browser history.
      const id=crypto.randomUUID().replaceAll("-","");
      link.href="/studio";
      try{
        const channel=new BroadcastChannel("weishu-replay-"+id);
        const timer=setTimeout(()=>channel.close(),15000);
        channel.onmessage=e=>{
          if(e.data!=="receive")return;
          clearTimeout(timer);
          try{channel.postMessage(file)}finally{channel.close()}
        };
        link.href="/studio#replay="+id;
      }catch{
        note.textContent="浏览器无法在标签页间传送文件，请在试跑页重新选择这份 JSON。";
      }
    };
    transfer.replaceChildren(name,note,back,link);transfer.hidden=false;
    link.focus({preventScroll:true});
    transfer.scrollIntoView({block:"nearest"});
  }

  function error(message=""){
    transfer.replaceChildren();transfer.hidden=true;
    by("agent-error").textContent=message;
    by("agent-error").hidden=!message;
  }
  function toggle(flag){
    working=flag;
    for(const key of ["agent-pick","agent-replace","agent-remove","agent-settings","agent-restore"]){
      by(key).disabled=flag;
    }
    const any=game.frames.some(f=>f.nextAction&&f.phase!=="band");
    by("agent-save").disabled=by("agent-copy").disabled=flag||!any;
    by("agent-start").disabled=flag||!pending||blocked;
    by("agent-settings").disabled=by("agent-restore").disabled=flag||blocked;
    by("agent-keep").disabled=flag||blocked||(!pending&&!loaded);
    by("agent-keep").textContent=pending?"应用到下局":"恢复固定策略";
  }
  function describe(info){
    return [kinds[info.kind],info.length?info.length+" 项":"",info.control==="all"?"从简报接管":"从局内接管"].filter(Boolean).join(" · ");
  }
  function preview(){
    by("agent-plan").textContent=reuse.checked&&pending?.origin?pending.description:setupDesk.trialPlan();
  }
  function render(){
    if(studio)studio.textContent=pending&&!blocked?"带模型与开局到试跑页 ↗":"打开模型试跑";
    pick.hidden=!!pending;
    by("agent-card").hidden=!pending;
    if(pending){
      by("agent-name").textContent=pending.info.name;
      by("agent-kind").textContent=describe(pending.info);
    }
    by("agent-reuse").hidden=!pending?.origin;
    by("agent-origin").textContent=pending?.description||"";
    reuse.checked=!!pending?.restore;
    preview();
    by("agent-replay-label").textContent=game.id?game.bandName+" · "+game.steps+" 步":"尚未开局";
    toggle(false);
  }
  function reflect(){
    open.classList.toggle("ready",!!loaded);
    open.querySelector("span").textContent=loaded?"已载模型":"导入模型";
    open.title=loaded?loaded.info.name+" · 点击更换或移除":"本局操作序列和快速导入";
    open.setAttribute("aria-label",open.title);
    by("studio-link").title=loaded?"本页已载入快速试跑模型，打开独立工作台":"打开模型试跑工作台";
    by("generate").innerHTML=icon("play")+(loaded?"模型试跑":"开始新局");
    by("apply-profile").querySelector("span").textContent=loaded?"开始试跑":"开始对局";
  }
  function show(){
    if(busy||!game)return;
    stop();window.CardDock?.close();blocked=false;pending=loaded?{...loaded,restore:false}:null;
    error();render();panel.showModal();
    (pending?by("agent-start"):pick).focus({preventScroll:true});
  }
  function reason(exc){
    if(exc instanceof SyntaxError)return "无法读取 JSON，请核对格式。";
    if(exc.name==="TimeoutError")return "本地服务响应超时。";
    if(exc instanceof TypeError)return "请检查文件内容和本地服务。";
    return exc.message;
  }
  async function attempt(action){
    if(working)return;
    const ticket=++epoch;
    error();toggle(true);
    try{await action(ticket)}
    catch(exc){if(ticket===epoch)error(reason(exc))}
    finally{if(ticket===epoch)toggle(false)}
  }
  async function load(doc,ticket,fromHere=false){
    if(!doc||typeof doc!=="object"||Array.isArray(doc))throw Error("请选择模型 JSON。");
    const {opening,...agent}=doc;
    const info=await api("/api/agent",agent);
    let description="",origin=null,warning="";
    if(opening!==undefined){
      try{description=await setupDesk.useOrigin(opening);origin=opening}
      catch{warning="随附开局与当前规则不匹配，仍可用自己的开局试跑。"}
    }
    if(ticket!==epoch||!panel.open)return;
    blocked=false;pending={agent,info,origin,description,restore:!!(fromHere&&origin)};
    render();error(warning);
    by("agent-start").focus({preventScroll:true});
  }
  function read(files){
    const entries=[...files];
    if(!entries.length)return;
    const previous=pending;
    pending=null;
    if(studio)studio.textContent="打开模型试跑";
    attempt(async ticket=>{
      try{
        if(entries.length!==1)throw Error("请一次选择一个模型。");
        const item=entries[0];
        if(!/\.json$/i.test(item.name))throw Error("请选择模型 JSON。其他框架的权重可通过本地适配器接入。");
        if(!item.size||item.size>limit)throw Error("请选择不超过 256 KiB 的非空模型 JSON。");
        const text=new TextDecoder("utf-8",{fatal:true}).decode(await item.arrayBuffer());
        if(ticket!==epoch||!panel.open)return;
        const doc=setupDesk.readFile(text);
        if(doc?.format==="weishu-replay/1"){pending=previous;render();return offerRecording(item)}
        await load(doc,ticket);
      }catch(e){
        if(ticket!==epoch||!panel.open)return;
        pending=previous;blocked=!!previous;render();
        throw Error(reason(e)+(loaded?" 本次未切换模型。关闭后仍沿用「"+loaded.info.name+"」。":" 请选择有效文件后再开始。"));
      }
    });
  }
  function sequence(save){
    attempt(async ticket=>{
      const actions=game.frames.filter(f=>f.phase!=="band"&&f.nextAction).map(f=>f.nextAction);
      const doc={format:"weishu-agent/1",kind:"sequence",name:game.bandName.slice(0,20)+" · "+ActionTree.routeId()+" · "+game.id.slice(0,6),control:"all",actions};
      const initial=await setupDesk.trialOrigin();
      if(initial)doc.opening=initial;
      if(!save)return load(doc,ticket,true);
      await api("/api/agent",Object.fromEntries(Object.entries(doc).filter(([k])=>k!=="opening")));
      const blob=new Blob([JSON.stringify(doc,null,2)],{type:"application/json"});
      if(blob.size>limit)throw Error("本局操作超出 256 KiB，暂不支持导出。");
      if(ticket!==epoch||!panel.open)return;
      const a=document.createElement("a");
      a.href=URL.createObjectURL(blob);a.download="weishu-sequence-"+game.seed+"-"+ActionTree.routeId()+"-"+game.id.slice(0,6)+".json";a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    });
  }
  function apply(next){
    const keep=pending;
    attempt(async ticket=>{
      if(keep?.origin&&reuse.checked)await setupDesk.useOrigin(keep.origin,true,()=>ticket===epoch&&panel.open);
      if(ticket!==epoch||!panel.open)return;
      loaded=keep;reflect();panel.close();
      if(next==="start")by("config").requestSubmit();
      else if(next==="settings")by("setup").click();
      else notice(loaded?"下局使用「"+loaded.info.name+"」":"已恢复固定策略");
    });
  }
  function waiting(token){
    const dialog=document.createElement("dialog");
    dialog.id="trial-progress";dialog.setAttribute("aria-label","模型试跑进度");
    dialog.innerHTML='<div><b></b><small role="status">正在准备对局…</small></div><button class="ghost" type="button">停止试跑</button>';
    dialog.querySelector("b").textContent=loaded.info.name;
    const button=dialog.querySelector("button");
    let closed=false,requesting=false,cancelled=false;
    async function tick(){
      if(closed||requesting)return;
      requesting=true;
      try{
        const s=await api("/api/trial-status?id="+token);
        if(!closed&&s.active){
          dialog.querySelector("small").textContent=(s.round?"第 "+s.round+" 轮 · ":"赛前 · ")+s.decisions+(loaded?.info.kind==="sequence"?" 项序列操作":" 次模型决策");
          if(cancelled)await api("/api/trial-stop",{id:token});
        }
      }catch{}finally{requesting=false}
    }
    function cancel(){
      cancelled=true;button.textContent="正在停止…";button.disabled=true;tick();
    }
    button.onclick=cancel;
    dialog.oncancel=e=>{e.preventDefault();cancel()};
    const delay=setTimeout(()=>{
      if(closed)return;
      document.body.append(dialog);dialog.showModal();tick();
    },360);
    const loop=setInterval(tick,600);
    return ()=>{closed=true;clearTimeout(delay);clearInterval(loop);dialog.close();dialog.remove()};
  }
  async function run(choice){
    const id=crypto.randomUUID().replaceAll("-",""),finish=waiting(id);
    let state;
    try{
      state=await api("/api/trial",{id,agent:loaded.agent,setup:choice},205000);
    }finally{finish()}
    compare=null;savedPath="";setGame(state,undefined,true);
    const t=state.trial;
    const result=state.done?verdict(state.frames.at(-1)):t.detail;
    notice(state.bandName+" · "+t.decisions+(t.kind==="sequence"?" 项序列操作 · ":" 次模型决策 · ")+result,["error","unavailable","limit","timeout"].includes(t.reason));
  }
  function report(f){
    by("studio-link").href="/studio#episode="+encodeURIComponent(game.id);
    const t=game.trial||game.trialOrigin,note=by("model-note"),out=by("trial-report");
    if(!t){out.hidden=true;note.removeAttribute("aria-expanded");return}
    const own=!!game.trial;
    if(!own&&game.branch)by("source").textContent="改选 · 固定续推";
    const auto=own?game.frames.filter(x=>x.actor==="setup"&&x.nextAction).length:0;
    note.hidden=false;note.textContent=(own?"":"来源 · ")+t.name+(t.kind==="sequence"?" · 序列执行 ":" · 模型 ")+t.decisions+" 次"+(auto?" · 自动 "+auto+" 次":"")+" "+(out.hidden?"⌄":"⌃");
    note.title="查看试跑结果和当前动作";
    note.setAttribute("aria-expanded",String(!out.hidden));
    note.onclick=()=>{out.hidden=!out.hidden;report(current())};
    const attempted=f.rejectedAction;
    const end=game.frames.at(-1);
    out.innerHTML=row("接入方式",describe(t))+
      row(own?"试跑结果":"原试跑",own&&end.done?verdict(end):t.detail)+
      (t.meanMs!=null?row(t.kind==="sequence"?"序列匹配 · 平均 / P95":"选动作 · 平均 / P95",t.meanMs+" / "+t.p95Ms+" ms"):"")+
      (own&&f.actor==="agent"?row((t.kind==="sequence"?"序列第 ":"模型第 ")+(f.agentIndex+1)+" 步",(f.decisionUs/1000)+" ms")+
         row("候选编号",f.candidateIndex):"")+
      (own&&attempted?row("未执行",JSON.stringify(attempted)):"")+
      (own&&end.done&&!atLimit()?'<button type="button" class="link" id="trial-end">查看结算 '+icon("arrow",14)+'</button>':"");
    if(by("trial-end"))by("trial-end").onclick=()=>go(game.steps);
  }
  reuse.onchange=preview;
  open.onclick=show;open.hidden=false;
  file.onchange=()=>{read(file.files);file.value=""};
  pick.onclick=by("agent-replace").onclick=()=>file.click();
  by("agent-remove").onclick=()=>{blocked=false;pending=null;error();render();pick.focus()};
  by("agent-settings").onclick=()=>apply("settings");
  by("agent-copy").onclick=()=>sequence(false);
  by("agent-save").onclick=()=>sequence(true);
  by("agent-keep").onclick=()=>apply("keep");
  by("agent-start").onclick=()=>apply("start");
  panel.addEventListener("close",()=>{epoch++;working=false;pending=null;error();panel.classList.remove("dragging")});
  panel.ondragover=e=>{e.preventDefault();panel.classList.add("dragging")};
  panel.ondragleave=e=>{if(!panel.contains(e.relatedTarget))panel.classList.remove("dragging")};
  panel.ondrop=e=>{e.preventDefault();panel.classList.remove("dragging");read(e.dataTransfer.files)};
  return Object.freeze({active:()=>!!loaded,batchAgent:()=>loaded?structuredClone(loaded.agent):null,run,report});
})();
