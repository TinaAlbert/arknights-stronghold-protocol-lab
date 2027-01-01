"use strict";

// This is a lens over one already-validated action menu. Never manufacture a move from a grid.
const PieceActions=(()=>{
  const modal=by("piece-panel");
  const moves=new Set(["deploy","move","turn"]);
  const sequence=["buy","pickReward","deploy","move","turn","equip","withdraw","reorder","useCommand","sell","destroy"];
  const keyOf=(r,c)=>r+","+c;
  const location=(zone,p)=>zoneName[zone]+(zone==="board"?" ("+p.row+", "+p.col+")":"第 "+(p.slot+1)+" 格");
  const code=(zone,p)=>zone==="shop"||zone==="offer"?p.slot:p.uid;
  let snapshot,frame,card,area,choices=[],kind="",point="",selection=null;
  function pertains(option,zone,p){
    const [name,a,b]=option.action;
    if(!Number.isInteger(code(zone,p)))return false;
    if(zone==="shop")return name==="buy"&&a===p.slot||name==="useCommand"&&b?.slot===p.slot;
    if(zone==="offer")return name==="pickReward"&&a===p.slot;
    if(name==="useCommand")return b?.uid===p.uid;
    if(name==="equip")return a===p.uid||b===p.uid;
    return (moves.has(name)||["withdraw","reorder","sell","destroy"].includes(name))&&a===p.uid;
  }
  function counterpart(a){
    if(a.kind!=="equip")return "";
    const [,from,to]=a.action;
    const target=card.uid===to?from:to;
    for(const z of ["board","hand","temp"]){
      const match=frame[z].find(other=>other.uid===target);
      if(match){
        const where=location(z,match);
        if(a.label.includes(where)||z==="board"&&a.label.includes(where.slice(3)))return "";
        return where;
      }
    }
    return "";
  }
  function isCurrent(){
    return snapshot===game&&frame===current()&&modal.open&&frame[area]?.includes(card);
  }
  function preview(){
    const status=by("piece-summary"),ok=by("piece-commit");
    const valid=selection&&choices.includes(selection);
    ok.disabled=!valid;
    ok.textContent=valid&&["sell","destroy"].includes(selection.kind)?"确认"+KIND[selection.kind]:"确认操作";
    const extra=valid&&counterpart(selection);
    status.textContent=valid?selection.label+(extra?" · "+extra:"")+(selection.selected?"（当前路线）":""):
      !choices.length?"可返回详情或查看全部动作":moves.has(kind)?point?"请选择朝向":"请选择高亮格":"请选择要尝试的操作";
    by("piece-desc").textContent=valid&&selection.selected?"与记录中的操作一致。":"";
  }
  function targetGrid(set){
    const mirror=frame.deploy_field==="bossR", source=area==="board"?tileKey(card):"";
    const cells=frame.terrain.slice().sort((a,b)=>b.row-a.row||(mirror?b.col-a.col:a.col-b.col));
    const units=new Map(frame.board.map(p=>[tileKey(p),p]));
    const available=new Set(set.map(({action:a})=>keyOf(a[2],a[3])));
    const result=['<span></span>'];
    for(let i=0;i<11;i++)result.push('<small>'+(mirror?10-i:i)+'</small>');
    for(const t of cells){
      if(t.col===(mirror?10:0))result.push('<small>'+esc(t.row)+'</small>');
      const key=tileKey(t),enabled=available.has(key),other=units.get(key);
      const terrain=DEVICE[t.device]||TYPE[t.kind]||"未知地形";
      const label="("+key+") · "+(other?other.name+" · ":"")+terrain+(enabled?" · 可选":"");
      const inner=other?
        '<span class="mini-face">'+PortraitView.picture(other.base_id||other.id)+'</span><span>'+esc(other.name)+'</span>':
        enabled?'<span aria-hidden="true">+</span>':terrainSymbol(t.device||t.kind);
      const style='class="piece-tile'+(source===key?" source":"")+(other?" occupied":"")+'" title="'+esc(label)+'"';
      result.push(enabled?
        '<button '+style+' data-spot="'+esc(key)+'" aria-pressed="'+(point===key)+'" aria-label="'+esc(label)+'">'+inner+'</button>':
        '<span '+style+'>'+inner+'</span>');
    }
    return '<p class="piece-guide">'+(source?"原位 "+esc(source)+"　":"")+'亮格为合法落点 · '+available.size+' 格</p>'+
      '<div class="piece-grid">'+result.join("")+'</div>';
  }
  function directions(set){
    const list=set.filter(({action:a})=>point===keyOf(a[2],a[3]));
    list.sort((a,b)=>["LEFT","UP","DOWN","RIGHT"].indexOf(worldFacing(frame.deploy_field,a.action[4]))-
      ["LEFT","UP","DOWN","RIGHT"].indexOf(worldFacing(frame.deploy_field,b.action[4])));
    const target=frame.board.find(p=>tileKey(p)===point);
    const occupied=target&&target.uid!==card.uid?" · 当前为"+target.name:"";
    return '<span class="piece-coord">'+esc(point?"落点 ("+point+")"+occupied:"选中格子后再选朝向")+'</span>'+
      list.map(a=>{
        const dir=a.action[4], facing=worldFacing(frame.deploy_field,dir);
        const text=facingLabel(frame.deploy_field,dir);
        return '<button data-choice="'+choices.indexOf(a)+'" title="'+esc(text)+'" aria-pressed="'+(a===selection)+'">'+
          '<b aria-hidden="true">'+({UP:"↑",DOWN:"↓",LEFT:"←",RIGHT:"→"}[facing]||"")+'</b>向'+esc(FACE[facing])+
          (a.selected?" · 当前路线":"")+'</button>';
      }).join("");
  }
  function paint(){
    const available=sequence.filter(k=>choices.some(a=>a.kind===k));
    by("piece-kinds").innerHTML=available.map(k=>'<button data-method="'+k+'" aria-pressed="'+(k===kind)+'">'+esc(KIND[k])+'</button>').join("");
    const set=choices.filter(a=>a.kind===kind);
    const here=by("piece-body");
    const simple=choices.length===1&&!moves.has(kind);
    by("piece-kinds").hidden=simple||!available.length;
    by("piece-original").hidden=Boolean(simple&&choices[0].selected);
    modal.classList.toggle("compact",simple||!choices.length);
    if(!choices.length){
      here.innerHTML='<p class="piece-empty">此步没有能直接用于这张卡的操作。你仍可查看完整列表。</p>';
    }else if(simple){
      selection=choices[0];
      here.innerHTML=kind==="buy"?row("可用资金",value(frame.funds))+row("当前标价",value(card.price)):"";
    }else if(moves.has(kind)){
      const unique=new Set(set.map(({action:a})=>keyOf(a[2],a[3])));
      if(!point&&unique.size===1)point=[...unique][0];
      here.innerHTML=targetGrid(set)+'<div class="piece-directions">'+directions(set)+'</div>';
    }else{
      if(set.length===1)selection=set[0];
      here.innerHTML='<div class="piece-options" data-kind="'+kind+'">'+set.map(a=>{
        const where=counterpart(a);
        return '<button data-choice="'+choices.indexOf(a)+'" aria-pressed="'+(a===selection)+'"><span>'+esc(a.label)+'</span>'+
          (where?'<small>'+esc(where)+'</small>':"")+(a.selected?"<small>当前路线</small>":"")+'</button>';
      }).join("")+'</div>';
    }
    preview();
  }
  function load(zone,p,f,state,options){
    snapshot=state;frame=f;card=p;area=zone;point="";selection=null;
    choices=options.filter(a=>pertains(a,zone,p));
    kind=sequence.find(k=>choices.some(a=>a.kind===k))||"";
    by("piece-title").textContent=card.name+" · 可用操作";
    by("piece-from").textContent=[timeName(frame),"第 "+(frame.index+1)+" 步",location(zone,p),area==="board"?facingLabel(f.deploy_field,p.dir):""].filter(Boolean).join("　");
    by("piece-original").textContent="当前路线　"+(f.nextLabel||"记录到此");
    paint();
    modal.showModal();
    modal.scrollTop=0;
  }
  function attach(zone,p){
    const f=current(),state=game;
    if(f.done||!f.actionCount||p.sold||!Number.isInteger(code(zone,p)))return;
    const holder=by("detail-body"), button=document.createElement("button");
    button.type="button";button.id="piece-open";button.className="secondary";
    button.setAttribute("aria-haspopup","dialog");
    const text=zone==="shop"?"查看购买选项":zone==="offer"?"查看领取选项":"查看可用操作";
    button.innerHTML=icon("fork",15)+text;
    holder.prepend(button);
    button.onclick=async()=>{
      if(busy||button.disabled||modal.open)return;
      button.disabled=true;
      try{
        const reply=await DirectPlay.actionsAt(state,f);
        if(game!==state||current()!==f||!button.isConnected||!by("details").open)return;
        if(reply.id!==state.id||reply.index!==f.index)throw Error("局面已变化，请重新打开。");
        load(zone,p,f,state,reply.actions);
      }catch(err){
        if(button.isConnected){
          let error=by("piece-error");
          if(!error){error=document.createElement("p");error.id="piece-error";error.setAttribute("role","alert");button.after(error)}
          error.textContent=err.message||"操作列表未读到，请重试。";
        }
      }finally{button.disabled=false}
    };
  }
  by("piece-kinds").onclick=e=>{
    const btn=e.target.closest("[data-method]");
    if(!btn||!isCurrent())return;
    kind=btn.dataset.method;point="";selection=null;paint();
    by("piece-kinds").querySelector("[aria-pressed=true]")?.focus({preventScroll:true});
  };
  by("piece-body").onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn||!isCurrent())return;
    if(btn.hasAttribute("data-spot")){
      point=btn.dataset.spot;selection=null;
      by("piece-body").querySelectorAll("[data-spot]").forEach(b=>b.setAttribute("aria-pressed",String(b===btn)));
      by("piece-body").querySelector(".piece-directions").innerHTML=directions(choices.filter(a=>a.kind===kind));
    }else if(btn.hasAttribute("data-choice")){
      selection=choices[Number(btn.dataset.choice)];
      by("piece-body").querySelectorAll("[data-choice]").forEach(b=>b.setAttribute("aria-pressed",String(b===btn)));
    }
    preview();
  };
  function leave(){
    modal.close();by("details").close();
  }
  by("piece-all").onclick=()=>{
    if(!busy&&isCurrent()){leave();choose()}
  };
  by("piece-commit").onclick=()=>{
    if(busy||!isCurrent()||!selection||!choices.includes(selection))return;
    const chosen=selection;
    leave();
    if(chosen.selected)go(cursor+1,true);
    else tryAction(chosen,{keepView:true});
  };
  modal.addEventListener("close",()=>{
    if(modal.open)return;
    choices=[];selection=snapshot=card=frame=null;
    by("piece-body").replaceChildren();
    if(by("details").open)by("piece-open")?.focus({preventScroll:true});
  });
  return {attach};
})();

// These are reference stats for the exact form. Battle effects are never inferred here.
const CardStats=(()=>{
  const main=[["hp","生命","heart"],["atk","攻击","blade"],["def","防御","shield"],["res","法抗","resist"]];
  const fields=[["block","阻挡"],["aspd","攻击速度"],
    ["interval","基础间隔"," 秒"],["redeploy","再部署"," 秒"],["cost","图鉴费用"]];
  function area(offsets,skill,interactive,quick,dir="RIGHT",field="normal"){
    if(!offsets?.length)return "";
    // Rotate the miniature in the same screen coordinates as its board projection.
    offsets=offsets.map(([r,c])=>{
      const [x,y]=orientedOffset(dir,r,c);
      return [x,field==="bossR"?-y:y];
    });
    dir=worldFacing(field,dir);
    const minR=Math.min(0,...offsets.map(k=>k[0])),maxR=Math.max(0,...offsets.map(k=>k[0]));
    const minC=Math.min(0,...offsets.map(k=>k[1])),maxC=Math.max(0,...offsets.map(k=>k[1]));
    const cells=new Set(offsets.map(pair=>pair.join(",")));
    let html="";
    for(let r=maxR;r>=minR;r--)for(let c=minC;c<=maxC;c++){
      const origin=!r&&!c,hit=cells.has(r+","+c);
      html+='<i class="'+(hit?"hit":"")+(origin?" origin":"")+'"></i>';
    }
    const label=Array.from({length:maxR-minR+1},(_,n)=>{
      const r=maxR-n;
      const places=offsets.filter(k=>k[0]===r).map(k=>k[1]).sort((a,b)=>a-b);
      if(!places.length)return "";
      return (r===0?"同排":(r>0?"上":"下")+Math.abs(r)+"排")+"，相对列 "+places.join("、");
    }).filter(Boolean).join("。");
    const title=skill?"技能范围":"基础范围",key=skill?"skill":"base";
    const tag=interactive?"button":"div";
    const attrs=interactive?' type="button" aria-controls="board" aria-label="'+title+'，在棋盘上切换显示" title="在棋盘上显示或隐藏'+title+'"':"";
    const button=interactive&&quick?(skill?" skill-control":" range-control"):"";
    return '<'+tag+attrs+' class="base-range'+button+'" data-show-range="'+key+'"><strong>'+title+'</strong>'+
      '<span class="ref-grid" role="img" data-facing="'+dir+'" aria-label="'+esc(title+"，朝"+FACE[dir]+"。"+label)+'" style="--cols:'+(maxC-minC+1)+'">'+html+'</span>'+
      (interactive?'<span class="project" aria-hidden="true">'+icon("grid",11)+'<span></span></span>':"")+'</'+tag+'>';
  }
  function summary(p,quick=true){
    const stats=p.base_stats||{};
    const interactive=window.CardDock&&p.row!=null&&p.col!=null&&Object.hasOwn(FACE,p.dir);
    const dir=interactive?p.dir:"RIGHT",field=interactive?current().deploy_field:"normal";
    const grid=area(p.base_range,false,interactive,quick,dir,field)+area(p.skill_range,true,interactive,quick,dir,field);
    const chips=main.filter(([k])=>Number.isFinite(stats[k])).map(([k,title,glyph])=>
      '<span data-attribute="'+k+'">'+icon(glyph,14)+title+'<b>'+esc(value(stats[k]))+'</b></span>').join("");
    if(!chips&&!grid)return "";
    const holder=quick?"button":"div",attrs=quick?' type="button" data-card-jump="stats" title="查看全部基础属性"':"";
    return '<div class="stat-columns">'+(chips?'<'+holder+attrs+' class="quick-stats"><small>基础属性'+(quick?icon("arrow",12):"")+'</small>'+chips+'</'+holder+'>':"")+
      (grid?'<div class="card-ranges">'+grid+'</div>':"")+'</div>';
  }
  function attach(p){
    const stats=p.base_stats||{},grid=summary(p,false);
    const chips=fields.filter(([key])=>Number.isFinite(stats[key])).map(([key,name,suffix])=>
      '<span>'+name+'<b>'+esc(value(stats[key]))+(suffix||"")+'</b></span>').join("");
    if(!chips&&!grid)return;
    const head=[p.golden?"精锐":"普通",stats.level?"等级 "+stats.level:"","满潜","无模组"].filter(Boolean).join(" · ");
    by("detail-body").insertAdjacentHTML("beforeend",'<details class="stat-view"><summary>基础属性与范围</summary>'+
      grid+'<p class="note">'+esc(head)+'</p><div class="ref-stats">'+chips+'</div></details>');
  }
  return {attach,summary};
})();

// Fetch options without entering an editing mode. A gesture or an explicit
// target choice may temporarily take over the controls for one operation.
window.DirectPlay=(()=>{
  const desk=by("desk"),grid=by("board"),bar=by("direct-bar");
  const hint=by("direct-hint"),title=by("direct-title"),buttons=by("direct-buttons");
  const wheel=by("direct-wheel");
  const gear=document.createElement("div");
  gear.id="direct-gear";gear.hidden=true;
  gear.setAttribute("role","group");
  gear.setAttribute("aria-label","替换装备");
  wheel.after(gear);
  TempBar.bind(gear);
  const moving=new Set(["deploy","move","turn"]);
  const cards="#board .cell,#hand>*,#temp>*,#shop [data-zone],#extra [data-pick],#shop-refresh,#shop-freeze,#shop-upgrade,#direct-sale";
  const quick={"shop-freeze":"freeze","shop-refresh":"refresh","shop-upgrade":"levelUp"};
  const choices=new Set(["pickCard","pickCommand","pickBondGroup","pickPersonalChoice"]);
  const noop=()=>{};
  let edit=null,drag=null,steer=null,skipClick=null,waiting=null;
  let cache=null,previousMenu=null,prepared=null,faceTouch=null;
  const active=()=>!!edit&&edit.frame===current()&&edit.state===game;
  const one=(label,tag,style="",attr="")=>'<button type="button" class="'+style+'" '+tag+" "+attr+'>'+esc(label)+'</button>';
  const coord=a=>a[2]+","+a[3];
  const key=el=>el.dataset.row+","+el.dataset.col;
  const entry=el=>edit.frame[el.dataset.zone]?.[Number(el.dataset.index)];
  const slots=()=>[...by("hand").children];
  const marker=(el,action,kind)=>{
    if(!el)return;
    if(!edit.targets.has(el))edit.targets.set(el,[]);
    edit.targets.get(el).push(action);
    el.dataset.drop=kind;
  };
  function note(summary,text,html=""){
    title.textContent=summary;hint.textContent=text;
    buttons.innerHTML=html;
  }
  function clearAim(){
    for(const el of grid.querySelectorAll("[data-aim]"))el.removeAttribute("data-aim");
    for(const mark of grid.querySelectorAll(".direct-aim,.direct-preview,.direct-name"))mark.remove();
  }
  function clearWheel(){
    stopSteer();faceTouch=null;clearAim();
    wheel.hidden=true;
    wheel.replaceChildren();
    if(edit){edit.point=null;edit.faces=null}
  }
  function resetMarks(){
    clearGear();clearWheel();
    delete desk.dataset.casting;
    by("direct-sale")?.remove();
    if(edit)edit.sale=null;
    for(const el of desk.querySelectorAll("[data-drop],[data-origin],[data-over],[data-placement]")){
      for(const name of ["drop","origin","over","placement"])delete el.dataset[name];
    }
    for(const el of desk.querySelectorAll("[data-active-slot]")){
      el.removeAttribute("data-active-slot");
      el.removeAttribute("role");
      el.removeAttribute("tabindex");
    }
    if(edit){
      edit.targets.clear();
      edit.pending=null;edit.replacements=null;
      edit.card=edit.source=null;
    }
  }
  function finish(focus=false){
    waiting=null;
    releaseDrag();
    if(!edit)return;
    resetMarks();
    const source=edit.focus;
    edit=null;
    delete desk.dataset.direct;
    bar.hidden=true;buttons.replaceChildren();
    if(focus)(source?.isConnected?source:by("action-list"))?.focus({preventScroll:true});
  }
  function markCommands(list){
    const f=edit.frame;
    desk.dataset.casting="";
    for(const a of list){
      const t=a.action[2]||{};
      if(Number.isInteger(t.uid))marker(edit.units.get(t.uid),a,"command");
      else if(Number.isInteger(t.slot))marker(edit.shop.get(t.slot),a,"command");
      else if(Number.isInteger(t.row)&&Number.isInteger(t.col))marker(edit.cells.get(t.row+","+t.col),a,"command");
    }
    // Only an explicit menu choice may invoke a command without a visible target.
    const untargeted=list.filter(a=>![...edit.targets.values()].some(next=>next.includes(a)));
    const btns=untargeted.map(a=>one(a.label,'data-menu="'+edit.all.indexOf(a)+'"')).join("");
    const zones=new Set([...edit.targets.keys()].map(el=>el.dataset.zone||"cell"));
    const names=[];
    if(zones.has("hand"))names.push("手牌");
    if(zones.has("board"))names.push("场上");
    if(zones.has("shop"))names.push("商店");
    if(zones.has("temp"))names.push("临时区");
    if(zones.has("cell"))names.push("地块");
    const text=edit.targets.size?"拖到或点选高亮目标 · "+names.join(" / "):"点选要使用的指令";
    note(f.command||"使用指令",text,btns);
  }
  function cancelSelection(){
    if(!active())return;
    if(edit.source&&(edit.pending||edit.point||edit.replacements))startAt(edit.source);
    else finish(true);
  }
  // The same sell action can exchange a non-elite with stock once per round.
  // Consult only past public decisions, never the recorded outcome of this step.
  function saleQuote(state,f,p){
    const band=step=>{
      const v=step.strategyInfo,key=v?.commandBand||v?.id||state.band;
      const patch=state.customPatch?.changes?.find(t=>t.op==="add_band"&&t.band===key);
      return [patch?.template||key,patch?.passive];
    };
    const eligible=(step,card)=>card?.kind==="chess"&&!card.golden&&
      band(step).includes("band_substitute")&&step.shop.some(s=>s.kind==="chess"&&!s.sold);
    let swap=eligible(f,p);
    for(let i=f.index-1;swap&&i>=0;i--){
      const prev=state.frames[i];
      if(prev.round!==f.round)break;
      if(prev.seat!==f.seat)continue;
      const [kind,id,target]=prev.nextAction||[];
      const uid=kind==="sell"?id:kind==="useCommand"&&band(prev)[0]==="band_sell"?target?.uid:null;
      if(!Number.isInteger(uid))continue;
      for(const zone of ["board","hand","temp"]){
        if(eligible(prev,prev[zone].find(t=>t.uid===uid))){swap=false;break}
      }
    }
    const amount=swap?0:p.sell_price;
    return {swap,verb:swap?"换牌":"出售",price:Number.isFinite(amount)?"+"+value(Math.max(0,Math.trunc(amount))):""};
  }
  function offerSale(a,p){
    const funds=by("shop-funds"),q=saleQuote(edit.state,edit.frame,p);
    edit.sale=q;
    if(funds.hidden)return;
    const btn=document.createElement("button");
    btn.id="direct-sale";btn.type="button";btn.title="";
    if(q.price.length>2)btn.className="sale-long";
    btn.setAttribute("aria-label",q.verb+p.name+(q.price?"，金币"+q.price:"")+"，点按后确认");
    const release="松开以"+q.verb;
    btn.innerHTML='<span class="sale-balance">'+money(edit.frame.funds)+'</span>'+
      '<span class="sale-quote">'+icon("coin",22)+'<b>'+esc(q.price||q.verb)+'</b></span>'+
      '<span class="sale-caption"><span>'+q.verb+'</span><strong>'+release+'</strong></span>';
    funds.append(btn);
    marker(btn,a,"sell");
  }
  function startAt(el){
    const p=entry(el),zone=el.dataset.zone;
    if(!p||!Number.isInteger(p.uid)||!["hand","board","temp"].includes(zone))return false;
    const set=edit.all.filter(a=>a.action[1]===p.uid&&
      (moving.has(a.kind)||["equip","withdraw","reorder","sell","destroy"].includes(a.kind)));
    if(!set.length){hint.textContent=p.name+" 本步没有可用操作";return false}
    resetMarks();
    edit.source=el;edit.card=p;
    el.dataset.origin="";
    let html="";
    for(const a of set){
      const v=a.action;
      if(moving.has(a.kind)){
        const cell=edit.cells.get(coord(v)),other=cell&&entry(cell);
        marker(cell,a,other&&other.uid!==p.uid?"swap":a.kind);
      }else if(a.kind==="equip")marker(edit.units.get(v[2]),a,v.length>3?"replace":"equip");
      else if(a.kind==="reorder"){
        const slot=slots()[v[2]];
        marker(slot,a,"reorder");
        if(slot?.classList.contains("hand-slot")){
          slot.dataset.activeSlot="";slot.tabIndex=0;slot.setAttribute("role","button");
        }
      }else{
        if(a.kind==="withdraw"){
          for(const slot of slots())if(slot.classList.contains("hand-slot"))marker(slot,a,"withdraw");
        }
        if(a.kind==="sell")offerSale(a,p);
        const verb=a.kind==="sell"?[edit.sale.verb,edit.sale.price].join(" ").trim():KIND[a.kind];
        html+=one(verb,'data-verb="'+a.kind+'"',a.kind==="withdraw"?"":"direct-caution");
      }
    }
    const text=p.kind==="item"?edit.targets.size?"选择佩戴者，亮起的手牌也能装备":"暂无可佩戴的目标":
      zone==="board"?"点原格转向，点其他亮格移动或交换":"选择亮格部署，或移到手牌中的其他位置";
    note(p.name,edit.sale?text+"，拖至资金区"+edit.sale.verb:text,html);
    return true;
  }
  function clearGear(){
    if(!gear.hidden){
      TempBar.hide();
      gear.hidden=true;
      gear.replaceChildren();
    }
    if(edit){edit.wearer=null;edit.replacements=null}
  }
  function placeGear(){
    const el=edit?.wearer;
    if(!el||gear.hidden)return;
    const r=el.getBoundingClientRect(),gap=10;
    const maxY=Math.min(innerHeight,bar.getBoundingClientRect().top)-gap;
    gear.style.maxHeight=Math.max(42,maxY-gap)+"px";
    const {offsetWidth:w,offsetHeight:h}=gear;
    const clamp=(n,max)=>Math.max(gap,Math.min(n,max));
    const onRight=r.right+w+gap*2<=innerWidth,onLeft=r.left-w>=2*gap;
    let x,y;
    if(onRight||onLeft){
      x=onRight?r.right+gap:r.left-w-gap;
      y=r.top+(r.height-h)/2;
    }else{
      x=r.left+(r.width-w)/2;
      y=r.bottom+gap+h<=maxY||r.top<maxY-r.bottom?r.bottom+gap:r.top-h-gap;
    }
    gear.style.left=Math.round(clamp(x,innerWidth-w-gap))+"px";
    gear.style.top=Math.round(clamp(y,maxY-h))+"px";
  }
  function gearChoice(el,opts){
    TempBar.hide();clearWheel();
    edit.pending=null;edit.wearer=el;edit.replacements=opts;
    const p=entry(el);
    markTarget(el);
    note(p.name+" · 换装","准备装备"+edit.card.name);
    const head=document.createElement("div");
    head.className="swap-head";
    head.innerHTML='<b>换下哪一件？</b><button type="button" data-undo aria-label="取消换装">'+icon("close",14)+'</button>';
    gear.replaceChildren(head);
    for(const a of opts){
      const uid=a.action[3],slot=p.item_uids?.indexOf(uid),item=p.item_details?.[slot];
      const label=a.label.split(" · ").slice(1).join(" · ")||a.label;
      const btn=document.createElement("button");
      btn.type="button";btn.dataset.replace=String(uid);btn.dataset.menu=String(edit.all.indexOf(a));
      btn.setAttribute("aria-label",label+(a.selected?" · 当前路线":""));
      const art=item?.base_id?PortraitView.picture(item.base_id):"";
      btn.innerHTML='<span class="swap-picture">'+art+'</span><span>'+esc(item?.name||label)+'</span>'+
        (item?.golden?'<small>精锐</small>':"")+(a.selected?'<small>当前路线</small>':"");
      TempBar.describe(btn,item);
      gear.append(btn);
    }
    gear.hidden=false;placeGear();
  }
  function gearConfirm(a,action,message){
    const p=entry(edit.wearer),slot=p.item_uids?.indexOf(a.action[3]),old=p.item_details?.[slot];
    const incoming=edit.card.item_detail;
    const line=(verb,item,name)=>'<button type="button" class="swap-line" data-effect><small>'+verb+'</small>'+
      '<span class="swap-picture">'+(item?.base_id?PortraitView.picture(item.base_id):"")+'</span><span>'+
      esc(item?.name||name)+'</span>'+icon('info',14)+'</button>';
    TempBar.hide();
    gear.innerHTML=line("换下",old,a.label)+line("换上",incoming,edit.card.name)+
      (message?'<p>'+esc(message)+'</p>':"")+
      '<div class="swap-controls">'+one("返回","data-previous","link")+action+'</div>';
    const rows=gear.querySelectorAll(".swap-line");
    TempBar.describe(rows[0],old);
    TempBar.describe(rows[1],incoming);
    note(p.name+" · 换装","确认换下的装备");
    placeGear();
  }
  function showTargets(opts,el){
    if(!opts?.length)return;
    if(moving.has(opts[0].kind))return orient(opts,el);
    if(opts[0].kind==="equip"&&(opts.length>1||opts[0].action.length>3)){
      return gearChoice(el,opts);
    }
    if(opts.length!==1){
      note("选择具体操作","",opts.map(a=>one(a.label,'data-menu="'+edit.all.indexOf(a)+'"')).join(""));
      return;
    }
    act(opts[0]);
  }
  function markTarget(el){
    for(const old of desk.querySelectorAll("[data-placement]"))delete old.dataset.placement;
    if(el)el.dataset.placement="";
  }
  function preview(cell,p,dir){
    if(!cell||!p)return;
    const visual=document.createElement("span");
    visual.className="direct-preview";
    visual.setAttribute("aria-hidden","true");
    const face=worldFacing(edit.frame.deploy_field,dir);
    visual.innerHTML=window.WeishuFigure?.render(p,{facing:face,still:true})||PortraitView.operator(p);
    const name=document.createElement("span");
    name.className="direct-name";name.setAttribute("aria-hidden","true");name.textContent=p.name;
    cell.append(visual,name);
  }
  function aim(a){
    clearAim();
    const face=worldFacing(edit.frame.deploy_field,a.action[4]);
    for(const btn of wheel.querySelectorAll("button"))btn.toggleAttribute("data-current",btn.dataset.face===face);
    const [,,r,c,dir]=a.action;
    const other=entry(edit.point);
    preview(edit.point,edit.card,dir);
    // Swapping deployed units leaves the other unit's facing unchanged.
    if(other&&other!==edit.card&&a.kind==="move")preview(edit.source,other,other.dir);
    const hit=new Set((edit.card.base_range||[]).map(([x,y])=>{
      const [u,v]=orientedOffset(dir,x,y);
      return (r+u)+","+(c+v);
    }));
    for(const [xy,cell] of edit.cells)if(hit.has(xy)){
      cell.dataset.aim="";
      const mark=document.createElement("span");
      mark.className="range-mark direct-aim";mark.setAttribute("aria-hidden","true");
      cell.append(mark);
    }
    hint.textContent=a.label+(a.selected?" · 当前路线":"")+"　点箭头或从圆心向外划";
  }
  function placeWheel(){
    if(!edit?.point||wheel.hidden)return;
    const r=edit.point.getBoundingClientRect();
    const edge=wheel.offsetWidth/2+5,lower=bar.getBoundingClientRect().top;
    const clamp=(x,right)=>Math.max(edge,Math.min(right-edge,x));
    wheel.style.left=clamp(r.left+r.width/2,innerWidth)+"px";
    wheel.style.top=clamp(r.top+r.height/2,lower)+"px";
  }
  function orient(opts,cell){
    clearWheel();
    edit.pending=null;edit.point=cell;
    edit.faces=new Map(opts.map(a=>[worldFacing(edit.frame.deploy_field,a.action[4]),a]));
    markTarget(cell);
    const other=entry(cell),swap=other&&other.uid!==edit.card.uid;
    const text=swap?edit.card.name+" ⇄ "+other.name:edit.card.name+" · "+KIND[opts[0].kind];
    note(text,"选择朝向");
    if(opts.length===1)return act(opts[0]);
    const arrow={UP:"↑",RIGHT:"→",DOWN:"↓",LEFT:"←"};
    wheel.innerHTML=[...edit.faces].map(([face,a])=>one(arrow[face],'data-face="'+face+'"',
      a.selected?"direct-original":"","aria-label=\"向"+FACE[face]+(a.selected?" · 当前路线":"")+"\"")).join("");
    wheel.insertAdjacentHTML("afterbegin",'<span class="direct-vector" aria-hidden="true"></span>');
    wheel.hidden=false;
    placeWheel();
    const initial=opts.find(a=>a.selected)||opts.find(a=>a.action[4]===edit.card.dir)||opts[0];
    aim(initial);
  }
  // The second gesture must start on the compass. Releasing the original
  // deployment drag can never submit a direction.
  function stopSteer(){
    const s=steer;
    steer=null;
    if(s?.node.hasPointerCapture(s.id))s.node.releasePointerCapture(s.id);
  }
  function arrowAt(e){
    if(!steer||e.pointerId!==steer.id||!active()||busy||!edit.faces)return null;
    const dx=e.clientX-steer.x,dy=e.clientY-steer.y,x=Math.abs(dx),y=Math.abs(dy);
    if(Math.max(x,y)<24||Math.max(x,y)<Math.min(x,y)*1.18)return null;
    const dir=x>y?(dx>0?"RIGHT":"LEFT"):(dy>0?"DOWN":"UP");
    return edit.faces.get(dir);
  }
  wheel.addEventListener("pointerdown",e=>{
    if(e.pointerType==="touch"&&e.isPrimary&&e.target.matches("button[data-face]")){
      faceTouch={id:e.pointerId,button:e.target};
      return;
    }
    if(!e.target.matches(".direct-vector")||!active()||busy||drag||steer||e.button!==0||!e.isPrimary)return;
    steer={id:e.pointerId,x:e.clientX,y:e.clientY,node:e.target};
    e.target.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  wheel.addEventListener("pointermove",e=>{
    if(!steer||steer.id!==e.pointerId)return;
    const a=arrowAt(e);
    if(a===steer.a)return;
    steer.a=a;
    if(a)aim(a);
    else{
      for(const btn of wheel.querySelectorAll("[data-current]"))btn.removeAttribute("data-current");
      hint.textContent="向亮起的箭头划动，回到圆心取消";
    }
  });
  window.addEventListener("pointerup",e=>{
    if(!steer||steer.id!==e.pointerId)return;
    const a=arrowAt(e);
    stopSteer();
    skipClick={x:e.clientX,y:e.clientY,until:performance.now()+550};
    if(e.cancelable)e.preventDefault();
    e.stopImmediatePropagation();
    if(a)act(a);
    else if(active())hint.textContent="请选择朝向，点箭头或从圆心向外划";
  },true);
  // Right after a touch drag some browsers deliver pointerup but suppress
  // the next synthetic click. Require a fresh tap on the actual arrow.
  wheel.addEventListener("pointerup",e=>{
    if(faceTouch?.id!==e.pointerId)return;
    const {button}=faceTouch;
    faceTouch=null;
    if(button!==document.elementFromPoint(e.clientX,e.clientY)||busy||!active())return;
    skipClick={x:e.clientX,y:e.clientY,until:performance.now()+550};
    if(e.cancelable)e.preventDefault();
    act(edit.faces?.get(button.dataset.face));
  });
  for(const event of ["pointercancel","lostpointercapture"])
    wheel.addEventListener(event,e=>{
      if(steer?.id===e.pointerId)stopSteer();
      if(faceTouch?.id===e.pointerId)faceTouch=null;
    });
  window.addEventListener("blur",stopSteer);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stopSteer()});
  async function act(a,mode){
    if(!a||!active()||busy||!edit.all.includes(a))return;
    const careful=a.kind==="sell"&&mode!=="drop"||["destroy","end"].includes(a.kind)||a.kind==="equip"&&a.action.length>3;
    if(mode!=="confirm"&&careful){
      clearWheel();
      edit.pending=a;
      const verb=a.kind==="sell"&&edit.sale?edit.sale.verb:a.kind==="equip"?"替换":KIND[a.kind]||"操作";
      const submit=one("确认"+verb,'id="direct-confirm"',"primary");
      if(a.kind==="equip"&&edit.wearer)return gearConfirm(a,submit,"");
      clearGear();
      const label=a.kind==="sell"&&edit.sale?verb+edit.card.name+" "+edit.sale.price:a.label;
      note(label,"",submit);
      return;
    }
    finish();
    await submit(a);
  }
  async function submit(a){
    if(!a||busy||!current()||current().done)return;
    const index=cursor;
    if(a.selected&&a.kind!=="freeze")go(index+1,true);
    else{
      const next=await tryAction(a,{keepView:true});
      if(!next||game!==next)return;
    }
    if(a.kind==="useCommand"&&cursor===index+1)notice(a.label.replace(/^使用指令 · /,"")+" · 已生效");
  }
  function visit(el,dropOnly=false){
    if(!active()||busy)return;
    const opts=edit.targets.get(el);
    if(dropOnly&&el.id==="direct-sale"&&opts?.length===1&&opts[0].kind==="sell"){
      return act(opts[0],"drop");
    }
    if(opts?.length)return showTargets(opts,el);
    if(desk.hasAttribute("data-casting")){
      hint.textContent="指令无法用于此处，请选择高亮目标";
      return;
    }
    if(dropOnly){finish();return}
    const k=quick[el.id];
    if(k){
      const item=edit.all.find(a=>a.kind===k);
      if(item)return act(item);
      hint.textContent="当前不能"+KIND[k];return;
    }
    if(el.hasAttribute("data-pick"))return act(edit.all[Number(el.dataset.pick)]);
    if(el.dataset.zone==="shop"||el.dataset.zone==="offer"){
      const name=el.dataset.zone==="shop"?"buy":"pickReward",p=entry(el);
      const a=edit.all.find(a=>a.kind===name&&a.action[1]===p?.slot);
      if(a)return act(a);
      hint.textContent=p?.sold?"这张牌已售出":"这张牌当前不可选";return;
    }
    if(el===edit.source){finish();return}
    if(el.hasAttribute("data-zone")){startAt(el);return}
    if(edit.source)hint.textContent="目标不在本步可选范围";
  }
  function verb(kind){
    if(!active())return;
    if(kind==="useCommand"){
      resetMarks();
      return markCommands(edit.all.filter(a=>a.kind==="useCommand"));
    }
    act(edit.all.find(a=>a.kind===kind&&(kind==="end"||edit.card?.uid===a.action[1])));
  }
  function setChoices(frame,all){
    const extra=by("extra");
    const indexes=[];
    for(let i=0;i<all.length;i++){
      const a=all[i];
      if(!choices.has(a.kind)&&!["infoReady","pickBand","skipBand","pickDiy"].includes(a.kind))continue;
      const index=choices.has(a.kind)&&a.kind!=="pickPersonalChoice"?a.action.at(-1):a.action[1];
      const band=a.kind==="pickBand"&&game.bands?.find(b=>b.id===index);
      const diy=a.kind==="pickDiy"&&Array.isArray(index)&&index.length?
        index.map(id=>game.operatorBook?.[id]?.name||id).join("、"):"";
      const text=diy||(band&&band.name)||(Number.isInteger(index)&&frame.choices[index])||a.label;
      indexes.push({i,band,text,a});
    }
    if(!indexes.length)return;
    extra.replaceChildren();
    const group=document.createElement("div");
    group.className="direct-picks"+(indexes.some(x=>x.band)?" direct-bands":"");
    group.innerHTML=indexes.map(({a,band,i,text})=>
      '<button type="button" data-pick="'+i+'"'+(a.selected?' class="direct-original"':'')+'>'+
      (band?PortraitView.picture(band.id):"")+'<span>'+esc(text)+'</span></button>').join("");
    extra.append(group);extra.hidden=false;
    const state=game;
    group.onclick=e=>{
      const el=e.target.closest("[data-pick]");
      if(!el||game!==state||current()!==frame||busy)return;
      stop();finish();
      submit(all[Number(el.dataset.pick)]);
    };
    // Keep the current choice visible when the list wraps or an opening pool is large.
    const selected=group.querySelector(".direct-original");
    if(selected)group.scrollTop=selected.offsetTop-group.offsetTop;
  }
  function clearPanels(){
    stop();window.CardDock?.close();
    if(by("details").open)by("details").close();
    if(!by("scout").hidden)by("scout-dismiss").click();
    if(!by("ban-panel").hidden)by("ban-dismiss").click();
    if(grid.classList.contains("terrain-only"))by("terrain-toggle").click();
    window.TerrainUI?.clear();
  }
  // Keep the other side of a toggle hot. Both keys are object identities:
  // equal step numbers on different routes must never share selected actions.
  function actionsAt(state,frame){
    if(cache?.state===state&&cache.frame===frame)return cache.promise;
    if(previousMenu?.state===state&&previousMenu.frame===frame){
      [cache,previousMenu]=[previousMenu,cache];
      return cache.promise;
    }
    const entry={state,frame};
    previousMenu=cache;
    cache=entry;
    entry.promise=api("/api/actions?index="+frame.index+"&id="+encodeURIComponent(state.id)).then(result=>{
      if(result.id!==state.id||result.index!==frame.index||!Array.isArray(result.actions))
        throw Error("局面已变化，请重新选择。");
      entry.result=result;
      return result;
    }).catch(err=>{
      if(cache===entry)cache=null;
      if(previousMenu===entry)previousMenu=null;
      throw err;
    });
    return entry.promise;
  }
  function prepare(){
    const state=game,frame=state&&current();
    const available=!!frame&&!frame.done&&!!frame.actionCount&&timer===null;
    desk.toggleAttribute("data-interactive",available);
    if(!available){prepared=null;return}
    // Avoid installing a new set of buttons over a gesture. The board itself
    // is already usable while the request is in flight.
    const extra=by("extra");
    if(prepared?.frame===frame&&prepared.state===state&&prepared.child===extra.firstChild)return;
    const ticket=prepared={state,frame,child:extra.firstChild};
    return actionsAt(state,frame).then(result=>{
      if(prepared!==ticket||game!==state||current()!==frame||timer!==null)return;
      setChoices(frame,result.actions);
      ticket.child=extra.firstChild;
    }).catch(err=>{
      if(prepared!==ticket)return;
      prepared=null;
      if(game===state&&current()===frame&&frame.choices?.length)notice(err.message,true);
    });
  }
  function activate(state,frame,result,origin,command=false){
    if(game!==state||frame!==current()||result.id!==state.id||result.index!==frame.index)
      throw Error("局面已变化，请重新选择。");
    if(!result.actions?.length)throw Error("本步没有可用操作。");
    const cells=new Map([...grid.querySelectorAll(".cell")].map(c=>[key(c),c]));
    const units=new Map(),shop=new Map();
    edit={frame,state,all:result.actions,cells,units,shop,targets:new Map(),focus:origin||by("map-foot")};
    for(const node of desk.querySelectorAll("[data-zone]")){
      const card=entry(node);
      if(!card)continue;
      if(["hand","board","temp"].includes(node.dataset.zone))units.set(card.uid,node);
      if(node.dataset.zone==="shop")shop.set(card.slot,node);
    }
    desk.dataset.direct="";
    bar.hidden=false;
    try{
      if(command&&edit.all.some(a=>a.kind==="useCommand"))verb("useCommand");
      else if(!origin?.isConnected||!origin.matches(cards)||!startAt(origin)){
        finish();
        return false;
      }
      return true;
    }catch(e){finish();throw e}
  }
  function enter(origin,command=false){
    if(!game||busy||drag)return;
    if(!origin&&!command)return prepare();
    if(edit)finish();
    const state=game,frame=current();
    if(frame.done||!frame.actionCount)return;
    clearPanels();
    return task(async()=>{
      const result=await actionsAt(state,frame);
      if(!activate(state,frame,result,origin,command))notice("当前没有可用操作");
    });
  }
  let pendingClick;
  async function selectCommand(){
    if(!game||busy||drag)return;
    const f=current();
    if(f.done||!f.actionCount||!f.strategyInfo?.ready)return;
    window.BattleDesk?.hide();
    if(f.strategyInfo.target==="NO_TARGET"){
      if(pendingClick===f)return;
      const state=game;
      pendingClick=f;
      stop();
      try{
        const result=await actionsAt(state,f);
        if(state!==game||current()!==f||busy||drag||document.querySelector("dialog:modal"))return;
        const commands=result.actions.filter(a=>a.kind==="useCommand");
        if(commands.length===1&&!Object.keys(commands[0].action[2]||{}).length){
          if(active())finish();
          return await submit(commands[0]);
        }
      }catch(err){notice(err.message,true);return}
      finally{if(pendingClick===f)pendingClick=null}
    }
    if(active())verb("useCommand");
    else enter(null,true);
  }
  // Commands target the object under the pointer. The luminous tip is only
  // feedback: never move a piece, search for a neighbour or infer legality here.
  function commandEffect(f,action,source,prev){
    const to=action[2]||{},button=by("map-foot");
    if(button){
      const light=document.createElement("i");
      light.className="command-light"+(!Object.keys(to).length?" command-gold":"");
      light.setAttribute("aria-hidden","true");
      for(let i=0;i<9;i++){
        const bit=document.createElement("i");
        bit.style.setProperty("--n",i);
        light.append(bit);
      }
      button.append(light);
      setTimeout(()=>light.remove(),950);
    }
    let el;
    if(Number.isInteger(to.uid)||Number.isInteger(to.slot)){
      for(const zone of Number.isInteger(to.uid)?["board","hand","temp"]:["shop"]){
        const i=(f[zone]||[]).findIndex(p=>zone==="shop"?p.slot===to.slot:p.uid===to.uid);
        if(i<0)continue;
        el=desk.querySelector('[data-zone="'+zone+'"][data-index="'+i+'"]');
        break;
      }
    }else if(Number.isInteger(to.row)&&Number.isInteger(to.col)){
      el=grid.querySelector('[data-row="'+to.row+'"][data-col="'+to.col+'"]');
    }
    // Transformation can retire a uid and send the new piece to a different zone.
    if(!el&&source==="band_mess"&&prev&&Number.isInteger(to.uid)){
      const old=[...prev.board,...prev.hand],known=new Set(old.map(p=>p.uid));
      const from=old.find(p=>p.uid===to.uid);
      const added=[...f.board,...f.hand].filter(p=>!known.has(p.uid));
      if(from&&added.length===1){
        const zone=f.hand.includes(added[0])?"hand":"board";
        const i=f[zone].indexOf(added[0]);
        el=desk.querySelector('[data-zone="'+zone+'"][data-index="'+i+'"]');
        castNote(from.name+" 变为 "+added[0].name+(zone==="hand"?" · 已进入手牌":" · 在场上"));
      }
    }
    if(!el)return;
    el.classList.add("command-resolved");
    let mark;
    if(source==="band_gain"&&Number.isInteger(to.uid)){
      mark=document.createElement("i");
      mark.className="command-link";
      mark.setAttribute("aria-hidden","true");
      mark.innerHTML='<svg viewBox="0 0 32 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M15 5H10a6 6 0 0 0 0 12h3m4 0h5a6 6 0 0 0 0-12h-3M11 11h10M9 22h14"/></svg>';
      el.append(mark);
    }
    setTimeout(()=>{el.classList.remove("command-resolved");mark?.remove()},920);
  }
  function castNote(message){
    by("command-note")?.remove();
    const el=document.createElement("div");
    el.id="command-note";
    el.setAttribute("role","status");
    el.textContent=message;
    by("metrics").append(el);
    setTimeout(()=>el.remove(),1550);
  }
  function createRay(d){
    by("command-note")?.remove();
    const ghost=document.createElement("div");
    ghost.id="direct-ghost";ghost.className="command-ghost";
    ghost.setAttribute("aria-hidden","true");
    ghost.innerHTML='<i class="cast-ray"><i></i></i><span class="cast-guide"></span>';
    document.body.append(ghost);
    d.ghost=ghost;
    d.guide=ghost.lastElementChild;
    d.guide.textContent="正在读取目标…";
    desk.dataset.dragging="";
  }
  function guideRay(d){
    const v=d.frame.strategyInfo,band=v.commandBand||v.id;
    const zones=new Set([...edit.targets.keys()].map(el=>el.dataset.zone||"cell"));
    const people=v.target==="COMMON_CHESS"||["band_gain","band_upgrade"].includes(band);
    const where=people?"战场或整备区":[["board","战场"],["hand","整备区"],["temp","临时区"],
      ["shop","商店"],["cell","地块"]].filter(([z])=>zones.has(z)).map(([,name])=>name).join("或");
    if(!where){d.guide.textContent="请点按头像选择指令";return}
    const highlight=document.createElement("b");
    highlight.textContent=where;
    d.guide.replaceChildren("请指向",highlight,people?"的干员":"的高亮目标");
  }
  function pointRay(d,e){
    const badge=by("map-foot").getBoundingClientRect();
    const field=by("metrics").getBoundingClientRect();
    const x=badge.left+badge.width/2,y=badge.top+badge.height/2;
    // Keep the tip below the face on a confirmed operator. Only the drawing
    // snaps toward the feet. Hit testing always uses the real pointer.
    const person=d.over?.matches('[data-over=yes]:is([data-zone=board],[data-zone=hand])');
    const box=person&&d.over.getBoundingClientRect();
    const dx=(box?box.left+box.width*.5+(e.clientX-box.left-box.width*.5)*.24:e.clientX)-x;
    const dy=(box?box.top+box.height*.76:e.clientY)-y;
    const length=Math.hypot(dx,dy),size=Math.min(56,Math.max(32,field.width*.053),length*.72);
    const ray=d.ghost.firstElementChild;
    ray.style.transform="translate3d("+x+"px,"+y+"px,0) rotate("+Math.atan2(dy,dx)+"rad)";
    ray.style.width=length+"px";
    ray.style.fontSize=size+"px";
    d.guide.style.left=(Math.max(0,field.left)+Math.min(field.right,innerWidth))/2+"px";
    d.guide.style.top=Math.max(6,field.bottom+3)+"px";
    d.guide.classList.toggle("avoid",Math.abs(e.clientY-field.bottom-18)<28);
  }
  // Only a deliberate pointer movement starts a drag. For taps, keep the full
  // click path (keyboard and touch included). An image file dropped from the OS
  // continues to use the separate local picture importer.
  function releaseDrag(){
    const d=drag;
    drag=null;
    if(!d)return;
    if(d.el.hasPointerCapture?.(d.id))d.el.releasePointerCapture(d.id);
    d.ghost?.remove();
    d.over?.removeAttribute("data-over");
    delete desk.dataset.dragging;
  }
  function targetAt(e){
    const el=document.elementFromPoint(e.clientX,e.clientY)?.closest(cards);
    return el&&desk.contains(el)?el:null;
  }
  function lift(d){
    const ghost=document.createElement("div");
    ghost.id="direct-ghost";ghost.setAttribute("aria-hidden","true");
    const art=d.el.querySelector(".ws-still,.ws-figure>img,.face");
    if(art?.naturalWidth){
      const image=new Image();
      image.src=art.currentSrc||art.src;
      if(art.parentElement.hasAttribute("data-mirror"))image.style.transform="scaleX(-1)";
      ghost.append(image);
    }
    const name=document.createElement("span");
    name.textContent=d.card.name;
    ghost.append(name);
    document.body.append(ghost);
    d.ghost=ghost;
    desk.dataset.dragging="";
  }
  function move(e){
    if(!drag||e.pointerId!==drag.id||busy)return;
    const d=drag;
    if(d.blockedDrag)return;
    d.pos=e;
    if(!d.ghost){
      if(Math.hypot(e.clientX-d.x,e.clientY-d.y)<7)return;
      window.BattleDesk?.hide();
      d.el.setPointerCapture(d.id);
      if(d.command&&!d.blocked&&d.frame.strategyInfo?.target==="NO_TARGET"){
        d.blockedDrag=true;
        castNote("单击策略头像使用");
        return;
      }
      if(d.blocked){
        d.blockedDrag=true;
        castNote(d.frame.strategyInfo?.unlock||"当前无法使用");
        return;
      }
      if(!active())clearPanels();
      TempBar.hide();
      if(d.command)createRay(d);
      else lift(d);
    }
    if(e.cancelable)e.preventDefault();
    if(!d.command)d.ghost.style.transform="translate3d("+e.clientX+"px,"+e.clientY+"px,0)";
    if(!d.started){
      if(!active()&&!d.menu){
        d.awaitedTarget=targetAt(e);
        if(d.command)pointRay(d,e);
        return;
      }
      try{
        if(!active()){
          if(!activate(d.state,d.frame,d.menu,d.command?null:d.el,d.command)){
            releaseDrag();return;
          }
        }else if(d.command)verb("useCommand");
        else if(!startAt(d.el)){releaseDrag();return}
        d.started=true;
        if(d.command)guideRay(d);
      }catch(err){releaseDrag();notice(err.message,true);return}
    }
    if(!active())return;
    const target=targetAt(e);
    if(d.over!==target){
      d.over?.removeAttribute("data-over");
      d.over=target;
      const valid=edit.targets.has(target);
      if(target)target.dataset.over=valid?"yes":"no";
      const p=valid&&entry(target);
      const labels={
        swap:"与"+(p?.name||"干员")+"交换",turn:"原地转向",withdraw:"撤回至手牌",
        equip:"装备给"+(p?.name||"干员"),replace:(p?.name||"干员")+" · 选择换下的装备",
        move:"移动到此处",deploy:"部署到此处",reorder:"整理手牌"
      };
      if(d.command){
        d.ghost.toggleAttribute("data-locked",valid);
        hint.textContent=valid?"松开 · "+(p?.name||d.frame.command):"拖至目标后松开";
      }else{
        d.ghost.querySelector("span").textContent=valid?(labels[target.dataset.drop]||edit.card.name):
          target?"此处不可放置":edit.card.name;
      }
      d.ghost.toggleAttribute("data-invalid",!!target&&!valid);
      d.ghost.toggleAttribute("data-selling",valid&&target.dataset.drop==="sell");
    }
    if(d.command)pointRay(d,e);
  }
  function abortDrag(){
    waiting=null;
    if(!drag)return;
    const d=drag;
    releaseDrag();
    if(d.ghost&&active())finish();
  }

  // Do not enter target selection on pointerdown. Ordinary clicks still
  // inspect cards, hover still opens details, and keyboard replay still works.
  const playable="[data-zone=hand],[data-zone=board],[data-zone=temp]";
  function press(e){
    if(!game||current()?.done||busy||drag||steer||e.button!==0||!e.isPrimary)return;
    const source=e.target.closest("#map-foot");
    const el=source||e.target.closest(playable);
    if(!el||!desk.contains(el)||el.closest(".terrain-only,.terrain-peek,[inert]"))return;
    const frame=current(),command=!!source;
    const blocked=frame.done||!frame.actionCount||command&&!frame.strategyInfo?.ready;
    if(blocked&&!(command&&(frame.strategyInfo?.isActive||frame.strategyInfo?.unlock)))return;
    const card=command?null:frame[el.dataset.zone]?.[Number(el.dataset.index)];
    if(!command&&(!card||desk.hasAttribute("data-casting")))return;
    stop();
    const d=drag={command,id:e.pointerId,x:e.clientX,y:e.clientY,el,frame,state:game,card,blocked};
    if(blocked||active())return;
    if(cache?.state===game&&cache.frame===frame&&cache.result){
      d.menu=cache.result;
      return;
    }
    d.loading=actionsAt(game,frame).then(result=>{
      if(drag!==d)return result;
      if(busy||!game||current()!==frame||d.state!==game)return;
      d.menu=result;
      if(d.ghost)move(d.pos);
      return result;
    }).catch(err=>{
      if(drag===d)abortDrag();
      if(game===d.state&&current()===frame)notice(err.message,true);
    });
  }
  desk.addEventListener("pointerdown",press,true);
  desk.addEventListener("dragstart",e=>{
    if(e.target.closest(playable+",#map-foot"))e.preventDefault();
  });
  window.addEventListener("pointermove",move,{capture:true,passive:false});
  window.addEventListener("pointerup",e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const d=drag,target=targetAt(e);
    releaseDrag();
    if(!d.ghost&&!d.blockedDrag)return;
    skipClick={x:e.clientX,y:e.clientY,until:performance.now()+550};
    if(e.cancelable)e.preventDefault();
    e.stopPropagation();
    if(d.blocked||busy||!game||game!==d.state||current()!==d.frame)return;
    if(!d.started){
      // A quick drop can precede the first menu response. Never infer a new
      // target from screen coordinates after the fact or sell without a quote.
      if(!target||target!==d.awaitedTarget||!d.loading||target.id==="direct-sale")return;
      waiting=d;
      d.loading.then(result=>{
        if(waiting!==d)return;
        waiting=null;
        if(!result||busy||game!==d.state||current()!==d.frame||!target.isConnected||
           !d.el.isConnected||active()||timer!==null||document.querySelector("dialog:modal"))return;
        if(!activate(game,d.frame,result,d.command?null:d.el,d.command))return;
        if(edit.targets.has(target))visit(target,true);
        else{finish();if(d.command)castNote("无法使用，非有效目标")}
      }).catch(error=>notice(error.message,true));
      return;
    }
    if(!active())return;
    if(target&&target===d.over&&edit.targets.has(target))visit(target,true);
    else{
      finish();
      if(target&&d.command)castNote("无法使用，非有效目标");
    }
  },true);
  for(const evt of ["pointercancel","lostpointercapture"]){
    window.addEventListener(evt,e=>{
      if(drag?.id!==e.pointerId)return;
      if(evt==="lostpointercapture"&&e.target!==drag.el)return;
      abortDrag();
    },true);
  }
  window.addEventListener("blur",abortDrag);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)abortDrag()});
  window.addEventListener("pointerdown",()=>{skipClick=waiting=null},true);
  window.addEventListener("click",e=>{
    if(skipClick&&e.detail&&performance.now()<=skipClick.until&&
        Math.hypot(e.clientX-skipClick.x,e.clientY-skipClick.y)<12){
      skipClick=null;e.preventDefault();e.stopImmediatePropagation();return;
    }
    if(!active()||busy)return;
    const t=e.target;
    if(t.closest("#direct-gear,#direct-bar,#direct-wheel,#action-list,#map-zoom,#map-foot,#strategy-tip"))return;
    const el=t.closest(cards);
    if(el&&desk.contains(el)){e.preventDefault();e.stopImmediatePropagation();visit(el);return}
    finish();
  },true);
  window.addEventListener("keydown",e=>{
    if(e.key==="Escape"&&(drag||waiting)){
      e.preventDefault();e.stopImmediatePropagation();abortDrag();return;
    }
    if(!active()||busy||e.isComposing||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.key==="Escape"&&document.querySelector("#strategy-tip:not([hidden])"))return;
    if(document.querySelector("dialog:modal"))return;
    const face=({ArrowRight:"RIGHT",ArrowDown:"DOWN",ArrowLeft:"LEFT",ArrowUp:"UP"})[e.key];
    let run;
    if(e.key==="Escape")run=()=>{
      if(!by("gear-tip").hidden){TempBar.hide();return}
      if(steer){stopSteer();return}
      if(drag){abortDrag();return}
      if(edit.pending&&edit.wearer){gearChoice(edit.wearer,edit.replacements);return}
      cancelSelection();
    };
    else if(face&&edit.faces)run=()=>act(edit.faces.get(face));
    else if(e.code==="KeyD"||e.code==="KeyS")run=()=>{if(!edit.pending)visit(by(e.code==="KeyD"?"shop-refresh":"shop-freeze"))};
    else if((e.key==="Enter"||e.code==="Space")&&e.target.hasAttribute("data-active-slot"))run=()=>visit(e.target);
    else if(e.code==="Space"&&e.target.matches("button")){e.stopPropagation();return}
    else if(face&&!edit.faces&&e.target.matches("#board .cell"))run=()=>{
      const cells=[...grid.querySelectorAll(".cell")],i=cells.indexOf(e.target);
      const n=({RIGHT:1,LEFT:-1,UP:-11,DOWN:11})[face];
      if((n===1&&i%11===10)||(n===-1&&i%11===0))return;
      cells[i+n]?.focus({preventScroll:true});
    };
    else if(face||["Home","End","Space"].includes(e.code))run=noop;
    if(run){e.stopImmediatePropagation();e.preventDefault();if(!e.repeat)run()}
  },true);
  for(const evt of ["pointerover","focusin"])wheel.addEventListener(evt,e=>{
    const a=edit?.faces?.get(e.target.dataset.face);
    if(a)aim(a);
  });
  wheel.onclick=e=>act(edit?.faces?.get(e.target.dataset.face));
  window.addEventListener("resize",placeGear,{passive:true});
  window.addEventListener("scroll",placeGear,{capture:true,passive:true});
  window.addEventListener("resize",placeWheel,{passive:true});
  window.addEventListener("scroll",placeWheel,{capture:true,passive:true});
  bar.onclick=gear.onclick=e=>{
    if(!active()||busy)return;
    const el=e.target.closest("button");
    if(!el)return;
    if(el.hasAttribute("data-effect"))TempBar.describeEffect(el);
    else if(el.id==="direct-cancel")finish(true);
    else if(el.id==="direct-list"){finish();choose()}
    else if(el.id==="direct-confirm")act(edit.pending,"confirm");
    else if(el.hasAttribute("data-previous")&&edit.wearer)gearChoice(edit.wearer,edit.replacements);
    else if(el.hasAttribute("data-undo"))cancelSelection();
    else if(el.dataset.verb)verb(el.dataset.verb);
    else if(el.hasAttribute("data-menu"))act(edit.all[Number(el.dataset.menu)]);
  };
  return Object.freeze({active,enter,prepare,actionsAt,finish,saleQuote,selectCommand,commandEffect});
})();
