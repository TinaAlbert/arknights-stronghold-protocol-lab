"use strict";

// One static reference table, never a per-wave or a per-enemy simulation request.
const EnemyBook=(()=>{
  let table=null,pending=null,bookKey;
  const safeKey=id=>typeof id==="string"&&/^enemy_[a-z0-9_]{1,64}$/.test(id);
  const compatibleOps=new Set(["add_band","band_hp","bond_param","chess_bonds","config","custom_chess","custom_bond"]);
  function compatible(){
    if(!table?.ruleVersion)return false;
    if(table.ruleVersion===game.ruleVersion)return true;
    const patch=game.customPatch;
    return patch?.base_sha256===table.ruleVersion&&Array.isArray(patch.changes)&&
      patch.changes.every(change=>compatibleOps.has(change?.op));
  }
  function lookup(e){
    if(!safeKey(e.id)||!compatible()||!Object.hasOwn(table.enemies,e.id))return;
    const entry=table.enemies[e.id];
    if(entry?.name===e.name?.trim())return entry;
  }
  function syncBook(){
    if(bookKey===game.baseRuleVersion)return;
    bookKey=game.baseRuleVersion;
    table=pending=null;
  }
  function load(){
    syncBook();
    const key=bookKey;
    if(table)return Promise.resolve();
    if(!pending){
      pending=api("/api/enemies"+(key?"?id="+encodeURIComponent(key):"")).then(result=>{
        if(bookKey!==key)return;
        if(result?.enemies&&typeof result.enemies==="object"){
          table=result;
          PortraitView.registerEnemies(result);
        }
      }).catch(()=>{}).finally(()=>{if(bookKey===key)pending=null});
    }
    return pending;
  }
  function art(e,entry){
    // A user-supplied picture is only associated with the exact, verified catalog ID.
    if(!entry)return "";
    const img=PortraitView.picture(e.id);
    return img?'<span class="enemy-art" role="img" aria-label="'+esc(e.name)+'的本地头像">'+img+'</span>':"";
  }
  function hydrate(f,panel){
    syncBook();
    if(!f.enemies.length)return;
    const buttons=Array.from(panel.querySelectorAll(".scout-enemy"));
    function draw(){
      if(current()!==f)return;
      for(const btn of buttons){
        if(!btn.isConnected)continue;
        const entry=f.enemies[Number(btn.dataset.enemyAt)];
        if(entry)btn.querySelector(".enemy-mark").innerHTML=art(entry,lookup(entry));
      }
    }
    draw();
    if(!table)load().then(draw);
  }
  const ranks={NORMAL:"普通",ELITE:"精英",BOSS:"首领"};
  const ways={MELEE:"近战",RANGED:"远程",ALL:"近战 / 远程"};
  const types={phys:"物理",arts:"法术"};
  const immunities={stun:"晕眩",silence:"沉默",sleep:"沉睡",frozen:"冻结",levitate:"浮空"};
  const main=[["maxHp","生命","","heart"],["atk","攻击","","blade"],["def","防御","","shield"],["res","法抗","","resist"]];
  const extra=[["moveSpeed","移速"," 格/秒"],["massLevel","重量"],["blockCnt","阻挡需求"],
    ["bat","基础攻击间隔"," 秒"],["aspd","攻击速度"],["rangeRadius","攻击半径"," 格"],["hpRecoveryPerSec","生命回复"," / 秒"]];
  function metrics(stats,list,all=false){
    return list.map(([key,label,unit="",glyph])=>{
      const n=stats[key];
      if(!all&&!Number.isFinite(n))return "";
      const content=Number.isFinite(n)?esc(value(n))+unit:"未收录";
      return '<span data-enemy-stat="'+key+'" data-attribute="'+(key==="maxHp"?"hp":key)+'">'+
        (glyph?icon(glyph,14):"")+label+'<b>'+content+'</b></span>';
    }).join("");
  }
  function sources(e,entry){
    const href="https://prts.wiki/w/"+encodeURIComponent(entry.name);
    return '<div class="enemy-badge" data-reference="'+esc(e.id)+'">'+
      '<span class="enemy-thumbnail">'+art(e,entry)+'</span>'+
      '<a class="enemy-prts" href="'+esc(href)+'" target="_blank" rel="noopener noreferrer" aria-label="'+
      esc("在新标签页打开 PRTS 图鉴 · "+entry.name)+'">PRTS 图鉴 <span aria-hidden="true">↗</span></a>'+
      '<button class="link" type="button" data-edit-enemy="'+esc(e.id)+'" aria-haspopup="dialog">'+
      '<span class="enemy-add">导入头像</span><span class="enemy-replace">更换本地图</span></button></div>';
  }
  function article(e,loaded){
    const entry=lookup(e);
    const s=entry?.stats||{};
    const tags=[e.boss?"首领":e.elite?"精英":ranks[entry?.rank],
      e.fly||s.motion==="FLY"?"飞行":s.motion==="WALK"?"地面":"",
      ways[entry?.applyWay],entry?.applyWay!=="NONE"&&types[s.dmgType],e.source==="bounty"?"赏金":""].filter(Boolean);
    const header='<div class="enemy-tags">'+tags.map(t=>'<span>'+esc(t)+'</span>').join("")+'</div>';
    if(!entry){
      const why=!loaded?"正在读取图鉴…":!table?"暂时读不到图鉴，仍可查看出场批次。":
        !compatible()?"本局规则版本与图鉴不符，已隐藏基础数据。":"未匹配到该敌人的图鉴资料。";
      return header+'<p class="note" role="status">'+why+'</p>';
    }
    const bits=Array.isArray(entry.abilities)?entry.abilities:[];
    const skills=bits.filter(a=>a?.text).map(a=>a.heading?'<strong>'+esc(a.text)+'</strong>':
      '<div class="enemy-effect">'+esc(a.text)+'</div>').join("");
    const immune=(s.immunities||[]).map(k=>immunities[k]).filter(Boolean);
    const fields=extra.filter(([key])=>{
      if(key==="rangeRadius")return s[key]>0&&entry.applyWay!=="NONE";
      if(key==="blockCnt"&&(e.fly||s.motion==="FLY"))return false;
      return !["bat","aspd"].includes(key)||entry.applyWay!=="NONE";
    });
    const text=entry.desc&&!bits.some(a=>a.text===entry.desc)?'<p class="enemy-description">'+esc(entry.desc)+'</p>':"";
    const stat=metrics(s,fields);
    return header+'<div class="enemy-hero"><div class="quick-stats enemy-metrics">'+metrics(s,main,true)+'</div>'+
      sources(e,entry)+'</div>'+
      '<div class="enemy-origin">图鉴基础值 · 未计入本局增减益</div>'+
      '<section class="enemy-skills"><h3>能力与技能</h3>'+
      (skills||(!text?'<p class="note">暂无能力说明。</p>':""))+
      (immune.length?'<div class="enemy-immune">免疫　'+immune.map(esc).join("、")+'</div>':"")+
      (!skills?text:"")+'</section>'+
      '<details class="enemy-more"><summary>更多属性与图鉴说明</summary>'+
      (stat?'<div class="enemy-metrics extra-metrics">'+stat+'</div>':"")+
      (skills?text:"")+'<small>图鉴编号　'+esc(e.id)+'</small></details>';
  }
  function show(el,f,entries,lane,meta,arrivals,preview=false){
    syncBook();
    const first=entries[0],loaded=Boolean(table);
    window.CardDock.showExternal({
      el,key:"enemy-"+lane+"-"+el.dataset.batch,title:first.name,meta,preview,
      art:'<div class="enemy-profile">'+article(first,loaded)+'</div>',body:arrivals
    });
    const holder=by("detail-body").querySelector(".enemy-profile");
    if(!loaded&&holder){
      load().then(()=>{
        if(holder.isConnected&&el.isConnected&&current()===f)holder.innerHTML=article(first,true);
      });
    }
  }
  document.addEventListener("click",event=>{
    const id=event.target.closest("#detail-body [data-edit-enemy]")?.dataset.editEnemy;
    if(!safeKey(id)||!compatible()||!Object.hasOwn(table.enemies,id))return;
    const rows=Object.entries(table.enemies).filter(([key])=>safeKey(key))
      .map(([key,entry])=>({id:key,name:entry.name}));
    PortraitView.open(rows,"敌人",id);
  });
  window.addEventListener("player-portraits",event=>{
    if(![...event.detail.ids].some(safeKey)||!table||!compatible())return;
    const f=current();
    if(!by("scout").hidden)hydrate(f,by("scout-content"));
    const holder=by("detail-body").querySelector(".enemy-badge");
    const e=f.enemies.find(v=>v.id===holder?.dataset.reference);
    if(e&&holder)holder.querySelector(".enemy-thumbnail").innerHTML=art(e,lookup(e));
    notice(event.detail.saved?"敌人头像已保存在此浏览器。":"本次头像只在当前页面生效。",!event.detail.saved);
  });
  return Object.freeze({hydrate,show});
})();
