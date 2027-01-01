/* Local, version-bound player profiles. Editing never changes the six-opening training file. */
"use strict";
(() => {
  const panel = by("setup-panel");
  const storageKey = "weishu.player-profiles.v1";
  const pinKey = "weishu.startup-profile.v1";
  const maxBytes = 32768;
  const kinds = {add_band:"新增开局", custom_chess:"新增干员", custom_bond:"新增盟约",
    chess_bonds:"调整归属", bond_param:"修改参数"};
  const catalogs=new Map(), loading=new Map();
  const book = d=>catalogs.get(d?.ruleVersion);
  const modes = d=>book(d)?.modes||initialModes;
  const val = id => by(id).value;
  const chosen = (rows,key) => rows.find(r => r.id===key);
  const title = (rows,key) => chosen(rows,key)?.name || key;
  const list = (rows,extra=r=>"") => rows.map(r=>[r.id,r.name+extra(r)]);
  const copy = obj => structuredClone(obj);
  const tier = p => " · "+p.tier+" 阶";
  const size = data => new TextEncoder().encode(JSON.stringify(data)).length;
  const check = (ok,message) => {if(!ok)throw Error(message)};
  const object = v => !!v && typeof v==="object" && !Array.isArray(v);
  const keys = (v,allowed) => object(v)&&Object.keys(v).every(k=>allowed.includes(k));
  const ids = v => Array.isArray(v)&&v.every(x=>typeof x==="string"&&x.length>0)&&new Set(v).size===v.length;
  const validName = s => typeof s==="string" && s===s.trim() && s.length>0 && !/[\\/<>"\x00-\x1f]/.test(s);
  const normalizeName = s => s.trim().replace(/^[「」“”"]+|[「」“”"]+$/g,"").trim().toLowerCase().replaceAll("缪尔赛斯","缪尔赛思");
  function readFile(text) {
    // JSON.parse collapses duplicate keys. Count object keys once in the source and
    // once in the parsed tree, including keys that used JSON escape sequences.
    let parsedKeys=0;
    const doc=JSON.parse(text,(_key,v)=>{
      if(object(v))parsedKeys+=Object.keys(v).length;
      check(typeof v!=="number"||Number.isFinite(v),"配置中的数值超出有效范围。");
      return v;
    });
    const rawKeys=Array.from(text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)).filter(m=>m[1]).length;
    check(rawKeys===parsedKeys,"文件含重复字段，未执行导入。");
    return doc;
  }
  const localId = () => "p"+crypto.randomUUID().replaceAll("-","").slice(0,16);
  const selected = id => Array.from(by(id).querySelectorAll("input:checked"), x=>x.value);
  const pretty = txt => '<p class="setup-guide">'+esc(txt)+'</p>';
  const chip = (txt,id) => '<button class="ghost" data-id="'+esc(id)+'">'+esc(txt)+' <span>×</span></button>';
  const rowLabel = (text,sub) => '<div><b>'+esc(text)+'</b><small>'+esc(sub)+'</small></div>';
  const {effective,label:openingLabel}=OpeningPlans;
  for(const selector of [".setup-tabs","#pool-tabs"])OpeningArt.track(panel.querySelector(selector));
  const favKey="weishu.favorite-openings.v1";
  const panes={
    pool:["选择开局","单选固定开局，多选时每局等概率抽取一种。"],
    team:["干员配装","选择干员，调整技能和模组。未指定的项目沿用模拟器配置。"],
    library:["我的方案","保存一套常用设置，下次可以直接载入。"],
    advanced:["高级选项","控制复现实验的随机条件，或指定阵容偏好。"],
    rules:["自定义规则","在当前方案中添加或调整内容。开始前会在本机核验。"]
  };
  let catalog, applied, draft, pending=false, pane="pool", profileName="", baseName="";
  let archive=[], pinned="", favorites=new Set(), filter="all", roster="all", operator="";
  let skillStage="base";
  let history=[], diffActions=[], savedScroll={}, versions, initialModes, initialBands;
  // Unsubmitted fields stay in this tab. They are never part of a run or saved profile.
  let ruleForms=new Map();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const poolLabel=d=>openingLabel(d,choices(d).bands);
  const packet=(d,roll=false)=>OpeningPlans.request(d,choices(d).bands,book(d).sha256,roll);
  const star = id => favorites.has(id);
  const selectedPool = () => draft.example?[]:draft.bandPool;
  const match = (query,fields) => fields.some(k=>normalizeName(String(k??"")).includes(query));
  function snapshot(){
    return {d:copy(draft),name:val("profile-name"),profileName,rules:copy(ruleForms),kind:val("rule-kind")};
  }
  function remember(before=snapshot()){
    history.push(before);
    if(history.length>40)history.shift();
  }
  function restore(item) {
    draft=copy(item.d);
    profileName=item.profileName;
    by("profile-name").value=item.name;
    ruleForms=copy(item.rules||new Map());
    if(item.kind)by("rule-kind").value=item.kind;
    draw();
  }
  function clearFilters(){
    ruleForms.clear();
    by("pool-search").value=by("operator-search").value="";
    filter=roster="all";
    operator="";
    savedScroll={};
    by("profile-scroll").scrollTop=0;
  }
  function message(text="",bad=false) {
    const el=by("profile-note");
    el.hidden=!text;
    el.classList.toggle("problem",bad);
    el.textContent=text;
  }
  function report(err) {
    message(err.name==="TimeoutError"?"本地服务响应超时，草稿已保留。":
      err instanceof SyntaxError?"无法解析 JSON 文件，请检查文件内容。":
      err instanceof TypeError?"请检查文件内容和本地服务。当前对局未变更。":err.message,true);
  }
  function on(id,fn,event="click") {
    by(id).addEventListener(event,async e=>{
      if(pending)return;
      try {message();await fn(e)}
      catch(err){report(err)}
    });
  }
  function tab(key){
    savedScroll[pane]=by("profile-scroll").scrollTop;
    pane=key;
    panel.querySelectorAll("[data-pane]").forEach(el=>{
      const active=el.dataset.pane===key;
      by("pane-"+el.dataset.pane).hidden=!active;
      el.setAttribute("aria-pressed",String(active));
    });
    by("prep-title").textContent=panes[key][0];
    by("prep-caption").textContent=panes[key][1];
    by("profile-scroll").scrollTop=savedScroll[key]||0;
    by("pool-more").open=false;
    showDiff(false);
    if(key==="team")requestAnimationFrame(()=>EffectText.size(by("operator-detail")));
    message();
  }
  function setPending(active){
    pending=active;
    panel.inert=active;
    panel.setAttribute("aria-busy",String(active));
  }
  panel.addEventListener("cancel",e=>{if(pending)e.preventDefault()});
  panel.addEventListener("keydown",e=>{
    if(e.key!=="Escape"||e.isComposing)return;
    if(pending||by("pool-more").open||panel.classList.contains("view-changes")){
      e.preventDefault();e.stopImmediatePropagation();
      by("pool-more").open=false;
      showDiff(false);
    }
  },true);
  panel.addEventListener("click",e=>{
    if(!e.target.closest("#pool-more")||e.target.closest(".pool-menu button"))by("pool-more").open=false;
    if(!e.target.closest("#diff-area, #view-diff"))showDiff(false);
  });
  panel.addEventListener("focusin",e=>{
    if(!by("pool-more").contains(e.target))by("pool-more").open=false;
  });
  async function preflight(settings){
    setPending(true);
    message("正在核对开局、配装与规则…");
    try {
      const response=await api("/api/check",packet(settings));
      check(response.valid,"方案未通过校验。");
    }finally{setPending(false)}
  }
  panel.querySelectorAll("[data-pane]").forEach(el=>el.onclick=()=>tab(el.dataset.pane));

  function choices(d=draft,catalog=book(d)) {
    const bands=[...catalog.bands], operators=[...catalog.operators], bonds=[...catalog.bonds];
    for(const c of d.changes) {
      const v=c.after;
      if(c.op==="add_band"){
        const t=chosen(catalog.bands,c.template);
        check(t && validName(c.name) && /^band_custom_[a-z][a-z0-9_]{0,31}$/.test(c.band),"开局模板、名称或 ID 不正确。");
        const extra=c.passive?chosen(catalog.bands,c.passive):null;
        check(!c.passive || t.compatiblePassives.includes(c.passive), "该指令已包含此效果或不支持固定附加效果。");
        bands.push({...t,id:c.band,name:c.name,hp:c.hp,custom:true,disabledModes:[...t.disabledModes,...(extra?.disabledModes||[])],
          command:t.command+(extra?" + "+extra.command:"")});
      }else if(c.op==="custom_chess"){
        const t=chosen(catalog.operators,v?.template);
        check(t&&chosen(catalog.operatorTemplates,t.id)&&validName(v.name)&&/^chess_custom_[a-z][a-z0-9_]{0,31}_a$/.test(c.chess)&&ids(v.bonds),"干员模板、名称、归属或 ID 不正确。");
        operators.push({...t,...v,id:c.chess,iconId:null});
      }else if(c.op==="custom_bond"){
        check(v?.template==="soloShip"&&validName(v.name)&&/^custom_[a-z][a-z0-9_]{0,31}$/.test(c.bond)&&ids(v.members)&&object(v.params),"盟约模板、名称、成员或 ID 不正确。");
        bonds.push({...v,id:c.bond});
      }else if(c.op==="chess_bonds"){
        check(chosen(catalog.operators,c.chess)&&ids(c.after)&&ids(c.before),"请检查干员归属的前后值。");
      }else if(c.op==="bond_param"){
        check(Object.hasOwn(chosen(catalog.bonds,c.bond)?.params||{},c.param)&&Number.isFinite(c.after),"盟约参数名称或取值不受支持。");
      }else throw Error("修改单中有暂不支持的规则类型。");
    }
    for(const rows of [bands,operators,bonds])check(ids(rows.map(r=>r.id)),"配置中存在重复 ID。");
    return {bands,operators,bonds};
  }
  const allowed = (b,d=draft) => !b.disabledModes.includes(d.mode);
  function verify(d) {
    check(keys(d,["mode","mapId","mapPool","seed","drawSeed","fixedSeed","bandPool","reserve","example","preferences","changes","patchName","ruleVersion"])&&modes(d).includes(d.mode),
      "方案中的选项或单人难度不受支持。");
    check((d.mapId===undefined||typeof d.mapId==="string")&&(!d.mapId||
      (window.MapAtlas&&MapAtlas.allowed(d.mapId,d.mode,d.ruleVersion))),"地图在当前难度不可用，请重新选择。");
    if(d.mapPool!==undefined){
      check(!d.mapId&&ids(d.mapPool)&&d.mapPool.length>=2&&d.mapPool.length<=10&&window.MapAtlas&&
        d.mapPool.every(id=>MapAtlas.allowed(id,d.mode,d.ruleVersion)),"请核对地图池。多选需至少两张当前难度可用的不同地图。");
      d.mapPool.sort();
    }
    check(typeof d.fixedSeed==="boolean"&&typeof d.example==="boolean"&&OpeningPlans.uint32(d.seed)&&OpeningPlans.uint32(d.drawSeed),
      "请在高级选项中输入 0 到 4294967295 之间的整数种子。");
    check(Array.isArray(d.changes)&&d.changes.length<=12&&d.changes.every(c=>object(c)&&Object.hasOwn(kinds,c.op))
      &&validName(d.patchName),"最多支持 12 项受控规则修改，请核对修改单。");
    const {bands,operators,bonds}=choices(d),p=d.preferences;
    check(ids(d.bandPool)&&ids(d.reserve)&&[...d.bandPool,...d.reserve].every(id=>chosen(bands,id)),
      "选择池含未知或重复开局，请先载入对应的规则。");
    check(effective(d,bands).length,"请至少选择一种当前难度可用的开局。");
    check(keys(p,["operators","bonds","loadouts"])&&ids(p.operators)&&ids(p.bonds)&&object(p.loadouts),"偏好列表或技能模组格式不符。");
    check(p.operators.every(k=>chosen(operators,k))&&p.bonds.every(k=>chosen(bonds,k)),"偏好中有未知的干员或盟约。");
    for(const [id,v] of Object.entries(p.loadouts)){
      const op=chosen(operators,id);
      check(op && keys(v,["skill","module"]) && Object.keys(v).length
        && (!("skill" in v)||op.skills.some(s=>s.index===v.skill))
        && (!("module" in v)||v.module==="none"||op.modules.some(m=>m.id===v.module)),
        "有干员使用了不支持的技能或模组，请在干员配装页调整。");
    }
    for(const c of d.changes) {
      if(c.op==="custom_chess"||c.op==="chess_bonds"){
        const targets=c.op==="custom_chess"?c.after.bonds:c.after;
        check(targets.length>0&&targets.length<=4&&targets.every(k=>chosen(bonds,k)),"每名干员须有 1 至 4 个有效盟约。");
      }
      if(c.op==="custom_bond"){
        const members=new Set(c.after.members);
        for(const x of d.changes){
          if(x.op==="custom_chess"&&x.after.bonds.includes(c.bond))members.add(x.chess);
          if(x.op==="chess_bonds"){
            if(x.after.includes(c.bond))members.add(x.chess);else members.delete(x.chess);
          }
        }
        check([...members].every(k=>chosen(operators,k))&&members.size>=c.after.threshold,
          "「"+c.after.name+"」成员不足，请补充成员或降低激活门槛。");
      }
    }
    check(size(packet(d))<=maxBytes,"超过 32 KiB，请减少修改或技能指定数量。");
    return d;
  }


  function changeList(bands,ops,bonds){
    const items=[], d=draft;
    const add=(target,name,detail,reset,who)=>items.push({target,name,detail,reset,who});
    const different=d.ruleVersion!==applied.ruleVersion;
    // The remaining rows compare against compatible settings on the new base.
    const a=different?changedBase(applied,d.ruleVersion):applied;
    if(different){
      add("pool","规则版本",versionLabel(applied)+" → "+versionLabel(d),()=>{
        draft=changedBase(d,applied.ruleVersion);
        if(same(d,a))draft=copy(applied);
        clearFilters();
      });
    }
    if(!same(d.bandPool,a.bandPool)||d.example!==a.example){
      const now=openingLabel(d,bands);
      const prev=poolLabel(a);
      add("pool","开局策略",now===prev?d.bandPool.map(id=>title(bands,id)).join("、"):prev+" → "+now,()=>{
        check(a.bandPool.every(id=>chosen(bands,id)),"请先还原原开局使用的自定义规则。");
        Object.assign(d,{bandPool:[...a.bandPool],example:a.example});
      });
    }
    if(d.mode!==a.mode)add("pool","难度",modeLabel(a.mode)+" → "+modeLabel(d.mode),()=>changeMode(d,a.mode));
    if(!same(mapKeys(d),mapKeys(a)))add("pool","开局地图",mapName(a)+" → "+mapName(d),()=>{
      if(mapKeys(a).some(id=>!MapAtlas.allowed(id,d.mode,d.ruleVersion)))changeMode(d,a.mode);
      setMaps(d,mapKeys(a));
    });
    const fixed=x=>x.fixedSeed?[x.seed,x.drawSeed]:[];
    if(!same(fixed(a),fixed(d)))add("advanced","随机条件",d.fixedSeed?"固定种子":"每局重新生成",()=>{
      for(const key of ["fixedSeed","seed","drawSeed"])d[key]=a[key];
    });
    const p=d.preferences, base=a.preferences;
    const loadIds=new Set([...Object.keys(p.loadouts),...Object.keys(base.loadouts)]);
    for(const id of loadIds){
      const op=chosen(ops,id), next=p.loadouts[id], before=base.loadouts[id];
      if(!op||same(before,next))continue;
      const parts=[];
      if(before?.skill!==next?.skill)parts.push(next?.skill!=null?"技能 "+(next.skill+1):"默认技能");
      if(before?.module!==next?.module)parts.push(next?.module==="none"?"无模组":next?.module?title(op.modules,next.module):"默认模组");
      add("team",op.name,parts.join(" · "),()=>{
        if(before)p.loadouts[id]=copy(before);else delete p.loadouts[id];
      },id);
    }
    for(const [key,name,rows] of [["operators","干员偏好",ops],["bonds","盟约偏好",bonds]]){
      if(!same(p[key],base[key]))add("advanced",name,p[key].map(id=>title(rows,id)).join("、")||"已清空",()=>{
        check(base[key].every(id=>chosen(rows,id)),"请先还原对应的自定义规则。");
        p[key]=[...base[key]];
      });
    }
    const missing=a.changes.filter(c=>!d.changes.some(item=>same(c,item)));
    if(missing.length)add("rules","原有规则","已移除 "+missing.length+" 项",()=>{
      const others=d.changes.filter(c=>!a.changes.some(item=>same(c,item)));
      const next={...d,changes:[...copy(a.changes),...others]};
      check(next.changes.length<=12,"最多保留 12 项规则。");
      choices(next);
      d.changes=next.changes;
    });
    d.changes.forEach((c,i)=>{
      if(a.changes.some(item=>same(c,item)))return;
      add("rules",kinds[c.op],c.name||c.after?.name||title(c.chess?ops:bonds,c.chess||c.bond),()=>removeChange(i));
    });
    return items;
  }
  function showDiff(open) {
    const wasOpen=panel.classList.contains("view-changes");
    if(wasOpen===open)return;
    panel.classList.toggle("view-changes",open);
    by("view-diff").setAttribute("aria-expanded",String(open));
    panel.querySelector(".prep-work").inert=open;
    panel.querySelector(".setup-tabs").inert=open;
    by("diff-shade").hidden=!open;
    if(open){
      by("diff-area").setAttribute("role","dialog");
      by("diff-area").setAttribute("aria-modal","true");
      by("fold-diff").focus({preventScroll:true});
    }else{
      by("diff-area").removeAttribute("role");
      by("diff-area").removeAttribute("aria-modal");
      if(panel.open)(by("view-diff").hidden?by("apply-profile"):by("view-diff")).focus({preventScroll:true});
    }
  }
  matchMedia("(max-width:840px),(max-height:535px)").addEventListener("change",()=>showDiff(false));
  panel.addEventListener("close",()=>{
    showDiff(false);
    if(applied)header();
  });
  function updateSummary(){
    const {bands,operators,bonds}=choices(), live=effective(draft,bands), count=live.length;
    const valid=count>0&&(!draft.fixedSeed||[draft.seed,draft.drawSeed].every(OpeningPlans.uint32));
    const edited=Object.keys(draft.preferences.loadouts).length;
    const paused=draft.bandPool.length-count;
    for(const [key,number] of [["loadout-count",edited],["patch-count",draft.changes.length]]){
      by(key).hidden=!number;
      by(key).textContent=number;
    }
    by("prep-mode").value=draft.mode;
    window.MapAtlas?.render(draft,true);
    by("prep-mode").parentElement.classList.toggle("estimate",approximate(draft.mode));
    by("prep-mode").title=approximate(draft.mode)?"该难度的敌人强度为估计值":"下一局难度";
    by("undo-change").disabled=!history.length;
    for(const id of ["apply-profile","use-profile","profile-export","pool-export","profile-save"]){
      by(id).disabled=!valid||(id==="profile-save"&&!archive);
    }
    by("rules-export").disabled=!draft.changes.length||!valid;
    const label=openingLabel(draft,bands);
    by("setup-summary").innerHTML=icon(count>1?"shuffle":valid?"check":"info",18)+
      '<b>'+esc(!valid?(count?"请检查种子":"请选择开局"):label)+'</b>'+
      (paused?'<small>跳过 '+paused+' 项</small>':"")+
      (draft.changes.length?'<small>自定义规则</small>':"")+
      (draft.fixedSeed?'<small>已固定种子</small>':"");
    by("setup-summary").classList.toggle("warning",!valid);
    by("setup-summary").title=live.map(id=>title(bands,id)).join("、");
    by("apply-profile").querySelector("span").textContent=window.TrialDrive?.active()?"开始试跑":count>1?"随机开始":"开始对局";
    by("profile-name").placeholder=count?label+" · "+modeLabel(draft.mode):"为这套设置起个名字";
    diffActions=changeList(bands,operators,bonds);
    by("diff-area").hidden=by("view-diff").hidden=!diffActions.length;
    by("view-diff").textContent="查看 "+diffActions.length+" 项更改";
    if(!diffActions.length)showDiff(false);
    by("diff-list").innerHTML=diffActions.map((it,i)=>
      '<div class="diff-item"><button data-jump="'+i+'" title="'+esc(it.detail)+'">'+
      rowLabel(it.name,it.detail)+'</button><button class="link" data-revert="'+i+'" title="还原这一项" aria-label="还原'+esc(it.name)+'">'+icon("undo",15)+'</button></div>'
    ).join("");
  }
  on("undo-change",()=>{if(history.length)restore(history.pop())});
  on("view-diff",()=>showDiff(!panel.classList.contains("view-changes")));
  on("fold-diff",()=>showDiff(false));
  on("diff-list",e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    if(btn.dataset.revert!==undefined){
      const before=snapshot();
      diffActions[Number(btn.dataset.revert)].reset();
      remember(before);draw();return;
    }
    const item=diffActions[Number(btn.dataset.jump)];
    tab(item.target);
    if(item.who)focusOperator(item.who);
    else if(item.target==="rules")by("rule-list").scrollIntoView({block:"nearest"});
    else if(item.name==="难度")by("prep-mode").focus();
    else if(item.name==="规则版本")by("prep-version").focus();
    else by("profile-scroll").scrollTop=0;
  });
  on("reset-changes",()=>{
    remember();draft=copy(applied);profileName=baseName;by("profile-name").value=baseName;
    clearFilters();draw();
  });


  const approximate=mode=>/^mode_single_(9|1[0-9])$/.test(mode);
  function focusItem(id,selector){
    const node=Array.from(by("pool-items").querySelectorAll(selector)).find(el=>el.dataset.key===id);
    if(node)node.focus({preventScroll:true});
    else if(filter!=="all")by("pool-tabs").querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  }
  function openingCard(b,selected,off){
    const key=esc(b.id), name=esc(b.name), favorite=star(b.id);
    const status=off?modeLabel(draft.mode)+" 不可用":b.command||"常驻效果";
    return '<div class="opening-card'+(off?" unavailable":"")+(selected?" picked":"")+'">'+
      '<button class="pool-item" data-key="'+key+'" aria-pressed="'+selected+'" '+
      'aria-label="'+name+'，'+esc(status)+'，初始生命 '+esc(b.hp)+'" '+(off?"disabled":"")+'>'+
      '<span class="opening-avatar">'+OpeningArt.emblem(b)+PortraitView.picture(b.id,false,true)+
      '<span class="pick-check" aria-hidden="true">'+icon("check",14)+'</span>'+
      (b.custom?'<span class="custom-flag">自定</span>':"")+'</span>'+
      '<span class="opening-text'+(b.name.length>5?" full-name":"")+'"><b>'+name+'</b>'+
      '<span class="opening-hp">'+icon("heart",12)+esc(b.hp)+'</span></span></button>'+
      '<button class="command-info" data-key="'+key+'" aria-haspopup="dialog" aria-label="查看'+name+'的指令效果">'+
      '<span>'+esc(status)+'</span>'+icon("info",13)+'</button>'+
      '<div class="card-tools">'+
      (off?"":'<button class="only" aria-label="只选'+name+'" data-key="'+key+'">只选</button>')+
      '<button class="favorite" data-key="'+key+'" aria-pressed="'+favorite+'" title="'+(favorite?"取消常用":"加入常用")+
      '" aria-label="'+(favorite?"取消常用":"加入常用")+name+'">'+icon("star",16)+'</button></div></div>';
  }
  // Disabled portraits stay disabled. Their command button remains keyboard accessible.
  EffectText.openingTips(by("pool-items"),".pool-item,.command-info",target=>{
    const band=chosen(choices().bands,target.dataset.key);
    return {band,catalog,changes:draft.changes,disabled:!allowed(band)&&modeLabel(draft.mode)};
  });
  function updateChipScroll(){
    const lane=by("picked"),strip=by("picked-strip"),back=by("picked-left"),next=by("picked-right");
    if(!strip.clientWidth)return;
    const canScroll=lane.scrollWidth>strip.clientWidth+1;
    back.hidden=next.hidden=!canScroll;
    lane.tabIndex=canScroll?0:-1;
    back.disabled=lane.scrollLeft<1;
    next.disabled=lane.scrollLeft+lane.clientWidth>=lane.scrollWidth-1;
  }
  by("picked").addEventListener("scroll",updateChipScroll,{passive:true});
  new ResizeObserver(updateChipScroll).observe(by("picked-strip"));
  for(const [id,dir] of [["picked-left",-1],["picked-right",1]])on(id,()=>{
    const lane=by("picked");
    lane.scrollBy({left:dir*Math.max(80,lane.clientWidth-45),behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"instant":"smooth"});
  });
  function renderPool(selectionOnly=false){
    const bands=choices().bands, live=effective(draft,bands), paused=draft.bandPool.length-live.length;
    const pool=selectedPool(), selected=new Set(pool), query=normalizeName(val("pool-search"));
    const priority=new Map(catalog.trainingPool.map((id,i)=>[id,i]));
    const order=b=>(allowed(b)?0:1000)+(b.custom?-1:(priority.get(b.id)??100));
    const visible=bands.filter(b=>
      (filter==="chosen"?selected.has(b.id):filter==="starred"?star(b.id):true)
       && match(query,[b.id,b.name,b.command])).sort((a,b)=>order(a)-order(b));
    by("pool-tabs").querySelectorAll("button").forEach(button=>{
      button.setAttribute("aria-pressed",String(button.dataset.filter===filter));
    });
    by("pool-legacy").hidden=!draft.reserve.length;
    by("pool-clear").disabled=!draft.bandPool.length;
    const badges=draft.example?
      '<span class="example-copy">默认示例 · '+esc(title(bands,draft.bandPool[0]))+'<span>，点选头像替换</span></span>':
      pool.map(id=>'<button class="pick-chip'+(live.includes(id)?"":" paused")+'" data-drop="'+esc(id)+'" aria-label="移除'+
        esc(title(bands,id))+'">'+esc(title(bands,id))+(live.includes(id)?"":" · 暂停")+icon("close",13)+'</button>').join("");
    by("picked").innerHTML=badges||'<span class="no-selection">请至少选择一种开局</span>';
    updateChipScroll();
    const warnings=[];
    if(paused){
      const rest=live.length===1?"当前仅 "+title(bands,live[0])+" 可用。":
        live.length?"从其余 "+live.length+" 种中抽取。":"请改选可用开局。";
      warnings.push(paused+" 项在此难度下暂停，切回可恢复。"+rest);
    }
    if(approximate(draft.mode))warnings.push("本难度敌人强度为估计值。");
    by("pool-hint").textContent=warnings.join(" ");
    by("pool-hint").hidden=!warnings.length;
    // Preserve the loaded portraits, focus and scroll position when a click
    // changes a checkmark without changing which entries belong in the list.
    const items=by("pool-items"),current=items.querySelectorAll(".pool-item");
    if(selectionOnly===true&&current.length&&current.length===visible.length&&
        visible.every((b,i)=>current[i].dataset.key===b.id)){
      current.forEach(button=>{
        const checked=selected.has(button.dataset.key);
        button.closest(".opening-card").classList.toggle("picked",checked);
        button.setAttribute("aria-pressed",String(checked));
      });
    }else items.innerHTML=visible.map(b=>openingCard(b,selected.has(b.id),!allowed(b))).join("")||
      '<div class="empty-prep">'+icon(query?"find":filter==="starred"?"star":"grid",28)+
      '<b>'+(query?"没找到这个开局":filter==="starred"?"还没有常用开局":"还没有手选开局")+'</b><p>'+
      (query?"换一个关键词，或清除筛选。":filter==="starred"?"点头像旁的星标，把常用开局收在这里。":"从全部开局中点选一个或多个头像。")+
      '</p><button class="ghost" data-show-all>查看全部</button></div>';
    updateSummary();
  }
  function changePool(ids,resetFilter=false) {
    const newlyAdded=!resetFilter&&ids.length>selectedPool().length;
    remember();
    draft.example=false;
    draft.bandPool=Array.from(new Set(ids));
    if(resetFilter){filter="all";by("pool-search").value="";by("profile-scroll").scrollTop=0}
    renderPool(true);
    if(resetFilter)by("picked").scrollLeft=0;
    else if(newlyAdded)by("picked").scrollLeft=by("picked").scrollWidth;
    updateChipScroll();
  }
  on("pool-search",()=>{by("profile-scroll").scrollTop=0;renderPool()},"input");
  on("pool-tabs",e=>{
    const button=e.target.closest("button");
    if(!button)return;
    filter=button.dataset.filter;
    by("profile-scroll").scrollTop=0;
    renderPool();
  });
  on("pool-items",e=>{
    const button=e.target.closest("button");
    if(!button||button.disabled)return;
    if(button.hasAttribute("data-show-all")){
      by("pool-search").value="";filter="all";renderPool();by("pool-search").focus();return;
    }
    const id=button.dataset.key;
    if(button.classList.contains("command-info")){
      EffectText.command(chosen(choices().bands,id),catalog,draft.changes);return;
    }
    if(button.classList.contains("favorite")){
      if(star(id))favorites.delete(id);else favorites.add(id);
      try {localStorage.setItem(favKey,JSON.stringify([...favorites]))}
      catch{message("浏览器存储不可用，常用标记仅在本页保留。")}
      renderPool();focusItem(id,".favorite");return;
    }
    const current=selectedPool();
    changePool(button.classList.contains("only")?[id]:
      current.includes(id)?current.filter(k=>k!==id):[...current,id]);
    focusItem(id,".pool-item");
  });
  on("picked",e=>{
    const btn=e.target.closest("[data-drop]");
    if(btn)changePool(draft.bandPool.filter(id=>id!==btn.dataset.drop));
  });
  on("pool-clear",()=>changePool([]));
  on("pool-all",()=>changePool(choices().bands.filter(b=>allowed(b)).map(b=>b.id),true));
  on("pool-six",()=>{
    changePool(catalog.trainingPool.filter(k=>chosen(catalog.bands,k)&&allowed(chosen(catalog.bands,k))),true);
    if(draft.bandPool.length<catalog.trainingPool.length)message("当前难度下，训练六种中只有 "+draft.bandPool.length+" 种可用。");
  });
  on("pool-legacy",()=>{changePool(draft.reserve,true);message("已取回原备选池。多选时将从可用开局中随机抽取。")});
  on("pool-new",()=>{tab("rules");by("rule-kind").value="add_band";renderRules();by("rule-name").focus()});


  function affiliations(op,bonds){
    const links=chosen(catalog.operators,op.id)?currentBonds(op.id):op.bonds;
    return links.map(k=>title(bonds,k));
  }
  function operatorBadge(op,size=18){
    const [,color]=roleOf(op);
    return '<span class="operator-glyph" style="--role:'+color+'">'+PortraitView.profession(op,size)+PortraitView.picture(op.id,false,true)+'</span>';
  }
  function renderLoadout(){
    const {operators,bonds}=choices(), op=chosen(operators,operator), slot=by("operator-detail");
    if(!op){
      slot.innerHTML='<div class="empty-prep">'+icon("person",32)+'<b>选择一名干员</b><p>点选技能或模组，设置会自动记入草稿。</p></div>';
      return;
    }
    const v=draft.preferences.loadouts[op.id]||{};
    const option=(field,value,text,sub="")=>{
      const active=String(v[field]??"")===String(value);
      return '<button class="load-choice" data-field="'+field+'" data-value="'+esc(value)+
        '" aria-pressed="'+active+'">'+(sub?'<span>'+esc(sub)+'</span>':"")+
        '<b>'+esc(text)+'</b>'+(active?icon("check",16):"")+'</button>';
    };
    slot.innerHTML='<div class="load-intro">'+operatorBadge(op,26)+'<div>'+
      '<div class="load-title"><h3>'+esc(op.name)+'</h3><button type="button" class="link" id="load-art" aria-haspopup="dialog" aria-label="管理'+esc(op.name)+'的图片">'+icon("import",14)+'图片</button></div>'+
      '<small>'+esc([op.profession,op.tier+" 阶",...affiliations(op,bonds)].filter(Boolean).join(" · "))+'</small></div>'+
      (Object.keys(v).length?'<button class="link" id="load-reset">恢复默认</button>':"")+'</div>'+
      '<h4>技能</h4><div class="load-choices" role="group" aria-label="选择技能">'+
      option("skill","","沿用默认")+op.skills.map(s=>option("skill",s.index,s.name,"S"+(s.index+1))).join("")+'</div>'+
      '<div id="selected-skill" aria-live="polite">'+EffectText.selectedSkill(op,v,skillStage)+'</div>'+
      '<h4>模组 <small>精锐形态生效</small></h4><div class="load-choices" role="group" aria-label="选择模组">'+
      (op.modules.length?option("module","","沿用默认")+option("module","none","不装备模组")+
        op.modules.map(m=>option("module",m.id,m.name)).join(""):"")+'</div>'+
      '<div id="selected-module" aria-live="polite">'+EffectText.selectedModule(op,v)+'</div>';
    EffectText.size(slot);
  }
  const effectsObserver=new ResizeObserver(()=>EffectText.size(by("operator-detail")));
  effectsObserver.observe(by("operator-detail"));
  function renderRoster(preselect=false){
    const {operators,bonds}=choices(), q=normalizeName(val("operator-search")),
      loads=draft.preferences.loadouts;
    const rows=operators.filter(op=>(roster!=="edited"||loads[op.id]) &&
      (!q||match(q,[op.name,op.profession,...affiliations(op,bonds)])));
    if(preselect||!rows.some(op=>op.id===operator))operator=rows[0]?.id||"";
    for(const btn of by("operator-filter").querySelectorAll("button")){
      btn.setAttribute("aria-pressed",String(roster===btn.dataset.roster));
    }
    by("operator-list").innerHTML=rows.map(op=>
      '<button data-operator="'+esc(op.id)+'" aria-pressed="'+(operator===op.id)+'">'+operatorBadge(op)+
      '<b>'+esc(op.name)+'</b><small>'+esc(op.profession||op.tier+" 阶")+'</small>'+
      (loads[op.id]?'<span class="edited-mark" aria-label="已调整">'+icon("check",15)+'</span>':"")+'</button>'
    ).join("")||pretty(q?"没有找到匹配的干员。":"当前没有调整配装。");
    if(preselect)by("operator-list").scrollTop=0;
    renderLoadout();
  }
  function focusOperator(id){
    operator=id;roster="all";by("operator-search").value="";renderRoster();
    by("operator-list").querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
  }
  function renderPrefs(){
    const {operators,bonds}=choices(),p=draft.preferences;
    for(const [kind,rows,selected] of [["chess",operators,p.operators],["bond",bonds,p.bonds]]){
      const control="team-"+kind;
      fillSelect(control,list(rows,kind==="chess"?tier:undefined),val(control));
      by("choice-"+kind).innerHTML=selected.map((id,i)=>chip((i+1)+" · "+title(rows,id),id)).join("")||"<small>暂无偏好</small>";
    }
  }
  on("operator-search",()=>renderRoster(true),"input");
  on("operator-filter",e=>{
    const btn=e.target.closest("[data-roster]");
    if(btn){roster=btn.dataset.roster;renderRoster(true)}
  });
  on("operator-list",e=>{
    const btn=e.target.closest("[data-operator]");
    if(!btn)return;
    operator=btn.dataset.operator;
    for(const b of by("operator-list").querySelectorAll("button"))b.setAttribute("aria-pressed",String(b===btn));
    renderLoadout();
    if(e.detail===0)by("operator-detail").querySelector('[data-field="skill"][aria-pressed=true]')?.focus();
    else if(matchMedia("(max-width:640px)").matches)by("operator-detail").scrollIntoView({block:"nearest"});
    else by("operator-detail").scrollTop=0;
  });
  on("operator-detail",e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    if(btn.id==="load-art"){PortraitView.open(choices().operators,"干员",operator);return}
    if(btn.classList.contains("more-effect")){EffectText.toggle(btn);return}
    if(btn.dataset.stage){
      skillStage=btn.dataset.stage;
      const op=chosen(choices().operators,operator);
      by("selected-skill").innerHTML=EffectText.selectedSkill(op,draft.preferences.loadouts[operator]||{},skillStage);
      EffectText.size(by("selected-skill"));
      by("selected-skill").querySelector('[aria-pressed=true]').focus({preventScroll:true});
      return;
    }
    if(!btn.dataset.field&&btn.id!=="load-reset")return;
    const {field,value}=btn.dataset, id=operator, loads=draft.preferences.loadouts;
    if(btn.getAttribute("aria-pressed")==="true")return;
    const v={...loads[id]};
    remember();
    if(field){
      if(value==="")delete v[field];else v[field]=field==="skill"?Number(value):value;
    }
    if(field&&Object.keys(v).length)loads[id]=v;else delete loads[id];
    renderRoster();updateSummary();
    if(operator===id&&field){
      const button=Array.from(by("operator-detail").querySelectorAll("button")).find(
        b=>b.dataset.field===field&&b.dataset.value===value);
      button?.focus({preventScroll:true});
      const effect=by("selected-"+field);
      if(effect)effect.scrollIntoView({block:"nearest"});
    }
  });
  for(const [id,k] of [["chess","operators"],["bond","bonds"]]){
    on("team-"+id+"-add",()=>{
      const pref=draft.preferences[k], key=val("team-"+id);
      check(!pref.includes(key),"已在偏好中。");
      remember();pref.push(key);renderPrefs();updateSummary();
    });
    on("choice-"+id,e=>{
      const btn=e.target.closest("button");
      if(btn){remember();draft.preferences[k]=draft.preferences[k].filter(v=>v!==btn.dataset.id);renderPrefs();updateSummary()}
    });
  }
  on("team-reset",()=>{
    remember();
    draft.preferences.operators=[];
    draft.preferences.bonds=[];
    renderPrefs();updateSummary();
    message("已清空阵容偏好。干员配装仍保留。");
  });
  function renderSeeds(){
    by("reproduce").checked=draft.fixedSeed;
    by("seed-fields").hidden=!draft.fixedSeed;
    by("seed").value=Number.isFinite(draft.seed)?draft.seed:"";
    by("draw-seed").value=Number.isFinite(draft.drawSeed)?draft.drawSeed:"";
    by("seed-caption").textContent=draft.fixedSeed?
      "对局种子同时控制地图抽取，抽签种子只控制多选开局。范围均为 0 至 4294967295。":
      "默认每局重新抽签，并为局内过程生成独立的随机种子。";
  }
  on("reproduce",()=>{
    remember();
    draft.fixedSeed=by("reproduce").checked;
    if(!draft.fixedSeed){
      if(!OpeningPlans.uint32(draft.seed))draft.seed=game.seed;
      if(!OpeningPlans.uint32(draft.drawSeed))draft.drawSeed=game.openingDraw?.seed??0;
    }
    renderSeeds();updateSummary();
  },"change");
  for(const [id,field] of [["seed","seed"],["draw-seed","drawSeed"]]){
    on(id,()=>{draft[field]=by(id).valueAsNumber;updateSummary()},"input");
    by(id).addEventListener("focus",()=>{by(id).dataset.old=val(id)});
    on(id,()=>{
      const before=snapshot();
      before.d[field]=by(id).dataset.old===""?NaN:Number(by(id).dataset.old);
      if(!same(before.d,draft))remember(before);
      by(id).dataset.old=val(id);updateSummary();
    },"change");
  }
  on("copy-seeds",()=>{
    remember();draft.fixedSeed=true;
    draft.seed=game.mapSelection?.pool?game.mapSelection.requestedSeed:game.seed;
    draft.drawSeed=game.openingDraw?.seed??0;
    renderSeeds();updateSummary();
    message(game.openingDraw?.overridden?"种子只还原原始抽签，不包含改选操作。请用记录库重看改选。":
      game.mapSelection?.pool?"已取用原始种子。请保持地图池、开局名单和开局顺序相同。":
      game.openingDraw?"已取用原始抽签和局内种子。请确认开局名单和顺序相同。":"已取用当前局的种子。原局为固定开局。");
  });
  on("copy-run",async()=>{
    check(!game.customRules||game.customPatch,"这份旧档的规则无法直接还原。请载入原方案。");
    const next=OpeningPlans.fromRun({...game,allowStartupProfile:false});
    next.example=false;next.fixedSeed=true;
    await prepare(next.ruleVersion);
    verify(next);remember();draft=next;
    by("profile-name").value=profileName="";
    clearFilters();draw();tab("pool");
    message("已取用本局初始设置并固定种子。局内改选请用记录库重看。");
  });

  const selectField=(id,label)=>'<label>'+esc(label)+'<select id="'+id+'"></select></label>';
  const numeric=(id,label,n,min=0,max=2147483646,step=1)=>'<label>'+esc(label)+
    '<input type="number" id="'+id+'" step="'+step+'" min="'+min+'" max="'+max+'" value="'+esc(n)+'" required></label>';
  const nameField='<label>新名称<input id="rule-name" placeholder="输入名称" maxlength="24" required></label>';
  const grid=(n,html)=>'<div class="setup-grid '+n+'">'+html+'</div>';
  const checks=(id,label,rows,active)=>'<fieldset class="setup-checks"><legend>'+esc(label)+'</legend><div id="'+id+'">'+
    rows.map(r=>'<label><input type="checkbox" value="'+esc(r.id)+'" '+(active.includes(r.id)?"checked":"")+'>'+esc(r.name)+'</label>').join("")+'</div></fieldset>';
  const attributes=[["atk","攻击"],["maxHp","生命"],["def","防御"]];
  const n=id=>by(id).valueAsNumber;
  const describeParam=key=>({
    atk_base:"基础攻击加成",atk_per_stack:"每层攻击加成",hp_base:"基础生命加成",hp_per_stack:"每层生命加成",
    atk:"攻击加成",max_hp:"生命加成",sp:"技力",base_prob:"基础概率",prob_per_stack:"每层概率",
    base_attack_speed:"基础攻速",attack_speed_per_stack:"每层攻速",base_def:"基础防御加成",
    def_per_stack:"每层防御加成",base_max_hp:"基础生命加成",max_hp_per_stack:"每层生命加成",
    damage_value:"伤害值",heal_base:"基础治疗",heal_per_stack:"每层治疗"
  })[key]||key;
  function currentBonds(key,until=draft.changes.length){
    let result=[...chosen(catalog.operators,key).bonds];
    for(const x of draft.changes.slice(0,until)){
      if(x.op==="custom_bond"&&x.after.members.includes(key))result.push(x.bond);
      if(x.op==="chess_bonds"&&x.chess===key)result=[...x.after];
    }
    return result;
  }
  function rememberForm(){
    const slot=by("rule-fields"),type=slot.dataset.kind;
    if(!type)return;
    const values={},checks={};
    slot.querySelectorAll("select[id],input[id]").forEach(el=>values[el.id]=el.value);
    for(const id of ["rule-members","rule-bonds"])if(by(id))checks[id]=selected(id);
    ruleForms.set(type,{values,checks,expanded:slot.querySelector("details")?.open});
    if(type==="add_band")checkTemplate();
  }
  for(const event of ["input","change"])by("rule-fields").addEventListener(event,rememberForm);
  function checkTemplate(){
    const blocked=["rule-template","rule-passive"].some(id=>by(id)?.selectedOptions[0]?.disabled);
    by("rule-add").disabled=by("rule-select").disabled=blocked||draft.changes.length>=12;
    by("rule-hint").textContent=blocked?"当前难度不支持所选模板或效果。请切回原难度或更换选项。":
      "只添加时，已选开局保持不变。";
  }
  function restoreForm(type){
    const saved=ruleForms.get(type);
    if(!saved)return;
    const slot=by("rule-fields"),{values,checks,expanded}=saved;
    // Rebuild dependent controls from their template before applying their values.
    for(const id of ["rule-template","rule-param","rule-passive"]){
      const el=by(id), key=values[id];
      if(!el||key==null||el.value===key)continue;
      if(!Array.from(el.options).some(o=>o.value===key)){
        const source=type==="add_band"&&chosen(catalog.bands,key);
        if(!source)continue;
        const opt=new Option(source.name+" · 此难度暂停",key);
        opt.disabled=true;
        el.add(opt);
      }
      el.value=key;
      el.onchange?.();
    }
    for(const el of slot.querySelectorAll("input[id]")){
      if(Object.hasOwn(values,el.id))el.value=values[el.id];
    }
    for(const [id,ids] of Object.entries(checks)){
      by(id)?.querySelectorAll("input").forEach(el=>el.checked=ids.includes(el.value));
    }
    if(expanded&&slot.querySelector("details"))slot.querySelector("details").open=true;
    by("rule-member-search")?.oninput?.();
    if(type==="add_band"){
      if(by("rule-passive").selectedOptions[0]?.disabled)by("rule-passive").disabled=false;
      checkTemplate();
    }
  }
  function renderRules(){
    const type=val("rule-kind"), slot=by("rule-fields"), {bands,operators,bonds}=choices();
    slot.dataset.kind=type;
    by("rule-count").textContent=draft.changes.length+" / 12";
    by("rule-add").disabled=draft.changes.length>=12;
    by("rule-select").hidden=type!=="add_band";
    by("rule-select").disabled=by("rule-add").disabled;
    by("rule-add").textContent=type==="add_band"?"添加到列表":"加入修改单";
    by("rule-hint").textContent=type==="add_band"?"只添加时，已选开局保持不变。":"生成时校验。移除某项前请先移除依赖它的修改。";
    by("rule-list").innerHTML=draft.changes.map((c,i)=>{
      const label=c.name||c.after?.name||(c.chess?title(operators,c.chess):title(bonds,c.bond));
      const details={
        add_band:()=>title(bands,c.template)+(c.passive?" + "+title(bands,c.passive):"")+" · 生命 "+c.hp+
          (c.uses?" · "+c.uses+" 次":"")+(c.cost!=null?" · 费用 "+c.cost:""),
        custom_chess:()=>title(operators,c.after.template)+" · 价格 "+c.after.price+" · "+c.after.bonds.map(k=>title(bonds,k)).join("、"),
        custom_bond:()=>c.after.threshold+" 人激活 · 攻击 +"+value(100*c.after.params.atk)+"% · 生命 +"+value(100*c.after.params.max_hp)+"% · 技力 +"+value(c.after.params.sp),
        chess_bonds:()=>c.after.map(k=>title(bonds,k)).join("、"),
        bond_param:()=>describeParam(c.param)+"  "+c.before+" → "+c.after
      }[c.op]();
      return '<div class="change-row">'+rowLabel(kinds[c.op]+" · "+label,details)+
        '<button class="link" data-index="'+i+'">移除</button></div>';
    }).join("")||pretty("尚无修改。基础规则保持原样。");
    const bind=(rows,show,selected,extra)=>{
      fillSelect("rule-template",list(rows,extra),selected);
      by("rule-template").onchange=show;
      show();
    };
    if(type==="add_band"){
      slot.innerHTML=grid("two",nameField+selectField("rule-template","内置开局模板"))+'<div id="rule-options"></div>';
      bind(catalog.bands.filter(b=>!b.custom&&allowed(b)),()=>{
        const t=chosen(catalog.bands,val("rule-template")),l=t.limits;
        by("rule-options").innerHTML=grid("two",numeric("rule-hp","初始生命",t.hp,1,999)+selectField("rule-passive","附加常驻效果"))+
          (l?grid("two",numeric("rule-cost","费用",l.cost,0,99)+numeric("rule-uses",l.period==="ROUND_RESET"?"每回合次数":"整局次数",l.uses,1,99)):"")+
          pretty(!t.canCombine?"该开局会更换指令，不能叠加固定效果。":"保留模板的生效条件。新增开局不会混入「追随者们」的随机指令池。");
        const extra=catalog.bands.filter(b=>allowed(b)&&t.compatiblePassives.includes(b.id));
        fillSelect("rule-passive",[["","无"],...list(extra,b=>" · "+b.command)],"");
        by("rule-passive").disabled=!extra.length;
      },"band_gain",b=>" · "+b.command);
    }else if(type==="custom_chess"){
      slot.innerHTML=grid("two",nameField+selectField("rule-template","干员模板"))+'<div id="rule-options"></div>';
      bind(catalog.operatorTemplates,()=>{
        const t=chosen(catalog.operatorTemplates,val("rule-template"));
        by("rule-options").innerHTML=grid("two",numeric("rule-price","购买价格",t.price)+numeric("rule-sale","售出价格",t.sellPrice))+
          checks("rule-bonds","选择 1 至 4 个所属盟约",bonds,t.bonds)+
          '<details><summary>基础与精锐属性 · 继承技能和模组</summary>'+
          pretty("留空继承模板的各套属性。填写后，同一形态的各潜能和配装将采用该绝对值。")+
          ["stats","goldenStats"].map((form,i)=>grid("three",attributes.map(([k,name])=>
            numeric(form+"-"+k,(i?"精锐":"基础")+name,"",k==="maxHp"?1:0).replace(" required",' placeholder="默认 '+esc(t[form][k])+'"')).join(""))).join("")+
          '</details>';
      },catalog.operatorTemplates[0]?.id,tier);
    }else if(type==="custom_bond"){
      slot.innerHTML=grid("three",nameField+numeric("rule-min","激活人数",1,1,160)+numeric("rule-max","人数上限（0 不限）",0,0,160))+
        grid("three",numeric("rule-atk","攻击加成（%）",60,0,10000,"any")+numeric("rule-maxhp","生命加成（%）",40,0,10000,"any")+numeric("rule-sp","额外技力",10,0,10000))+
        pretty("使用「独行」的成员加成机制。先勾选现有成员，也可在下一步新增干员时加入该盟约。")+
        '<input type="search" id="rule-member-search" placeholder="按成员名筛选" aria-label="筛选盟约成员">'+
        checks("rule-members","可加入的现有成员",catalog.operators.filter(p=>currentBonds(p.id).length<4),[]);
      by("rule-member-search").oninput=()=>{
        by("rule-members").querySelectorAll("label").forEach(l=>l.hidden=!l.textContent.includes(val("rule-member-search").trim()));
      };
    }else if(type==="chess_bonds"){
      slot.innerHTML=selectField("rule-template","现有干员")+'<div id="rule-options"></div>';
      bind(catalog.operators,()=>{
        by("rule-options").innerHTML=checks("rule-bonds","选择 1 至 4 个所属盟约",bonds,currentBonds(val("rule-template")));
      },null,tier);
    }else{
      slot.innerHTML=grid("two",selectField("rule-template","盟约")+selectField("rule-param","生效参数"))+'<div id="rule-options"></div>';
      bind(catalog.bonds.filter(b=>Object.keys(b.params).length),()=>{
        const b=chosen(catalog.bonds,val("rule-template"));
        fillSelect("rule-param",Object.keys(b.params).map(k=>[k,describeParam(k)]));
        const refresh=()=>{
          const k=val("rule-param"),v=b.params[k];
          const max=["base_prob","prob_per_stack","damage_one_minus_max"].includes(k)?1:2147483647;
          by("rule-options").innerHTML=pretty("当前 "+k+" = "+v+"。比例使用小数，例如 0.4 表示 40%。")+
            numeric("rule-after","修改为",v,0,max,k.startsWith("temp_bond_stack_cnt")?1:"any");
        };
        by("rule-param").onchange=refresh;refresh();
      },"ursusShip");
    }
    restoreForm(type);
  }

  function addChange(pick=false) {
    const fields=by("rule-fields");
    for(const field of fields.querySelectorAll("input")){
      if(!field.reportValidity())return;
    }
    const op=val("rule-kind"), {bands,operators,bonds}=choices();
    const template=by("rule-template")?.value, name=by("rule-name")?.value.trim();
    const duplicate=k=>draft.changes.some(c=>c.op===op&&c.chess===k);
    if(by("rule-name")){
      check(validName(name),"请填写名称，不要使用路径、引号或特殊标记。");
      const rows=op==="add_band"?bands:op==="custom_chess"?operators:bonds;
      check(!rows.some(r=>normalizeName(r.name)===normalizeName(name)),"该名称已经存在，请换一个名称。");
    }
    let change;
    if(op==="add_band"){
      const t=chosen(bands,template);
      change={op,band:"band_custom_"+localId(),template,name,hp:n("rule-hp")};
      if(val("rule-passive"))change.passive=val("rule-passive");
      if(t.limits){
        if(n("rule-cost")!==t.limits.cost)change.cost=n("rule-cost");
        if(n("rule-uses")!==t.limits.uses)change.uses=n("rule-uses");
      }
    }else if(op==="custom_chess"){
      const stats=form=>Object.fromEntries(attributes.filter(([k])=>val(form+"-"+k)!=="").map(([k])=>[k,n(form+"-"+k)]));
      change={op,chess:"chess_custom_"+localId()+"_a",before:null,
        after:{template,name,price:n("rule-price"),sellPrice:n("rule-sale"),bonds:selected("rule-bonds"),
          stats:stats("stats"),goldenStats:stats("goldenStats")}};
    }else if(op==="custom_bond"){
      check(!n("rule-max") || n("rule-max")>=n("rule-min"),"人数上限不能小于激活人数。");
      change={op,bond:"custom_"+localId(),before:null,
        after:{template:"soloShip",name,threshold:n("rule-min"),maxCount:n("rule-max")||null,
          params:{atk:n("rule-atk")/100,max_hp:n("rule-maxhp")/100,sp:n("rule-sp")},members:selected("rule-members")}};
    }else if(op==="chess_bonds"){
      check(!duplicate(template),"已调整过这名干员，请先移除原修改。");
      const before=currentBonds(template),after=selected("rule-bonds");
      check(after.length!==before.length||after.some(k=>!before.includes(k)),"归属没有变化。");
      change={op,chess:template,before,after};
    }else{
      const param=val("rule-param"),before=chosen(bonds,template).params[param],after=n("rule-after");
      check(before!==after,"参数没有变化。");
      check(!draft.changes.some(c=>c.op===op&&c.bond===template&&c.param===param),"该参数已有修改，请先移除。");
      change={op,bond:template,param,before,after};
    }
    if(by("rule-bonds")){
      check(selected("rule-bonds").length>=1&&selected("rule-bonds").length<=4,"请勾选 1 至 4 个所属盟约。");
    }
    remember();
    draft.changes.push(change);
    ruleForms.delete(op);
    if(op==="add_band"&&pick){
      draft.bandPool=[change.band];
      draft.example=false;
    }
    if(op==="add_band"){filter="all";by("pool-search").value=""}
    draw();
    if(op==="add_band") {
      if(pick)tab("pool");
      message(pick?"已选「"+name+"」为固定开局。":"已添加「"+name+"」。可在开局页加入选择。");
    } else message("已加入修改单。确认后将生成单独的实验版本。");
  }
  on("rule-kind",renderRules,"change");
  on("rule-add",()=>addChange());
  on("rule-select",()=>addChange(true));
  function removeChange(index){
    const next=copy(draft), [removed]=next.changes.splice(index,1),p=next.preferences;
    if(removed.op==="add_band"){
      next.bandPool=next.bandPool.filter(k=>k!==removed.band);
      next.reserve=next.reserve.filter(k=>k!==removed.band);
    }
    if(removed.op==="custom_chess"){
      for(const x of next.changes){
        if(x.op==="custom_bond")x.after.members=x.after.members.filter(k=>k!==removed.chess);
      }
      p.operators=p.operators.filter(k=>k!==removed.chess);
      delete p.loadouts[removed.chess];
    }
    if(removed.op==="custom_bond"){
      check(!next.changes.some(x=>(x.op==="custom_chess"&&x.after.bonds.includes(removed.bond))||
        (x.op==="chess_bonds"&&[...x.before,...x.after].includes(removed.bond))),"有干员引用该盟约，请先移除对应修改。");
      p.bonds=p.bonds.filter(k=>k!==removed.bond);
    }
    draft=next;
  }
  on("rule-list",e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    const before=snapshot();
    removeChange(Number(btn.dataset.index));
    remember(before);draw();
  });
  function draw(){
    catalog=book(draft);
    versions.render(by("prep-version"),draft.ruleVersion);
    fillSelect("prep-mode",modes(draft).map(m=>[m,modeLabel(m)]),draft.mode);
    by("profile-version").textContent=catalog.sha256;
    renderPool();renderRoster();renderPrefs();renderSeeds();renderRules();renderLibrary();
  }
  // Keep the v1 storage format. The list on screen is a snapshot, not the
  // authority for a later write (another tab may save during preflight).
  const remoteEdits=new Set();
  function readArchive(){
    try {
      const raw=localStorage.getItem(storageKey);
      const data=raw===null?[]:readFile(raw);
      check(Array.isArray(data)&&data.every(v=>object(v)&&validName(v.name)&&object(v.settings))&&ids(data.map(v=>v.name)),
        "储存记录异常，已停止写入，请用文件导出。");
      archive=data;
      pinned=localStorage.getItem(pinKey)||"";
    } catch{
      archive=null;
      pinned="";
    }
  }
  function refreshArchive(){
    const previous=archive, priorPin=pinned;
    readArchive();
    if(priorPin===pinned&&same(previous,archive))return false;
    if(previous&&archive){
      const names=new Set([...previous,...archive].map(v=>v.name));
      for(const name of names){
        if(!same(previous.find(r=>r.name===name),archive.find(r=>r.name===name)))remoteEdits.add(name);
      }
    }
    if(panel.open&&draft){
      renderLibrary();
      if(!previous&&archive)updateSummary();
    }
    return true;
  }
  window.addEventListener("storage",e=>{
    if(e.key!==null&&e.key!==storageKey&&e.key!==pinKey)return;
    const unavailable=!archive;
    if(!refreshArchive()||!panel.open||pending)return;
    if(!archive)message("本机方案无法读取，已暂停保存。当前草稿可导出备份。",true);
    else if(pane==="library"&&(unavailable||!by("profile-note").classList.contains("problem"))){
      message("其他页面更新了本机方案。列表已刷新，当前草稿未变。");
    }
  });
  function checkCurrent(name,expected,priorPin,settingPin=false){
    refreshArchive();
    check(archive,"本机方案无法读取，已停止操作。请先导出草稿备份。");
    check(same(archive.find(r=>r.name===name),expected),
      "其他页面已更改「"+name+"」。本次操作已取消，请核对最新方案或改名保存。当前草稿未变。");
    if(priorPin!==undefined&&priorPin!==pinned){
      check(!settingPin&&name!==priorPin&&name!==pinned,"其他页面已更改默认方案，请核对列表后再试。");
    }
  }
  // Keep profile contents in the original localStorage keys. IndexedDB holds
  // only the last commit token, used as a barrier between renderer processes.
  // A commit predating this queue cannot block a fresh save after storage reset.
  const revisionKey=storageKey+".revision";
  function revisionDB(){
    return new Promise(resolve=>{
      const req=indexedDB.open(revisionKey,1);
      let closed=false;
      const timeout=setTimeout(unavailable,1800);
      function unavailable(){closed=true;clearTimeout(timeout);resolve(null)}
      req.onblocked=req.onerror=unavailable;
      req.onupgradeneeded=()=>req.result.createObjectStore("state");
      req.onsuccess=()=>{
        clearTimeout(timeout);
        if(closed)req.result.close();else resolve(req.result);
      };
    }).catch(()=>null);
  }
  function commitVersion(db,queued,commit){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("state","readwrite"), store=tx.objectStore("state");
      const last=store.get("last");
      let wait=false,failure;
      tx.oncomplete=()=>resolve(!wait);
      tx.onabort=()=>reject(failure||Error("同步方案时存储中断，请核对本机列表后重试。"));
      last.onsuccess=()=>{
        try{
          const prior=localStorage.getItem(revisionKey);
          if(last.result?.at>=queued&&last.result.at<=Date.now()&&last.result.id!==prior){wait=true;return}
          const id=crypto.randomUUID();
          // Reserve the space before changing a profile. Publish the token last.
          commit(()=>{
            if(prior)return;
            try{localStorage.setItem(revisionKey,"0".repeat(id.length))}
            catch{throw Error("本机存储不可用或空间不足，请先导出草稿备份。")}
          });
          try{localStorage.setItem(revisionKey,id)}
          catch{throw Error("方案已写入，但同步失败。请重新打开赛前设置核对。")}
          store.put({id,at:Date.now()},"last");
        }catch(err){failure=err;tx.abort()}
      };
    });
  }
  async function editArchive(queued,name,expected,priorPin,write,settingPin=false){
    const commit=reserve=>{
      checkCurrent(name,expected,priorPin,settingPin);
      reserve?.();
      write();
      remoteEdits.delete(name);
    };
    setPending(true);
    let db;
    try{
      const save=async()=>{
        db=await revisionDB();
        if(!db){
          const locks=await navigator.locks?.query();
          check(!locks?.pending.some(lock=>lock.name===storageKey),"其他页面也在保存，请核对列表后重试。");
          commit();return;
        }
        for(let attempt=0;attempt<8;attempt++){
          if(await commitVersion(db,queued,commit))return;
          await new Promise(done=>setTimeout(done,20*(attempt+1)));
        }
        throw Error("其他页面刚刚更新了方案，请核对列表后重试。当前草稿未变。");
      };
      if(navigator.locks)await navigator.locks.request(storageKey,save);
      else await save();
    }finally{
      db?.close();
      setPending(false);
      if(panel.open)renderLibrary();
    }
  }
  function storeArchive(values) {
    check(archive&&values.length<=40,"本地支持 40 个方案。请导出文件或移除不需要的方案。");
    const clearPin=pinned&&(!archive.some(r=>r.name===pinned)||!values.some(r=>r.name===pinned));
    try{
      // Keep the previous pin intact if the archive write fails.
      const next=JSON.stringify(values);
      localStorage.setItem(storageKey,next);
      if(clearPin){
        try{localStorage.removeItem(pinKey);pinned=""}
        catch(err){
          if(localStorage.getItem(storageKey)===next)localStorage.setItem(storageKey,JSON.stringify(archive));
          throw err;
        }
      }
    }catch{
      readArchive();
      throw Error("本机方案写入失败，请核对列表并导出草稿备份。");
    }
    archive=values;
  }


  function profileSummary(r){
    try{
      const base=versions.get(r.base_sha256);
      if(!base)return "本机未安装此方案的基础规则";
      if(r.base_sha256!==catalog.sha256)return base.label+" · 载入时切换规则版本";
      const d=checkProfile(r);
      const bands=choices(d).bands;
      const summary=[base.label,modeLabel(d.mode),openingLabel(d,bands)];
      if(d.mapId||d.mapPool)summary.push(mapName(d));
      if(d.bandPool.length>1)summary.push(d.bandPool.slice(0,3).map(k=>title(bands,k)).join("、")+(d.bandPool.length>3?" 等":""));
      const edited=Object.keys(d.preferences.loadouts).length;
      if(edited)summary.push(edited+" 名干员配装");
      if(d.changes.length)summary.push("自定义规则");
      if(d.fixedSeed)summary.push("固定种子");
      return summary.join(" · ");
    }catch{return "需核对方案内容"}
  }
  function renderLibrary(){
    if(!archive)by("profile-save").disabled=true;
    by("profile-list").innerHTML=!archive?pretty("浏览器存储不可用，仍可导出文件。"):
      archive.map((r,i)=>'<div class="change-row saved-profile">'+rowLabel(r.name,profileSummary(r))+
        '<button class="link" data-pin="'+i+'" aria-pressed="'+(r.name===pinned)+'">'+
        icon("pin",14)+(r.name===pinned?"取消默认":"设为默认")+'</button>'+
        '<button class="ghost" data-use="'+i+'">载入</button><button class="link" data-delete="'+i+'">删除</button></div>'
      ).join("")||'<div class="empty-prep">'+icon("folder",28)+'<b>还没有本机方案</b><p>保存后，可将常用方案设为下次启动的默认设置。</p></div>';
  }
  function profile() {
    const name=val("profile-name").trim()||poolLabel(draft)+" · "+modeLabel(draft.mode);
    check(validName(name)&&name.length<=36,"请填写 1 至 36 字的方案名，去掉路径和特殊符号。");
    const settings=copy(verify(draft));
    delete settings.example;
    delete settings.ruleVersion;
    const record={schema:2,name,base_sha256:catalog.sha256,settings};
    check(size(record)<=maxBytes,"方案超过 32 KiB，请减少修改内容。");
    return record;
  }
  function checkProfile(data){
    check(object(data)&&[1,2].includes(data.schema)&&validName(data.name)&&data.name.length<=36&&
      keys(data,["schema","name","settings","base_sha256"]),"方案中含未知字段、版本不支持或名称过长。");
    return verify(RuleVersions.bind(OpeningPlans.migrate(data),versions.key(data.base_sha256)));
  }
  async function readProfile(data){
    await prepare(versions.key(data?.base_sha256));
    return checkProfile(data);
  }
  async function load(data,fromArchive=false) {
    check(object(data)&&validName(data.name),"文件需要有效的名称和版本。");
    let next=copy(draft), name=val("profile-name");
    if(Object.hasOwn(data,"settings")){
      next=await readProfile(data);name=data.name;
    }else if(Object.hasOwn(data,"bands")){
      check(data.schema===1&&keys(data,["schema","name","bands"])&&ids(data.bands)&&data.bands.length,"该文件不是有效的开局选择池。");
      const bands=choices().bands;
      next.bandPool=data.bands.map(id=>{
        const key=normalizeName(id);
        const matches=bands.filter(b=>b.id===id||normalizeName(b.name)===key);
        check(matches.length===1,id.startsWith("band_custom_")?
          "选择池包含此处没有的自定义开局。请先导入对应的规则修改单，或直接导入完整方案。":
          "未识别开局「"+id+"」，请检查当前版本。");
        return matches[0].id;
      });
      next.example=false;
    }else{
      check(data.schema===1&&keys(data,["schema","name","changes","base_sha256"])&&Array.isArray(data.changes)&&data.changes.length,
        "请选择实验室导出的方案、选择池或规则修改单。");
      check(!next.changes.length,"草稿中已有规则，请先保存现有方案并重置草稿，再导入修改单。");
      const key=versions.key(data.base_sha256);
      if(key!==draft.ruleVersion){
        await prepare(key);
        next=changedBase(next,key);
      }
      next.changes=copy(data.changes);
      next.patchName=data.name;
    }
    verify(next);
    await preflight(next);
    if(fromArchive)checkCurrent(data.name,data);
    const old=snapshot();
    try{
      draft=next;
      if(data.settings)profileName=name;
      remember(old);clearFilters();draw();
    }catch(err){history.pop();restore(old);throw err}
    by("profile-name").value=name;
    if(fromArchive)remoteEdits.delete(name);
    tab("pool");
    message("已载入「"+data.name+"」。"+(next.ruleVersion!==old.d.ruleVersion?"已切换至"+versionLabel(next)+"，原草稿可撤销恢复。":
      data.settings&&data.schema===1?"保留原固定开局，可在快捷选择中取回原备选池。":
      data.changes?"已选开局保持不变。":"尚未更改当前对局。"));
  }
  function download(data,name) {
    const file=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
    const compact=()=>new Blob([JSON.stringify(data)],{type:"application/json"});
    const link=document.createElement("a");
    link.href=URL.createObjectURL(file.size<=maxBytes?file:compact());
    link.download=name+".json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    message("已请求下载 "+link.download+"。");
  }
  on("profile-save",async()=>{
    const queued=Date.now(),item=profile(), previous=archive?.find(r=>r.name===item.name),priorPin=pinned;
    const changed=remoteEdits.has(item.name);
    if(previous||changed){
      const warning=changed?"其他页面已更改同名方案":"已存在同名方案";
      const startup=priorPin===item.name&&previous?"这也是默认方案。":"";
      if(!confirm(warning+"「"+item.name+"」。"+startup+(previous?"确定覆盖吗？":"确定重新保存吗？")))return;
    }
    await preflight(checkProfile(item));
    await editArchive(queued,item.name,previous,priorPin,()=>storeArchive([item,...archive.filter(r=>r.name!==item.name)]));
    profileName=by("profile-name").value=item.name;
    message("已在本机浏览器保存「"+item.name+"」。");
  });
  on("profile-list",async e=>{
    const btn=e.target.closest("button");
    if(!btn)return;
    const queued=Date.now(),priorPin=pinned;
    if(btn.dataset.use!=null)await load(archive[Number(btn.dataset.use)],true);
    if(btn.dataset.pin!=null){
      const selected=archive[Number(btn.dataset.pin)], name=selected.name;
      const next=priorPin===name?"":name;
      if(next)await preflight(await readProfile(selected));
      await editArchive(queued,name,selected,priorPin,()=>{
        try{localStorage.setItem(pinKey,next)}
        catch{throw Error("默认方案未能保存，请检查本机浏览器存储。")}
        pinned=next;
      },true);
      message(next?"下次双击启动时将自动沿用「"+name+"」。命令行指定的对局和回放不受影响。":"下次启动时使用内置方案。");
    }
    if(btn.dataset.delete!=null){
      const target=archive[Number(btn.dataset.delete)];
      const warning=target.name===priorPin?"删除后下次启动将使用内置方案。":"";
      if(confirm("确认删除浏览器中的「"+target.name+"」吗？"+warning+"已导出的文件不受影响。")){
        await editArchive(queued,target.name,target,priorPin,()=>storeArchive(archive.filter(r=>r.name!==target.name)));
      }
    }
  });
  on("profile-reset",()=>{
    remember();draft=OpeningPlans.fromRun(game,true);profileName=by("profile-name").value="";
    clearFilters();draw();message("已重置草稿。已保存的方案和当前对局保持原样。");
  });
  on("profile-export",async()=>{
    const record=profile();
    await preflight(checkProfile(record));
    download(record,"weishu-profile");
  });
  on("pool-export",()=>download({schema:1,name:profile().name,bands:draft.bandPool},"weishu-pool"));
  on("rules-export",()=>download(packet(verify(draft)).patch,"weishu-rules"));
  on("profile-import",()=>by("profile-file").click());
  on("profile-file",async()=>{
    const file=by("profile-file").files[0];
    by("profile-file").value="";
    if(!file)return;
    check(file.size<=maxBytes,"文件过大。单个方案、选择池或修改单上限为 32 KiB。");
    const text=await file.text();
    await load(readFile(text));
  },"change");


  // The toolbar edits the next run. Replaying a frame or switching branch is read-only.
  function hasDraft(){
    return Boolean(draft&&(diffActions.length||ruleForms.size||val("profile-name")!==baseName.replace(/（已调整）$/,"")));
  }
  const versionLabel=plan=>versions?.get(plan.ruleVersion)?.short||(plan.ruleVersion?"自定义规则":"默认规则");
  const planBands=plan=>book(plan)?choices(plan).bands:initialBands;
  function header(){
    const source=planBands(applied);
    const live=effective(applied,source), text=openingLabel(applied,source);
    fillSelect("mode",modes(applied).map(m=>[m,modeLabel(m)]),applied.mode);
    window.MapAtlas?.render(applied);
    by("mode").title=approximate(applied.mode)?"本难度敌人强度为估计值":"下一局难度";
    by("openings").title="下一局 · "+live.map(k=>title(source,k)).join("、");
    by("openings").setAttribute("aria-label","选择下局开局，"+text);
    by("opening-name").textContent=text;
    const faces=live.slice(0,2).map(id=>PortraitView.picture(id));
    by("quick-face").innerHTML=live.length===1?faces[0]:
      (faces.length===2&&faces.every(Boolean)?faces.join(""):"")+icon("shuffle",16);
    by("quick-face").hidden=!by("quick-face").childElementCount;
    by("openings").classList.toggle("randomized",live.length>1);
    const nextName=[baseName,applied.ruleVersion?versionLabel(applied):""].filter(Boolean).join(" · ");
    by("active-plan").hidden=!nextName;
    by("active-plan").textContent=nextName?"下局 · "+nextName:"";
    by("active-plan").title=nextName;
    const p=applied.preferences;
    by("setup").classList.toggle("configured",Boolean(applied.ruleVersion||applied.changes.length||Object.keys(p.loadouts).length||
      p.bonds.length||p.operators.length||applied.fixedSeed||applied.mapId||applied.mapPool||baseName));
    const unsaved=hasDraft();
    by("setup").classList.toggle("has-draft",unsaved);
    by("setup").setAttribute("aria-label",unsaved?"赛前设置，有未应用的草稿":"赛前设置");
    by("generate").title=unsaved?"沿用已应用的设置开始，另有未应用的草稿":window.TrialDrive?.active()?"用当前模型和开局试跑":"按上方设置开始新局";
    by("setup").title=[unsaved?"有未应用的草稿，点击继续编辑":"编辑下一局的设置",nextName,applied.changes.length?"自定义规则":"",
      applied.fixedSeed?"固定随机条件":""].filter(Boolean).join(" · ");
  }
  function sync(state,keepPlan){
    by("copy-seeds").parentElement.hidden=!state.id;
    by("use-profile").textContent=state.id?"应用到下局":"应用设置";
    by("use-profile").title=state.id?"保留当前回放，把设置用于下一局":"应用设置，暂不开局";
    if(!keepPlan||!applied){
      initialModes=state.modes;initialBands=state.bands;
      applied=OpeningPlans.fromRun(state);draft=null;history=[];
      profileName=baseName="";
    }
    if(state.baseRuleVersion){
      const selected=versions?.get(state.baseRuleVersion);
      by("version").textContent="· "+(selected?.short||"自定义规则");
      by("version").title=selected?.label||"自定义规则";
    }else by("version").title="";
    header();
  }
  function ensureCatalog(key){
    if(catalogs.has(key))return Promise.resolve(catalogs.get(key));
    if(!loading.has(key)){
      loading.set(key,api("/api/catalog"+RuleVersions.suffix(key)).then(data=>{
        check(data.sha256===(key||versions?.standard||data.sha256),"开局目录与规则版本不一致，请刷新后重试。");
        catalogs.set(key,data);
        return data;
      }).finally(()=>loading.delete(key)));
    }
    return loading.get(key);
  }
  async function directory(refresh=false){
    if(!versions||refresh){
      const defaults=await ensureCatalog();
      const index=await RuleVersions.load(api,defaults.sha256);
      check(index.standard===defaults.sha256,"本机默认规则已更改，请刷新页面。");
      versions=index;
    }
  }
  async function prepare(key){
    const block=panel.open;
    if(block)setPending(true);
    try{
      await Promise.all([ensureCatalog(key),window.MapAtlas?.init(key)]);
    }finally{if(block)setPending(false)}
  }
  function changedBase(plan,key){
    const next=RuleVersions.bind(copy(plan),key), source=book(next);
    const {bands,bonds,operators}=source;
    next.changes=[];next.patchName="player-lab";
    const filter=entries=>entries.filter(id=>chosen(bands,id));
    next.bandPool=filter(plan.bandPool);next.reserve=filter(plan.reserve);
    if(!next.bandPool.length)next.example=false;
    changeMode(next,modes(next).includes(plan.mode)?plan.mode:modes(next)[0]);
    const p=next.preferences;
    p.operators=p.operators.filter(id=>chosen(operators,id));
    p.bonds=p.bonds.filter(id=>chosen(bonds,id));
    for(const [id,v] of Object.entries(p.loadouts)){
      const op=chosen(operators,id);
      if(!op?.skills.some(s=>s.index===v.skill))delete v.skill;
      if(!op||v.module!=="none"&&!op.modules.some(m=>m.id===v.module))delete v.module;
      if(!Object.keys(v).length)delete p.loadouts[id];
    }
    return next;
  }
  function accept(plan,name,keepDraft=false){
    applied=copy(plan);
    applied.example=false;
    if(!applied.fixedSeed){
      applied.seed=game.mapSelection?.pool?game.mapSelection.requestedSeed:game.seed;
      applied.drawSeed=game.openingDraw?.seed??applied.drawSeed;
    }
    baseName=name;
    if(keepDraft&&draft)updateSummary();
    else {draft=null;history=[];ruleForms.clear()}
    header();
  }
  function chosenName(){
    if(!profileName)return "";
    const saved=archive?.find(item=>item.name===profileName);
    if(!saved)return "";
    try {
      const d=checkProfile(saved);
      const different=!same(mapKeys(d),mapKeys(draft))||
        Object.keys(d).some(k=>!["example","seed","drawSeed"].includes(k)&&!same(d[k],draft[k]));
      const changedSeeds=d.fixedSeed&&(d.seed!==draft.seed||d.drawSeed!==draft.drawSeed);
      return different||changedSeeds?profileName+"（已调整）":profileName;
    }catch{return ""}
  }
  async function attachEffects(p) {
    const slot=document.createElement("details");
    slot.className="replay-effects";
    slot.innerHTML="<summary>查看技能与模组效果</summary><div>正在读取说明…</div>";
    const panel=by("detail-body"),body=slot.querySelector("div"),glance=panel.querySelector(".skill-glance");
    const state=game;
    panel.append(slot);
    slot.onclick=e=>{
      const more=e.target.closest(".more-effect");
      if(more)EffectText.toggle(more);
    };
    try {
      const catalog=await ensureCatalog(state.baseRuleVersion);
      if(!slot.isConnected||state!==game)return;
      if((state.customPatch?.base_sha256||state.ruleVersion)!==catalog.sha256){
        body.textContent="当前规则版本与图鉴不符，已隐藏配装说明。";
        return;
      }
      const op=chosen(choices({changes:state.customPatch?.changes||[]},catalog).operators,p.base_id||p.id);
      body.innerHTML=op?EffectText.inReplay(op,p):"当前规则目录中没有此干员的说明。";
      const brief=body.querySelector('[data-effect="skill"] .effect-copy')?.textContent;
      if(glance&&brief){
        glance.textContent=brief;
        glance.hidden=false;
      }
      if(slot.open){
        EffectText.size(slot);
        if(panel.dataset.section==="module")revealInDetail(body.querySelector('[data-effect="module"]')||slot);
      }
    }catch{body.textContent="未能读取这份回放的配装说明。"}
  }
  const mapKeys=plan=>plan.mapPool||(plan.mapId?[plan.mapId]:[]);
  const mapName=plan=>window.MapAtlas?.label(plan.mapPool||plan.mapId)||"随机地图";
  function setMaps(plan,keys){
    plan.mapId=keys.length===1?keys[0]:"";
    if(keys.length>1)plan.mapPool=[...keys].sort();
    else delete plan.mapPool;
  }
  function changeMode(plan,mode){
    plan.mode=mode;
    const keys=mapKeys(plan), allowed=keys.filter(id=>!window.MapAtlas||MapAtlas.allowed(id,mode,plan.ruleVersion));
    if(keys.length===allowed.length)return "";
    setMaps(plan,allowed);
    return allowed.length?"已移除当前难度不可用的地图，保留 "+allowed.length+" 张。":
      "原地图在这个难度不可用，已切回按难度抽取。";
  }
  function chooseMap(selection,isDraft=false){
    const target=isDraft?draft:applied;
    const keys=Array.isArray(selection)?[...selection].sort():selection?[selection]:[];
    if(!target||busy||pending||!ids(keys)||same(keys,mapKeys(target))||
      !keys.every(id=>MapAtlas.allowed(id,target.mode,target.ruleVersion)))return;
    if(isDraft){
      remember();setMaps(draft,keys);updateSummary();
    }else{
      if(draft&&draft.ruleVersion===applied.ruleVersion&&draft.mode===applied.mode&&same(mapKeys(draft),mapKeys(applied)))setMaps(draft,keys);
      setMaps(applied,keys);
      if(baseName&&!baseName.endsWith("（已调整）"))baseName+="（已调整）";
      if(draft)updateSummary();
      header();
    }
  }
  function trialPlan(d=applied){
    const bands=planBands(d);
    return [openingLabel(d,bands),modeLabel(d.mode),mapName(d),d.fixedSeed?"种子 "+d.seed:"",
      d.ruleVersion?versionLabel(d):"",d.changes.length?"自定义规则":""].filter(Boolean).join(" · ");
  }
  async function trialOrigin(){
    if(!game?.frames?.length||game.customRules&&!game.customPatch)return null;
    const settings=OpeningPlans.fromRun(game);
    settings.fixedSeed=true;
    settings.bandPool=[game.band];
    settings.reserve=[...game.bandPool];
    // A sequence is tied to the realized map and seed, never to a fresh pool draw.
    delete settings.mapPool;
    settings.seed=game.seed;
    settings.mapId=game.frames[0].map||"";
    delete settings.example;
    delete settings.ruleVersion;
    return {name:"操作序列开局",schema:2,base_sha256:RuleVersions.base(game),settings};
  }
  async function useOrigin(record,apply=false,active=()=>true){
    await directory(true);
    const plan=await readProfile(record);
    if(apply){
      await api("/api/check",packet(plan));
      if(active())accept(plan,"",hasDraft());
    }
    return trialPlan(plan);
  }
  async function batchPlan(){
    if(game.customRules&&!game.customPatch&&applied.example){
      throw Error("请先在赛前设置中应用所需的离线扩展或基础规则。");
    }
    const plan=copy(applied);
    await prepare(plan.ruleVersion);
    return {setup:packet(verify(plan)),label:trialPlan(plan),fixed:plan.fixedSeed,draft:hasDraft()};
  }
  window.setupDesk={batchPlan,trialSettings:origin=>origin?checkProfile(origin):copy(applied),sync,attachEffects,describeParam,chooseMap,readFile,trialPlan,trialOrigin,useOrigin,
    catalog:()=>ensureCatalog(game?.baseRuleVersion)};
  on("pool-art",()=>PortraitView.open(choices().bands,"开局"));
  on("art-pool",()=>PortraitView.open(choices().bands,"开局"));
  on("art-team",()=>PortraitView.open(choices().operators,"干员"));
  window.addEventListener("player-portraits",e=>{
    if([...e.detail.ids].every(id=>id.startsWith("enemy_")))return;
    header();
    if(panel.open&&draft){renderPool();renderRoster()}
    if(game?.frames?.length)show(cursor);
    const report=panel.open?message:notice;
    report(e.detail.saved?"图片已保存在此浏览器。":"浏览器未能保存图片，本次修改仅在当前页面生效。",!e.detail.saved);
  });
  window.applyStartupProfile=async()=>{
    readArchive();
    const item=pinned&&archive?.find(v=>v.name===pinned);
    if(!item)return;
    try {
      await directory();
      const plan=await readProfile(item);
      accept(plan,item.name);
      notice("已载入默认方案「"+item.name+"」。");
    }catch(err){
      notice("默认方案未能载入，已保留初始设置。可在「我的方案」中检查。"+err.message,true);
    }
  };
  async function openPanel(request="pool",mode){
    if(busy||!game||panel.open)return;
    stop();
    try {
      await directory(true);
      await prepare(applied.ruleVersion);
    }
    catch(err){notice("无法载入设置目录。"+err.message,true);return}
    if(panel.open||busy)return;
    const resume=Boolean(draft);
    if(!resume){
      draft=copy(applied);
      profileName=baseName.replace(/（已调整）$/,"");
      by("profile-name").value=profileName;
      clearFilters();
      by("library-more").open=false;
    }
    if(mode&&mode!==draft.mode&&modes(draft).includes(mode)){remember();changeMode(draft,mode)}
    try{
      const ids=JSON.parse(localStorage.getItem(favKey)||"[]");
      if(Array.isArray(ids))favorites=new Set(ids.filter(k=>typeof k==="string"));
    }catch{/* Favorites are optional. Keep the in-memory list. */}
    readArchive();
    if(!resume||mode)draw();
    else {versions.render(by("prep-version"),draft.ruleVersion);renderLibrary();updateSummary()}
    tab(request);
    panel.showModal();
    if(!resume||mode){
      by("profile-scroll").scrollTop=0;
      renderPool();
    }
    if(!matchMedia("(pointer:coarse)").matches&&request==="pool")by("pool-search").focus({preventScroll:true});
    if(game.customRules&&!game.customPatch)message("旧档包含离线扩展。草稿从基础规则开始，可载入已保存的方案。",true);
    else if(resume&&ruleForms.size)message("已保留规则表单。加入修改单后才会参与模拟。");
    else if(resume&&diffActions.length)message("已保留未应用的草稿。");
  }
  on("setup",()=>openPanel(draft?pane:"pool"));
  on("openings",()=>openPanel());
  on("prep-version",async()=>{
    const key=versions.key(val("prep-version"));
    if(key===draft.ruleVersion)return;
    const before=snapshot();
    message("正在读取开局、地图与配装…");
    try{
      await prepare(key);
      draft=changedBase(draft,key);
      profileName=by("profile-name").value="";
      clearFilters();draw();remember(before);updateSummary();
      const removed=[];
      if(before.d.changes.length||before.rules.size)removed.push("原版本的规则修改");
      if(before.d.bandPool.length!==draft.bandPool.length)removed.push("不可用开局");
      if(!same(mapKeys(before.d),mapKeys(draft)))removed.push("不可用地图");
      if(!same(before.d.preferences,draft.preferences))removed.push("不兼容的配装或偏好");
      message("已切换至"+versionLabel(draft)+"。"+(removed.length?"已移除"+removed.join("、")+"，可撤销恢复。":""));
    }catch(err){restore(before);throw err}
  },"change");
  on("prep-mode",()=>{
    remember();const cleared=changeMode(draft,val("prep-mode"));
    renderPool();
    if(val("rule-kind")==="add_band")renderRules();
    if(pane!=="pool"&&!effective(draft,choices().bands).length)tab("pool");
    if(cleared)message(cleared);
  },"change");
  by("mode").onchange=async()=>{
    const mode=val("mode");
    if(busy||!game||mode===applied.mode)return;
    const next={...applied},cleared=changeMode(next,mode);
    if(!effective(next,planBands(next)).length){
      by("mode").value=applied.mode;
      await openPanel("pool",mode);
      return;
    }
    const follows=draft&&draft.ruleVersion===applied.ruleVersion&&draft.mode===applied.mode;
    applied=next;
    if(baseName&&!baseName.endsWith("（已调整）"))baseName+="（已调整）";
    if(follows){changeMode(draft,mode);renderPool();if(val("rule-kind")==="add_band")renderRules()}
    else if(draft)updateSummary();
    header();
    const skipped=next.bandPool.length-effective(next,planBands(next)).length;
    if(skipped||approximate(mode)||cleared){
      notice([cleared,skipped?skipped+" 项暂不可用，切回可恢复。":"",approximate(mode)?"本难度敌人强度为估计值。":""].join(""));
    }
  };
  by("config").onsubmit=e=>{
    e.preventDefault();
    if(game.customRules&&!game.customPatch&&applied.example){
      notice("此旧档使用离线扩展。请在赛前设置中应用基础规则或导入对应方案。",true);
      return;
    }
    task(async()=>{
      await prepare(applied.ruleVersion);
      const plan=copy(verify(applied)), name=baseName, keepDraft=hasDraft();
      await startGame(packet(plan,true));
      accept(plan,name,keepDraft);
      if(keepDraft)notice("已按上方设置开始「"+game.bandName+"」。未应用的草稿仍在赛前设置。");
    });
  };
  async function finish(start){
    if(pending||busy)return;
    const plan=copy(verify(draft)), name=chosenName();
    if(!start){
      await preflight(plan);
      accept(plan,name);panel.close();
      const summary=versionLabel(plan)+" · "+poolLabel(plan);
      notice(game.id?"已应用到下一局 · "+summary+"。当前回放保持不变。":
        "已应用开局设置 · "+summary+"。点「开始新局」后生成对局。");
      return;
    }
    setPending(true);locked(true);
    message("正在生成对局…");
    try {
      await startGame(packet(plan,true));
      accept(plan,name);panel.close();
    }finally{setPending(false);locked(false)}
  }
  on("use-profile",()=>finish(false));
  on("apply-profile",()=>finish(true));
})();
