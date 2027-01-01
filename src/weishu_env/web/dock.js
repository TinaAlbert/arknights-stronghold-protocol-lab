"use strict";

// One selection, backed by the current public replay frame. No simulator requests.
window.CardDock=(()=>{
  const panel=document.getElementById("details"),body=document.getElementById("detail-body");
  const desk=document.getElementById("desk"),side=desk.querySelector("aside");
  const wide=matchMedia("(min-width:1021px)");
  const ta=()=>panel.querySelector("[data-card-page][aria-selected=true]");
  const tile=(zone,i)=>desk.querySelector('[data-zone="'+zone+'"][data-index="'+i+'"]');
  let selected=null,page="overview",ranges=true,tick=0,rangeType="base",hoverTimer,hideTimer;
  let enlarged=false;
  // A player can keep the active unit and its projected tiles while looking
  // through the left edge of the board. This never changes the replay frame.
  const fold=document.createElement("button"),recall=document.createElement("button");
  for(const [button,name,label] of [[fold,"dock-fold","收起资料，保留场上范围"],[recall,"dock-recall","展开干员资料"]]){
    button.type="button";button.id=name;button.hidden=true;button.title=label;
    button.setAttribute("aria-label",label);
    button.setAttribute("aria-controls","detail-body");
    button.setAttribute("data-dock-entry","");
    button.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M5 5v14m12-12-5 5 5 5"/></svg>';
  }
  panel.querySelector(".modal-head").prepend(fold);
  panel.after(recall);
  function folded(on){
    panel.inert=on;panel.toggleAttribute("data-folded",on);
    recall.hidden=!on;
    window.FieldRange?.schedule();
  }
  fold.onclick=()=>{
    if(!selected||fold.hidden)return;
    folded(true);recall.focus({preventScroll:true});
  };
  recall.onclick=()=>{
    if(!selected||recall.hidden)return;
    folded(false);fold.focus({preventScroll:true});
  };
  function overview(p,prices){
    if(p.kind!=="chess"){
      return (p.item_detail?.usage?row("使用方式",p.item_detail.usage):"")+
        (p.item_detail?itemText(p.item_detail):"")+prices;
    }
    const skill=p.skill!=null?"S"+p.skill+"　"+(p.skill_name||""):"未显示";
    const mod=p.golden?p.module||"未显示":"普通形态未启用";
    return CardStats.summary(p)+
      '<div id="card-bonds">'+row("盟约",p.bonds.join(" · ")||"未显示")+'</div>'+
      '<button type="button" class="loadout-line" data-card-jump="effects" data-section="skill"><small>携带技能</small><b>'+esc(skill)+'</b>'+icon("arrow",13)+'</button>'+
      '<div class="skill-glance" hidden></div>'+
      '<button type="button" class="loadout-line" data-card-jump="effects" data-section="module"><small>模组</small><b>'+esc(mod)+'</b>'+icon("arrow",13)+'</button>'+
      equipment(p)+prices;
  }
  function clearMark(){
    window.FieldRange?.clear();
    const el=selected?.el;
    if(el){
      el.removeAttribute("aria-current");el.removeAttribute("aria-controls");el.classList.remove("card-picked","card-preview");
    }
    for(const node of desk.querySelectorAll(".range-mark"))node.remove();
  }
  // Coordinates are local to the seat. The board already mirrors the right arena.
  function markRange(){
    for(const node of desk.querySelectorAll(".range-mark"))node.remove();
    const {p,zone}=selected;
    const canProject=zone==="board"&&p.base_range?.length&&Object.hasOwn(FACE,p.dir);
    const useSkill=rangeType==="skill"&&p.skill_range?.length;
    if(enlarged&&ranges&&zone==="board"&&panel.hasAttribute("data-pocket")){
      enlarged=false;makeRoom();fit();
    }
    window.FieldRange?.render(canProject?selected:null,ranges&&useSkill,()=>{
      rangeType=ranges&&rangeType==="skill"?"base":"skill";
      ranges=true;markRange();
    });
    for(const target of panel.querySelectorAll("button[data-show-range]")){
      target.setAttribute("aria-pressed",String(ranges&&target.dataset.showRange===(useSkill?"skill":"base")));
    }
    if(!ranges||!canProject)return;
    const offsets=useSkill?p.skill_range:p.base_range;
    const hits=new Set(offsets.map(([r,c])=>{
      const [dr,dc]=orientedOffset(p.dir,r,c);
      return (p.row+dr)+","+(p.col+dc);
    }));
    for(const cell of by("board").querySelectorAll(".cell")){
      if(hits.has(cell.dataset.row+","+cell.dataset.col)){
        const mark=document.createElement("span");
        mark.className="range-mark"+(useSkill?" skill-mark":"");mark.setAttribute("aria-hidden","true");cell.append(mark);
      }
    }
  }
  function makeRoom(){
    if(wide.matches||selected?.zone!=="board"||selected.preview)return;
    const board=by("board").getBoundingClientRect(),footer=by("timeline").getBoundingClientRect();
    const bottom=Math.min(innerHeight,footer.height?footer.top:innerHeight)-8;
    if(sideBySide()){
      // Keep the selected tile in the free strip above the playback controls.
      const cell=selected.el.getBoundingClientRect();
      const aim=board.height<=bottom-8?board:cell;
      if(aim.top<6||aim.bottom>bottom){
        const delta=aim.top<6?aim.top-6:aim.bottom-bottom;
        window.scrollBy({top:Math.round(delta),behavior:"instant"});
      }
      return;
    }
    const control=by("map-zoom")?.getBoundingClientRect();
    // Keep the view switch and the selected tile above the sheet on a short phone.
    // Do this only on an explicit selection / zoom, never in response to a page scroll.
    if(control&&control.width&&control.top>=7&&bottom-board.bottom<166&&bottom>295){
      const tile=selected.el.getBoundingClientRect();
      if(tile.top-control.top>8&&tile.bottom-control.top<bottom-24){
        window.scrollBy({top:Math.max(0,Math.round(control.top-8)),behavior:"instant"});
        return;
      }
    }
    const needed=Math.min(318,innerHeight*.41,bottom-board.height-20);
    const above=board.top-16,below=bottom-board.bottom-8;
    // On a short phone, a tap can expose both the full board and its data at
    // once. Hover previews and playback never move the user's scroll position.
    if(needed>=165&&above<needed&&below<needed){
      window.scrollBy({top:Math.max(0,Math.min(board.top-8,Math.ceil(needed-below))),behavior:"instant"});
    }
  }
  function sideBySide(){
    const span=document.documentElement.clientWidth;
    return !wide.matches&&selected?.zone==="board"&&span>=540&&innerHeight<=500&&span>innerHeight;
  }
  // The sheet belongs to the viewport. Neither hover nor pinning is allowed
  // to change a grid track, a tile's dimensions or the position of the shop.
  function operatorDock(){
    const actor=selected?.p?.kind==="chess";
    const span=document.documentElement.clientWidth;
    const docked=actor&&(span>=740||sideBySide());
    panel.toggleAttribute("data-actor",!!actor);
    panel.toggleAttribute("data-left",Boolean(docked));
    if(!docked)return null;
    const compact=sideBySide();
    const width=compact?Math.min(318,Math.max(267,Math.floor(span*.42))):
      Math.max(266,Math.min(384,Math.round(span*(span<1021 ? .32 : .228))));
    return {width,compact};
  }
  function fit(){
    tick=0;
    if(!selected)return;
    const dock=operatorDock();
    const pinnedUnit=selected.zone==="board"&&selected.p?.kind==="chess"&&!selected.preview;
    let pocket=!dock&&pinnedUnit;
    const edge=by("timeline").getBoundingClientRect();
    const bottom=Math.min(innerHeight,edge.height?edge.top:innerHeight)-8;
    const rect=side.getBoundingClientRect(),base=selected.el.getBoundingClientRect();
    const scout=selected.el.closest("#scout")?.getBoundingClientRect();
    let width=wide.matches?rect.width:Math.min(480,document.documentElement.clientWidth-16);
    let left=rect.left, top, height;
    side.inert=wide.matches&&!selected.preview&&!dock;
    if(dock){
      width=dock.width;
      left=0;
      const bounds=desk.getBoundingClientRect();
      top=dock.compact?6:Math.max(6,Math.min(bounds.top,bottom-282));
      height=Math.max(0,bottom-top);
      // Prefer an unobstructed first column. Fit the *sheet* to the available
      // space, never the scene to the sheet. Don't move it on a range change.
      if(selected.zone==="board"){
        const board=by("board");
        let limit=Math.floor(base.left-5);
        if(!board.classList.contains("zoom-map")){
          for(const el of board.querySelectorAll(".unit")){
            const x=Math.floor(el.getBoundingClientRect().left-5);
            if(x>=214)limit=Math.min(limit,x);
          }
        }
        if(limit>=214)width=Math.min(width,limit);
      }
      if(base.left<width+3&&base.right>0&&base.top<bottom&&base.bottom>top){
        // Keep leftmost hand cards and zoomed edge tiles directly clickable.
        const above=base.top-top-9,below=bottom-base.bottom-9;
        if(Math.max(above,below)>=83){
          if(above>=below)height=above;
          else{height=below;top=bottom-height}
          if(pinnedUnit&&height<240){
            pocket=true;
            if(enlarged){top=6;height=bottom-top}
          }
        }else{
          // A short landscape phone has no room above or below that tile.
          const field=desk.querySelector(".fieldstack").getBoundingClientRect();
          left=Math.min(field.right-width,base.right+8);
        }
      }
    }else if(wide.matches){
      top=Math.max(8,Math.min(rect.top,bottom-285));
      const end=Math.max(rect.bottom,desk.querySelector(".fieldstack").getBoundingClientRect().bottom);
      height=Math.max(0,Math.min(bottom-top,Math.max(325,end-top)));
    }else if(sideBySide()){
      const span=document.documentElement.clientWidth;
      width=Math.min(352,Math.floor(span*.46)-4);
      left=base.left+base.width*.5<span*.5?span-width-6:6;
      top=6;
      height=Math.max(0,bottom-top);
    }else if(scout?.left>=305){
      // A landscape phone has enough width to keep every wave target tappable.
      width=Math.min(480,scout.left-16);
      left=scout.left-width-8;
      top=8;
      height=Math.max(0,Math.min(600,bottom-top));
    }else{
      // When there is room, leave the complete board/row available for a second tap.
      const group=scout||selected.el.closest("#board,.inventory,.shelf")?.getBoundingClientRect();
      const minimum=scout?145:pocket?80:selected.zone==="board"?162:228;
      const span=group&&Math.max(group.top-16,bottom-group.bottom-8)>=minimum?group:base;
      const zoom=selected.zone==="board"&&by("map-zoom")?.getBoundingClientRect();
      const margin=zoom&&zoom.bottom>0&&zoom.top<span.top&&
        Math.max(span.top-zoom.bottom-13,bottom-span.bottom-8)>=102?Math.max(8,zoom.bottom+5):8;
      const above=span.top-margin-8,below=bottom-span.bottom-8;
      const onTop=above>below;
      height=Math.min(368,innerHeight*.44,Math.max(0,above,below));
      top=onTop?margin:bottom-height;
      left=(document.documentElement.clientWidth-width)/2;
      if(pocket&&enlarged){
        height=Math.min(520,bottom-10);
        top=bottom-height;
      }
    }
    if(!pocket)enlarged=false;
    panel.toggleAttribute("data-pocket",pocket);
    panel.toggleAttribute("data-slim",pocket&&height<150);
    const lift=panel.querySelector(".dock-lift");
    if(lift){
      lift.hidden=!pocket;
      lift.setAttribute("aria-expanded",String(enlarged));
      lift.title=enlarged?"收起资料，回到战场":"展开完整资料";
      lift.setAttribute("aria-label",lift.title);
    }
    const style=panel.style;
    for(const [k,n] of Object.entries({left,top,width,height}))style.setProperty("--dock-"+k,n+"px");
    fold.hidden=!dock||!pinnedUnit;
    if(fold.hidden&&panel.inert)folded(false);
    if(!fold.hidden)recall.style.top=top+9+"px";
    panel.classList.toggle("shallow",height<365);
    panel.classList.toggle("short",height<250);
    window.FieldRange?.schedule();
  }
  function queueFit(){if(selected&&!tick)tick=requestAnimationFrame(fit)}
  function focusMap(explicit=false){
    if(selected?.zone!=="board"||selected.preview||!selected.el.isConnected)return;
    const board=by("board"),frame=board.getBoundingClientRect();
    const tile=selected.el.getBoundingClientRect();
    if(board.classList.contains("zoom-map")&&
      (explicit||tile.left<frame.left+2||tile.right>frame.right-2)){
      const center=sideBySide()?(panel.hasAttribute("data-left") ? .68 : .28):.5;
      board.scrollLeft+=tile.left+tile.width/2-(frame.left+frame.width*center);
    }
    if(explicit)makeRoom();
    fit();window.FieldRange?.schedule();
  }
  function cancelTimers(){clearTimeout(hoverTimer);clearTimeout(hideTimer)}
  function pin(focus=true){
    if(!selected?.preview)return;
    cancelTimers();stop();
    selected.preview=false;
    selected.el.classList.replace("card-preview","card-picked");
    selected.el.setAttribute("aria-current","true");
    panel.removeAttribute("data-preview");
    panel.querySelector(".dock-pin")?.remove();
    operatorDock();
    markRange();
    if(focus)selected.el.focus({preventScroll:true});
    makeRoom();
    fit();
    if(by("board").classList.contains("zoom-map"))focusMap();
  }
  function opened(el,preview){
    folded(false);
    window.OperatorDossier?.reset();
    cancelTimers();
    if(!preview)stop();
    selected.preview=preview;
    el.classList.add(preview?"card-preview":"card-picked");
    if(!preview)el.setAttribute("aria-current","true");
    el.setAttribute("aria-controls","details");
    panel.classList.add("card-dock");
    panel.classList.toggle("elite-card",Boolean(selected.p?.golden));
    panel.setAttribute("aria-modal","false");
    panel.toggleAttribute("data-preview",preview);
    panel.querySelectorAll(".dock-head,.dock-tail,.dock-pin,.dock-lift").forEach(n=>n.remove());
    if(selected.zone==="board"&&selected.p?.kind==="chess"){
      const lift=document.createElement("button");
      lift.type="button";lift.className="dock-lift";lift.hidden=true;
      lift.setAttribute("aria-controls","detail-body");
      lift.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 15 7-7 7 7"/></svg>';
      panel.querySelector(".close").before(lift);
    }
    if(preview){
      panel.querySelector(".close").insertAdjacentHTML("beforebegin",
        '<button type="button" class="dock-pin" title="固定详情" aria-label="固定详情">'+icon("pin",14)+'<span>固定</span></button>');
    }
  }
  function display(el,preview,restore=false){
    operatorDock();
    if(!preview&&!restore)makeRoom();
    fit();
    const first=!panel.open;
    // The HTML dialog show() algorithm autofocuses. A passive preview must never
    // move keyboard focus, scroll, or pause playback.
    if(first){
      if(preview)panel.open=true;
      else panel.show();
    }
    if(!preview&&(first||restore))el.focus({preventScroll:true});
    if(!preview&&by("board").classList.contains("zoom-map"))focusMap();
  }
  function cleanup(){
    if(!selected)return;
    window.OperatorDossier?.reset();
    cancelTimers();clearMark();selected=null;page="overview";rangeType="base";
    side.inert=false;enlarged=false;
    folded(false);fold.hidden=true;
    panel.removeAttribute("data-actor");panel.removeAttribute("data-left");
    panel.classList.remove("card-dock","shallow","short","elite-card");
    panel.removeAttribute("aria-modal");panel.removeAttribute("data-page");panel.removeAttribute("data-preview");
    for(const name of ["left","top","width","height"])panel.style.removeProperty("--dock-"+name);
    panel.removeAttribute("data-pocket");panel.removeAttribute("data-slim");
    panel.querySelectorAll(".dock-head,.dock-tail,.dock-pin,.dock-lift").forEach(el=>el.remove());
    body.replaceChildren();
    if(tick)cancelAnimationFrame(tick);
    tick=0;
  }
  function close(focus=false){
    cancelTimers();
    if(!selected)return;
    const {el,preview}=selected;
    if(panel.open)panel.close();
    cleanup();
    if(focus&&!preview&&el.isConnected)el.focus({preventScroll:true});
  }
  function toggled(zone,i,follow,preview){
    if(!follow&&selected?.el===tile(zone,i)){
      if(!preview)selected.preview?pin():close();
      return true;
    }
    return false;
  }
  function pick(next,focus=false,section=""){
    const button=panel.querySelector('[data-card-page="'+next+'"]');
    page=button?next:"overview";
    panel.dataset.page=page;
    for(const tab of panel.querySelectorAll("[data-card-page]")){
      const on=tab.dataset.cardPage===page;
      tab.setAttribute("aria-selected",String(on));tab.tabIndex=on?0:-1;
      const slot=by(tab.getAttribute("aria-controls"));
      slot.hidden=!on;
      if(on&&slot.tagName==="DETAILS")slot.open=true;
    }
    body.scrollTop=0;
    window.OperatorDossier?.show(page);
    if(focus)ta()?.focus({preventScroll:true});
    if(page==="effects"){
      body.dataset.section=section;
      EffectText.size(body);
      if(section==="module")revealInDetail(body.querySelector('[data-effect="module"]')||by("dock-effects"));
    }
  }
  function show(p,zone,i,content,position,basic,follow,preview=false){
    if(!panel.open&&selected)cleanup();
    const el=tile(zone,i);
    clearMark();
    const restore=follow&&document.activeElement===document.body;
    if(selected?.zone==="external"||preview)page="overview";
    // Every fresh board selection starts from the current placement's normal
    // attack. A skill overlay is specific to one frame, including facing.
    if(!follow)ranges=true;
    rangeType="base";
    selected={el,zone,p,game};
    opened(el,preview);
    by("detail-title").innerHTML='<span class="dock-name"><b>'+esc(p.name)+'</b><small>'+
      esc([basic,p.tier!=null&&(p.kind!=="chess"||!window.OperatorDossier)?p.tier+" 阶":null].filter(Boolean).join(" · "))+'</small></span>';
    const projection=zone==="board"&&p.skill_range?.length&&p.base_range?.length&&Object.hasOwn(FACE,p.dir)?
      '<div class="range-options" role="group" aria-label="棋盘投影">'+
      '<button type="button" data-show-range="base" aria-controls="board"><i></i>基础范围</button>'+
      '<button type="button" data-show-range="skill" aria-controls="board"><i></i>技能范围</button></div>':"";
    body.insertAdjacentHTML("beforebegin",'<div class="dock-head"><div class="dock-place"><span>'+esc(zoneName[zone]+"　"+position)+'</span>'+
      '</div>'+projection+'</div>');
    body.innerHTML=content;
    display(el,preview,restore);
  }
  function showExternal({el,title,meta="",art="",body:html="",key,preview=false}){
    if(!el?.isConnected)return;
    if(selected?.zone==="external"&&selected.key===key&&selected.el===el){
      if(!preview)selected.preview?pin():close(true);
      return;
    }
    if(!panel.open&&selected)cleanup();
    clearMark();
    selected={el,zone:"external",key,game};
    opened(el,preview);panel.dataset.page="external";
    by("detail-title").innerHTML='<span class="dock-name"><b>'+esc(title)+'</b>'+
      (meta?'<small>'+esc(meta)+'</small>':"")+'</span>';
    body.innerHTML=art+html;
    body.scrollTop=0;
    display(el,preview,true);
  }
  function finish(){
    const foot=document.createElement("div");foot.className="dock-tail";
    const action=by("piece-open");
    if(action){
      action.setAttribute("aria-label",action.textContent);
      const label=document.createElement("span");label.textContent=action.textContent;
      action.lastChild.replaceWith(label);
      if(["hand","temp","board"].includes(selected?.zone)&&selected.el){
        const origin=selected.el;
        const direct=document.createElement("button");
        direct.id="piece-direct";direct.type="button";direct.className="secondary";
        const label=selected.p.kind==="item"?"选择佩戴者":selected.zone==="board"?"移动或转向":"部署或整理";
        direct.innerHTML=icon("compass",15)+label;
        direct.onclick=()=>{if(origin.isConnected)DirectPlay.enter(origin)};
        foot.append(direct);
        action.textContent="分类";
        action.title="按操作类型选择";action.setAttribute("aria-label","按操作类型选择");
        action.className="ghost";
      }
      foot.append(action);body.after(foot);
    }
    const stats=body.querySelector(".stat-view"),identity=body.querySelector(".card-identity");
    if(identity)panel.querySelector(".dock-place>span").after(identity);
    const about=document.createElement("div");
    about.id="dock-overview";
    for(const child of [...body.children]){
      if(!child.matches(".stat-view,.replay-effects"))about.append(child);
    }
    body.prepend(about);
    const effects=body.querySelector(".replay-effects");
    const sheet=window.OperatorDossier?.mount(selected?.p,about,stats,effects);
    const sections=sheet||[["overview","概览",about],["effects","技能与模组",effects],
      ["stats","属性与范围",stats]].filter(entry=>entry[2]);
    if(sections.length>1){
      const tabs=document.createElement("div");
      tabs.className="dock-tabs";tabs.setAttribute("role","tablist");tabs.setAttribute("aria-label","干员资料");
      for(const [key,text,slot] of sections){
        const id="dock-page-"+key;
        slot.id=sheet&&key==="overview"?"dock-traits":"dock-"+key;
        slot.setAttribute("role","tabpanel");slot.setAttribute("aria-labelledby",id);
        tabs.insertAdjacentHTML("beforeend",'<button type="button" id="'+id+'" data-card-page="'+key+'" role="tab" aria-controls="'+slot.id+'">'+text+'</button>');
      }
      if(sheet){
        tabs.style.setProperty("--tab-count",String(sections.length));
        about.before(tabs);
      }else panel.querySelector(".dock-head").append(tabs);
    }
    pick(page);
    markRange();
  }
  // Follow a unique owned card across adjacent frames. A reused shop slot or
  // a lookalike with another UID must never inherit the selection.
  function sync(f){
    cancelTimers();
    if(!selected)return;
    const {p,zone}=selected;
    if(selected.preview||game!==selected.game||p?.uid==null||!["board","hand","temp"].includes(zone)||!panel.open)return close();
    const matches=[];
    for(const name of ["board","hand","temp"]){
      f[name].forEach((v,i)=>{
        if(v.uid===p.uid&&v.kind===p.kind&&(v.base_id||v.id)===(p.base_id||p.id))matches.push([name,i]);
      });
    }
    if(matches.length!==1)return close();
    inspect(...matches[0],true);
    if(by("board").classList.contains("zoom-map"))focusMap();
  }
  const source=node=>node?.closest?.("#desk [data-zone]:not([data-gear]),#scout .scout-enemy");
  function delayedClose(){
    cancelTimers();
    if(selected?.preview)hideTimer=setTimeout(()=>{if(selected?.preview)close()},210);
  }
  desk.addEventListener("pointerover",event=>{
    const el=source(event.target);
    if(desk.hasAttribute("data-direct")||!el||event.pointerType==="touch"||event.buttons||el.contains(event.relatedTarget))return;
    if(selected&&!selected.preview)return;
    cancelTimers();
    if(el===selected?.el)return;
    const frame=game&&current();
    hoverTimer=setTimeout(()=>{
      if(!frame||!game||current()!==frame||timer!==null||busy||desk.hasAttribute("data-direct")||!el.isConnected||!el.matches(":hover")||
        selected&&!selected.preview||document.querySelector("dialog:modal")||
        el.closest(".terrain-only,.terrain-peek,[inert]"))return delayedClose();
      if(el.matches(".scout-enemy"))Scout.preview(frame,el);
      else inspect(el.dataset.zone,Number(el.dataset.index),false,true);
    },215);
  });
  desk.addEventListener("pointerout",event=>{
    const el=source(event.target);
    if(!el||el.contains(event.relatedTarget))return;
    delayedClose();
  });
  panel.addEventListener("pointerenter",()=>{if(selected?.preview)cancelTimers()});
  panel.addEventListener("pointerleave",()=>{if(selected?.preview)delayedClose()});
  document.addEventListener("pointerdown",e=>{
    cancelTimers();
    if(selected?.preview&&!panel.contains(e.target)&&source(e.target)!==selected.el)close();
  },true);
  window.addEventListener("blur",()=>{cancelTimers();if(selected?.preview)close()});
  panel.addEventListener("close",()=>{if(!panel.open)cleanup()});
  panel.addEventListener("click",e=>{
    if(!selected)return;
    const el=e.target.closest("button");
    if(el?.matches(".close"))return close(true);
    if(el?.matches(".dock-lift")){
      enlarged=!enlarged;
      if(!enlarged)makeRoom();
      fit();return;
    }
    if(selected.preview)pin(Boolean(el?.matches(".dock-pin")));
    if(!el)return;
    if(el.dataset.cardPage||el.dataset.cardJump)pick(el.dataset.cardPage||el.dataset.cardJump,true,el.dataset.section);
    else if(el.dataset.showRange){
      ranges=!ranges||rangeType!==el.dataset.showRange;
      rangeType=el.dataset.showRange;markRange();
    }
  },true);
  document.addEventListener("click",e=>{
    if(!selected||document.querySelector("dialog:modal"))return;
    if(panel.contains(e.target)||e.target.closest("[data-zone],[data-dock-entry],#prev,#next,#scrub,#map-zoom,#gear-tip"))return;
    if(panel.hasAttribute("data-left")&&e.target.closest("#desk aside .bonds"))return;
    const empty=e.target.closest("#board .cell:not([data-scout-lane])");
    close();
    if(empty){e.preventDefault();e.stopPropagation()}
  },true);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape")cancelTimers();
    if(!selected||e.defaultPrevented||e.isComposing||document.querySelector("dialog:modal"))return;
    if(e.key==="Escape"){
      if(window.OperatorDossier?.dismissArt?.()){
        e.preventDefault();e.stopPropagation();return;
      }
      if(document.querySelector("#gear-tip:not([hidden])"))return;
      e.preventDefault();e.stopPropagation();close(true);
    }else if(selected.preview&&e.key==="Tab"&&!panel.contains(e.target)){
      close();
    }else if(e.target===selected.el&&e.key==="Tab"&&!e.shiftKey){
      e.preventDefault();(panel.inert?recall:ta()||panel.querySelector(".close")).focus({preventScroll:true});
    }else if(e.target.matches("[data-card-page]")){
      const tabs=[...panel.querySelectorAll("[data-card-page]")],i=tabs.indexOf(e.target);
      const next={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:tabs.length-1}[e.key];
      if(next!=null){
        e.preventDefault();e.stopPropagation();pick(tabs[(next+tabs.length)%tabs.length].dataset.cardPage,true);
      }
    }
  },true);
  addEventListener("scroll",queueFit,{passive:true});
  document.getElementById("board").addEventListener("scroll",queueFit,{passive:true});
  addEventListener("resize",queueFit,{passive:true});
  new ResizeObserver(queueFit).observe(desk);
  return Object.freeze({show,showExternal,overview,finish,toggled,sync,close,focusMap});
})();
