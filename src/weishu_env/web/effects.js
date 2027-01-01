"use strict";

// Static catalog text is separated from the runnable choices and per-frame observations.
// Conditional text remains literal. No raw tags from a table are interpreted as HTML.
const EffectText=(()=>{
  const find=(rows,key)=>rows.find(row=>row.id===key);
  // A public catalog contains templates, not a per-instance event counter.
  // Keep concrete values (including zero). A shop balance, free rolls left or
  // income this round cannot stand in for refreshes, recruits or spending.
  function displayText(raw){
    return String(raw??"").replace(/\{@(?:tag|unlock)\}/g,"")
      .replace(/[（(]已(?:获得|刷新|消耗)\{showtag_value_\d+\}(?:名|次|资金)[）)]/g,"")
      .replace(/(【[^】\n]+】)层数\+\{showtag_value_\d+\}/g,"增加$1层数")
      .replace(/获得\{showtag_value_\d+\}次免费刷新/g,"获得免费刷新")
      .split("\n").filter(line=>!/\{(?:showtag_|@|\d+[:}])/.test(line)).join("\n").trim();
  }
  function traits(lines){
    const shown=[...new Set(lines.map(displayText).filter(Boolean))];
    // Some forms publish a combined A/B effect and a separate B fragment.
    // Only suppress the fragment with an identical trigger, gain and cap.
    return shown.filter(line=>{
      const parts=line.match(/^(<[^<>]+>[^【\n]*)(【[^】]+】层数\+\d+[^，\n]*)$/);
      return !parts||!shown.some(other=>other.startsWith(parts[1]+"【")&&other.endsWith("，"+parts[2]));
    });
  }
  function explain(lines){
    const paragraphs=lines.map(displayText).filter(Boolean);
    if(!paragraphs.length)return '<p class="missing-effect">本版规则没有提供效果说明。</p>';
    return '<div class="effect-copy">'+paragraphs.map(text=>'<p>'+esc(text)+'</p>').join("")+
      '</div><button class="link more-effect" aria-expanded="false" hidden>展开全文</button>';
  }
  function size(slot){
    for(const more of slot.querySelectorAll(".more-effect")){
      const copy=more.previousElementSibling;
      if(copy.clientHeight&&more.getAttribute("aria-expanded")!=="true"){
        more.hidden=copy.scrollHeight<=copy.clientHeight+1;
      }
    }
  }
  function toggle(more){
    const expanded=more.getAttribute("aria-expanded")!=="true";
    more.setAttribute("aria-expanded",String(expanded));
    more.textContent=expanded?"收起":"展开全文";
    more.previousElementSibling.classList.toggle("expanded",expanded);
    if(!expanded)more.scrollIntoView({block:"nearest"});
  }
  function skillView(skill,stage="base",implicit=false,interactive=true){
    if(!skill)return '<div class="effect-brief"><p>未提供当前技能的说明。</p></div>';
    const level=type=>{
      const n=skill[type+"Level"];
      return (type==="base"?"基础":"精锐")+(n!=null?" "+n+" 级":"");
    };
    const action=type=>'<button data-stage="'+type+'" aria-pressed="'+(type===stage)+'">'+level(type)+'</button>';
    return '<div class="effect-brief" data-effect="skill"><div class="effect-title">'+
      '<b>'+(implicit?"默认 · ":"")+'S'+(skill.index+1)+" "+esc(skill.name)+'</b>'+
      (interactive?'<div class="stage-switch" role="group" aria-label="查看技能形态">'+action("base")+action("elite")+'</div>':
        '<small>'+level(stage)+'</small>')+'</div>'+explain([skill[stage+"Text"]])+'</div>';
  }
  function moduleView(module,implicit=false){
    if(!module)return '<div class="effect-brief"><p>未提供当前模组的说明。</p></div>';
    const tag=[module.type,module.level!=null?module.level+" 级":null].filter(Boolean).join(" · ");
    const stats=(module.stats||[]).map(name=>'<span>'+esc(name)+'</span>').join("");
    return '<div class="effect-brief mod-brief" data-effect="module">'+
      '<div class="effect-title"><b>'+(implicit?"默认 · ":"")+esc(module.name)+'</b><small>'+esc(tag)+'</small></div>'+
      (stats?'<div class="module-stats">'+stats+'</div>':"")+
      (module.textMode?'<p class="mode-caution">含「'+esc(module.textMode)+'」限定特性，不能据此认定在卫戍中生效。</p>':"")+
      explain(module.texts||[])+'</div>';
  }
  function selectedSkill(op,v,stage){
    const index=v.skill??op.defaultSkill;
    return skillView(op.skills.find(s=>s.index===index),stage,v.skill==null);
  }
  function selectedModule(op,v){
    const mod=v.module??op.defaultModule;
    if(mod==="none")return '<div class="no-module">'+
      (op.modules.length?"精锐形态也不装备模组。":"该干员在本版没有可选模组。")+'</div>';
    return moduleView(find(op.modules,mod),v.module==null);
  }
  function inReplay(op,p){
    const skill=op.skills.find(s=>s.index+1===p.skill&&(!p.skill_name||p.skill_name===s.name));
    const module=p.golden&&p.module_id&&find(op.modules,p.module_id);
    const note=!op.modules.length?"这名干员在本版没有可选模组。":
      !p.golden?"普通形态不启用模组。":p.module_id?"当前模组与图鉴条目不匹配，未显示效果。":"本步未记录生效的模组。";
    return (skill?skillView(skill,p.golden?"elite":"base",false,false):'<p class="note">此帧没有可核对的技能说明。</p>')+
      (module?moduleView(module):'<p class="note">'+note+'</p>');
  }
  function commandInfo(band,catalog,changes=[]){
    const config=changes.find(change=>change.op==="add_band"&&change.band===band.id);
    const base=config?find(catalog.bands,config.template):band;
    const extra=config?.passive&&find(catalog.bands,config.passive);
    const limits=base?.limits;
    const describe=item=>displayText(item?.desc).replace(/^【[^】]+】\s*/,"")||"本版没有提供额外说明。";
    // Fixed templates can override both numbers. Show them once, from the active plan.
    const description=limits?describe(base).replace(/（消耗\d+）/g,"").replace(/（每(?:回合|场模拟)限\d+次）/g,""):describe(base);
    return {band,base,extra,config,description,extraText:extra&&describe(extra),
      cost:config?.cost??limits?.cost,
      quota:limits&&(limits.period==="ROUND_RESET"?"每回合 ":"整局 ")+(config?.uses??limits.uses)+" 次"};
  }
  function command(band,catalog,changes){
    const {base,extra,config,cost,quota,description,extraText}=commandInfo(band,catalog,changes);
    let text=row("初始生命",band.hp)+row("指令",band.command||"常驻效果");
    if(band.disabledModes.includes(by("prep-mode").value))text+=row("可用性","当前难度不可用");
    if(quota)text+=row("费用",cost)+row("次数",quota);
    if(config)text+='<p class="note">开局模板 · '+esc(base.name)+'</p>';
    text+='<p class="command-copy">'+esc(description)+'</p>';
    if(extra)text+='<p class="note">附加常驻效果 · '+esc(extra.name)+'</p><p class="command-copy">'+esc(extraText)+'</p>';
    details(band.name,text);
    by("detail-title").insertAdjacentHTML("afterbegin",PortraitView.picture(band.id));
  }
  function fillTip(tip,{band,catalog,changes,disabled,error}){
    const {base,extra,config,cost,quota,description,extraText}=commandInfo(band,catalog,changes);
    tip.replaceChildren();
    const add=(parent,tag,text)=>{
      const el=document.createElement(tag);
      el.textContent=text;
      parent.append(el);
      return el;
    };
    const title=add(tip,"div","");
    add(title,"b",band.name);
    add(title,"strong",base.command||"常驻效果");
    const facts=[band.hp!=null?"初始生命 "+band.hp:"",quota?"费用 "+cost:"",quota,config?"模板 "+base.name:""].filter(Boolean);
    if(disabled||facts.length){
      const stats=add(tip,"div","");
      if(disabled)add(stats,"em",disabled+" 不可用");
      for(const fact of facts)add(stats,"span",fact);
    }
    add(tip,"p",error||description);
    if(extra){
      add(tip,"strong","附加常驻效果 · "+extra.name+" · "+extra.command);
      add(tip,"p",extraText);
    }
  }
  // Keep one non-interactive preview outside the scrolling grid, inside the active dialog.
  function openingTips(grid,selector,read){
    const dialog=grid.closest("dialog"),tip=document.createElement("div");
    tip.id=grid.id+"-effect";
    tip.className="opening-effect";
    tip.setAttribute("role","tooltip");
    tip.hidden=true;
    (dialog||document.body).append(tip);
    let active,timer;
    function hide(){
      clearTimeout(timer);
      active?.target.removeAttribute("aria-describedby");
      active=null;
      tip.hidden=true;
    }
    function place(){
      let rect=active.target.parentElement.getBoundingClientRect();
      const gap=12, width=document.documentElement.clientWidth, height=window.innerHeight;
      const w=tip.offsetWidth, h=tip.offsetHeight;
      // On short screens the card also includes auxiliary buttons. Protect the focused
      // control itself first if using the whole card leaves no room on either side.
      if(Math.max(rect.top,height-rect.bottom)<h+gap*2&&Math.max(rect.left,width-rect.right)<w+gap*2)
        rect=active.target.getBoundingClientRect();
      let x=(rect.left+rect.right-w)/2, y=rect.top-h-gap;
      if(y<gap){
        if(rect.bottom+h+gap*2<=height)y=rect.bottom+gap;
        else if(rect.right+w+gap*2<=width||rect.left>w+gap*2){
          x=rect.left>w+gap*2?rect.left-w-gap:rect.right+gap;
          y=(rect.top+rect.bottom-h)/2;
        }else if(rect.top<height-rect.bottom)y=rect.bottom+gap;
      }
      tip.style.left=Math.max(gap,Math.min(x,width-w-gap))+"px";
      tip.style.top=Math.max(gap,Math.min(y,height-h-gap))+"px";
    }
    function request(target,keyboard){
      hide();
      const current=active={target,keyboard};
      async function show(){
        const info=await read(target);
        if(active!==current||!target.isConnected||!target.getClientRects().length||!info?.band)return;
        if(!keyboard&&!target.matches(":hover"))return hide();
        fillTip(tip,info);
        tip.hidden=false;
        place();
        target.setAttribute("aria-describedby",tip.id);
      }
      if(keyboard)show();
      else timer=setTimeout(show,220);
    }
    grid.addEventListener("pointerover",e=>{
      const target=e.target.closest(selector);
      if(target&&e.pointerType!=="touch"&&!target.contains(e.relatedTarget))request(target,false);
    });
    grid.addEventListener("pointerout",e=>{
      if(active&&!active.keyboard&&!active.target.contains(e.relatedTarget))hide();
    });
    grid.addEventListener("focusin",e=>{
      if(e.target.matches(selector)&&e.target.matches(":focus-visible"))request(e.target,true);
    });
    grid.addEventListener("focusout",e=>{if(active?.target===e.target)hide()});
    document.addEventListener("pointerdown",hide,true);
    grid.addEventListener("click",hide,true);
    document.addEventListener("keydown",e=>{
      if(e.key!=="Escape"||!active||e.isComposing)return;
      if(!tip.hidden){e.preventDefault();e.stopImmediatePropagation()}
      hide();
    },true);
    document.addEventListener("scroll",()=>{
      if(!active||tip.hidden)return;
      if(active.keyboard&&active.target.matches(":focus-visible"))place();else hide();
    },true);
    window.addEventListener("resize",hide);
    window.addEventListener("blur",hide);
    dialog?.addEventListener("close",hide);
    new MutationObserver(hide).observe(grid,{childList:true});
  }
  return {size,toggle,selectedSkill,selectedModule,inReplay,command,displayText,traits,openingTips};
})();
