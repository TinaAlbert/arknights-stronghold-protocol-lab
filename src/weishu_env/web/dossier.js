"use strict";

// Display information in the current frame. The hand, shop and board continue
// to use their original action identifiers and legal-action checks.
window.BattleDesk=(()=>{
  const svg=d=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">'+d+'</svg>';
  const tower=svg('<path d="M4 2h4v4h2V2h4v4h2V2h4v7l-2.5 2 1 8H20v3H4v-3h1.5l1-8L4 9zm4 6v1.5h8V8z" fill-rule="evenodd"/>');
  const rest=svg('<path d="M3 9h14v1h3a3 3 0 0 1 3 3v.5a4 4 0 0 1-4 4h-3a6 6 0 0 1-5 2.5H9a6 6 0 0 1-6-6zm14 3v2l-.2 1.5H19a2 2 0 0 0 2-2V13a1 1 0 0 0-1-1zM1 21h20v2H1z" fill-rule="evenodd"/><path d="M6 6Q4 5 6 2m5 4q-2-2 0-5m5 5q-2-1 0-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>');
  const arrow=svg('<path d="M4 2L20 12 4 22l2-6 8-4-8-4Z" stroke="#3e200a" stroke-width="1.6" stroke-linejoin="round"/>');
  const clean=(s,isTemplate=false)=>{
    const text=EffectText.displayText(s).replace(/^【[^】]+】\s*/,"");
    return isTemplate?text.replace(/（消耗[^）]*）/g,""):text;
  };
  const art=(id)=>PortraitView.picture(id)||OpeningArt.emblem({id});
  function commandHint(f){
    const v=f.strategyInfo||{};
    if(f.done)return "";
    if(v.unlock)return v.unlock;
    if(!v.isActive)return "";
    if(v.ready){
      if(v.target==="NO_TARGET")return "单击策略头像使用";
      if(v.target==="SHOP_SLOT")return "拖到商店的高亮商品";
      if(v.target==="MAP_TILE")return "拖到战场的高亮地块";
      if(v.target==="COMMON_CHESS")return "拖到高亮干员，或点选头像后选择目标";
      return /拖拽/.test(v.commandDesc||v.desc)?"拖动策略头像至高亮目标":"点选下方按钮使用";
    }
    if(f.phase!=="prep")return "进入休整期后查看指令";
    if(f.uses_left===0)return "本次指令次数已用完";
    if(v.cooldown>0)return "冷却中";
    if(f.command_cost!=null&&f.funds<f.command_cost)return "可用资金不足";
    if(!f.actionCount||f.offer?.length||f.choices?.length)return "请先完成当前选择";
    const source=v.commandBand||v.id;
    if(source==="band_gain")return "手牌或场上需要有「获得时」特质的干员";
    if(source==="band_upgrade")return "手牌或场上需要有可晋升的普通干员";
    if(v.target==="COMMON_CHESS")return "当前没有符合条件的干员";
    if(v.target==="SHOP_SLOT")return "商店没有符合条件的商品";
    if(v.target==="MAP_TILE")return "当前没有符合条件的地块";
    return "尚未满足指令条件";
  }
  function strategy(f){
    const v=f.strategyInfo||{},key=v.id||game.band;
    const title=f.opening||game.bandName, actual=f.command||v.effect;
    const other=v.commandBand&&v.commandBand!==key;
    const changed=other||v.commandDesc&&!clean(v.desc,true).includes(clean(v.commandDesc,true));
    const baseDescription=v.unlock?String(v.desc||"").replace(/^[^\n]*解锁\s*$/m,""):v.desc;
    const band=game.bands?.find(b=>b.id===key);
    const facts=[
      f.initial_lp!=null?"初始生命 "+value(f.initial_lp):"",
      f.done?"战前记录":v.unlock?"尚未解锁":v.isActive?v.ready?"可以使用":"当前不可用":actual?"常驻":"预选"
    ].filter(Boolean);
    const rows=[
      f.command_cost!=null?row("当前费用",value(f.command_cost)+" 金币"):"",
      f.uses_left!=null?row("剩余次数",value(f.uses_left)):"",
      v.cooldown>0?row("冷却",value(v.cooldown)+" 回合"):"",
      band?.limits?.uses!=null?row(band.limits.period==="ROUND_RESET"?"每回合上限":"整局上限",value(band.limits.uses)):""
    ].join("");
    const desc=(s,tpl=false)=>{
      const value=clean(s,tpl);
      return value?'<p class="strategy-desc">'+esc(value)+'</p>':"";
    };
    const current=changed?'<section class="command-now"><h4>当前指令</h4><div class="command-id">'+
      (v.commandBand?art(v.commandBand):"")+'<b>'+esc(actual||v.commandSource||"未指定")+'</b></div>'+
      desc(v.commandDesc)+'</section>':"";
    const name=v.effect||band?.command;
    return '<div class="strategy-hero">'+art(key)+'<div><b>'+esc(title)+
      (name&&name!==title?' · '+esc(name):"")+'</b><small>'+esc(facts.join(" · "))+'</small></div></div>'+
      desc(baseDescription,v.custom)+(v.extra?'<h4>附加效果</h4>'+desc(v.extra):"")+current+
      (rows?'<div class="strategy-limits">'+rows+'</div>':"")+
      (commandHint(f)?'<div class="command-help">'+esc(commandHint(f))+'</div>':"")+
      (v.ready&&!f.done&&f.actionCount?'<button id="strategy-choose" type="button">'+
        ((v.target?v.target!=="NO_TARGET":/拖拽/.test(v.commandDesc||v.desc))?"选择目标":"使用指令")+'</button>':"");
  }
  // Keep this readout independent of the selected unit, range and current edit.
  const tip=document.createElement("div");
  tip.id="strategy-tip";tip.hidden=true;
  tip.setAttribute("role","tooltip");
  tip.setAttribute("data-dock-entry","");
  document.body.append(tip);
  let anchor,pinned,leave;
  function hide(){
    clearTimeout(leave);
    anchor?.removeAttribute("aria-describedby");
    anchor=null;pinned=false;tip.hidden=true;
  }
  function place(){
    if(!anchor?.isConnected||!anchor.getClientRects().length)return hide();
    const box=anchor.getBoundingClientRect(),edge=9;
    const footer=by("timeline").getBoundingClientRect();
    const bottom=footer.height&&box.bottom<=footer.top?footer.top:innerHeight;
    const above=box.top-2*edge,below=bottom-box.bottom-2*edge;
    tip.style.maxHeight=Math.max(above,below,0)+"px";
    const up=tip.offsetHeight>below&&above>below;
    const left=Math.min(document.documentElement.clientWidth-edge,box.right)-tip.offsetWidth;
    tip.style.left=Math.round(Math.max(edge,left))+"px";
    tip.style.top=Math.round(up?box.top-edge-tip.offsetHeight:box.bottom+edge)+"px";
  }
  function bindStrategy(btn,f){
    const show=()=>{
      clearTimeout(leave);
      if(anchor===btn||!btn.isConnected||current()!==f||document.querySelector("dialog:modal"))return;
      tip.innerHTML=strategy(f);
      const choose=tip.querySelector("#strategy-choose");
      tip.setAttribute("role",choose?"group":"tooltip");
      if(choose)choose.onclick=()=>{if(anchor===btn&&current()===f)DirectPlay.selectCommand()};
      anchor=btn;tip.hidden=false;tip.scrollTop=0;
      btn.setAttribute("aria-describedby",tip.id);
      place();
    };
    btn.draggable=false;
    btn.onpointerenter=e=>{if(e.pointerType!=="touch"&&!e.buttons)show()};
    btn.onpointerleave=delayHide;
    btn.onfocus=()=>{if(btn.matches(":focus-visible"))show()};
    btn.onclick=()=>{
      if(f.strategyInfo?.ready&&f.strategyInfo.target==="NO_TARGET"&&!f.done&&current()===f){
        DirectPlay.selectCommand();return;
      }
      if(anchor===btn&&pinned)return hide();
      show();pinned=anchor===btn;
    };
  }
  function delayHide(){
    clearTimeout(leave);
    if(!pinned&&!anchor?.matches(":focus-visible")&&!tip.matches(":focus-within"))leave=setTimeout(hide,140);
  }
  tip.onpointerenter=()=>clearTimeout(leave);
  tip.onpointerleave=delayHide;
  for(const name of ["pointerdown","focusin"])document.addEventListener(name,e=>{
    if(anchor&&!anchor.contains(e.target)&&!tip.contains(e.target))hide();
  },true);
  window.addEventListener("keydown",e=>{
    if(!anchor||e.isComposing||e.defaultPrevented)return;
    if(e.key==="Escape"){hide();e.preventDefault();e.stopPropagation()}
    else if(e.key==="Tab"){
      const choose=tip.querySelector("#strategy-choose");
      if(choose&&e.target===anchor&&!e.shiftKey){
        e.preventDefault();pinned=true;choose.focus({preventScroll:true});
      }else if(e.target===choose){
        anchor.focus({preventScroll:true});
        if(e.shiftKey)e.preventDefault();
        hide();
      }else hide();
    }
    else if(e.target===anchor&&(e.key==="PageDown"||e.key==="PageUp")){
      tip.scrollTop+=(e.key==="PageDown"?1:-1)*tip.clientHeight*.85;
      e.preventDefault();e.stopPropagation();
    }
  },true);
  window.addEventListener("blur",hide);
  window.addEventListener("resize",()=>{if(anchor)place()});
  window.addEventListener("scroll",e=>{
    // A delayed scroll event may follow the click that brought the HUD into view.
    if(!anchor||!e.target.contains?.(anchor))return;
    if(pinned||anchor.matches(":focus-visible,:hover")){
      const box=anchor.getBoundingClientRect();
      if(box.top>=0&&box.bottom<=Math.min(innerHeight,by("timeline").getBoundingClientRect().top))return place();
    }
    hide();
  },true);
  function status(f){
    hide();
    const bar=by("metrics").querySelector(".hud-state");
    if(!bar)return;
    const phase=bar.querySelector(".phase");
    if(f.phase==="prep"&&!f.done){
      phase.innerHTML=rest+"休息一下";
      phase.title=f.phase_label;
    }else{
      phase.insertAdjacentHTML("afterbegin",icon(f.done?"rank":"order",18));
    }
    const life=bar.querySelector('[data-stat="heart"]');
    if(life){
      life.querySelector("svg")?.remove();
      life.insertAdjacentHTML("afterbegin",tower);
      life.classList.toggle("critical",f.lp!=null&&f.initial_lp>0&&f.lp<=f.initial_lp*.25);
    }
    const present=bar.querySelector('[data-stat="grid"]');
    if(present&&Number.isFinite(f.deploy_cap)){
      present.title="剩余可放置角色 "+Math.max(0,f.deploy_cap-f.board.length);
      present.classList.toggle("at-cap",f.board.length>=f.deploy_cap);
    }
    const shown=f.strategyInfo||{};
    const id=shown.id||game.band;
    const old=by("map-foot");
    old?.remove();
    if(!id)return;
    const btn=document.createElement("button");
    btn.type="button";btn.id="map-foot";
    btn.setAttribute("data-dock-entry","");
    btn.setAttribute("aria-label","查看策略 · "+(f.opening||game.bandName)+(f.command?" · "+f.command:""));
    btn.classList.toggle("passive",!shown.isActive&&!shown.unlock);
    if(shown.target)btn.dataset.target=shown.target;
    if(shown.unlock){
      btn.dataset.locked="";
      btn.setAttribute("aria-label",btn.getAttribute("aria-label")+" · "+shown.unlock);
    }
    if(!f.done&&shown.ready&&shown.target==="NO_TARGET")btn.setAttribute("aria-label","使用指令 · "+f.command);
    btn.classList.toggle("ready",Boolean(!f.done&&shown.ready));
    btn.classList.toggle("spent",Boolean(shown.isActive&&!shown.ready));
    btn.innerHTML=art(id)+'<strong class="visually-quiet">'+esc(f.command||shown.effect||game.bandName)+'</strong>'+
      (f.uses_left!=null&&shown.isActive?'<span class="strategy-count" aria-label="剩余次数">'+esc(value(f.uses_left))+'</span>':"");
    if(shown.unlock){
      const badge=document.createElement("span");
      badge.className="unlock-note";
      badge.textContent=shown.unlock.replace("累计花费 ","花费").replaceAll(" ","");
      btn.append(badge);
    }
    bindStrategy(btn,f);
    bar.append(btn);
  }
  function token(p,artwork,dir){
    const marks=(p.items||[]).map((it,i)=>'<i'+(p.item_details?.[i]?.golden?' class="gold"':'')+'></i>').join("");
    const sign=Object.hasOwn(FACE,dir)?'<span aria-hidden="true" class="facing '+dir.toLowerCase()+'">'+arrow+'</span>':"";
    return '<span class="unit-ground" aria-hidden="true"></span><span class="board-actor">'+
      artwork+'</span>'+tierLabel(p)+(marks?'<span class="kit-marks" aria-hidden="true">'+marks+'</span>':"")+
      tagName(p)+sign;
  }
  return Object.freeze({status,token,hide,commandHint});
})();

// The character sheet is a non-modal view on the current card. Every action
// continues to be authorized through PieceActions, not the art or description.
window.OperatorDossier=(()=>{
  const panel=by("details"),body=by("detail-body");
  const prose=s=>esc(s).replace(/&lt;([^&<>]{1,20})&gt;/g,'<em>$1</em>');
  const text=s=>s?'<p class="operator-copy">'+prose(s)+'</p>':"";
  const tag=(label,data)=>data?'<span>'+esc(label)+'<b>'+esc(data)+'</b></span>':"";
  let sizeWatch,peek,press;
  function reset(){
    sizeWatch?.disconnect();sizeWatch=null;peek=press=null;
    panel.classList.remove("show-art");
    for(const n of panel.querySelectorAll(".operator-art,.change-art,.operator-summary,.art-peek"))n.remove();
    for(const k of ["operator-sheet","illustrated","is-card-elite"])panel.classList.remove(k);
  }
  function showArt(on){
    if(!peek?.isConnected)return;
    panel.classList.toggle("show-art",on);
    peek.setAttribute("aria-pressed",String(on));
    peek.title=on?"返回干员资料":"查看全身立绘 · 按住暂看";
    peek.setAttribute("aria-label",on?"返回干员资料":"查看全身立绘");
  }
  function dismissArt(){
    if(!panel.classList.contains("show-art"))return false;
    press=null;showArt(false);return true;
  }
  // Only transparent outer margins can be removed. The image is stationary
  // behind all tabs and the text scrolls independently of this layer.
  function fitArt(img){
    if(!img.isConnected||!img.naturalWidth)return;
    const frame=img.parentElement,canvas=document.createElement("canvas");
    const w=canvas.width=img.naturalWidth,h=canvas.height=img.naturalHeight;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(img,0,0);
    const data=ctx.getImageData(0,0,w,h).data;
    let l=w,t=h,r=-1,b=-1;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      if(!data[(y*w+x)*4+3])continue;
      if(x<l)l=x;if(x>r)r=x;if(y<t)t=y;if(y>b)b=y;
    }
    canvas.width=canvas.height=1;
    if(r<l||b<t)return;
    const fit=()=>{
      const width=frame.clientWidth,height=frame.clientHeight;
      if(!width||!height||!img.isConnected)return;
      const scale=Math.min((width-8)/(r-l+1),(height-10)/(b-t+1));
      img.style.width=w*scale+"px";img.style.height=h*scale+"px";
      img.style.left=(width-(r+l+1)*scale)/2+"px";
      img.style.top=((height-(b-t+1)*scale)*.37-t*scale)+"px";
    };
    fit();
    sizeWatch?.disconnect();
    sizeWatch=new ResizeObserver(fit);sizeWatch.observe(frame);
  }
  function artControl(img,head){
    if(img.complete)fitArt(img);else img.addEventListener("load",()=>fitArt(img),{once:true});
    const button=document.createElement("button");
    button.type="button";button.className="art-peek";
    button.innerHTML='<svg width="18" height="18" aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3.25"/></svg>';
    head.insertBefore(button,head.querySelector(".change-art,.dock-pin,.close"));
    peek=button;showArt(false);
    const down=ev=>{
      if(press||button!==peek)return;
      press={at:performance.now(),on:panel.classList.contains("show-art"),id:ev.pointerId};
      showArt(true);
    };
    const up=(ev,abort=false)=>{
      if(button!==peek||!press||press.id!==ev.pointerId)return;
      const {at,on}=press;press=null;
      showArt(abort||performance.now()-at>=265?on:!on);
    };
    button.addEventListener("pointerdown",ev=>{
      if(ev.button!==0||!ev.isPrimary)return;
      button.setPointerCapture(ev.pointerId);down(ev);
    });
    button.addEventListener("pointerup",ev=>up(ev));
    button.addEventListener("pointercancel",ev=>up(ev,true));
    button.addEventListener("lostpointercapture",ev=>up(ev,true));
    button.addEventListener("click",ev=>{
      if(!ev.detail&&ev.pointerType!=="touch"&&!press)showArt(!panel.classList.contains("show-art"));
    });
    button.addEventListener("contextmenu",ev=>ev.preventDefault());
    button.addEventListener("keydown",ev=>{if(ev.key==="Tab")dismissArt()});
  }
  window.addEventListener("blur",dismissArt);
  function facts(p){
    const entry=Object.hasOwn(game.operatorBook||{},p.id)?game.operatorBook[p.id]:null;
    return entry&&entry.base===(p.base_id||p.id)&&entry.name===p.name&&entry.elite===Boolean(p.golden)?entry:null;
  }
  function actor(p){
    const splash=window.WeishuFigure?.source(p,"illustration");
    const portrait=PortraitView.picture(window.WeishuFigure?.identity(p)||p.base_id||p.id,false,false,"operator-headshot");
    const figure=!splash&&(window.WeishuFigure?.source(p,"figure")||window.WeishuFigure?.poster(p.figure_id));
    const media=splash?'<img alt="" draggable="false" class="operator-illustration" src="'+esc(splash)+'">':
      figure?'<img alt="" draggable="false" class="operator-standee" src="'+esc(figure)+'">':portrait;
    if(media){
      panel.classList.toggle("illustrated",Boolean(splash));
      panel.insertAdjacentHTML("afterbegin",'<div class="operator-art" aria-hidden="true">'+media+"</div>");
      if(figure)panel.querySelector(".operator-standee").onerror=e=>{
        e.target.parentElement.innerHTML=portrait;
      };
    }
    const id=panel.querySelector(".dock-place .card-identity");
    if(id)id.title="同名干员按个体编号区分";
    const head=panel.querySelector("#detail-title");
    if(p.profession&&typeof PortraitView!=="undefined"&&PortraitView.profession){
      head.insertAdjacentHTML("afterbegin",'<span class="unit-insignia" aria-hidden="true">'+
        PortraitView.profession(p,24)+'</span>');
    }
    if(window.WeishuFigure?.open){
      const button=document.createElement("button");
      button.type="button";button.className="change-art";
      button.setAttribute("aria-label","管理"+p.name+"的立绘和战场小人");
      button.title="立绘与战场小人";
      button.innerHTML='<svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.7"><path d="M3 4h18v16H3zM3 17l6-6 5 5 3-3 4 4"/><circle cx="15" cy="9" r="2"/></svg>';
      button.onclick=()=>WeishuFigure.open(p,"illustration");
      const head=panel.querySelector(".modal-head");
      head.insertBefore(button,head.querySelector(".dock-lift,.dock-pin,.close"));
      if(splash)artControl(panel.querySelector(".operator-illustration"),head);
    }
  }
  function sp(p,entry){
    const skill=entry?.skills?.[String(p.skill)];
    if(!skill||skill.name!==p.skill_name)return "";
    const trigger=({MANUAL:"手动触发",AUTO:"自动触发",PASSIVE:"被动技能"})[skill.trigger];
    const type=({INCREASE_WITH_TIME:"自然回复",INCREASE_WHEN_ATTACK:"攻击回复",INCREASE_WHEN_TAKEN_DAMAGE:"受击回复"})[skill.recovery];
    const cost=Number.isFinite(skill.cost)&&skill.cost>0?value(skill.cost):"";
    return '<div class="operator-sp">'+tag("",trigger)+tag("",type)+
      tag("初始技力",cost&&Number.isFinite(skill.initial)?value(skill.initial):"")+
      tag("消耗",cost)+tag("持续",skill.duration>0?value(skill.duration)+" 秒":"")+'</div>';
  }
  function record(id,html){
    if(!html)return null;
    const el=document.createElement("section");el.className="dossier-text";el.id=id;
    el.innerHTML=html;body.append(el);
    return el;
  }
  function mount(p,about,stats,effects){
    if(!p||p.kind!=="chess")return null;
    const entry=facts(p);
    panel.classList.add("operator-sheet");
    panel.classList.toggle("is-card-elite",!!p.golden);
    actor(p);
    const fixed=document.createElement("div");
    fixed.id="dock-overview";fixed.className="operator-summary";
    const columns=about.querySelector(".stat-columns");
    if(columns)fixed.append(columns);
    const level=p.base_stats?.level;
    const marks=[p.tier?tierLabel(p):"",level?'<span>Lv. '+esc(value(level))+'</span>':"",
      entry?.job?'<span>'+esc(entry.job)+'</span>':""].filter(Boolean);
    if(marks.length)panel.querySelector(".dock-name")?.insertAdjacentHTML("beforeend",
      '<span class="operator-level">'+marks.join("")+"</span>");
    const bonds=about.querySelector("#card-bonds");
    if(bonds)fixed.append(bonds);
    const {block,interval}=p.base_stats||{};
    const tempo=(Number.isFinite(block)?tag("阻挡",String(block)):"")+
      (Number.isFinite(interval)&&interval>0?tag("基础间隔",value(interval)+" 秒"):"");
    if(tempo)fixed.insertAdjacentHTML("beforeend",'<div class="unit-tempo">'+tempo+'</div>');
    body.prepend(fixed);
    const talents=(entry?.talents||[]).map(r=>{
      const copy=text(EffectText.displayText(r.text));
      return copy?'<h4>'+esc(r.name||"天赋")+'</h4>'+copy:"";
    }).join("");
    const traits=EffectText.traits(entry?.traits||[]).map(text).join("");
    if(traits)about.insertAdjacentHTML("afterbegin",'<div class="operator-traits">'+traits+'</div>');
    const description=EffectText.displayText(entry?.feature);
    const feature=description?'<h4>'+esc(entry.job||p.profession)+'</h4>'+text(description):"";
    const state=sp(p,entry);
    if(effects&&state)effects.querySelector("summary")?.insertAdjacentHTML("afterend",state);
    if(stats){
      const note=stats.querySelector(".note");
      if(note)note.title="图鉴基准值，战斗加成另算";
    }
    return [
      ["overview",traits?"特质":"概览",about],
      ["effects","技能",effects],
      ["stats","属性",stats],
      ["feature","特性",record("dock-feature",feature)],
      ["talents","天赋",record("dock-talents",talents)]
    ].filter(e=>e[2]);
  }
  function show(page){
    if(!panel.classList.contains("operator-sheet"))return;
    const summary=body.querySelector(".operator-summary");
    if(summary)summary.hidden=page==="stats";
    const list=body.querySelector(".dock-tabs");
    if(!list)return;
    list.style.setProperty("--tab-index",String([...list.children].findIndex(el=>el.getAttribute("aria-selected")==="true")));
    // Compact screens keep the tabs in view even if the inspector has just
    // enough room for one paragraph. The summary stays accessible by scrolling.
    if((panel.classList.contains("shallow")||body.clientHeight<310)&&page!=="overview"){
      body.scrollTop+=Math.max(0,list.getBoundingClientRect().top-body.getBoundingClientRect().top-4);
    }
  }
  return {mount,reset,show,dismissArt};
})();

// The desk and the floating shortcut share CardDock's single projection state.
// The shortcut is a sibling of the board, never a second button inside a tile.
window.FieldRange=(()=>{
  let button,unit,onToggle,lastKey,queued;
  const grid='<svg viewBox="0 0 32 32" aria-hidden="true" fill="currentColor">'+
    [1,11.5,22].map((y,j)=>[1,11.5,22].map((x,k)=>
      '<rect x="'+x+'" y="'+y+'" width="9" height="9" rx=".7" opacity="'+
      (j!==1&&k!==1?".38":j===1&&k===1?"1":".87")+'"/>').join("")).join("")+"</svg>";
  const box=el=>el.getBoundingClientRect();
  const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
  function clear(){
    if(queued)cancelAnimationFrame(queued);
    queued=0;button?.remove();button=unit=onToggle=lastKey=null;
  }
  function update(){
    queued=0;
    if(!unit||!button?.isConnected||!unit.isConnected)return;
    const board=by("board"),field=box(board),parent=box(button.parentElement);
    const w=button.offsetWidth,h=button.offsetHeight;
    if(!w||!h||!field.width||!field.height)return;
    const target=box(unit),x=target.left+target.width*.5,y=target.top+target.height*.46;
    const inset=field.width<450?2:6;
    const panel=by("details"),overlay=panel?.open&&!panel.inert?box(panel):null;
    const fixed=[...document.querySelectorAll("#metrics .metric,#metrics .phase,#map-foot")]
      .map(box).filter(r=>r.width&&r.height);
    if(overlay)fixed.push(overlay);
    const footer=box(by("timeline")),viewport=document.documentElement.clientWidth;
    const left=Math.max(field.left+inset,3),right=Math.min(field.right-inset,viewport-3)-w;
    const top=Math.max(field.top+inset,3);
    const ceiling=Math.min(innerHeight,footer.height?footer.top:innerHeight);
    const bottom=Math.min(field.bottom-(field.width<450?8:17),ceiling-3)-h;
    if(x<field.left||x>field.right||bottom<top||right<left){
      lastKey=null;button.style.visibility="hidden";return;
    }
    button.style.visibility="";
    const key=[unit.dataset.row,unit.dataset.col,target.left-parent.left,target.top-parent.top,
      target.width,target.height,parent.width,parent.height,w,h,board.scrollLeft,board.scrollTop,
      left-parent.left,right-parent.left,top-parent.top,bottom-parent.top,
      ...fixed.flatMap(r=>[r.left,r.top,r.width,r.height]),parent.top].join("|");
    if(key===lastKey)return;
    lastKey=key;
    const hazards=[...board.querySelectorAll(".cell.unit,.cell.spawn,.cell.goal")].map(el=>{
      const r=box(el),cx=r.left+r.width*.5,cy=r.top+r.height*.48;
      return {cx,cy,rx:r.width*.38,ry:r.height*.43};
    });
    // Keep the range control outside the fixed card and the transport on small screens.
    // Changing range must never move the toggle out from under the pointer.
    const preferred=[];
    for(const el of board.querySelectorAll(".cell")){
      if(el.classList.contains("unit"))continue;
      const r=box(el);
      preferred.push([r.left+r.width*.5,r.top+r.height*.5]);
    }
    const step=Math.max(28,target.width*.78),drop=Math.max(25,target.height*.92);
    const intersects=(l,t)=>fixed.some(r=>l+w+3>r.left&&l<r.right+3&&
      t+h+3>r.top&&t<r.bottom+3);
    let best=null;
    function place(l,t,score){
      if(l<left||t<top||l>right||t>bottom||intersects(l,t))return;
      for(const {cx,cy,rx,ry} of hazards){
        const near=Math.abs(l+w/2-cx)-w/2,high=Math.abs(t+h/2-cy)-h/2;
        if(near<rx&&high<ry)score+=6+Math.min(rx-near,ry-high);
        if(near<3&&high<3)score+=200;
      }
      for(const [cx,cy] of preferred)if(cx>=l&&cx<=l+w&&cy>=t&&cy<=t+h)score+=.35;
      if(!best||score<best.score)best={score,l,t};
    }
    for(const [dx,dy] of [[1,1],[-1,1],[1,-1],[-1,-1],[1.45,0],[-1.45,0],[0,1.35],[0,-1.35],
      [2,1],[-2,1],[2,-1],[-2,-1],[2.45,0],[-2.45,0]]){
      const l=clamp(x+dx*step-w/2,left,right),t=clamp(y+dy*drop-h/2,top,bottom);
      place(l,t,(dx<0?1:0)+(dy<=0?1.6:0)+Math.hypot(dx,dy));
    }
    if(!best||best.score>=200){
      // A scrolled board can leave just a sliver beside the dock.
      const dx=Math.max(12,Math.floor(w/2)),dy=Math.max(12,Math.floor(h/2));
      for(let l=left;l<right+dx;l+=dx)for(let t=top;t<bottom+dy;t+=dy)
        place(Math.min(l,right),Math.min(t,bottom),5+Math.hypot(l+w/2-x,t+h/2-y)/step);
    }
    if(!best){lastKey=null;button.style.visibility="hidden";return}
    button.style.left=Math.round(best.l-parent.left)+"px";
    button.style.top=Math.round(best.t-parent.top)+"px";
  }
  function schedule(){
    if(button&&!queued)queued=requestAnimationFrame(update);
  }
  function render(card,active,toggle){
    if(!card||card.preview||card.zone!=="board"||!card.p?.skill_range?.length||!card.p.base_range?.length){
      clear();return;
    }
    if(unit!==card.el){
      clear();
      unit=card.el;
      const p=card.p;
      button=document.createElement("button");
      button.type="button";button.id="field-skill";
      button.setAttribute("data-dock-entry","");
      button.setAttribute("aria-controls","board");
      const label=p.skill!=null?"S"+p.skill:"技能";
      button.innerHTML='<span aria-hidden="true">'+esc(label)+'</span>'+grid;
      button.setAttribute("aria-label",p.name+" · "+(p.skill_name||label)+" · 技能范围");
      button.onclick=()=>onToggle?.();
      by("board").parentElement.append(button);
      schedule();
    }
    onToggle=toggle;
    button.title=active?"切回基础范围":"显示技能范围";
    button.setAttribute("aria-pressed",String(Boolean(active)));
  }
  const board=by("board");
  const observer=new ResizeObserver(schedule);
  for(const node of [board,by("details"),by("timeline"),by("metrics")])if(node)observer.observe(node);
  addEventListener("scroll",schedule,{passive:true});
  addEventListener("resize",schedule,{passive:true});
  board.addEventListener("scroll",schedule,{passive:true});
  return Object.freeze({render,schedule,clear});
})();
