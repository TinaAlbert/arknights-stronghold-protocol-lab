"use strict";
// All feedback is computed from public frames. No speculative action is sent to the simulator.
window.FocusUI=(()=>{
  const groups={all:"全部",loss:"掉血",elite:"晋升",level:"升级",boss:"首领"};
  const svg=(paths,size=16)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+paths+'</svg>';
  const expand='<path d="M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5"/>';
  const compact='<path d="M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5"/>';
  const bookmark='<path d="M6 4h12v17l-6-4-6 4z"/><path d="M10 9h4"/>';
  let active=null,events=[],group="all",stage,trigger,tray,area,filter,opened=false,source=null;
  let mark=[],prevScroll=0;
  function elite(frame){
    const keys=new Map();
    for(const p of [...frame.board,...frame.hand,...frame.temp]){
      if(p.golden&&p.uid!=null)keys.set((p.kind||"chess")+":"+p.uid,p.name);
      (p.item_details||[]).forEach((q,i)=>{
        if(q.golden && p.item_uids?.[i]!=null)keys.set("item:"+p.item_uids[i],q.name);
      });
    }
    return keys;
  }
  function moments(frames){
    const result=[],arrived=new Set();
    let previous=null,owned=null;
    for(const f of frames){
      const push=(type,label,round=f.round)=>result.push({type,label,i:f.index,round});
      const current=elite(f);
      if(previous){
        if(Number.isFinite(f.lp)&&Number.isFinite(previous.lp)&&f.lp<previous.lp){
          push("loss","生命 "+value(previous.lp)+" → "+value(f.lp),previous.round);
        }
        if(!f.done&&previous.shop_level>0&&f.shop_level>previous.shop_level){
          push("level","商店升至 "+value(f.shop_level)+" 级");
        }
        if(!f.done){
          for(const [uid,name] of current)if(!owned.has(uid))push("elite",name+" · 精锐");
        }
      }
      if(!f.done&&f.phase==="prep"&&f.boss_round&&f.round>=f.boss_round&&!arrived.has(f.round)){
        arrived.add(f.round);
        push("boss",(f.round===f.boss_round?"首领战":"隐藏战")+" · "+(f.boss||"待揭晓"));
      }
      previous=f;owned=current;
    }
    return result;
  }
  const visible=()=>events.filter(z=>group==="all"||z.type===group);
  function paint(){
    for(const el of filter.children){
      el.setAttribute("aria-pressed",String(el.dataset.mfilter===group));
      el.disabled=el.dataset.mfilter!=="all"&&!events.some(z=>z.type===el.dataset.mfilter);
    }
    const rows=visible();
    area.innerHTML=rows.map(z=>'<button type="button" data-moment="'+z.i+'" data-kind="'+z.type+'" aria-current="'+(cursor===z.i)+'"><span>第 '+z.round+' 回合</span><b>'+esc(z.label)+'</b><small>第 '+z.i+' 步</small></button>').join("");
    const index=rows.findIndex(z=>z.i>=cursor);
    const el=area.children[index<0?rows.length-1:index];
    if(el)area.scrollTop=Math.max(0,el.offsetTop-area.clientHeight/2+el.offsetHeight/2);
  }
  function close(restore=false){
    if(!opened)return;
    opened=false;
    tray.hidden=true;
    trigger.setAttribute("aria-expanded","false");
    if(restore)trigger.focus({preventScroll:true});
  }
  function toggleList(){
    if(opened){close(true);return}
    stop();
    window.CardDock?.close();
    opened=true;
    tray.hidden=false;
    trigger.setAttribute("aria-expanded","true");
    paint();
    filter.querySelector("[aria-pressed=true]")?.focus({preventScroll:true});
  }
  function jump(delta){
    if(!active||!events.length)return;
    const rows=opened?visible():events;
    const z=delta>0?rows.find(x=>x.i>cursor):rows.findLast(x=>x.i<cursor);
    if(z){go(z.i);if(opened)paint()}
  }
  function toggleStage(){
    close();
    window.CardDock?.close();
    const on=document.body.classList.toggle("presenting");
    stage.setAttribute("aria-pressed",String(on));
    stage.setAttribute("aria-label",on?"退出专注演示":"专注演示");
    stage.title=(on?"退出专注演示":"专注演示")+" · F";
    stage.innerHTML=svg(on?compact:expand,19);
    if(on){prevScroll=window.scrollY;window.scrollTo(0,0)}
    else window.scrollTo(0,prevScroll);
    window.dispatchEvent(new Event("resize"));
    requestAnimationFrame(()=>window.dispatchEvent(new Event("resize")));
  }
  function clear(){
    for(const el of mark)el.classList.remove("supply-match");
    mark=[];source=null;
  }
  function highlight(target){
    const node=target.closest?.('[data-chess-id]:is([data-zone="shop"],[data-zone="offer"])');
    if(node===source)return;
    clear();
    if(!node||!active)return;
    const card=current()[node.dataset.zone]?.[Number(node.dataset.index)];
    if(!card||card.sold)return;
    source=node;
    for(const el of document.querySelectorAll('#desk [data-unit-uid][data-chess-id]')){
      if(el.dataset.chessId!==node.dataset.chessId)continue;
      const p=current()[el.dataset.zone]?.[Number(el.dataset.index)];
      if(!p||p.golden)continue;
      el.classList.add("supply-match");mark.push(el);
    }
  }
  function init(){
    const head=by("timeline").querySelector(".track-top");
    const timing=by("timeline").querySelector(".timing");
    if(!head||!timing)return;
    head.querySelector(".track-hint")?.remove();
    trigger=document.createElement("button");
    trigger.id="key-moments";trigger.type="button";trigger.className="link";
    trigger.setAttribute("aria-expanded","false");
    trigger.setAttribute("aria-controls","moments-sheet");
    trigger.title="关键节点 · [ 上一个 · ] 下一个";
    trigger.setAttribute("aria-keyshortcuts","[ ]");
    trigger.innerHTML=svg(bookmark,15)+"关键节点";
    head.insertBefore(trigger,by("history-open"));
    stage=document.createElement("button");stage.id="present";
    stage.type="button";stage.title="专注演示 · F";
    stage.setAttribute("aria-label","专注演示");stage.setAttribute("aria-pressed","false");
    stage.setAttribute("aria-keyshortcuts","F");
    stage.innerHTML=svg(expand,19);
    // Keep the optional F shortcut without an enlargement button on the timeline.
    tray=document.createElement("section");
    tray.id="moments-sheet";tray.hidden=true;
    tray.setAttribute("aria-label","关键节点");
    tray.innerHTML='<div class="moment-top"><strong>关键节点</strong><button type="button" aria-label="关闭关键节点">×</button></div>'+
      '<div class="moment-options" role="group" aria-label="筛选关键节点">'+
      Object.entries(groups).map(([k,n])=>'<button type="button" data-mfilter="'+k+'">'+n+'</button>').join("")+
      '</div><div class="moment-list"></div>';
    head.append(tray);
    filter=tray.querySelector(".moment-options");area=tray.querySelector(".moment-list");
    stage.addEventListener("click",toggleStage);
    trigger.addEventListener("click",toggleList);
    tray.querySelector(".moment-top button").addEventListener("click",()=>close(true));
    tray.addEventListener("click",e=>{
      const item=e.target.closest("[data-moment]"),type=e.target.closest("[data-mfilter]");
      if(type){group=type.dataset.mfilter;paint()}
      if(item){close(true);go(Number(item.dataset.moment))}
    });
    for(const key of ["pointerdown","focusin"])document.addEventListener(key,e=>{
      if(opened&&!tray.contains(e.target)&&!trigger.contains(e.target))close();
    },true);
    for(const key of ["pointerover","focusin"])by("desk").addEventListener(key,e=>highlight(e.target));
    for(const key of ["pointerout","focusout"])by("desk").addEventListener(key,e=>{
      if(source&&!source.contains(e.relatedTarget))clear();
    });
    window.addEventListener("blur",clear);
    document.addEventListener("keydown",e=>{
      if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing||e.repeat||e.defaultPrevented||busy||!active)return;
      if(e.target.closest("input,textarea,select,[contenteditable=true],dialog")||document.querySelector("dialog:modal"))return;
      if(e.code==="Escape"&&opened){e.preventDefault();close(true);return}
      if(e.code==="KeyF"||(e.code==="Escape"&&document.body.classList.contains("presenting")&&
         !document.querySelector("#details[open],#scout:not([hidden]),#ban-panel:not([hidden])"))){
        e.preventDefault();toggleStage();return;
      }
      if(e.code==="BracketLeft"||e.code==="BracketRight"){
        e.preventDefault();jump(e.code==="BracketRight"?1:-1);
      }
    });
  }
  function sync(f){
    if(!trigger)return;
    clear();
    if(active!==game){
      active=game;close();group="all";events=moments(game.frames);
      trigger.hidden=!events.length;
    }
    for(const node of by("shop").querySelectorAll("[data-zone][data-index]")){
      const card=f[node.dataset.zone]?.[Number(node.dataset.index)];
      if(!card?.promotes||card.sold||!card.selectable)continue;
      node.classList.add("promotion-ready");
      node.setAttribute("aria-label",(node.getAttribute("aria-label")||card.name)+"，可晋升精锐");
      const label=document.createElement("span");label.className="promotion-note";
      label.textContent="可晋升";label.setAttribute("aria-hidden","true");
      node.append(label);
    }
    if(opened)paint();
  }
  document.addEventListener("DOMContentLoaded",init,{once:true});
  function reset(){
    if(document.body.classList.contains("presenting"))toggleStage();
    close();clear();active=null;events=[];
  }
  return {sync,reset};
})();
