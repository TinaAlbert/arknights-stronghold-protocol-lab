"use strict";

// Enemy intelligence is derived entirely from the selected frame's public preview.
// No lookup by seed, hidden wave number or future replay state is allowed here.
const Scout=(()=>{
  const order=["upper","lower","other","unknown"];
  const names={upper:"上门",lower:"下门",other:"其他入口",unknown:"入口未明"};
  let opened="", focusLane="", focusDoor="", frameKey="", previousGame, savedLeft=0, resetWaveScroll=true;
  const laneOf=e=>order.includes(e.lane)?e.lane:["upper","lower"].includes(e.gate)?e.gate:"unknown";
  const entrance=e=>e.entry?e.entry.row+","+e.entry.col:"";
  const known=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0;
  const count=rows=>rows.every(e=>known(e.count))?rows.reduce((total,e)=>total+e.count,0):null;
  const number=rows=>count(rows)==null?"数量未明":value(count(rows))+" 名";
  const start=e=>known(e.time)?value(e.time)+" 秒":"时间未明";
  const flags=e=>[e.boss?"首领":e.elite?"精英":"",e.fly?"飞行":"",e.source==="bounty"?"赏金":""].filter(Boolean);
  const byTime=rows=>rows.slice().sort((a,b)=>(known(a.time)?a.time:Infinity)-(known(b.time)?b.time:Infinity));
  function revealChoice(el){
    const panel=el.closest("#scout");
    if(!panel)return;
    const area=panel.getBoundingClientRect(),footer=by("timeline").getBoundingClientRect();
    const limit=Math.min(innerHeight,footer.height?footer.top:innerHeight)-8;
    if(innerWidth<=1020&&area.left<305&&limit-area.height>=166){
      const edge=area.top-8>limit-area.bottom?limit-area.height:8;
      window.scrollBy({top:area.top-edge,behavior:"instant"});
      return;
    }
    const target=area.height<=limit-8?area:el.getBoundingClientRect();
    const delta=target.bottom>limit?target.bottom-limit:Math.min(0,target.top-8);
    if(delta)window.scrollBy({top:delta,behavior:"instant"});
  }
  function allTimes(f,el=by("viewWave")){
    revealChoice(el);
    const lines=byTime(f.enemies).map(e=>{
      const gate=names[laneOf(e)]+(e.entry?" ("+entrance(e)+")":"");
      const tags=flags(e).join(" · ");
      const summary=e.name+" × "+(known(e.count)?value(e.count):"?")+(tags?"（"+tags+"）":"");
      return '<button type="button" class="row enemy-time" data-preview="'+f.enemies.indexOf(e)+'">'+
        '<span>'+esc(start(e)+"　"+gate)+'</span><b>'+esc(summary)+'</b></button>';
    });
    window.CardDock.showExternal({el,key:"wave-time",title:timeName(f)+" · 敌方预告",
      meta:f.enemies.length+" 批 · "+number(f.enemies),art:"",
      body:'<div class="enemy-timeline"><p class="note">按批次开始时间排列，点一行查看该门的敌人图鉴。</p>'+
        (lines.join("")||"<p>本步没有可见的出怪预告。</p>")+'</div>'});
  }
  function batches(rows){
    const groups=new Map();
    for(const e of rows){
      const key=JSON.stringify([e.id,e.name,e.boss,e.elite,e.fly,e.source,e.entry,e.gate]);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(e);
    }
    return Array.from(groups.values());
  }
  function groups(frame){
    return order.map(id=>({id,rows:frame.enemies.filter(e=>laneOf(e)===id)})).filter(g=>g.rows.length);
  }
  function enemyRow(entries,index,lane,f){
    const first=entries[0], total=count(entries), tags=flags(first);
    return '<button type="button" class="scout-enemy" data-dock-entry data-lane-detail="'+lane+'" data-entry="'+esc(entrance(first))+
      '" data-batch="'+index+'" data-enemy-at="'+f.enemies.indexOf(first)+'">'+
      '<span class="enemy-mark" aria-hidden="true"></span>'+
      '<span class="scout-name">'+esc(first.name)+tags.map(t=>'<small>'+t+'</small>').join("")+
      (first.entry?'<small>坐标 '+esc(first.entry.row)+','+esc(first.entry.col)+'</small>':"")+'</span>'+
      '<span class="scout-qty">× '+(total==null?"?":value(total))+'</span></button>';
  }
  function enemyDetails(f,el,preview=false){
    const lane=el.dataset.laneDetail,index=Number(el.dataset.batch);
    const sameLane=f.enemies.filter(e=>laneOf(e)===lane);
    const entries=batches(sameLane)[index];
    if(!entries?.length)return;
    const first=entries[0];
    const meta=timeName(f)+" · "+names[lane]+" · "+number(entries);
    let desc='<section class="enemy-arrivals"><h3>出场批次</h3>'+
      row("本轮路线",names[lane])+row("本轮预告",entries.length+" 批 · "+number(entries));
    if(first.entry)desc+=row("入口坐标","("+first.entry.row+", "+first.entry.col+")");
    desc+=byTime(entries).map(e=>row(start(e),known(e.count)?value(e.count)+" 名":"数量未明")).join("")+
      '<p class="note">只计当前预告，时间为每批开始出现的时点。</p></section>';
    if(!preview)revealChoice(el);
    if(typeof EnemyBook!=="undefined")EnemyBook.show(el,f,entries,lane,meta,desc,preview);
    else window.CardDock.showExternal({el,key:"preview-"+lane+"-"+index,title:first.name,meta,art:"",body:desc,preview});
  }
  function showBatch(f,index){
    const e=f.enemies[index];
    if(!e||busy)return;
    if(opened!=="wave")toggle("wave");
    const lane=laneOf(e);
    const groupIndex=batches(f.enemies.filter(v=>laneOf(v)===lane)).findIndex(g=>g.includes(e));
    const btn=by("scout-content").querySelector('[data-lane-detail="'+lane+'"][data-batch="'+groupIndex+'"]');
    if(!btn)return;
    btn.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
    btn.focus({preventScroll:true});
    enemyDetails(f,btn);
  }
  function entranceCells(){
    return Array.from(by("board").querySelectorAll(".cell.spawn,.cell.portal,.cell.boss-start"));
  }
  function markDoors(frame,grouped){
    const gates=entranceCells();
    const ordinary=gates.filter(el=>el.matches(".spawn,.portal"));
    // waves.rs::gate_of uses row 12 in this seat's coordinates as the upper gate.
    const top=ordinary.filter(el=>Number(el.dataset.row)===12);
    const bottom=ordinary.filter(el=>Number(el.dataset.row)<12);
    // Exact boss starts are not interchangeable with a route's ordinary gate.
    const pair=ordinary.length===2&&top.length===1&&bottom.length===1&&top[0]!==bottom[0];
    for(const door of gates){
      const explicit=frame.enemies.filter(e=>e.entry&&e.entry.row===Number(door.dataset.row)&&e.entry.col===Number(door.dataset.col));
      const lanes=new Set(explicit.map(laneOf));
      const normal=pair?(door===top[0]?"upper":door===bottom[0]?"lower":""):"";
      const lane=lanes.size===1?[...lanes][0]:!lanes.size?normal:"";
      if(!lane||door.classList.contains("unit")||!grouped.some(g=>g.id===lane))continue;
      if(!explicit.length&&!frame.enemies.some(e=>laneOf(e)===lane&&!e.entry))continue;
      const label=explicit.some(e=>e.boss)?"首领入口":names[lane];
      door.dataset.scoutLane=lane;
      door.dataset.scoutDoor=explicit.length?entrance(explicit[0]):"standard";
      door.dataset.baseLabel??=door.getAttribute("aria-label")||door.title;
      door.dataset.scoutHint="查看"+label+"预告";
      door.setAttribute("aria-controls","scout");
      door.tabIndex=0;
    }
    doorHints();
  }
  function doorHints(){
    const terrain=by("board").matches(".terrain-only,.terrain-peek");
    for(const door of by("board").querySelectorAll("[data-scout-hint]")){
      door.title=terrain?"查看地块详情":door.dataset.scoutHint;
      door.setAttribute("aria-label",[door.dataset.baseLabel,door.title].filter(Boolean).join(" · "));
      door.setAttribute("aria-controls",terrain?"details":"scout");
    }
  }
  function highlight(){
    by("board").querySelectorAll("[data-scout-lane]").forEach(door=>{
      const active=opened==="wave"&&focusLane===door.dataset.scoutLane&&(!focusDoor||focusDoor===door.dataset.scoutDoor);
      door.classList.toggle("lane-focus",active);
      door.setAttribute("aria-pressed",String(active));
    });
    by("scout-content").querySelectorAll("[data-scout-group]").forEach(section=>{
      const match=focusLane===section.dataset.scoutGroup;
      section.classList.toggle("lane-focus",match);
      section.querySelector("[data-pin-lane]").setAttribute("aria-pressed",String(match));
      section.querySelectorAll("[data-entry]").forEach(btn=>{
        btn.classList.toggle("entry-focus",Boolean(match&&focusDoor&&focusDoor===(btn.dataset.entry||"standard")));
      });
    });
  }
  function pin(lane,door=""){
    focusLane=focusLane===lane&&(!door||door===focusDoor)?"":lane;
    focusDoor=focusLane?door:"";
    highlight();
    if(focusLane){
      const panel=by("scout-content");
      const mark=panel.querySelector(".entry-focus")||panel.querySelector(".lane-focus");
      if(mark){
        const box=mark.getBoundingClientRect(), bounds=panel.getBoundingClientRect();
        if(box.top<bounds.top||box.bottom>bounds.bottom)panel.scrollTop+=box.top-bounds.top-5;
      }
      reveal("wave");
    }
  }
  function renderWave(f,grouped){
    by("scout-count").textContent=grouped.length?f.enemies.length+" 批 · "+number(f.enemies):"";
    const content=by("scout-content");
    const oldTop=resetWaveScroll?0:content.scrollTop;
    resetWaveScroll=false;
    content.innerHTML=grouped.map(({id,rows})=>
      '<section data-scout-group="'+id+'"><button data-pin-lane="'+id+'" class="lane-head" aria-pressed="false">'+
      '<span>'+icon(id==="unknown"?"info":"spawn",14)+names[id]+'</span><small>'+number(rows)+'</small></button>'+
      '<div class="enemy-lines">'+batches(rows).map((g,i)=>enemyRow(g,i,id,f)).join("")+'</div></section>'
    ).join("") || '<div class="scout-empty">'+icon("radar",23)+
      (f.result?"本局已结算":"本步尚无出怪预告")+'</div>';
    const heading=by("scout-dismiss");
    heading.parentElement.querySelector("[data-all-times]")?.remove();
    if(grouped.length)heading.insertAdjacentHTML("beforebegin",'<button type="button" class="scout-times link" data-dock-entry data-all-times aria-label="按时间查看全部批次" title="按时间查看全部批次">时间表</button>');
    if(typeof EnemyBook!=="undefined")EnemyBook.hydrate(f,content);
    content.scrollTop=oldTop;
    highlight();
  }
  function syncControls(){
    const bans=opened==="bans", wave=opened==="wave";
    for(const [key,active] of [["ban",bans],["scout",wave]]){
      by(key+"-toggle").setAttribute("aria-expanded",String(active));
    }
    by("ban-panel").hidden=!bans;
    by("scout").hidden=!wave;
    by("map-stage").classList.toggle("with-scout",wave);
    by("board").inert=bans;
    by("terrain-toggle").disabled=bans;
  }
  function render(f){
    const key=JSON.stringify([f.round,f.deploy_field,f.map,f.result!=null,f.enemies]);
    const changed=previousGame!==game||frameKey!==key;
    if(changed){
      previousGame=game;frameKey=key;focusLane=focusDoor="";
      // A hidden preview must not force layout on every wave change.
      // Consume the reset when that wave is actually displayed.
      resetWaveScroll=true;
    }
    const grouped=groups(f);
    markDoors(f,grouped);
    syncControls();
    by("ban-time").textContent=timeName(f);
    if(opened==="bans")BondView.summary(f);
    if(opened==="wave")renderWave(f,grouped);
    else highlight();
  }
  function reveal(which){
    requestAnimationFrame(()=>{
      if(!which||which!==opened)return;
      const panel=by(which==="wave"?"scout":"ban-panel");
      const bounds=panel.getBoundingClientRect(), footer=by("timeline").getBoundingClientRect();
      const limit=footer.height?Math.min(innerHeight,footer.top):innerHeight;
      // Keep the map tools reachable, including when the timeline covers half a short screen.
      if(bounds.top>limit-110||bounds.top<0){
        const header=by("legend").getBoundingClientRect().top;
        const target=bounds.top-header+110>limit?bounds.top-8:header-8;
        window.scrollBy({top:target,behavior:"instant"});
      }
    });
  }
  function toggle(next,returnFocus=false){
    if(busy||!game)return;
    stop();
    const prior=opened;
    opened=next===opened?"":next;
    focusLane=focusDoor="";
    if(prior!=="wave"&&opened==="wave")savedLeft=by("board").scrollLeft;
    syncControls();
    const f=current();
    if(opened==="bans")BondView.summary(f);
    if(opened==="wave"){
      renderWave(f,groups(f));
      if(by("board").classList.contains("zoom-map")){
        by("board").scrollLeft=f.deploy_field==="bossR"?0:by("board").scrollWidth;
      }
    }else if(prior==="wave")by("board").scrollLeft=savedLeft;
    highlight();
    if(opened)reveal(opened);
    if(returnFocus&&prior)by(prior==="bans"?"ban-toggle":"scout-toggle").focus();
  }
  function bind(){
    window.addEventListener("click",e=>{
      if(opened!=="wave"||busy||document.querySelector("dialog:modal")||
        e.target.closest("#scout,#scout-toggle,[data-scout-lane],#viewWave,#details,#timeline"))return;
      const empty=e.target.closest("#board .cell:not(.unit)");
      toggle("");
      // A blank cell used to dismiss the forecast should not open a second dialog.
      if(empty){window.CardDock?.close();e.preventDefault();e.stopPropagation()}
    },true);
    by("viewWave").setAttribute("data-dock-entry","");
    by("detail-body").addEventListener("click",event=>{
      const target=event.target.closest(".enemy-timeline [data-preview]");
      if(target)showBatch(current(),Number(target.dataset.preview));
    });
    by("ban-toggle").onclick=()=>toggle("bans");
    by("scout-toggle").onclick=()=>toggle("wave");
    by("ban-dismiss").onclick=by("scout-dismiss").onclick=()=>toggle("",true);
    by("board").addEventListener("click",e=>{
      const door=e.target.closest("[data-scout-lane]");
      if(!door||busy||by("board").matches(".terrain-only,.terrain-peek"))return;
      e.stopPropagation();
      if(opened!=="wave")toggle("wave");
      pin(door.dataset.scoutLane,door.dataset.scoutDoor);
    },true);
    by("scout").onclick=e=>{
      const btn=e.target.closest("button");
      if(!btn)return;
      if(btn.dataset.pinLane){pin(btn.dataset.pinLane);return}
      if(btn.dataset.laneDetail)enemyDetails(current(),btn);
      else if(btn.hasAttribute("data-all-times"))allTimes(current(),btn);
    };
    by("scout-content").addEventListener("keydown",e=>{
      if(busy||e.defaultPrevented||e.isComposing||e.altKey||e.metaKey||e.ctrlKey)return;
      const el=e.target.closest("[data-lane-detail]");
      if(!el||!["ArrowDown","ArrowUp"].includes(e.key))return;
      e.preventDefault();
      const list=[...by("scout-content").querySelectorAll("[data-lane-detail]")];
      const next=list[list.indexOf(el)+(e.key==="ArrowDown"?1:-1)];
      if(!next)return;
      next.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
      next.focus({preventScroll:true});
      if(el.matches(".card-picked"))enemyDetails(current(),next);
      else revealChoice(next);
    });
    document.addEventListener("keydown",e=>{
      if(e.key==="Escape"&&!e.defaultPrevented&&!e.isComposing&&opened&&!document.querySelector("dialog[open]")){
        e.preventDefault();toggle("",true);
      }
    });
  }
  return {bind,render,allTimes,doorHints,preview:(f,el)=>enemyDetails(f,el,true)};
})();
