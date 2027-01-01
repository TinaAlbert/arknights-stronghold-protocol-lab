"use strict";

// Paint only observations from this frame. The optional catalog supplies names,
// threshold rules and descriptions, never inferred activations or future picks.
const BondView=(()=>{
  let catalog, catalogKey, pending, tip, anchor, hideTimer, showTimer;
  const pendingGroups=f=>Array.isArray(f.bond_choice_groups)?f.bond_choice_groups:[];
  const image=id=>typeof PortraitView==="undefined"?"":PortraitView.picture("bond_"+id);
  const label={mode:"本局禁用",pool:"选池受限",limit:"已知限制",choice:"待选组",free:"可用",unknown:"限制未知"};
  function load(){
    if(catalog)return Promise.resolve(catalog);
    const key=catalogKey;
    if(!pending)pending=window.setupDesk.catalog().then(data=>{
      if(key!==catalogKey)return null;
      if(Array.isArray(data?.bonds))catalog=data;
      return catalog;
    }).catch(()=>null).finally(()=>{if(key===catalogKey)pending=null});
    return pending;
  }

  function rules(state){
    const patch=state.customPatch;
    if(!catalog||state.customRules&&!patch)return [];
    if((patch?.base_sha256||state.ruleVersion)!==catalog.sha256)return [];
    if(!patch)return catalog.bonds;
    const rows=new Map(catalog.bonds.map(b=>[b.id,b]));
    for(const edit of patch.changes){
      if(edit.op==="custom_bond"){
        const a=edit.after;
        if(a.template==="soloShip")rows.set(edit.bond,{
          id:edit.bond,name:a.name,activeCount:a.threshold,thresholds:[a.threshold],
          maxCount:a.maxCount,countMode:"BOARD",noStack:true,bb:a.params,custom:true,isCore:false
        });
      }else if(edit.op==="bond_param"&&rows.has(edit.bond)){
        const rule=rows.get(edit.bond);
        // The base text may contain obsolete literal amounts.
        const modified={...rule.modified,[edit.param]:edit.after};
        rows.set(edit.bond,{...rule,desc:"",modified,bb:{...rule.bb,...modified}});
      }
    }
    return [...rows.values()];
  }
  function records(f,state){
    if(catalogKey!==state.baseRuleVersion){
      catalogKey=state.baseRuleVersion;
      pending=catalog=null;
    }
    const entries=new Map(), disabled=new Set(f.disabled_bond_ids||[]);
    const mode=new Set(f.mode_inactive_bond_ids||[]), groups=pendingGroups(f);
    const upsert=(id,fields)=>{
      if(id)entries.set(id,{...entries.get(id),id,...fields});
    };
    for(const rule of rules(state))upsert(rule.id,{name:rule.name,rule});
    (f.disabled_bond_ids||[]).forEach((id,i)=>upsert(id,{name:f.disabled_bonds?.[i]||entries.get(id)?.name}));
    for(const id of mode)upsert(id,{});
    for(const group of groups)for(const id of group)upsert(id,{});
    for(const b of f.bonds)upsert(b.id,b);
    for(const b of entries.values()){
      b.name=b.name||"未命名盟约";
      if(b.off===true||mode.has(b.id))b.scope="mode";
      else if(disabled.has(b.id))b.scope=Array.isArray(f.mode_inactive_bond_ids)||b.off===false?"pool":"limit";
      else if(groups.some(g=>g.includes(b.id)))b.scope="choice";
      else if(!f.bond_restrictions_known||f.phase==="bond"&&!groups.length)b.scope="unknown";
      else b.scope="free";
    }
    return [...entries.values()];
  }
  const liveInPool=b=>b.active&&b.scope==="pool";
  const activity=b=>liveInPool(b)?"限池仍激活":b.active?"已激活":b.scope==="mode"?"本局禁用":b.active===false?"未激活":"暂无激活记录";
  const limited=b=>["pool","mode","limit"].includes(b.scope);
  function tier(b){
    // A one-threshold effect has no upgrade grade to display.
    return b.active&&b.rule?.thresholds?.length>1?({1:"I",2:"II"}[b.tier]||""):"";
  }
  function progress(b){
    const need=b.rule?.activeCount??b.rule?.thresholds?.[0];
    // A count can exceed an upper limit (独行) or have a mode exclusion.
    if(b.scope==="mode"||b.active!==false||!Number.isFinite(need)||!Number.isFinite(b.count)||
      b.count<=0||b.count>=need)return null;
    return {need,percent:100*b.count/need};
  }
  const ordered=(a,b)=>Number(!!b.active)-Number(!!a.active)||
    (progress(b)?.percent??0)-(progress(a)?.percent??0)||
    (b.layers??-1)-(a.layers??-1)||(b.count??-1)-(a.count??-1);
  function emblem(b){
    const p=progress(b),grade=tier(b);
    const picture=image(b.id);
    const ring=p?'<span class="bond-ring" data-bond-progress="'+p.percent+'" style="--complete:'+p.percent+
      '%" aria-hidden="true">'+(picture||'<i></i>')+'</span>':picture;
    return ring+'<span class="bond-name">'+esc(b.name)+'</span>'+
      (grade?'<i class="bond-tier" aria-hidden="true">'+grade+'</i>':"")+
      (b.scope==="mode"?'<i class="bond-stop" aria-hidden="true"></i>':"");
  }
  function statusText(b){
    const p=progress(b);
    const bits=[b.name,activity(b),tier(b)?tier(b)+" 档":"",label[b.scope],
      p?"已有 "+value(b.count)+" 名，需 "+value(p.need)+" 名":"",
      b.layers!=null&&!b.rule?.noStack?value(b.layers)+" 层":""];
    return [...new Set(bits.filter(Boolean))].join("，");
  }
  function attrs(b){
    return ' type="button" data-bond="'+esc(b.id)+'" aria-haspopup="dialog" aria-label="'+esc(statusText(b))+'"';
  }
  function tag(b){
    const count=b.active&&!b.rule?.noStack&&Number.isFinite(b.layers)&&b.layers>0?
      '<small class="bond-layers">'+esc(value(b.layers))+' 层</small>':"";
    const note=b.scope==="pool"?"限池":b.scope==="limit"?"来源未明":"";
    return '<button'+attrs(b)+' data-scope="'+b.scope+'" class="bond'+(b.active?" active":b.scope==="mode"?" banned":"")+'">'+
      emblem(b)+count+
      (note?'<small class="bond-flag">'+note+'</small>':"")+'</button>';
  }
  function list(f,rows){
    const restricted=activeTab==="disabled";
    const selected=rows.filter(restricted?limited:b=>activeTab==="all"||b.active||
      b.scope!=="mode"&&(b.count>0||b.layers>0)).sort(ordered);
    if(!selected.length){
      const empty=restricted?(f.bond_restrictions_known?"当前没有选池限制":"本步尚未公开选池限制"):
        activeTab==="active"?"暂无盟约进度":"当前没有可见记录";
      return '<div class="empty">'+empty+'</div>';
    }
    return (restricted?'<p class="ban-hint">本局选池受限的附加盟约仍可能激活。</p>':"")+
      '<div class="bond-tags'+(restricted?" banlist":"")+'">'+selected.map(tag).join("")+'</div>';
  }
  function grouped(f,rows){
    function group(key,items,title=label[key]){
      if(!items.length)return "";
      const heading=key==="mode"?'<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/></svg>':title;
      return '<section class="bond-group" data-scope="'+key+'"><h3 aria-label="'+esc(title+" "+items.length)+'">'+heading+'<small>'+items.length+'</small></h3><div>'+
        items.map(b=>'<button'+attrs(b)+(b.active?' class="is-live"':'')+'>'+emblem(b)+
          (liveInPool(b)?'<small>限池仍激活</small>':"")+'</button>').join("")+'</div></section>';
    }
    const byType=key=>group(key,rows.filter(b=>b.scope===key));
    const groups=pendingGroups(f);
    const byId=new Map(rows.map(b=>[b.id,b]));
    const choices=groups.map((g,i)=>group("choice",g.map(id=>byId.get(id)).filter(b=>b?.scope==="choice"),"待选 "+(i+1))).join("");
    const sections=byType("mode")+byType("pool")+byType("limit")+
      (choices?'<div class="bond-candidates">'+choices+'</div>':"")+byType("free")+byType("unknown");
    const tips=[];
    if(groups.length)tips.push("选组后，未选组将受限。");
    if(rows.some(b=>b.scope==="pool"))tips.push("选池受限的附加盟约仍可能激活。");
    if(!f.bond_restrictions_known)tips.push("选池尚未完全公开。");
    if(!rules(game).length)tips.push(catalog?"当前规则不完整，仅列出本步公开项。":"目录未载入，仅列出本步公开项。");
    return '<div class="bond-groups">'+(sections||'<div class="empty">本步暂无公开的盟约信息</div>')+
      '<p class="bond-legend">'+esc(tips.join(""))+'</p></div>';
  }

  function threshold(r){
    if(!r)return "此记录没有可核对的门槛";
    const counts=r.thresholds?.length?r.thresholds:[r.activeCount].filter(Number.isFinite);
    const zone={BOARD:"在场",BOARD_AND_DECK:"战场与整备区",BOARD_ALL_CHESS:"在场精锐"}[r.countMode]||"计数";
    if(!counts.length)return "门槛未公开";
    if(r.maxCount!=null)return zone+(r.maxCount===counts[0]?"恰好 "+counts[0]:" "+counts[0]+" 至 "+r.maxCount)+" 名";
    if(counts.length===2)return zone+"满 "+counts[0]+" 名生效 · 满 "+counts[1]+" 名强化";
    return zone+"满 "+counts.join(" / ")+" 名生效";
  }
  // Pool membership uses the patched catalog, never bonds granted to a particular copy.
  function operators(){
    const units=new Map(catalog.operators.map(op=>[op.id,op]));
    for(const edit of game.customPatch?.changes||[]){
      if(edit.op==="custom_chess"){
        const source=units.get(edit.after.template);
        if(source)units.set(edit.chess,{...source,...edit.after,id:edit.chess});
      }else if(edit.op==="custom_bond"){
        for(const id of edit.after.members){
          const op=units.get(id);
          if(op&&!op.bonds.includes(edit.bond))units.set(id,{...op,bonds:[...op.bonds,edit.bond]});
        }
      }else if(edit.op==="chess_bonds"&&units.has(edit.chess)){
        units.set(edit.chess,{...units.get(edit.chess),bonds:edit.after});
      }
    }
    return units;
  }
  // Mirror season/gamedata.rs::deciding_bonds and match/pool.rs::banned_chess_for_bonds.
  function membership(op,byId,f){
    const unknown={uncertain:true,why:"选池信息不全，暂无法判断招募资格。"};
    if(!f.bond_restrictions_known||f.phase==="bond"&&!pendingGroups(f).length||
       op?.extra||!Array.isArray(op?.bonds))return unknown;
    const all=op.bonds.map(id=>byId.get(id));
    if(!all.length)return {why:"没有固有盟约，招募不受盟约限制。"};
    if(all.some(b=>typeof b?.rule?.isCore!=="boolean"))return unknown;
    const cores=all.filter(b=>b.rule.isCore);
    const deciding=cores.length?cores:all;
    const prefix=cores.length?"核心盟约":"无核心盟约，附加盟约";
    const free=deciding.filter(b=>b.scope==="free");
    const names=bonds=>bonds.map(b=>b.name).join("、");
    if(free.length)return {why:prefix+names(free)+"可用，"+op.name+"仍可招募。"};
    if(deciding.some(b=>b.scope==="choice"))
      return {uncertain:true,why:"选组后才能确定"+op.name+"的招募资格。"};
    if(!deciding.every(limited))return unknown;
    return {banned:true,why:prefix+names(deciding)+(deciding.length>1?"均":"")+"受限，"+op.name+"不在选池。"};
  }
  function restriction(b){
    if(b.scope==="mode")return b.name+"在此难度不生效。";
    if(b.scope==="pool")return b.name+"仅限选池，"+(b.active?"当前已激活。":"仍可激活。");
    if(b.scope==="limit")return b.name+"受限，限制类型未知。";
    return "";
  }
  function roster(b,f,units,byId){
    if(!units)return "";
    const pending=new Set(pendingGroups(f).flat());
    const allGold=b.rule.countMode==="BOARD_ALL_CHESS";
    const observed=new Map();
    for(const zone of ["hand","board"]){
      for(const p of f[zone]||[]){
        if(p.kind!=="chess")continue;
        const id=p.base_id||p.id;
        if(!allGold&&!p.bond_ids?.includes(b.id))continue;
        // Only add the current public identity when equipment or a choice grants a bond.
        if(!units.has(id))units.set(id,{id,name:p.name,bonds:[],extra:true});
        const prior=observed.get(id);
        if(!prior||!allGold||p.golden||!prior.golden)observed.set(id,{zone,golden:p.golden});
      }
    }
    const members=[];
    for(const op of units.values()){
      const here=observed.get(op.id);
      if(!here&&!allGold&&!op.bonds.includes(b.id))continue;
      const {banned,uncertain,why}=membership(op,byId,f);
      const owned=here?.zone==="board"?"在场":here?.zone==="hand"?"手牌":"";
      const extra=here&&!allGold&&!op.bonds.includes(b.id);
      const text=[owned,here&&allGold?(here.golden?"精锐":"待晋升"):"",extra?"本步附加":"",
        banned?"选池禁用":uncertain?"选池待定":!here?"未招募":""].filter(Boolean).join(" · ");
      const group=banned?"banned":here?.zone||"available";
      members.push({op,text,group,why,order:{board:0,hand:1,available:2,banned:3}[group]});
    }
    members.sort((a,c)=>a.order-c.order||(a.op.tier||0)-(c.op.tier||0));
    if(!members.length)return "";
    const cards=members.map(({op,text,group,why})=>{
      const label=esc(op.name+" · "+text+" · "+why+restriction(b));
      return '<li data-member="'+esc(op.id)+'" data-member-state="'+group+'" aria-label="'+label+'" title="'+label+'">'+
        '<span class="member-portrait">'+PortraitView.picture(op.id,false,true)+
        '<i aria-hidden="true">'+esc(Array.from(op.name).slice(0,1).join(""))+'</i></span>'+
        '<span class="member-name">'+esc(op.name)+'</span></li>';
    }).join("");
    const present=key=>members.some(member=>member.group===key);
    const legend=[["board","在场"],["hand","手牌"],["available",f.bond_restrictions_known&&!pending.size?"未招募":"未持有"],["banned","选池禁用"]]
      .filter(([key])=>present(key)).map(([key,name])=>'<span class="member-key" data-key="'+key+'">'+name+'</span>').join("");
    return '<section class="bond-members"><div class="member-heading"><strong>'+(allGold?"精锐干员":"关联干员")+
      '</strong><span>'+legend+'</span></div><ul>'+cards+'</ul></section>';
  }
  function milestone(b){
    const r=b.rule;
    if(!r?.layerMilestones?.length||!Number.isFinite(b.layers))return "";
    const next=r.layerMilestones.filter(m=>m.layer>0)
      .map(m=>m.mode==="every"?(1+Math.floor(b.layers/m.layer))*m.layer:m.layer)
      .filter(n=>n>b.layers).sort((a,c)=>a-c)[0];
    return next?"下一档 "+value(next)+" 层":"";
  }

  // Coefficients mirror crates/effects/src/synergies. They describe one rule at
  // the recorded layer count, not final stats, accumulated procs or battle damage.
  function numbers(b){
    const r=b.rule;
    if(!r?.bb)return "";
    const p=r.bb,n=b.layers,bits=[];
    const per=(base,step)=>Number.isFinite(n)?p[base]+p[step]*n:NaN;
    function add(name,x,kind="pct",tier=1){
      if(!Number.isFinite(x)||tier>1&&!(b.tier>=tier)&&!r.modified)return;
      if(kind==="prob")x=Math.min(1,Math.max(0,x));
      const amount=["pct","prob","ratio"].includes(kind)?value(100*x)+"%":value(x)+(kind==="sec"?" 秒":"");
      const sign=(kind==="pct"||kind==="plus")&&x>=0?"+":"";
      bits.push((tier>1&&!(b.tier>=tier)?tier+" 档 · ":"")+name+" "+sign+amount);
    }
    const id=r.custom?"soloShip":b.id;
    switch(id){
      case "yanShip": case "lethaniaShip":
        add("攻击力",per("atk_base","atk_per_stack"));break;
      case "sargonShip":
        add("每次攻速",p.base_attack_speed,"plus");add("持续",per("base_time","time_per_stack"),"sec");break;
      case "victoriaShip":
        add("携装伤害倍率",per("base_damage_scale","damage_scale_per_stack"),"ratio");
        add("每件装备攻击力",p.atk_normal_equip,"pct",2);add("进阶额外",p.atk_golden_equip,"pct",2);break;
      case "kjeragShip":
        add("伤害倍率",p.base_damage_scale,"ratio");
        add("对寒冷或冻结目标",per("base_ex_damage_scale","ex_damage_scale_per_stack"),"ratio");break;
      case "egirShip":
        add("生命值",per("base_max_hp","max_hp_per_stack"));add("吞噬物理伤害",p.damage_value,"flat");break;
      case "siracusaShip":
        add("部署后攻速",per("base_attack_speed","attack_speed_per_stack"),"plus");
        add("持续",per("base_duration","duration_per_stack"),"sec");break;
      case "kazimierzShip":
        add("每次部署攻击力",p.atk_when_born);
        add("加成上限",per("base_max_atk_when_born","max_atk_when_born_per_stack"));break;
      case "iberiaShip":
        add("每份持续法伤占攻击力",per("dot_atk_scale_base","dot_atk_scale_per_stack")*(b.tier>=2?2:1),"ratio");break;
      case "ursusShip":
        add("攻击力",per("atk_base","atk_per_stack"));add("生命值",per("hp_base","hp_per_stack"));
        add("击倒临时层数",p.temp_bond_stack_cnt,"plus");
        add("击倒改为",p["temp_bond_stack_cnt[power]"],"plus",2);
        add("伤害转流失",Math.max(0,Math.min(p.damage_one_minus_max,per("damage_one_minus_base","damage_one_minus_per_stack"))),"ratio",2);
        add("阻挡法伤占攻击力",per("atk_scale_base","atk_scale_per_stack"),"ratio",2);break;
      case "preciShip":
        add("攻击力",per("base_atk","atk_per_stack"));
        add("无视防御",p.power_def_penetrate,"ratio",2);add("无视法抗",p.power_magic_resist_penetrate,"ratio",2);break;
      case "swiftShip":
        add("技力回复概率",per("base_prob","prob_per_stack"),"prob");
        add("成员技力",p.normal_sp,"plus");add(value(p.power_bond_stack_cnt)+" 层后额外技力",p.power_sp,"plus");break;
      case "skillfulShip":
        add("攻速",per("base_attack_speed","attack_speed_per_stack"),"plus");break;
      case "miraShip":
        add("无免费次数时触发概率",per("baseprob","prob"),"prob");break;
      case "steadShip":
        add("全体生命值",per("base_max_hp","max_hp_per_stack"));
        add("反击法伤",per("base_damage_value","damage_value_per_stack"),"flat",2);break;
      case "deputShip":
        add("全体防御力",per("base_def","def_per_stack"));
        if(b.tier>0)add("休整结束叠层",b.tier>=2?p.more_layer:p.layer,"plus");break;
      case "raidShip":
        add("突袭攻击力",per("base_atk","atk_per_stack"));add("生命值",per("base_max_hp","max_hp_per_stack"));
        if(p.base_attack_speed||p.attack_speed_per_stack)add("攻速",per("base_attack_speed","attack_speed_per_stack"),"plus");
        break;
      case "indomShip":
        add("立即再部署概率",per("base_prob","prob_per_stack"),"prob");add("全体技力",p.sp,"plus",2);break;
      case "soloShip":
        add("成员攻击力",p.atk);add("生命值",p.max_hp);add("初始技力",p.sp,"plus");break;
      case "suntShip":
        add("精锐攻击力",p.power_atk);add("技力消耗倍率",p.sp_ratio,"ratio",2);break;
      case "docShip":
        add("每秒治疗占攻击力",per("heal_base","heal_per_stack"),"ratio");
        add("元素治疗",per("ep_heal_base","ep_heal_per_stack"),"ratio");
        add("庇护",per("damage_res_base","damage_res_per_stack"),"ratio",2);break;
      case "arcaneShip":
        add("附加法伤占攻击力",per("atk_base","atk_per_stack"),"ratio");break;
    }
    return bits.join(" · ");
  }
  function editLabel([key,amount]){
    const name=({
      atk_scale_base:"基础攻击倍率",atk_scale_per_stack:"每层攻击倍率",base_atk:"基础攻击加成",
      damage_one_minus_base:"基础转化比例",damage_one_minus_per_stack:"每层转化比例",damage_one_minus_max:"转化上限",
      temp_bond_stack_cnt:"击倒临时层数","temp_bond_stack_cnt[power]":"强化后临时层数",
      atk_normal_equip:"普通装备攻击加成",atk_golden_equip:"进阶额外攻击加成",
      attack_speed_per_stack:"每层攻速",ep_heal_base:"基础元素治疗",ep_heal_per_stack:"每层元素治疗",
      power_def_penetrate:"强化后无视防御",power_magic_resist_penetrate:"强化后无视法抗",
      base_damage_value:"基础反击伤害",damage_value_per_stack:"每层反击伤害",
      normal_sp:"回复技力",power_sp:"强化后额外技力",power_atk:"精锐攻击加成",sp_ratio:"技力消耗倍率"
    })[key]||window.setupDesk?.describeParam?.(key);
    if(!name||name===key)return "";
    const flat=["temp_bond_stack_cnt","temp_bond_stack_cnt[power]","base_attack_speed","attack_speed_per_stack",
      "base_damage_value","damage_value_per_stack","damage_value","normal_sp","power_sp","sp"];
    return name+" "+(flat.includes(key)?value(amount):value(100*amount)+"%");
  }
  function readout(b,f,piece){
    const r=b.rule,reading=numbers(b),next=milestone(b);
    const units=r&&catalog?.operators?.length?operators():null;
    const byId=units&&new Map(records(f,game).map(row=>[row.id,row]));
    let cause="";
    if(piece&&(limited(b)||b.scope==="choice")){
      const op=units?.get(piece.base_id||piece.id);
      const extra=op&&!op.bonds.includes(b.id)?"本步附加的盟约不影响招募。":"";
      cause=membership(op,byId,f).why+extra+restriction(b);
    }
    const notes=[];
    if(!r)notes.push(!catalog&&pending?"正在核对规则…":"当前记录没有可核对的规则说明。");
    if(r?.custom)notes.push("自定义盟约，仅在满足人数条件时为成员提供加成。");
    if(r?.modified){
      const edits=Object.entries(r.modified).map(editLabel).filter(Boolean);
      notes.push(edits.length?"本局调整 · "+edits.join("、"):"本局调整过参数，仅列出可核对的数值。");
    }
    if(!cause&&b.scope==="pool"&&!b.active)notes.push("选池受限，仍可能通过其他干员激活。");
    if(f.done)notes.push("结算时仅显示记录保留的状态。");
    const paragraphs=(r?.desc||"").split("\n").filter(Boolean).map(line=>{
      const condition=line.match(/^<([^>]+)>(.*)$/);
      return "<p>"+(condition?"<b>"+esc(condition[1])+"</b> "+esc(condition[2]):esc(line))+"</p>";
    }).join("");
    const grade=tier(b),p=progress(b);
    const layer=!r?.noStack&&b.layers!=null?'<small class="current-layer">'+esc(value(b.layers))+' 层</small>':"";
    const status=b.scope==="mode"?"":p?"还需 "+value(p.need-b.count)+" 名":
      r?.maxCount!=null&&b.count>r.maxCount?"超出 "+value(b.count-r.maxCount)+" 名":next;
    return '<div class="bond-view'+(b.active?" is-live":"")+'">'+
      '<div class="bond-state">'+image(b.id)+'<strong>'+esc(b.name)+'</strong>'+
      (grade?'<i class="bond-tier">'+grade+'</i>':"")+'<b>'+activity(b)+'</b>'+layer+
      (["pool","limit","choice","unknown"].includes(b.scope)&&!liveInPool(b)?'<small>'+label[b.scope]+'</small>':"")+'</div>'+
      (cause?'<p class="bond-cause">'+esc(cause)+'</p>':"")+
      '<div class="bond-gate">'+esc(threshold(r))+(status?'<span>'+esc(status)+'</span>':"")+'</div>'+
      (reading?'<p class="bond-values"><b>'+(b.active?"本步规则值":"效果预览")+'</b> '+esc(reading)+'</p>':"")+
      '<div class="bond-desc">'+paragraphs+'</div>'+notes.map(s=>'<p class="bond-note">'+esc(s)+'</p>').join("")+
      roster(b,f,units,byId)+"</div>";
  }

  function hide(){
    clearTimeout(hideTimer);clearTimeout(showTimer);
    if(tip)tip.hidden=true;
    anchor?.removeAttribute("aria-describedby");
    anchor=null;
  }
  function leave(){
    clearTimeout(showTimer);clearTimeout(hideTimer);
    hideTimer=setTimeout(hide,150);
  }
  function place(){
    if(!anchor?.isConnected||!anchor.getClientRects().length)return hide();
    const box=anchor.getBoundingClientRect(),margin=10,w=tip.offsetWidth;
    const right=document.documentElement.clientWidth;
    const footer=by("timeline").getBoundingClientRect();
    const bottom=footer.height&&box.bottom<=footer.top?footer.top:innerHeight;
    tip.style.maxHeight=Math.max(0,bottom-2*margin)+"px";
    const h=tip.offsetHeight;
    const dock=anchor.closest(".card-dock,#bonds")?.getBoundingClientRect();
    const left=dock&&dock.left>=w+2*margin?dock.left:box.left;
    let x=left-w-margin,y=box.top+(box.height-h)/2;
    if(x<margin){
      if(box.right+w+2*margin<=right)x=box.right+margin;
      else{
        const above=box.top-2*margin,below=bottom-box.bottom-2*margin;
        x=(right-w)/2;
        tip.style.maxHeight=Math.max(above,below,0)+"px";
        y=above>below?box.top-tip.offsetHeight-margin:box.bottom+margin;
      }
    }
    tip.style.left=Math.round(Math.max(margin,Math.min(right-w-margin,x)))+"px";
    tip.style.top=Math.round(Math.max(margin,Math.min(bottom-tip.offsetHeight-margin,y)))+"px";
  }
  function describe(target,b,f,modal=false,piece){
    hide();
    if(!target.isConnected||current()!==f||target.getAttribute("aria-expanded")==="true")return;
    const state=game;
    if(!b.rule){
      if(catalog)b=records(f,state).find(item=>item.id===b.id)||b;
      else load();
    }
    if(modal){
      details("盟约详情 · "+timeName(f),readout(b,f));
    }else{
      // Only a modal owns the browser's top layer. The nonmodal operator
      // sheet leaves the sidebar interactive and clips fixed descendants.
      const dialog=target.closest("dialog:modal");
      if(!dialog&&document.querySelector("dialog:modal"))return;
      if(!tip){
        tip=document.createElement("div");
        tip.id="bond-tip";
        tip.setAttribute("role","tooltip");
        tip.onpointerenter=()=>clearTimeout(hideTimer);
        tip.onpointerleave=leave;
      }
      const parent=dialog||document.body;
      if(tip.parentNode!==parent)parent.append(tip);
      tip.toggleAttribute("data-dock-entry",!!target.closest(".card-dock,#bonds"));
      anchor=target;
      anchor.setAttribute("aria-describedby","bond-tip");
      tip.hidden=false;
      tip.innerHTML=readout(b,f,piece);
      tip.scrollTop=0;
      place();
    }
    if(!b.rule&&pending){
      const original=modal?by("detail-body").firstElementChild:null;
      pending.then(()=>{
        if(state!==game||current()!==f)return;
        const latest=records(f,state).find(v=>v.id===b.id)||b;
        if(modal&&original.isConnected&&by("details").open)by("detail-body").innerHTML=readout(latest,f);
        if(!modal&&anchor===target){tip.innerHTML=readout(latest,f,piece);place()}
      });
    }
  }
  // Dismiss a hint before the card dock's own document-level Escape shortcut.
  window.addEventListener("keydown",e=>{
    if(anchor&&e.key==="Escape"&&!e.isComposing&&!e.defaultPrevented){
      hide();e.preventDefault();e.stopPropagation();
    }
  },true);
  document.addEventListener("close",e=>{
    if(anchor&&(!anchor.isConnected||e.target.contains(anchor)))hide();
  },true);
  document.addEventListener("pointerdown",e=>{if(!tip?.contains(e.target))hide()},true);
  window.addEventListener("blur",hide);
  window.addEventListener("resize",hide);
  window.addEventListener("scroll",e=>{
    if(!anchor||e.target===tip)return;
    if(anchor===document.activeElement&&anchor.matches(":focus-visible")){
      const box=anchor.getBoundingClientRect(), region=anchor.closest("#ban-overlay,#bonds,#detail-body")?.getBoundingClientRect();
      if(region&&box.top<Math.min(innerHeight,region.bottom)&&box.bottom>Math.max(0,region.top)){place();return}
    }
    hide();
  },true);
  const handlers=new WeakMap();
  function wire(root,f,rows,piece){
    handlers.get(root)?.abort();
    const controller=new AbortController();
    handlers.set(root,controller);
    const on=(type,fn)=>root.addEventListener(type,fn,{signal:controller.signal});
    function target(e){
      const el=e.target.closest("[data-bond]");
      if(!el||!root.contains(el))return;
      const b=rows.find(item=>item.id===el.dataset.bond);
      if(b)return {el,b};
    }
    on("pointerover",e=>{
      if(e.pointerType==="touch"||e.buttons)return;
      const t=target(e);
      if(!t||t.el.contains(e.relatedTarget))return;
      clearTimeout(hideTimer);clearTimeout(showTimer);
      if(anchor!==t.el)showTimer=setTimeout(()=>describe(t.el,t.b,f,false,piece),130);
    });
    on("pointerout",e=>{
      const t=target(e);
      if(t&&!t.el.contains(e.relatedTarget))leave();
    });
    on("focusin",e=>{
      const t=target(e);
      if(t?.el.matches(":focus-visible"))describe(t.el,t.b,f,false,piece);
    });
    on("focusout",hide);
    if(!piece)on("click",e=>{
      const t=target(e);
      if(t)describe(t.el,t.b,f,true);
    });
  }
  function draw(root,f,map){
    if(!root)return;
    if(root.contains(anchor))hide();
    const state=game, tab=activeTab, rows=records(f,state);
    const key=root.contains(document.activeElement)&&document.activeElement.matches(":focus-visible")?document.activeElement.dataset.bond:null;
    root.innerHTML=map?grouped(f,rows):list(f,rows);
    wire(root,f,rows);
    if(key)Array.from(root.querySelectorAll("[data-bond]")).find(el=>el.dataset.bond===key)?.focus({preventScroll:true});
    if(!catalog)load().then(data=>{
      if(data&&state===game&&current()===f&&(map||tab===activeTab))draw(root,f,map);
    });
  }
  function render(f){
    hide();
    by("bond-filter").querySelectorAll("[data-group]").forEach(el=>{
      const active=el.dataset.group===activeTab;
      el.setAttribute("aria-pressed",String(active));el.tabIndex=active?0:-1;
      el.setAttribute("aria-controls","bonds");
    });
    draw(by("bonds"),f,false);
  }
  function onCard(p,f){
    hide();
    if(!p.bond_ids?.length||p.bond_ids.length!==p.bonds.length)return;
    const block=by("card-bonds"), currentGame=game;
    if(!block)return;
    const list=records(f,game);
    block.innerHTML='<div class="card-bond-head"><span>盟约</span><div>'+p.bond_ids.map((id,i)=>{
      const rec=list.find(r=>r.id===id)||{id,name:p.bonds[i],scope:"unknown"};
      if(!list.includes(rec))list.push(rec);
      return '<button data-card-bond="'+i+'" data-bond="'+esc(id)+'" type="button" aria-expanded="false" aria-controls="on-card-bond"'+
        ' aria-label="'+esc(statusText(rec))+'" data-scope="'+rec.scope+'"'+(rec.active?' class="live"':"")+'>'+
        emblem(rec)+'</button>';
    }).join("")+'</div></div><div id="on-card-bond" hidden></div>';
    wire(block,f,list,p);
    if(!catalog)load().then(data=>{
      // A deep link can select a unit while the catalog is still in flight.
      // Hydrate the existing buttons in place, preserving focus and open details.
      if(!data||!block.isConnected||currentGame!==game||current()!==f)return;
      const complete=records(f,game);
      for(const button of block.querySelectorAll("[data-card-bond]")){
        const rec=complete.find(b=>b.id===button.dataset.bond);
        if(!rec)continue;
        const index=list.findIndex(b=>b.id===rec.id);
        if(index!==-1)list[index]=rec;
        button.dataset.scope=rec.scope;
        button.classList.toggle("live",!!rec.active);
        button.innerHTML=emblem(rec);
        button.setAttribute("aria-label",statusText(rec));
      }
    });
    const body=by("on-card-bond");
    block.onclick=async e=>{
      const button=e.target.closest("[data-card-bond]");
      if(!button||!block.contains(button))return;
      hide();
      const expand=button.getAttribute("aria-expanded")!=="true";
      block.querySelectorAll("button").forEach(el=>el.setAttribute("aria-expanded",String(expand&&el===button)));
      body.hidden=!expand;
      if(!expand)return;
      body.textContent="正在读取本步效果…";
      const i=Number(button.dataset.cardBond),id=p.bond_ids[i];
      await load();
      if(!block.isConnected||currentGame!==game||current()!==f||button.getAttribute("aria-expanded")!=="true")return;
      const rec=records(f,game).find(b=>b.id===id);
      if(rec)body.innerHTML=readout(rec,f,p);
      else body.textContent="本步缺少这项盟约的状态或规则说明。";
      revealInDetail(body);
    };
  }
  return Object.freeze({render,onCard,summary:f=>draw(by("ban-overlay"),f,true)});
})();
