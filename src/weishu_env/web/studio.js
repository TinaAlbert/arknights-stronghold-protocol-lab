"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const paths = {
    refresh:"M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 15 3M4 13a8 8 0 0 0 15 3",
    repeat:"M19 8H8a5 5 0 1 0 0 10h10M15 4l4 4-4 4",
    info:"M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5M12 7.5v.5",
    book:"M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
    import:"M12 15V3M7 8l5-5 5 5M4 14v6h16v-6",
    play:"M6 4l13 8-13 8Z",
    stop:"M5 5h14v14H5Z",
    arrow:"M4 12h16M14 6l6 6-6 6",
    close:"M5 5l14 14M5 19 19 5",
    check:"m5 12 5 5 9-10",
    shuffle:"M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2q3 0 5-4m4-5q2-3 4-3h3m-3-3 3 3-3 3",
    socket:"M8 3v6m8-6v6M5 9h14v3a7 7 0 0 1-14 0zM12 19v3",
    model:"M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4",
    reel:"M3 4h18v16H3zM3 8h18M3 16h18M8 4v4m8-4v4M8 16v4m8-4v4M11 10l3 2-3 2Z",
    launch:"m4 10 3-4 3 1q5-5 11-4 0 7-4 11l1 3-4 3-1-4-5-5zM6 15l-3 5 5-2m7-9h1"
  };
  function icon(key){
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    path.setAttribute("d",paths[key]);
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    svg.classList.add("icon");
    svg.append(path);
    return svg;
  }
  for(const node of document.querySelectorAll("[data-g]"))node.replaceWith(icon(node.dataset.g));
  const el=(tag,cls,text)=>{
    const item=document.createElement(tag);
    if(cls)item.className=cls;
    if(text!=null)item.textContent=text;
    return item;
  };
  const pressed=(btn,flag)=>btn.setAttribute("aria-pressed",String(flag));
  const unit=n=>n==null?"—":n.toLocaleString("zh-CN",{maximumFractionDigits:3});
  const modeName=m=>m==="mode_single_funny"?"极速模拟":"单人 "+m.split("_").at(-1);
  const hash=new URLSearchParams(location.hash.slice(1));

  let waiting=false;
  const originId=/^[a-f0-9]{16}$/.test(hash.get("episode"))?hash.get("episode"):"";
  const mapNames={"01":"三箱折角","02":"双岛回廊","03":"双排射击台","04":"感染双道","05":"高台折返",
    "06":"泥沼斜台","09":"草地环台","10":"高台纵列","11":"错层双廊","12":"加速折道"};
  const palette={path:"#cab497",floor:"#8a7b70",ground:"#d89454",blocked:"#3b404b",high:"#6ac0ee",
    infection:"#d974d7",mire:"#3eb7c3",grass:"#77ba6e",speedup:"#f9cf5d",spawn:"#ff776c",
    goal:"#76b8fa",platform:"#48cfbe",crate:"#6cad9e",mound:"#a0876b",waterPlatform:"#90cef6"};
  const types={sequence:"操作序列",dense:"评分网络",adapter:"本机 Agent"};
  let data,maps,portraits,selected,imported,origin,plan,versions;
  let source="models",busy=false,trial=null,latest=null,roster;
  let recent=[],pairs=null;
  function bandsFor(draft,source=data){
    const bands=[...source.bands];
    for(const edit of draft.changes||[]){
      if(edit.op!=="add_band")continue;
      const base=source.bands.find(row=>row.id===edit.template);
      const extra=source.bands.find(row=>row.id===edit.passive);
      if(base)bands.push({...base,id:edit.band,name:edit.name,hp:edit.hp,
        disabledModes:[...base.disabledModes,...(extra?.disabledModes||[])]});
    }
    return bands;
  }
  const label=id=>bandsFor(plan).find(row=>row.id===id)?.name||id;
  const available=()=>{
    const order=new Map(data.trainingPool.map((id,i)=>[id,i]));
    return bandsFor(plan).filter(b=>!b.disabledModes.includes(plan.mode))
      .sort((a,b)=>(order.get(a.id)??100)-(order.get(b.id)??100));
  };
  const mapsOf=()=>plan.mapPool||[plan.mapId].filter(Boolean);
  const mapList=()=>maps.maps.filter(row=>row.modes.includes(plan.mode));
  const tick=()=>{const badge=el("span","tick");badge.append(icon("check"));return badge};
  const fileLimit=256*1024;
  // Optional integrations belong to a host application and are never loaded from model files.
  const addon=window.TrialAddon?.({
    $, el, icon, unit, hash, available, mapList, mapsOf, setMaps, syncPlan,
    get data(){return data}, get plan(){return plan}, get selected(){return selected},
  });
  const restriction=()=>addon?.restriction()||"";

  async function api(url,body,timeout=10000,expectedDigest){
    const binary=body instanceof Blob;
    const opts=body?{method:"POST",headers:{"Content-Type":binary?"application/octet-stream":"application/json"},
      body:binary?body:JSON.stringify(body)}:{};
    const res=await fetch(url,{...opts,signal:AbortSignal.timeout(timeout),cache:"no-store"});
    if(res.ok&&expectedDigest){
      const raw=await res.arrayBuffer();
      if(await fileDigest(raw)!==expectedDigest)throw Error("返回的权重与选中模型的摘要不符。请刷新列表后重新选择。");
      return parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
    }
    const result=await res.json();
    if(!res.ok)throw Object.assign(Error(result.error||"请求失败，请重试。"),{status:res.status});
    return result;
  }
  function error(text){
    $("error").textContent=text||"";
    $("error").hidden=!text;
    if(text)$("error").scrollIntoView({block:"nearest"});
  }
  function message(e){
    return e.name==="TimeoutError"?"服务超时。请检查本机查看器和 Agent。":
      e instanceof TypeError?"无法读取文件或连接本机查看器，请检查后重试。":
      e instanceof SyntaxError?"JSON 格式有误。请重新导出。":e.message;
  }
  function lock(flag){
    busy=flag;
    $("choices").inert=$("seed-panel").disabled=flag||!plan;
    $("refresh").disabled=flag;
    $("start").disabled=flag||!selected||(!selected.replay&&!plan?.bandPool.length)||!!restriction();
    $("same").disabled=$("export").disabled=flag;
    pairs?.sync();
  }
  async function attempt(action){
    if(busy)return;
    lock(true);error("");
    try{await action()}
    catch(e){error(message(e))}
    finally{lock(false)}
  }
  OpeningArt.track(document.querySelector(".tabs"));
  function tab(id){
    source=id;
    for(const btn of document.querySelectorAll("[data-source]"))pressed(btn,btn.dataset.source===source);
    $("models").hidden=id!=="models";
    $("agents").hidden=id!=="agents";
  }
  // Only explicit trial responses update these labels. A manifest, a refresh
  // or even a successful earlier game cannot prove the process is still alive.
  const trials=new Map();
  function showAgents(){
    const registered=new Set(data.agents.map(a=>a.id));
    for(const line of document.querySelectorAll(".model small[data-adapter]")){
      const id=line.dataset.adapter,last=trials.get(id);
      line.dataset.state=last?.state||(registered.has(id)?"registered":"file");
      line.textContent=(last?.label||(registered.has(id)?"已登记 · 未试跑":"连接文件 · 未试跑"))+" · "+id.slice(0,6);
    }
    const note=$("agent-history"),agent=selected?.agent;
    note.hidden=agent?.kind!=="adapter";
    if(note.hidden)return;
    const last=trials.get(agent.id);
    note.dataset.state=last?.state||"registered";
    note.textContent=last?[last.label,last.detail].filter(Boolean).join(" · "):
      "已登记，本页尚未试跑。开始时连接本机程序。";
  }
  function recordTrial(agent,result){
    if(agent.kind!=="adapter")return;
    const {reason,detail,decisions}=result;
    const last=reason==="complete"?{state:"complete",label:"上次已结算",detail:unit(decisions)+" 次决策"}:
      reason==="cancelled"?{state:"stopped",label:"上次手动停止"}:
      {state:"failed",label:reason==="request"?"上次请求失败":reason==="timeout"?"上次超时":
        reason==="error"?"上次试跑失败":"上次试跑未完成",detail};
    trials.set(agent.id,last);
    showAgents();
  }
  function showUnavailable(loaded=true){
    addon?.notify(waiting,loaded);
  }
  function clearSelection(){
    selected=origin=latest=null;
    $("result").hidden=$("reuse-origin").hidden=true;
    $("name").textContent="请选择模型";$("detail").textContent="";
    for(const button of document.querySelectorAll(".model"))pressed(button,false);
  }
  function modelButton(entry){
    const b=el("button","model");
    b.type="button";b.dataset.key=entry.key;
    if(entry.sha256)b.title="SHA-256 "+entry.sha256;
    const plate=el("span","plate");
    plate.append(icon(entry.replay?"reel":entry.agent?.kind==="adapter"?"socket":"model"));
    const copy=el("span");
    const line=el("small","",entry.description);
    if(entry.agent?.kind==="adapter"){
      line.dataset.adapter=entry.agent.id;
      if(entry.key==="file")b.title=entry.description;
    }
    copy.append(el("b","",entry.title),line);
    b.append(plate,copy,tick());
    pressed(b,selected?.key===entry.key);
    b.onclick=()=>attempt(()=>choose(entry));
    return b;
  }
  function modelEntry(m){
    const legacy=typeof m.verified!=="boolean";
    const proof=legacy?"旧版服务 · 回执未核验":m.verified?"回执已核验":"外部模型 · 回执未核验";
    const step=m.update==null?"":(m.verified?"更新 ":"日志末步 ")+unit(m.update);
    const extra=[proof,step,m.sha256?.slice(0,10)].filter(Boolean).join(" · ");
    return {key:"run-"+m.id,run:m.id,title:m.name,description:m.id+" · "+extra,extra,
      mode:m.mode,bands:m.bands,sha256:m.sha256,verified:m.verified,legacy};
  }
  function modelIssue(id){
    return data.modelErrors?.find(item=>item.id===id)?.message;
  }
  function linkIssue(entry){
    if(!hash.has("sha256"))return "";
    if(entry?.legacy)return "旧版服务无法核对链接中的权重摘要，请更新服务或手动选择模型。";
    if(!entry||hash.getAll("run").length!==1||hash.getAll("sha256").length!==1||
      hash.get("run")!==entry.run||hash.get("sha256")!==entry.sha256)
      return "链接中的权重摘要与当前模型不符，未加载同名模型。请重新选择。";
    return "";
  }
  function inventory(){
    const list=[
      ...(imported?[imported]:[]),
      ...data.models.map(modelEntry),
      {key:"starter",title:data.starter.name,description:"内置示例 · 未训练",agent:data.starter},
      ...(addon?.entries()||[]),
    ];
    const agents=data.agents.map(a=>({key:"agent-"+a.id,title:a.name,agent:a}));
    $("model-count").textContent=list.length;
    $("agent-count").textContent=agents.length;
    $("models").replaceChildren(...list.map(modelButton));
    for(const issue of data.modelErrors||[]){
      const note=el("div","callout"),copy=el("div");
      copy.append(el("b","","模型不可用 · "+issue.id),el("p","",issue.message));
      note.append(icon("info"),copy);
      $("models").append(note);
    }
    $("agent-list").replaceChildren(...agents.map(modelButton));
    $("empty-agent").hidden=!!agents.length;
    $("agent-hint").hidden=!agents.length;
    showAgents();
    return list.concat(agents);
  }
  async function loadPolicy(entry){
    const url="/api/policy?id="+encodeURIComponent(entry.run);
    try{
      if(entry.legacy){
        // Older servers reserialize JSON. Their response bytes cannot prove a file digest.
        const agent=await api(url);
        const current=await api("/api/studio"+RuleVersions.suffix(plan.ruleVersion));
        if(agent.name!==entry.title||!current.models.some(m=>m.id===entry.run&&m.sha256===entry.sha256))
          throw Error("旧版服务的模型列表已变更，请刷新后重新选择。");
        return agent;
      }
      if(!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error("模型摘要无效，请刷新后重新选择。");
      return await api(url+"&sha256="+entry.sha256,null,10000,entry.sha256);
    }catch(e){
      clearSelection();syncPlan();
      throw e;
    }
  }
  async function choose(entry){
    const agent=entry.agent||await loadPolicy(entry);
    const info=await api("/api/agent",agent);
    if(entry.replay)await api("/api/check",replaySetup(entry.replay),30000);
    selected={...entry,agent,info};
    waiting=false;
    origin=entry.origin||null;
    $("reuse-origin").hidden=!origin;
    $("legacy").hidden=!origin&&!originId&&!plan.custom;
    $("name").textContent=entry.title;
    $("detail").textContent=[types[info.kind]||addon?.label,info.length?info.length+" 步":"",entry.extra,
      info.control==="all"?"从简报接管":"从局内接管"].filter(Boolean).join(" · ");
    for(const button of document.querySelectorAll(".model"))pressed(button,button.dataset.key===entry.key);
    tab(entry.key.startsWith("agent-")?"agents":"models");
    $("result").hidden=true;
    addon?.choose();
    syncPlan();
  }
  async function books(key){
    if((key||versions.standard)===data.sha256)return {data,maps};
    const query=RuleVersions.suffix(key);
    const [catalog,atlas]=await Promise.all([api("/api/studio"+query),api("/api/maps"+query)]);
    if(catalog.sha256!==(key||versions.standard))throw Error("版本与开局目录不一致，已保留原设置。");
    return {data:catalog,maps:atlas};
  }
  function install(bundle,next){
    ({data,maps}=bundle);
    effects=null;
    plan=next;
    $("mode").replaceChildren(...data.modes.map(m=>new Option(modeName(m),m)));
    versions.render($("studio-version"),plan.ruleVersion);
  }
  async function switchVersion(){
    const key=versions.key($("studio-version").value);
    if(key===plan.ruleVersion)return;
    try{
      const bundle=await books(key);
      const mode=bundle.data.modes.includes(plan.mode)?plan.mode:bundle.data.modes[0];
      const next=RuleVersions.bind({...plan,mode,custom:false,preferences:{},changes:[],reserve:[]},key);
      next.bandPool=OpeningPlans.effective(next,bundle.data.bands);
      const removed=plan.changes.length||Object.values(plan.preferences).some(v=>Object.keys(v).length);
      install(bundle,next);
      setMaps(mapsOf().filter(id=>mapList().some(row=>row.id===id)));
      syncPlan();
      $("connection").textContent="已切换至"+versions.get(key).short+(removed?" · 已重置旧配装和修改单":"");
    }finally{versions.render($("studio-version"),plan.ruleVersion)}
  }
  async function refresh(transferring=false){
    const first=!plan;
    try{
      const query=RuleVersions.suffix(plan?.ruleVersion);
      const [catalog,atlas,images]=await Promise.all([
        api("/api/studio"+query),api("/api/maps"+query),api("/api/portraits").catch(()=>({ids:[]})),Portraits.ready()]);
      const index=await RuleVersions.load(api,versions?.standard||catalog.sha256);
      if(catalog.sha256!==(plan?.ruleVersion||index.standard))throw Error("规则版本已更改，请刷新重试。");
      data=catalog;maps=atlas;portraits=images;versions=index;
    }catch(e){
      $("connection").textContent="目录读取失败";
      $("connection").classList.remove("loaded");
      if(first&&addon?.requested||addon?.chosen()){
        waiting=true;clearSelection();
        if(plan)syncPlan();
      }
      showUnavailable(false);
      throw e;
    }
    if(first){
      const mode=data.modes.includes("mode_single_15")?"mode_single_15":data.modes[0];
      plan={mode,seed:3901000001,drawSeed:0,fixedSeed:false,
        bandPool:["band_bonus"],reserve:[],preferences:{},changes:[],mapId:""};
      $("reuse-current").hidden=!originId;
    }
    install({data,maps},plan);
    if(data.paired&&!pairs){
      const module=document.createElement("script");
      module.src="/pairs.js";
      module.onload=()=>{
        pairs=window.PairEvaluation({$,el,api,message,lock,packet,unit,recordTrial,modeName,
          get selected(){return selected},get plan(){return plan},get busy(){return busy}});
        pairs.sync();
      };
      module.onerror=()=>error("配对组件未能载入，单局试跑仍可用。请刷新重试。");
      document.head.append(module);
    }
    const list=inventory();
    $("connection").textContent="已读取模型目录";
    $("connection").classList.add("loaded");
    if(first&&!transferring&&!waiting){
      const requested=hash.get("run");
      const entry=addon?.requested?list.find(row=>addon?.matches(row)):
        list.find(row=>row.run===requested);
      const problem=linkIssue(entry);
      if(addon?.requested&&!entry){waiting=true;clearSelection()}
      else if(requested&&!entry)error(modelIssue(requested)||"目标实验暂时没有可用的模型。请刷新列表或选择其他模型。");
      else if(problem)error(problem);
      else{
        const initial=entry||list[0];
        if(data.modes.includes(initial.mode))plan.mode=initial.mode;
        // A link from a finished training run starts in its own valid pool.
        // Later selections respect the user's comparison setup, including fixed seeds.
        const eligible=available().map(row=>row.id), pool=initial.bands;
        if(Array.isArray(pool)&&pool.length&&new Set(pool).size===pool.length&&
           pool.every(id=>eligible.includes(id)))plan.bandPool=pool.slice();
        else if(!eligible.includes(plan.bandPool[0]))plan.bandPool=eligible.slice(0,1);
        await choose(initial);
      }
    }else if(addon?.chosen()&&!addon.available()){
      waiting=true;clearSelection();
    }else if(selected?.run&&!list.some(m=>m.run===selected.run&&m.sha256===selected.sha256&&m.verified===selected.verified)){
      const reason=modelIssue(selected.run);
      clearSelection();
      error(reason||"之前的模型已移除或变更，请重新选择。");
    }else if(selected?.agent.kind==="adapter"&&!data.agents.some(a=>a.id===selected.agent.id)){
      clearSelection();
      error("列表里找不到之前的 Agent，请重新选择。");
    }
    if(first&&originId&&!transferring&&!hash.get("run")&&!addon?.requested){
      try{
        const from=await api("/api/state?id="+encodeURIComponent(originId));
        await adopt(realized(from));
        $("reuse-current").textContent="重置为实验室本局";
        $("connection").textContent="已沿用实验室本局 · "+modeName(from.mode)+" · "+from.bandName;
      }catch(e){
        error("未沿用实验室本局，请核对开局与难度。"+e.message);
      }
    }
    syncPlan();
    tab(source);
  }

  // Only older servers require an extra request for the matching rules.
  let effects;
  async function openingPreview(button){
    const id=button.dataset.band;
    const fallback=()=>bandsFor(plan).find(row=>row.id===id);
    const item=fallback();
    if(item?.desc)return {band:item};
    try{
      effects??=api("/api/catalog"+RuleVersions.suffix(plan.ruleVersion)).then(({sha256,bands})=>({sha256,bands}));
      const catalog=await effects;
      if(catalog.sha256===data.sha256){
        const band=catalog.bands.find(row=>row.id===id);
        if(band)return {band};
      }
      effects=null;
      return {band:fallback(),error:"当前规则与图鉴不符，已隐藏效果说明。"};
    }catch{
      effects=null;
      return {band:fallback(),error:"未能读取开局说明，请稍后重试。"};
    }
  }
  for(const id of ["bands","roster"])EffectText.openingTips($(id),".tile-pick",openingPreview);
  function renderBand(row,isDialog){
    const box=el("div","tile"),b=el("button","tile-pick");
    b.type="button";b.dataset.band=row.id;
    const portrait=el("span","portrait");
    if(data.trainingPool.includes(row.id)&&["band_gain","band_substitute","band_bonus","band_upgrade","band_dance","band_random"].includes(row.id)){
      portrait.innerHTML=OpeningArt.emblem(row);
    }else portrait.append(el("span","letter",row.name.replace(/[「」]/g,"").slice(0,1)));
    const local=Portraits.get(row.id);
    if(local||portraits.ids.includes(row.id)){
      const img=el("img");img.alt="";img.loading="lazy";img.draggable=false;
      img.onload=()=>img.classList.add("ready");
      img.onerror=()=>img.remove();
      img.src=local||"/portraits/"+encodeURIComponent(row.id)+".png?v="+portraits.version;
      portrait.append(img);
    }
    portrait.append(tick());
    b.append(portrait,el("b","",row.name));
    if(isDialog&&row.command)b.append(el("small","",row.command));
    b.onclick=()=>{
      const pool=isDialog?roster:plan.bandPool;
      const index=pool.indexOf(row.id);
      if(index<0)pool.push(row.id);else pool.splice(index,1);
      if(isDialog)markRoster();
      else{
        plan.reserve=[];
        update();
        for(const item of $("bands").querySelectorAll("[data-band]"))pressed(item,pool.includes(item.dataset.band));
      }
    };
    pressed(b,(isDialog?roster:plan.bandPool).includes(row.id));
    const only=el("button","only","只选");only.type="button";only.setAttribute("aria-label","只选"+row.name);
    only.onclick=()=>{
      if(isDialog){roster=[row.id];markRoster()}
      else{plan.bandPool=[row.id];plan.reserve=[];syncPlan()}
    };
    box.append(b,only);return box;
  }
  function renderMap(row){
    const b=el("button","map");b.type="button";b.dataset.map=row.id;
    b.title="#"+row.number+" "+(mapNames[row.number]||row.name);
    const preview=el("span","map-art");
    const schematic=()=>{
      const grid=el("span","diagram");
      for(const key of row.preview?.flat()||[]){
        const cell=el("span");
        cell.style.background=Object.hasOwn(palette,key)?palette[key]:"#53627a";
        grid.append(cell);
      }
      preview.replaceChildren(grid,tick());
    };
    if(maps.images.includes(row.number)){
      const img=el("img");img.alt="";img.loading="lazy";img.onerror=schematic;
      img.src="/maps/"+row.number+".png?v="+maps.version;
      preview.append(img,tick());
    }else schematic();
    b.append(preview,el("span","caption",b.title));
    pressed(b,mapsOf().includes(row.id));
    b.onclick=()=>{
      const picked=new Set(mapsOf());
      if(picked.has(row.id))picked.delete(row.id);else picked.add(row.id);
      setMaps([...picked].sort());
    };
    return b;
  }
  function setMaps(ids){
    plan.mapId=ids.length===1?ids[0]:"";
    if(ids.length>1)plan.mapPool=ids;else delete plan.mapPool;
    for(const item of $("maps").children)pressed(item,ids.includes(item.dataset.map));
    update();
  }
  function syncPlan(){
    const replay=selected?.replay;
    showUnavailable();
    showAgents();
    addon?.sync();
    $("setup").hidden=$("seed-panel").hidden=!!replay;
    $("recording").hidden=!replay;
    $("start").lastChild.textContent=replay?"按原局复现":(addon?.action()||"开始试跑");
    $("prefs-title").textContent=replay?"实际种子":"配装与规则";
    if(replay){$("sequence-note").hidden=true;drawRecording(replay);update();return}
    $("mode").value=plan.mode;
    $("fixed").checked=plan.fixedSeed;
    $("seed").value=plan.seed;
    $("draw").value=plan.drawSeed;
    const ids=new Set([...data.trainingPool,...plan.bandPool]);
    const rows=available().filter(b=>ids.has(b.id));
    rows.sort((a,b)=>[...ids].indexOf(a.id)-[...ids].indexOf(b.id));
    $("bands").replaceChildren(...rows.map(row=>renderBand(row,false)));
    $("maps").replaceChildren(...mapList().map(renderMap));
    $("standard").hidden=!plan.custom;
    $("legacy").hidden=!plan.custom&&!originId&&!origin;
    update();
  }
  function update(){
    pairs?.sync();
    const replay=selected?.replay;
    if(replay){
      const s=replay.start;
      $("detail").textContent="原局序列 · "+replay.moves.length+" 步";
      $("scope").textContent=modeName(s.mode);
      $("selected-band").textContent=selected.replayBand.name;
      $("selected-band").title=selected.replayBand.name;
      $("selected-map").textContent="#"+s.map.slice(-2)+" "+mapNames[s.map.slice(-2)];
      $("selected-map").title=$("selected-map").textContent;
      $("prefs").textContent=s.seed;
      $("jump-plan").textContent=modeName(s.mode)+" · "+selected.replayBand.name+" ›";
      $("status").textContent=selected.status||"文件与基础规则已核对";
      $("estimate").hidden=s.mode!=="mode_single_15";
      $("start").disabled=busy;
      return;
    }
    const pool=plan.bandPool,ids=mapsOf(),multi=pool.length>1;
    const note=$("sequence-note");
    note.hidden=!(selected?.info.kind==="sequence"&&origin);
    if(!note.hidden){
      note.classList.remove("matched");
      try{
        const initial=OpeningPlans.migrate(origin);
        const file=packet(initial),draft=packet({...plan,seed:Number(plan.seed),drawSeed:Number(plan.drawSeed)});
        const diff=[];
        if(file.mode!==draft.mode)diff.push("难度");
        if(!plan.fixedSeed||draft.seed!==file.seed)diff.push("种子");
        if(file.mapId!==draft.mapId||canonical(file.mapPool)!==canonical(draft.mapPool))diff.push("地图");
        if(file.band!==draft.band||canonical(file.bandPool)!==canonical(draft.bandPool)||
          canonical(file.openingDraw)!==canonical(draft.openingDraw))diff.push("开局策略");
        if(canonical(file.preferences)!==canonical(draft.preferences))diff.push("配装");
        if(origin.base_sha256!==data.sha256||canonical(file.patch)!==canonical(draft.patch))diff.push("规则");
        const title=[modeName(file.mode),label(file.band),file.mapId?"#"+file.mapId.slice(-2):"", "种子 "+file.seed].filter(Boolean).join(" · ");
        note.classList.toggle("matched",!diff.length);
        note.textContent=diff.length?"文件开局 · "+title+"。当前"+diff.join("、")+"不同，序列可能提前停止。":"已匹配文件开局 · "+title;
      }catch{note.textContent="文件开局无法核对，当前序列可能提前停止。"}
    }
    const warning=restriction();
    addon?.update(warning,ids);
    $("band-summary").textContent=multi?pool.length+" 项随机":pool.length?"固定":"未选择";
    $("map-summary").textContent=ids.length>1?ids.length+" 张随机":ids.length?"固定":"按难度随机";
    $("scope").textContent=modeName(plan.mode);
    $("selected-band").textContent=multi?pool.length+" 项随机":pool.length?label(pool[0]):"请先选择";
    $("jump-plan").textContent=modeName(plan.mode)+" · "+$("selected-band").textContent+" ›";
    $("selected-band").title=pool.map(label).join("、");
    $("selected-map").textContent=!ids.length?"按难度随机":ids.length>4?ids.length+" 张随机":ids.map(k=>"#"+k.slice(-2)).join("、");
    $("selected-map").title=ids.map(k=>"#"+k.slice(-2)).join("、");
    $("prefs").textContent=[plan.ruleVersion?versions.get(plan.ruleVersion)?.short:"",plan.custom?"沿用原方案":""].filter(Boolean).join(" · ")||"默认";
    $("seeds").hidden=!plan.fixedSeed;
    $("draw-label").hidden=!multi;
    $("estimate").hidden=!/^mode_single_(9|1[0-9])$/.test(plan.mode);
    $("status").textContent=!selected?"请先选择模型":!pool.length?"请至少选择一个开局":plan.fixedSeed?"已固定本次请求种子":"每局重新抽取随机种子";
    $("start").disabled=busy||!selected||!pool.length||!!warning;
  }
  function drawRecording(doc){
    const s=doc.start,field=selected.replayMap;
    const avatar=renderBand(selected.replayBand,false).querySelector(".portrait");
    $("record-band").replaceChildren(avatar,el("b","",selected.replayBand.name));
    $("record-map").replaceChildren(renderMap(field).querySelector(".map-art"),
      el("b","","#"+field.number+" "+(mapNames[field.number]||field.name)));
    $("record-seed").textContent=s.seed;
    $("record-request").textContent=["请求 "+s.requestedSeed,
      s.maps.length>1?s.maps.length+" 张抽图":s.maps.length?"指定地图":"自然抽图",
      s.drawSeed===null?"":"开局签号 "+s.drawSeed].filter(Boolean).join(" · ");
    roundTimeline(doc,selected.verifiedId);
  }
  function roundTimeline(doc,gameId=""){
    const counts=[],starts=[];
    for(const [i,[,round]] of doc.moves.entries()){
      starts[round]??=i;counts[round]=(counts[round]||0)+1;
    }
    const max=Math.max(...counts.filter(Boolean));
    const descriptions=[];
    const area=$("record-timeline");
    area.replaceChildren(...counts.flatMap((count,index)=>{
      const bar=el("i");
      bar.style.height=(count*100/max)+"%";
      bar.title=(index?"第 "+index+" 轮":"赛前")+" · "+count+" 步";
      descriptions.push(bar.title);
      if(!gameId)return bar;
      const link=el("a");
      link.title="回放"+bar.title;link.setAttribute("aria-label",link.title);
      link.target="_blank";link.rel="noopener";
      link.href="/#trial="+gameId+"&step="+starts[index];
      bar.removeAttribute("title");link.append(bar);
      return link;
    }));
    area.setAttribute("role",gameId?"group":"img");
    area.setAttribute("aria-label",gameId?"选择回合打开回放":descriptions.join("，"));
    $("record-rounds").textContent=gameId?"点选回合回放":"每轮操作";
    $("record-moves").textContent="共 "+doc.moves.length+" 步";
  }
  async function takeStart(){
    const s=selected.replay.start;
    const key=versions.key(selected.replay.rules);
    install(await books(key),RuleVersions.bind({mode:s.mode,seed:s.seed,drawSeed:0,fixedSeed:true,bandPool:[s.band],reserve:[],
      preferences:{},changes:[],mapId:s.map},key));
    selected=null;origin=null;latest=null;
    $("result").hidden=true;$("reuse-origin").hidden=true;
    $("name").textContent="请选择其他模型";
    $("detail").textContent="已保留原局的实际起点";
    inventory();syncPlan();
    const target=document.querySelector('.model[data-key="starter"]');
    requestAnimationFrame(()=>target?.focus({preventScroll:true}));
    $("choices").scrollIntoView({block:"start"});
  }
  function drawRoster(){
    const normalize=s=>s.replace(/[「」“”"]/g,"").trim().toLowerCase().replaceAll("缪尔赛斯","缪尔赛思");
    const key=normalize($("query").value);
    const rows=available().filter(b=>normalize(b.name+" "+(b.command||"")).includes(key));
    $("roster").replaceChildren(...rows.map(row=>renderBand(row,true)));
    if(!rows.length)$("roster").append(el("p","no-match","没有找到匹配的开局。"));
    markRoster();
  }
  function markRoster(){
    for(const item of $("roster").querySelectorAll("[data-band]"))pressed(item,roster.includes(item.dataset.band));
    $("count").textContent=!roster.length?"请至少选择一项":roster.length===1?"固定 · "+label(roster[0]):"随机抽取 · "+roster.length+" 项";
    $("confirm").disabled=!roster.length;
  }
  function parse(text){
    // JSON.parse collapses duplicate keys. Count them independently before accepting a file.
    let keys=0;
    const doc=JSON.parse(text,(_,v)=>{
      if(v&&typeof v==="object"&&!Array.isArray(v))keys+=Object.keys(v).length;
      if(typeof v==="number"&&!Number.isFinite(v))throw Error("文件中有无效数字。");
      return v;
    });
    if(!doc||Array.isArray(doc)||typeof doc!=="object")throw Error("请导入模型文件。");
    if(keys!==Array.from(text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)).filter(m=>m[1]).length)throw Error("文件含重复字段。");
    return doc;
  }
  // Replay imports are inert data. Only a locally constructed sequence and an ordinary
  // setup reach the existing endpoints. The document cannot name an adapter or patch.
  function canonical(value){
    if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
    if(value&&typeof value==="object")return "{"+Object.keys(value).sort().map(
      key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}";
    return JSON.stringify(value);
  }
  async function fileDigest(bytes){
    const digest=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  }
  function fields(value,names){
    return value&&typeof value==="object"&&!Array.isArray(value)&&
      Object.keys(value).sort().join(" ")===names.split(" ").sort().join(" ")&&
      names.split(" ").every(k=>Object.hasOwn(value,k));
  }
  function replaySetup(doc){
    const s=doc.start;
    const request={mode:s.mode,band:s.band,bandPool:s.bands,seed:s.requestedSeed,preferences:{}};
    RuleVersions.bind(request,versions.key(doc.rules));
    if(s.bands.length>1)request.openingDraw={seed:s.drawSeed};
    if(s.maps.length===1)request.mapId=s.maps[0];
    if(s.maps.length>1)request.mapPool=s.maps;
    return request;
  }
  // Generated agent names use the API's Unicode code-point limit. Leave display titles intact.
  function boundedName(text,limit=48){
    return Array.from(text).slice(0,limit).join("").trimEnd();
  }
  const scoreFields=["victory","reason","rounds_passed","leaks","kills","boss_damage","perfect_rounds","activated_layers"];
  async function recording(doc){
    const bad=message=>{throw Error(message||"原局文件不完整，请用导出工具重新生成。")};
    const hex=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
    const seedOk=OpeningPlans.uint32;
    if(!fields(doc,"format policy style start moves result engine rules receipts finish sha256")||
       !fields(doc.start,"mode band bands drawSeed maps map seed requestedSeed")||
       !fields(doc.result,scoreFields.join(" "))||
       typeof doc.policy!=="string"||!/^[a-zA-Z0-9_-]{1,36}$/.test(doc.policy)||
       typeof doc.style!=="string"||!/^[a-z0-9_-]{1,32}$/.test(doc.style)||
       ![doc.engine,doc.rules,doc.finish,doc.sha256].every(hex))bad();
    const {sha256,...body}=doc;
    const actual=await fileDigest(new TextEncoder().encode(canonical(body)));
    if(actual!==sha256)bad("原局文件摘要不一致，已停止导入。");
    const {data:catalog,maps:atlas}=doc.rules===data.sha256?{data,maps}:await books(versions.key(doc.rules));
    const s=doc.start;
    if(!catalog.modes.includes(s.mode)||
       !seedOk(s.seed)||!seedOk(s.requestedSeed)||s.seed<s.requestedSeed||s.seed-s.requestedSeed>=512||
       !Array.isArray(s.bands)||s.bands.length>catalog.bands.length||!s.bands.includes(s.band)||
       new Set(s.bands).size!==s.bands.length||!s.bands.every(b=>
         catalog.bands.some(r=>r.id===b&&!r.disabledModes.includes(s.mode)))||
       (s.bands.length>1?!OpeningPlans.uint32(s.drawSeed):s.drawSeed!==null))bad("请核对原局的开局、难度和种子。");
    const validMap=k=>atlas.maps.some(m=>m.id===k&&m.modes.includes(s.mode));
    if(!validMap(s.map)||!Array.isArray(s.maps)||s.maps.length>atlas.maps.length||!s.maps.every(validMap)||
       !s.maps.every((id,i)=>!i||id>s.maps[i-1])||
       (s.maps.length?s.maps[s.requestedSeed%s.maps.length]!==s.map:s.seed!==s.requestedSeed))
      bad("地图池与原局起点不一致。");
    if(!Array.isArray(doc.moves)||!doc.moves.length||doc.moves.length>800||
       !Array.isArray(doc.receipts)||doc.receipts.length!==doc.moves.length+1||!doc.receipts.every(hex)||
       typeof doc.result.victory!=="boolean"||typeof doc.result.reason!=="string"||
       !scoreFields.slice(2).every(k=>Number.isFinite(doc.result[k])||doc.result[k]===null))bad();
    const actions=[];
    let picks=0;
    for(const step of doc.moves){
      if(!Array.isArray(step)||step.length!==3||typeof step[0]!=="string"||
         !/^[a-zA-Z0-9_]{1,32}$/.test(step[0])||!Number.isInteger(step[1])||
         step[1]<0||step[1]>100||!Array.isArray(step[2]))bad();
      if(step[0]==="band"){
        if(canonical(step[2])!==canonical(["pickBand",s.band]))bad("选开局步骤与原局起点不一致。");
        picks++;
      }else actions.push(step[2]);
    }
    if(picks!==1)bad();
    const title=doc.policy+" · "+doc.style;
    const replayBand=catalog.bands.find(b=>b.id===s.band),replayMap=atlas.maps.find(row=>row.id===s.map);
    return {title,replay:doc,replayBand,replayMap,description:"原局 · "+modeName(s.mode)+" · "+replayBand.name+" · #"+s.map.slice(-2),
      agent:{format:"weishu-agent/1",kind:"sequence",control:"all",name:boundedName(title),actions}};
  }
  function verifyRecording(doc,game){
    const fail=reason=>{throw Error("原局核对未通过。"+reason)};
    if(game.trial?.reason==="cancelled"||trial?.stopping)throw Error("已停止复现，未完成原局核对。");
    const s=doc.start,opening=game.openingDraw,receipt=game.mapSelection;
    if(game.ruleVersion!==doc.rules||game.engineVersion!==doc.engine)fail("规则或内核版本不一致。");
    if(game.source!=="trial"||game.customRules||game.mode!==s.mode||game.seed!==s.seed||
       game.band!==s.band||game.frames[0]?.map!==s.map||
       canonical(game.bandPool)!==canonical(s.bands))fail("实际起点不一致。");
    if(s.bands.length>1?(!opening||opening.overridden||opening.band!==s.band||
        opening.seed!==s.drawSeed||canonical(opening.pool)!==canonical(s.bands)):!!opening)
      fail("开局抽签不一致。");
    if(s.maps.length?(!receipt||receipt.id!==s.map||receipt.seed!==s.seed||
        receipt.requestedSeed!==s.requestedSeed||s.maps.length>1&&
        (receipt.method!=="uniform-v1"||canonical(receipt.pool)!==canonical(s.maps))):!!receipt)
      fail("地图回执不一致。");
    let decisions=0;
    for(const [i,[phase,round,action]] of doc.moves.entries()){
      const f=game.frames[i];
      if(!f||f.index!==i||f.phase!==phase||f.round!==round||
         canonical(f.nextAction)!==canonical(action)||
         (phase==="band"?f.actor!=="setup":f.actor!=="agent"||f.agentIndex!==decisions++))
        fail("第 "+(i+1)+" 步的阶段、轮次或动作不一致。");
    }
    if(!game.done||game.trial?.reason!=="complete"||game.trial.kind!=="sequence"||
       game.trial.decisions!==decisions||game.steps!==doc.moves.length||game.frames.length!==game.steps+1)
      fail("动作未完整执行，或结算后还留有操作。");
    const last=game.frames.at(-1);
    if(!last.done||game.victory!==doc.result.victory||game.outcome!==doc.result.reason||
       !scoreFields.every(k=>last.result?.[k]===doc.result[k]))fail("公开结算与原局不一致。");
  }
  function receiveRecording(id){
    // The sender is another tab of this viewer. Treat its file exactly like a
    // fresh drop. Never accept policy or execution instructions through this channel.
    history.replaceState(null,"",location.pathname+location.search);
    return new Promise(resolve=>{
      let channel,timer;
      const finish=file=>{clearTimeout(timer);channel?.close();resolve(file)};
      try{
        channel=new BroadcastChannel("weishu-replay-"+id);
        timer=setTimeout(()=>finish(null),5000);
        channel.onmessage=e=>finish(e.data instanceof File?e.data:null);
        channel.onmessageerror=()=>finish(null);
        channel.postMessage("receive");
      }catch{finish(null)}
    });
  }
  async function importFile(files,replayOnly=false,expectedDigest=null){
    const previous=selected;
    try{await readSelection(files,replayOnly,expectedDigest)}
    catch(e){
      // A rejected file never replaces the replay on screen. Its explicit
      // replay action cannot silently run a previously selected live model.
      if(previous?.replay&&selected===previous)throw Error(message(e)+" 已保留之前的原局。");
      clearSelection();
      if(previous){
        $("name").textContent=previous.title;
        $("detail").textContent="新文件未载入。要继续使用上一个模型，请在列表重新选择。";
      }
      syncPlan();
      throw e;
    }
  }
  async function readSelection(files,replayOnly,expectedDigest){
    if(files.length!==1)throw Error("一次请选择一个文件。");
    const file=files[0];
    if(replayOnly&&(!file||!/\.json$/i.test(file.name)))throw Error("未收到原局。请点「导入文件」重新选择这份 JSON。");
    let item;
    if(/\.npz$/i.test(file.name)){
      if(!file.size||file.size>32*1024*1024)throw Error("请使用不超过 32 MiB 的 NPZ，较大权重可通过本机 Agent 接入。");
      const result=await api("/api/weights",file,45000);
      item={agent:result.agent,sha256:result.sha256,title:file.name,extra:unit(result.parameters)+" 个参数",
        description:result.layers.join(" → ")+" · "+result.sha256.slice(0,10)};
    }else if(/\.json$/i.test(file.name)){
      if(!file.size||file.size>fileLimit)throw Error("JSON 需要在 256 KiB 以内。大权重可选择 NPZ 或接入本机 Agent。");
      const raw=await file.arrayBuffer();
      const doc=parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
      if(!["weishu-agent/1","weishu-replay/1"].includes(doc.format))throw Error("请选择有效的模型描述文件或原局回放。");
      if(doc.format==="weishu-replay/1")item=await recording(doc);
      else if(replayOnly)throw Error("请重新选择原局回放文件。");
      else{
        const {opening,...agent}=doc;
        item={agent,title:agent.name,description:file.name,origin:opening};
        if(agent.kind==="dense"){
          item.sha256=await fileDigest(raw);
          const match=data.models.find(m=>m.verified&&m.sha256===item.sha256);
          const proof=match?"与已核验模型一致":data.models.some(m=>m.name===agent.name&&m.sha256!==item.sha256)?
            "与同名模型文件不同 · 未核验":"文件未核验";
          item.extra=proof+" · "+item.sha256.slice(0,10);
          item.description+=" · "+item.extra;
        }
      }
    }else throw Error("此文件需要对应的推理程序。请从「接入手册」查看如何登记本机 Agent。");
    if(expectedDigest!==null&&expectedDigest!==item.sha256)throw Error("导入文件与指定的权重摘要不符。");
    item.key="file";
    await choose(item);
    imported=item;
    inventory();
  }
  function checkedSeed(id){
    const value=$(id).value;
    if(!/^\d{1,10}$/.test(value)||!OpeningPlans.uint32(Number(value)))throw Error("种子应为 0 到 4294967295 之间的整数。");
    return Number(value);
  }
  function packet(draft,roll=false,source=data){
    return OpeningPlans.request(draft,bandsFor(draft,source),source.sha256,roll);
  }
  async function adopt(next){
    const key=versions.key(next.ruleVersion||versions.standard);
    const bundle=await books(key);
    const bands=bandsFor(next,bundle.data);
    if(!Array.isArray(next.bandPool)||!next.bandPool.length||!Array.isArray(next.changes)||
        new Set(next.bandPool).size!==next.bandPool.length||
        next.bandPool.some(id=>!bands.some(row=>row.id===id))){
      throw Error("原方案含当前列表外的开局，请在实验室用快速导入核对自定义规则。");
    }
    // The lab remembers temporarily disabled openings. Transfer only its effective draw.
    const pool=OpeningPlans.effective(next,bands);
    if(!pool.length)throw Error("原方案在此难度没有可用开局。");
    if(pool.length!==next.bandPool.length)next={...next,bandPool:pool,reserve:[]};
    await api("/api/check",packet(next,false,bundle.data),30000);
    install(bundle,{...next,custom:true,fixedSeed:true});
    syncPlan();
  }
  function realized(game){
    if(game.customRules&&!game.customPatch)throw Error("该局使用离线扩展，请在原规则下复核。");
    const fixed=OpeningPlans.fromRun(game);
    delete fixed.mapPool;
    delete fixed.example;
    const repeatMap=addon?.omitMap(game)?"":game.frames[0].map;
    return {...fixed,bandPool:[game.band],reserve:[...game.bandPool],fixedSeed:true,seed:game.seed,mapId:repeatMap||""};
  }
  async function saveSequence(){
    if(selected?.replay)return download(selected.replay,"weishu-replay-"+latest.seed+".json");
    const actions=latest.frames.filter(f=>f.phase!=="band"&&f.nextAction).map(f=>f.nextAction);
    const doc={format:"weishu-agent/1",kind:"sequence",control:"all",name:boundedName(latest.bandName,28)+" · 试跑操作",actions};
    await api("/api/agent",doc);
    const settings=realized(latest);
    delete settings.ruleVersion;
    const base=latest.baseRuleVersion||latest.customPatch?.base_sha256||latest.ruleVersion;
    doc.opening={name:"操作序列开局",schema:2,base_sha256:base,settings};
    download(doc,"weishu-sequence-"+latest.seed+".json");
  }
  function download(doc,filename){
    const file=new Blob([JSON.stringify(doc)],{type:"application/json"});
    if(file.size>fileLimit)throw Error("该序列超出单个 JSON 文件的大小限制。");
    const a=el("a");a.href=URL.createObjectURL(file);a.download=filename;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }
  // A seed in the submitted setup can be just the beginning of a map search.
  // Count only roots attested by the actual trial, never by the current draft.
  function sourceKey(game){
    const {engineVersion,ruleVersion,mode,seed,mapSelection}=game;
    if(![engineVersion,ruleVersion].every(s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s))||
      typeof mode!=="string"||!data.modes.includes(mode)||!OpeningPlans.uint32(seed)||
      (mapSelection!=null&&mapSelection.seed!==seed))return null;
    return JSON.stringify([engineVersion,ruleVersion,mode,seed]);
  }
  for(const note of document.querySelectorAll(".origin-note")){
    const button=note.querySelector("button");
    const tip=note.querySelector("[role=tooltip]");
    const show=open=>{
      if(open)note.toggleAttribute("data-below",note.getBoundingClientRect().top<tip.offsetHeight+8);
      note.toggleAttribute("data-show",open);
    };
    let pinned=false;
    const close=()=>{pinned=false;show(false)};
    note.onpointerenter=e=>{if(e.pointerType==="mouse")show(true)};
    note.onpointerleave=()=>{if(!pinned&&!button.matches(":focus-visible"))close()};
    button.onfocus=()=>show(true);
    button.onblur=close;
    button.onclick=()=>{pinned=!pinned;show(pinned)};
    document.addEventListener("pointerdown",e=>{if(!note.contains(e.target))close()});
    document.addEventListener("keydown",e=>{if(e.key==="Escape")close()});
  }
  function remember(game,row){
    const settled=game.done===true&&game.trial.reason==="complete";
    const key=settled?sourceKey(game):null;
    const mark=el("small","origin-mark");
    row.querySelector("b").append(mark);
    // Keep only small row nodes and keys, never eight complete frame histories.
    recent=[{row,settled,key,mark},...recent.slice(0,7)];
    const groups=new Map();
    let completed=0,unknown=0;
    for(const item of recent){
      item.mark.hidden=true;
      item.mark.textContent="";
      if(!item.settled)continue;
      completed++;
      if(!item.key){
        unknown++;
        item.mark.classList.add("unknown");
        item.mark.textContent="来源待核";
        item.mark.hidden=false;
        continue;
      }
      if(!groups.has(item.key))groups.set(item.key,[]);
      groups.get(item.key).push(item);
    }
    let label=0;
    for(const group of groups.values()){
      if(group.length<2)continue;
      const letter=String.fromCharCode(65+label++);
      for(const item of group){
        item.mark.textContent="同源 "+letter;
        item.mark.hidden=false;
      }
    }
    $("recent").replaceChildren(...recent.map(item=>item.row));
    $("history").hidden=false;
    if(!$("origin-count")||!$("result-origin"))return;
    $("origin-count").textContent=completed?completed+" 次结算 · "+
      (unknown?"已确认 "+groups.size+" 个来源 · "+unknown+" 待核":groups.size+" 个来源"):"暂无结算";
    const count=groups.get(key)?.length||0;
    $("result-origin").hidden=count<2;
    if(count>1){
      const request=game.mapSelection?.requestedSeed;
      $("repeat-count").textContent="同源复跑 · 本页可见 "+count+" 次";
      $("result-why").textContent=(OpeningPlans.uint32(request)&&request!==game.seed?
        "本次请求种子 "+request+"，选图后实际为 "+game.seed+"。":"")+
        "下方有相同内核、规则、难度和实际种子的结算。不同开局或模型共用这个来源，各自计分。";
    }
  }
  function showResult(game){
    latest=game;
    const replay=selected.replay;
    const result=game.trial;
    const verdict=game.done?(game.victory?"胜利":"落败"):"已停止";
    $("verdict").textContent=verdict;
    $("verdict").className=game.done&&game.victory?"won":"";
    $("result-name").textContent=result.name;
    const field=game.frames[0].map?.slice(-2)||"—";
    const mode=data.modes.includes(game.mode)?modeName(game.mode):"难度待核";
    const seed=OpeningPlans.uint32(game.seed)?"种子 "+game.seed:"种子待核";
    $("result-intro").textContent=[game.bandName,mode,"#"+field,seed,game.baseRuleVersion?versions.get(game.baseRuleVersion)?.label:""].filter(Boolean).join(" · ");
    const sequence=result.kind==="sequence";
    const source=replay?"原局复演":sequence?"序列执行":selected.key==="starter"?"手写评分":types[result.kind]||"模型决策";
    $("moves-title").textContent=replay?"核对动作":(addon?.decisionLabel(result)||source);
    $("mean-title").textContent=replay?"通过轮次":sequence?"平均匹配":"平均选动作";
    $("p95-title").textContent=replay?"漏怪":"P95";
    $("moves").textContent=unit(replay?game.steps:result.decisions);
    $("mean").textContent=replay?unit(replay.result.rounds_passed):result.meanMs==null?"—":unit(result.meanMs)+" ms";
    $("p95").textContent=replay?unit(replay.result.leaks):result.p95Ms==null?"—":unit(result.p95Ms)+" ms";
    $("reason").textContent=replay?"起点、规则、内核、逐步动作与公开结算均一致。":
      game.done?(sequence?"耗时仅含序列匹配。":"仅统计选动作耗时。"):result.detail;
    $("same").textContent=replay?"沿用起点换模型":"固定这次开局";
    $("export").textContent=replay?"另存原局":"导出操作序列";
    $("replay").href="/#trial="+game.id;
    addon?.finished(game,result);
    $("result").hidden=false;
    $("result").focus({preventScroll:true});
    $("result").scrollIntoView({block:"nearest",behavior:"instant"});
    const row=el("a","record");row.href=$("replay").href;row.target="_blank";row.rel="noopener";
    row.append(el("b","",result.name),el("span","",source+" · "+$("result-intro").textContent),el("span","",verdict+" · "+(replay?game.steps:result.decisions)+" 步"),icon("arrow"));
    remember(game,row);
  }
  async function run(){
    const replay=selected.replay;
    if(selected.run&&!selected.legacy)await loadPolicy(selected);
    if(!replay&&plan.fixedSeed){
      plan.seed=checkedSeed("seed");
      if(plan.bandPool.length>1)plan.drawSeed=checkedSeed("draw");
    }
    const setup=replay?replaySetup(replay):packet(plan,true),id=crypto.randomUUID().replaceAll("-","");
    addon?.configure(setup);
    const task=trial={id,stopping:false,requesting:false};
    $("result").hidden=true;
    $("start").hidden=true;$("stop").hidden=false;$("stop").disabled=false;
    $("stop").focus({preventScroll:true});
    $("status").textContent=replay?"正在复现原局…":"正在准备对局…";
    if(replay){
      selected.verifiedId="";
      selected.status="原局核对未完成";
      roundTimeline(replay);
    }
    async function tick(){
      if(trial!==task||task.requesting)return;
      task.requesting=true;
      try{
        const current=task.stopping?await api("/api/trial-stop",{id}):await api("/api/trial-status?id="+id);
        if(trial===task&&current.active){
          $("status").textContent=task.stopping?"正在停止…":(current.round?"第 "+current.round+" 轮":"正在准备")+" · "+current.decisions+" 次决策"+
            (addon?.status(current)||"");
        }
      }catch{/* The trial request reports a disconnected viewer. */}
      finally{task.requesting=false}
    }
    $("stop").onclick=()=>{task.stopping=true;$("stop").disabled=true;$("status").textContent="正在停止…";tick()};
    const poll=setInterval(tick,450);
    try{
      const agent=selected.agent;
      const game=await api("/api/trial",{id,agent,setup},205000).catch(e=>{
        recordTrial(agent,{reason:"request",detail:message(e)});
        throw e;
      });
      recordTrial(agent,game.trial);
      if(replay){
        verifyRecording(replay,game);
        selected.verifiedId=game.id;
        selected.status="动作与公开结算一致";
        roundTimeline(replay,game.id);
      }
      showResult(game);
    }finally{
      clearInterval(poll);trial=null;
      $("stop").hidden=true;$("start").hidden=false;
      update();
    }
  }
  for(const button of document.querySelectorAll("[data-source]"))button.onclick=()=>tab(button.dataset.source);
  $("refresh").onclick=()=>attempt(refresh);
  $("jump-plan").onclick=e=>{
    e.preventDefault();
    $("configuration").focus({preventScroll:true});
    $("configuration").scrollIntoView({block:"start"});
  };
  $("studio-version").onchange=()=>attempt(switchVersion);
  $("mode").onchange=()=>{
    plan.mode=$("mode").value;
    plan.bandPool=OpeningPlans.effective(plan,bandsFor(plan));
    plan.reserve=[];
    setMaps(mapsOf().filter(id=>mapList().some(row=>row.id===id)));
    syncPlan();
  };
  $("fixed").onchange=()=>{plan.fixedSeed=$("fixed").checked;update()};
  $("seed").oninput=()=>{plan.seed=$("seed").value;update()};
  $("draw").oninput=()=>{plan.drawSeed=$("draw").value;update()};
  $("any-map").onclick=()=>setMaps([]);
  $("every-map").onclick=()=>setMaps(mapList().map(row=>row.id).sort());
  $("six").onclick=()=>{
    plan.bandPool=data.trainingPool.filter(id=>available().some(b=>b.id===id));plan.reserve=[];syncPlan();
  };
  $("all-bands").onclick=()=>{
    roster=[...plan.bandPool];$("query").value="";drawRoster();$("catalog").showModal();
  };
  $("query").oninput=drawRoster;
  $("confirm").onclick=()=>{plan.bandPool=roster;plan.reserve=[];$("catalog").close();syncPlan()};
  $("close").onclick=()=>$("catalog").close();
  $("none").onclick=()=>{roster=[];markRoster()};
  $("select-all").onclick=()=>{roster=available().map(b=>b.id);markRoster()};
  $("import").onclick=()=>$("policy-file").click();
  $("policy-file").onchange=e=>{
    const files=[...e.target.files];e.target.value="";
    if(files.length)attempt(()=>importFile(files));
  };
  $("reuse-origin").onclick=()=>attempt(()=>{
    return adopt(RuleVersions.bind(OpeningPlans.migrate(origin),versions.key(origin.base_sha256)));
  });
  $("reuse-current").onclick=()=>attempt(async()=>adopt(realized(await api("/api/state?id="+originId))));
  $("same").onclick=()=>attempt(()=>selected.replay?takeStart():adopt(realized(latest)));
  $("take-start").onclick=()=>attempt(takeStart);
  $("standard").onclick=()=>{
    plan.custom=false;plan.preferences={};plan.changes=[];plan.reserve=[];
    plan.bandPool=OpeningPlans.effective(plan,data.bands);syncPlan();
  };
  $("start").onclick=()=>attempt(run);
  $("export").onclick=()=>attempt(saveSequence);
  document.addEventListener("dragover",e=>{
    if(!e.dataTransfer.types.includes("Files"))return;
    e.preventDefault();if(!busy)$("drag").hidden=false;
  });
  document.addEventListener("dragleave",e=>{if(!e.relatedTarget)$("drag").hidden=true});
  document.addEventListener("drop",e=>{
    e.preventDefault();$("drag").hidden=true;
    const files=[...e.dataTransfer.files];if(files.length)attempt(()=>importFile(files));
  });
  async function receivePolicy(id){
    history.replaceState(null,"",location.pathname+location.search);
    const incoming=new Promise(resolve=>{
      const channel=new BroadcastChannel("weishu-policy-"+id);
      const timer=setTimeout(()=>finish(null),7000);
      function finish(value){clearTimeout(timer);channel.close();resolve(value)}
      channel.onmessage=e=>finish(e.data);
      channel.onmessageerror=()=>finish(null);
      channel.postMessage("receive");
    });
    await refresh(true);
    const msg=await incoming;
    if(!(msg?.file instanceof File))throw Error("未收到模型，请重新导入。");
    const draft=msg.settings;
    if(!draft||typeof draft.fixedSeed!=="boolean")throw Error("未能核对开局，请在工作台重新选择。");
    await adopt(draft);
    plan.fixedSeed=draft.fixedSeed;
    await importFile([msg.file],false,hash.get("sha256"));
    $("connection").textContent="已接收模型与开局设置";
  }
  const incoming=hash.get("replay"),handoff=hash.get("handoff");
  if(/^[a-f0-9]{32}$/.test(incoming))attempt(async()=>{
    const file=receiveRecording(incoming);
    await refresh(true);
    await importFile([await file],true);
  });
  else if(/^[a-f0-9]{32}$/.test(handoff))attempt(()=>receivePolicy(handoff));
  else attempt(refresh);
})();
