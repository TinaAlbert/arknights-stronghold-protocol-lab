"use strict";

// The player's request for the next run is separate from the outcome on screen.
// A v1 selection pool limited choices. Only a new, explicit multi-selection draws.
const OpeningPlans = (() => {
  const uint32 = n => Number.isInteger(n) && n >= 0 && n < 2 ** 32;
  function randomSeed(count=1) {
    const word=new Uint32Array(1);
    const limit=Math.floor(2 ** 32 / count)*count;
    do {crypto.getRandomValues(word)} while(word[0]>=limit);
    return word[0];
  }
  function fromRun(run, reset=false) {
    const keep=!reset && (!run.customRules||run.customPatch);
    const draw=keep && run.openingDraw;
    const maps=keep && run.mapSelection?.pool;
    const mode=reset?"mode_single_1":run.mode;
    const example=!keep || Boolean(run.allowStartupProfile && run.source==="baseline" &&
      !run.customRules && !draw && run.band==="band_bonus" && run.seed===1 && mode==="mode_single_1");
    return {
      ...(run.baseRuleVersion&&!reset?{ruleVersion:run.baseRuleVersion}:{}),
      mode, seed:reset?1:maps?run.mapSelection.requestedSeed:run.seed, drawSeed:draw?.seed??0, fixedSeed:false,
      mapId:!maps&&keep&&run.mapSelection?.id||"",
      ...(maps?{mapPool:[...maps]}:{}),
      bandPool:draw?[...draw.pool]:[keep?run.band:"band_bonus"],
      reserve:keep&&!draw&&!example&&run.bandPool.length>1?
        [...run.bandPool]:[],
      example,
      preferences:{operators:[],bonds:[],loadouts:{},...structuredClone(keep?run.preferences:{})},
      changes:structuredClone(keep&&run.customPatch?run.customPatch.changes:[]),
      patchName:keep&&run.customPatch?run.customPatch.name:"player-lab"
    };
  }
  function migrate(record) {
    const d=structuredClone(record.settings);
    if(Object.hasOwn(d||{},"ruleVersion"))throw Error("方案版本应由基础规则字段指定。");
    if(record.schema===1){
      if(!Array.isArray(d?.bandPool)||!d.bandPool.includes(d.band) ||
         ["reserve","example","fixedSeed","drawSeed"].some(k=>Object.hasOwn(d,k))){
        throw Error("旧方案缺少有效的固定开局，已保留原设置。");
      }
      d.reserve=d.bandPool;
      d.bandPool=[d.band];
      delete d.band;
      Object.assign(d,{fixedSeed:true,drawSeed:0});
    } else if(record.schema!==2||Object.hasOwn(d||{},"example")) {
      throw Error("暂不支持该方案版本。");
    }
    return {mapId:"",...d,example:false};
  }
  function effective(plan,bands) {
    const available=new Set(bands.filter(b=>!b.disabledModes.includes(plan.mode)).map(b=>b.id));
    return plan.bandPool.filter(id=>available.has(id));
  }
  function request(plan,bands,sha,roll=false) {
    const bandPool=effective(plan,bands);
    if(!bandPool.length)throw Error("请先选择至少一种当前难度可用的开局。");
    const fresh=roll&&!plan.fixedSeed;
    const choice={mode:plan.mode,seed:fresh?randomSeed(plan.mapPool?.length||1):plan.seed,
      band:bandPool[0],bandPool,preferences:plan.preferences};
    if(plan.ruleVersion){
      if(plan.ruleVersion!==sha)throw Error("开局目录与规则版本不一致，请重新载入。");
      choice.ruleVersion=sha;
    }
    if(plan.mapId)choice.mapId=plan.mapId;
    if(plan.mapPool)choice.mapPool=[...plan.mapPool];
    // A migrated fixed run must still allow the original in-replay pickBand choices.
    if(plan.bandPool.length===1&&plan.reserve.includes(choice.band)){
      choice.bandPool=effective({...plan,bandPool:plan.reserve},bands);
    }
    if(bandPool.length>1)choice.openingDraw={seed:fresh?randomSeed(bandPool.length):plan.drawSeed};
    if(plan.changes.length){
      choice.patch={schema:1,name:plan.patchName,base_sha256:sha,changes:plan.changes};
    }
    return choice;
  }
  function label(plan,bands) {
    const pool=effective(plan,bands);
    return pool.length>1?"随机 · "+pool.length+" 种":
      pool.length?bands.find(b=>b.id===pool[0]).name:"未选择开局";
  }
  return {uint32,fromRun,migrate,effective,request,label};
})();

// The service default retains the original wire format. Every other plan carries
// one full digest in memory. A saved profile already binds its base at the root.
const RuleVersions=(()=>{
  const digest=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
  const suffix=id=>id?"?id="+encodeURIComponent(id):"";
  const base=state=>state.baseRuleVersion||state.customPatch?.base_sha256||state.ruleVersion;
  function index(payload){
    const rows=payload.versions, standard=payload.default;
    if(!digest(standard)||!Array.isArray(rows)||!rows.some(r=>r.rules_version===standard)||
        !rows.every(r=>digest(r.rules_version)&&typeof r.name==="string"))throw Error("规则版本目录无效。");
    const entries=new Map(rows.map(row=>{
      const id=row.rules_version;
      const prefix=row.latest?"最新标准":"自定义";
      const others=rows.filter(r=>r.name===row.name&&r.latest===row.latest&&r.rules_version!==id);
      let length=8;
      while(others.some(r=>r.rules_version.startsWith(id.slice(0,length))))length++;
      const tag=prefix+(others.length?" "+id.slice(0,length):"");
      const label=tag+" · "+row.name;
      const short=others.length?tag:label;
      return [id,{...row,label,short}];
    }));
    const get=id=>entries.get(id||standard);
    function key(id){
      if(!entries.has(id))throw Error("基础规则版本不一致，本机未找到对应版本，已保留原设置。");
      return id===standard?undefined:id;
    }
    function render(select,id){
      const current=get(id), selected=id||standard;
      const options=Array.from(entries,([value,row])=>{
        const option=new Option(row.label,value,false,value===selected);
        option.title=row.label;
        return option;
      });
      if(!current)options.unshift(new Option("当前版本不可用",selected,false,true));
      select.replaceChildren(...options);
      select.title=current?.label||"请选择已安装的规则版本";
      select.setAttribute("aria-description",select.title);
      select.dataset.kind=current?.latest?"standard":"custom";
    }
    return {standard,key,get,render};
  }
  async function load(api,defaultId){
    try{return index(await api("/api/rule-versions"))}
    catch(err){
      if(err.status!==404)throw err;
      // Older running viewers can serve newer assets before their next restart.
      return index({default:defaultId,versions:[{rules_version:defaultId,name:"服务默认",latest:true}]});
    }
  }
  function bind(plan,key){
    delete plan.ruleVersion;
    if(key)plan.ruleVersion=key;
    return plan;
  }
  return {suffix,base,load,bind};
})();

// Original compact pictograms for commands. None of these symbols encode strength.
const OpeningArt = (() => {
  const motifs={
    band_gain:"M12 21V8C12 4 7 3 6 7M12 11C14 5 19 6 19 11M3 12q3-8 6 0l1 2H2zM15 15q4-8 7 0zM5 17h2m11 1h1M12 19q-1-4-5-4",
    band_substitute:"M7 5 4 3 3 7l3 2-1 5 3 4 4 2 5-3 2-5-1-3 3-2-1-4-4 2q-4-2-9 0ZM8 10l2 2m-2 0 2-2m5 1h1m-6 4h4",
    band_bonus:"M9 17a3 3 0 1 1-3-3h3V6l11-3v12a3 3 0 1 1-3-3h3M9 10l11-3",
    band_upgrade:"M12 2C11 6 5 10 5 14a7 7 0 1 0 14 0c0-4-5-8-7-12ZM8.5 14q0 3 3.5 3.5M18 2v5m-2.5-2.5h5",
    band_dance:"M12 10C3-2-2 10 7 14 1 20 10 24 12 15c2 9 11 5 5-1 9-4 4-16-5-4Zm0 1v5m0-5-2-7m2 7 2-7",
    band_random:"M4 5h8v9H4zM8 8v3m-1.5-1.5h3M12 8l7-2 2 10-8 2-1-4m-4 1v4l7 2 1-3m0-7h1m0 2h1",
    band_amiya:"M12 20l-8-6a5 5 0 1 1 8-6 5 5 0 1 1 8 6zM3 12h5l2-2 3 5 2-3h6",
    band_protect:"M4 6h16v5q0 6-8 10-8-4-8-10zM9 10h6m-3-3v6M6 3h12",
    band_cannot:"M4 9c0-4 12-4 12 0s-12 4-12 0Zm0 0v4c0 4 12 4 12 0V9M4 13v4q4 5 12 1v-5m2-9h4m-2-2v4",
    band_fang:"M3 9l6-5v11l-6 5zM12 8l5-4v11l-5 4zm8-2v9"
  };
  const accents=["#71dfd6","#bcabff","#f4bf79","#8dbeff","#ed9eab","#83dcb2"];
  const symbols=["compass","diamond","shield","radar","stack","box","pin","star","cards","rank","map","coin"];
  function emblem(band) {
    let hash=0;
    for(const c of band.id)hash=(hash*31+c.codePointAt(0))>>>0;
    const featured=Object.keys(motifs).indexOf(band.id);
    const color=accents[(featured>=0?featured:hash)%accents.length];
    const d=motifs[band.id]||icons[symbols[Math.floor(hash/7)%symbols.length]];
    return '<span aria-hidden="true" class="emblem" style="--ink:'+color+'">'+
      '<svg width="48" height="48" viewBox="0 0 52 52" fill="none" stroke="currentColor">'+
      '<path d="M26 2 47 14v24L26 50 5 38V14Z" opacity=".35" fill="currentColor" fill-opacity=".21"/>'+
      '<path d="M5 23v-9l8-4m26 32 8-4v-9" opacity=".78" stroke-width="1.5"/>'+
      '<path d="'+d+'" transform="translate(12 12) scale(1.17)" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  }
  // Match the indicator to the pressed button, including after text wrapping
  // or a switch between horizontal and vertical navigation on a narrow screen.
  function track(group) {
    function move(){
      const button=group.querySelector('button[aria-pressed="true"]');
      if(!button||!button.offsetWidth)return;
      for(const [key,value] of Object.entries({
        x:button.offsetLeft,y:button.offsetTop,w:button.offsetWidth,h:button.offsetHeight
      }))group.style.setProperty("--tab-"+key,value+"px");
    }
    const resize=new ResizeObserver(move);
    resize.observe(group);
    for(const button of group.querySelectorAll("button"))resize.observe(button);
    new MutationObserver(move).observe(group,{subtree:true,attributeFilter:["aria-pressed"]});
    move();
  }
  return {emblem,track};
})();
