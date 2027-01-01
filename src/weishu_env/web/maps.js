"use strict";
// Only the local viewer loads the atlas. A reference picture is never a game frame.
window.MapAtlas=(()=>{
  const hints={"01":"三箱折角","02":"双岛回廊","03":"双排射击台","04":"感染双道","05":"高台折返",
    "06":"泥沼斜台","09":"草地环台","10":"高台纵列","11":"错层双廊","12":"加速折道"};
  const palette={path:"#cab497",floor:"#8a7b70",ground:"#d89454",blocked:"#3b404b",high:"#6ac0ee",
    infection:"#d974d7",mire:"#3eb7c3",grass:"#77ba6e",speedup:"#63dced",spawn:"#ff776c",
    goal:"#76b8fa",platform:"#48cfbe",crate:"#6cad9e",mound:"#a0876b",waterPlatform:"#90cef6"};
  const pic='<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.75"/><path d="m4 18 5-4 3 2 4-5 5 5"/></svg>';
  const plans=[null,null], triggers=["choose-map","prep-map"];
  const catalogs=new Map(), pending=new Map();
  let currentField=null,inline=null;
  const lookup=(id,key)=>catalogs.get(key)?.find(row=>row.id===id);
  const allowed=(id,mode,key)=>!id||(/^act3autochess_m\d\d$/.test(id)&&Object.hasOwn(hints,id.slice(-2))&&
    ((!key&&!catalogs.has(key))||!!lookup(id,key)?.modes.includes(mode)));
  const label=id=>Array.isArray(id)&&id.length?"地图池 · "+id.length+" 张":
    !id?"随机地图":/^act3autochess_m\d\d$/.test(id)?"地图 #"+id.slice(-2):"未识别地图";
  const title=row=>"#"+row.number+" "+(hints[row.number]||row.name);
  const shotURL=row=>"/maps/"+row.number+".png?v="+row.imageVersion;
  const hasImage=row=>!!row.imageVersion;

  function render(plan,isDraft=false){
    const slot=isDraft?1:0, button=by(triggers[slot]);
    const catalog=catalogs.get(plan?.ruleVersion);
    plans[slot]=plan?{ruleVersion:plan.ruleVersion,mode:plan.mode,mapId:plan.mapId||"",mapPool:plan.mapPool?.slice()}:null;
    if(!button)return;
    if(plan?.ruleVersion&&!catalog)init(plan.ruleVersion).catch(()=>{});
    button.hidden=!catalog?.some(row=>row.modes.includes(plan?.mode));
    if(button.hidden)return;
    const pool=plan.mapPool, text=label(pool||plan.mapId);
    button.innerHTML=icon(pool?"shuffle":"map",16)+"<span>"+esc(text)+"</span>";
    button.title=pool?"在 "+pool.map(id=>"#"+id.slice(-2)).join("、")+" 中等概率抽取":"选择下一局地图";
    button.setAttribute("aria-label","选择下一局地图，"+text+(pool?"，"+button.title:""));
    button.setAttribute("aria-haspopup","dialog");
    button.onclick=()=>choose(slot);
  }
  function frame(f){
    currentField=f?{id:f.map,field:f.deploy_field}:null;
    const key=game?.baseRuleVersion;
    if(key&&!catalogs.has(key))init(key).catch(()=>{});
    const button=by("map-shot"), row=lookup(f?.map,key);
    if(!button)return;
    if(inline){
      if(inline.map===f?.map&&inline.field===f?.deploy_field&&inline.run===game.id)inline.render(f);
      else inline.close(false);
    }
    button.hidden=!row||!["normal","bossL","bossR"].includes(f?.deploy_field);
    if(button.hidden)return;
    const picture=hasImage(row);
    const text="查看 "+title(row)+(picture?" 的普通场参考截图":" 的普通场布局");
    if(button.title!==text){
      button.innerHTML=(picture?pic:icon("map",15))+(picture?"截图":"布局");
      button.title=text;
      button.removeAttribute("aria-haspopup");
      button.setAttribute("aria-expanded",String(!!inline));
      button.setAttribute("aria-label",text);
    }
    button.onclick=()=>inline?inline.close(true):showReference(row,f,button);
  }
  // Native modal stacking keeps the underlying setup dialog, focus and scroll position.
  function modal(id,invoker,heading){
    if(by(id))return null;
    stop();
    const dlg=document.createElement("dialog");
    dlg.id=id;
    dlg.setAttribute("aria-labelledby",id+"-title");
    dlg.innerHTML='<header class="atlas-head"><h2 id="'+id+'-title">'+heading+'</h2>'+
      '<button type="button" class="atlas-close" aria-label="关闭">'+icon("close",21)+'</button></header>';
    dlg.querySelector(".atlas-close").onclick=()=>dlg.close();
    dlg.addEventListener("keydown",e=>{
      if(e.key==="Escape"&&!e.isComposing){e.preventDefault();e.stopPropagation();dlg.close()}
    });
    dlg.addEventListener("click",e=>{
      if(e.target!==dlg)return;
      const box=dlg.getBoundingClientRect();
      if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)dlg.close();
    });
    dlg.addEventListener("close",()=>{
      dlg.remove();
      if(invoker.isConnected&&!invoker.hidden)invoker.focus({preventScroll:true});
    },{once:true});
    document.body.append(dlg);
    return dlg;
  }

  function schematic(row){
    const cells=row.preview?.flat();
    if(cells?.length!==44)return '<span class="atlas-generic" aria-hidden="true">'+icon("map",36)+'</span>';
    const terrain=window.TerrainUI?.thumbnail?.(row);
    if(terrain)return terrain;
    const tiles=cells.map((kind,i)=>{
      const color=Object.hasOwn(palette,kind)?palette[kind]:"#4b5667";
      return '<rect x="'+(i%11*20)+'" y="'+(Math.floor(i/11)*20)+'" width="18" height="18" rx="2" fill="'+color+'"/>';
    }).join("");
    return '<svg class="atlas-diagram" viewBox="0 0 218 78" aria-label="普通场地形示意" role="img">'+tiles+'</svg>';
  }
  function illustration(row){
    return hasImage(row)?'<img src="'+shotURL(row)+'" alt="" decoding="async">':schematic(row);
  }
  function choose(slot){
    inline?.close(false);
    const plan=plans[slot], invoker=by(triggers[slot]);
    const catalog=catalogs.get(plan?.ruleVersion);
    if(!plan||!catalog||!invoker)return;
    const rows=catalog.filter(row=>row.modes.includes(plan.mode));
    if(!rows.length)return;
    const dlg=modal("atlas-picker",invoker,icon("map",21)+"选择开局地图");
    if(!dlg)return;
    dlg.classList.toggle("atlas-single",rows.length===1);
    const isDraft=slot===1, selected=new Set(plan.mapPool||(plan.mapId?[plan.mapId]:[]));
    const status=rows.length===1?"当前难度仅开放 #"+rows[0].number:"共 "+rows.length+" 张地图";
    const marked='<span class="atlas-tick" aria-hidden="true">'+icon("check",16)+'</span>';
    const cards=rows.map(row=>{
      const id=row.id, name=title(row);
      return '<div class="atlas-card"><button type="button" data-map-id="'+id+'" aria-pressed="false" aria-label="选择 '+esc(name)+'">'+
        '<span class="atlas-thumb">'+illustration(row)+'</span><span class="atlas-caption"><b>#'+row.number+'</b>'+
        '<span>'+esc(hints[row.number]||row.name)+'</span></span>'+marked+'</button>'+
        (rows.length>1?'<button type="button" class="atlas-only" data-only-map="'+id+'" aria-label="只选 '+esc(name)+'">仅此</button>':"")+
        '<button class="atlas-expand" data-map-preview="'+row.number+'" type="button" aria-haspopup="dialog" title="放大查看" aria-label="放大查看 '+esc(name)+'">'+icon("find",16)+'</button></div>';
    }).join("");
    const choice='<div class="atlas-actions"><button type="button" class="atlas-random" data-map-id="" aria-pressed="false">'+
      icon("shuffle",20)+'<b>随机地图</b><span>按难度抽取</span>'+marked+'</button>'+
      (rows.length>1?'<button type="button" class="atlas-all" title="从所有可用地图中等概率抽取">全选</button>':"")+'</div>';
    dlg.querySelector("h2").insertAdjacentHTML("afterend",'<span class="atlas-mode">'+esc(modeLabel(plan.mode))+' · '+status+'</span>');
    const all=rows.length===1&&catalog.length>1?catalog[0].modes.filter(mode=>catalog.every(row=>row.modes.includes(mode))):[];
    const note=all.length?"切换到"+modeLabel(all[0])+" 可选全部 "+catalog.length+" 张。":
      "单选固定地图，多选等概率抽取。";
    dlg.insertAdjacentHTML("beforeend",'<div class="atlas-scroll">'+choice+
      '<div class="atlas-cards">'+cards+'</div></div>'+
      '<div class="atlas-note"><div class="atlas-status" role="status" aria-live="polite"></div>'+
      '<button type="button" class="atlas-apply primary">'+icon("check",17)+(isDraft?"确定":"用于下局")+'</button></div>');
    const options=[...dlg.querySelectorAll("[data-map-id]")];
    const apply=dlg.querySelector(".atlas-apply"),selectAll=dlg.querySelector(".atlas-all");
    const refresh=()=>{
      for(const option of options){
        const id=option.dataset.mapId;
        option.setAttribute("aria-pressed",String(id?selected.has(id):!selected.size));
      }
      if(selectAll)selectAll.disabled=selected.size===rows.length;
      const ids=[...selected].sort(), count=ids.length;
      const summary=!count?"按难度随机":count===1?"固定 "+title(lookup(ids[0],plan.ruleVersion)):"选中 "+count+" 张 · 每张 1/"+count;
      const detail=all.length||!count?note:count===1?"继续点选可加入更多地图。":"每局从所选地图中抽取一张。";
      dlg.querySelector(".atlas-status").innerHTML='<b>'+esc(summary)+'</b><span>'+esc(detail)+'</span>';
    };
    apply.onclick=()=>{
      window.setupDesk.chooseMap([...selected].sort(),isDraft);
      dlg.close();
    };
    if(selectAll)selectAll.onclick=()=>{
      for(const row of rows)selected.add(row.id);
      refresh();apply.focus();
    };
    for(const button of options){
      button.onclick=()=>{
        const id=button.dataset.mapId;
        if(!id)selected.clear();
        else if(selected.has(id))selected.delete(id);
        else selected.add(id);
        refresh();
      };
    }
    rows.forEach((row,index)=>{
      const button=dlg.querySelector('[data-map-preview="'+row.number+'"]');
      button.onclick=()=>preview(row,"normal",button,true);
      const only=dlg.querySelector('[data-only-map="'+row.id+'"]');
      if(only)only.onclick=()=>{
        selected.clear();selected.add(row.id);refresh();
        options[index+1].focus({preventScroll:true});
      };
      const img=options[index+1].querySelector("img");
      if(img)img.onerror=()=>{delete row.imageVersion;img.parentElement.innerHTML=schematic(row)};
    });
    dlg.addEventListener("keydown",e=>{
      if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();apply.click();return}
      const i=options.indexOf(e.target);
      if(i<0||e.ctrlKey||e.metaKey||e.altKey)return;
      const grid=dlg.querySelector(".atlas-cards");
      const columns=getComputedStyle(grid).gridTemplateColumns.split(" ").length;
      const position={ArrowRight:i+1,ArrowLeft:i-1,ArrowUp:i-columns,
        ArrowDown:i===0?1:i+columns,Home:0,End:options.length-1};
      if(!Object.hasOwn(position,e.key))return;
      e.preventDefault();
      options[Math.min(options.length-1,Math.max(0,position[e.key]))].focus();
    });
    refresh();
    dlg.showModal();
    (options.find(item=>item.getAttribute("aria-pressed")==="true")||options[0]).focus();
  }
  // Normal-field references use two measured camera settings. A supplied image
  // without matching calibration remains viewable without projecting positions.
  const cameras={
    wide:{axis:5.5,pitch:[65.2,67.6,70.1,73.1],center:[190,240,293,351]},
    close:{axis:5,pitch:[81.2,84.5,87.8,91.8],center:[235,300,368,440]}
  };
  function markers(f,row){
    const lens=cameras[row.referenceGrid];
    if(f.deploy_field!=="normal"||!lens)return "";
    return (f.board||[]).map((p,i)=>{
      if(!Number.isInteger(p.row)||p.row<9||p.row>12||!Number.isInteger(p.col)||p.col<2||p.col>10)return "";
      const r=12-p.row,pitch=lens.pitch[r];
      const tile=f.terrain?.find(t=>t.row===p.row&&t.col===p.col);
      const raised=tile?.kind==="high"||tile?.device==="platform";
      const x=(640+(p.col-lens.axis)*pitch)/12.8,y=(lens.center[r]-(raised ? .21 : 0)*pitch)/7.2;
      const name=p.name+" · "+facingLabel(f.deploy_field,p.dir)+" · ("+p.row+", "+p.col+")";
      const face=PortraitView.picture(p.base_id||p.id,false,false,"atlas-avatar");
      return '<button type="button" data-reference-index="'+i+'" class="atlas-actor" title="'+esc(name)+'" aria-label="查看 '+esc(name)+'"'+
        ' style="left:'+x+'%;top:'+y+'%;width:'+pitch*.065+'%;--accent:'+(p.golden?"#ffdd86":"#b8fff0")+'">'+
        '<span>'+esc(p.name.slice(0,1))+'</span>'+face+
        '<i aria-hidden="true">'+({UP:"▲",DOWN:"▼",LEFT:"◀",RIGHT:"▶"}[p.dir]||"")+'</i></button>';
    }).join("");
  }
  function showReference(row,f,invoker){
    const host=by("board")?.closest(".scene-platform");
    if(!host){preview(row,f.deploy_field,invoker);return}
    if(by("atlas-reference"))return;
    stop();
    const panel=document.createElement("section");
    panel.id="atlas-reference";
    panel.className="atlas-inline";
    panel.setAttribute("aria-label",title(row)+" 对照");
    panel.innerHTML='<div class="atlas-note"><span></span>'+
      '<button class="atlas-align" type="button" aria-pressed="false" hidden>'+icon("grid",15)+'站位对照</button>'+
      '<button class="atlas-zoom" type="button" aria-pressed="false">'+icon("find",16)+'放大</button>'+
      '<button class="atlas-close" type="button" aria-label="返回战场">'+icon("close",19)+'</button></div>'+
      '<div class="atlas-stage"></div>';
    const status=panel.querySelector(".atlas-note span"),stage=panel.querySelector(".atlas-stage");
    const zoom=panel.querySelector(".atlas-zoom"),toggle=panel.querySelector(".atlas-align"),back=panel.querySelector(".atlas-close");
    const lifetime=new AbortController(),options={capture:true,signal:lifetime.signal};
    function close(focus){
      lifetime.abort();inline=null;panel.remove();
      invoker.setAttribute("aria-expanded","false");
      invoker.removeAttribute("aria-controls");
      if(focus)invoker.focus({preventScroll:true});
    }
    host.append(panel);
    invoker.setAttribute("aria-expanded","true");
    invoker.setAttribute("aria-controls",panel.id);
    back.onclick=()=>close(true);
    document.addEventListener("keydown",e=>{
      if(e.key!=="Escape"||e.isComposing||document.querySelector("dialog:modal"))return;
      e.preventDefault();e.stopPropagation();close(true);
    },options);
    document.addEventListener("click",e=>{
      if(e.target.closest("#legend,#choose-map,#setup,#openings,#agent-open"))close(false);
    },options);
    const normal=f.deploy_field==="normal";
    const prefix=normal?"":FIELD[f.deploy_field]+" · ";
    let positions=null;
    const render=frame=>{
      if(!positions)return;
      positions.innerHTML=markers(frame,row);
      toggle.hidden=!positions.childElementCount;
    };
    inline={close,render,map:f.map,field:f.deploy_field,run:game.id};
    function layout(){
      delete row.imageVersion;positions=null;
      const legend=[...new Set(row.preview?.flat())].filter(k=>Object.hasOwn(palette,k)).map(k=>
        '<span><i style="background:'+palette[k]+'"></i>'+esc(DEVICE[k]||TYPE[k])+'</span>').join("");
      stage.innerHTML=schematic(row)+'<div class="atlas-legend">'+legend+'</div>';
      status.textContent=prefix+(legend?"普通场布局 · 未配置截图":"未配置场地资料");
      zoom.hidden=toggle.hidden=true;
      panel.classList.add("atlas-empty");
      frame(f);
    }
    if(hasImage(row)){
      status.textContent=prefix+"普通场参考截图";
      stage.innerHTML='<div class="atlas-photo"><img alt="'+esc(title(row))+' 的普通场参考截图"><div class="atlas-positions" hidden></div></div>';
      const img=stage.querySelector("img");
      img.onerror=()=>{if(panel.isConnected)layout()};
      img.src=shotURL(row);
      positions=stage.querySelector(".atlas-positions");
      render(f);
      toggle.onclick=()=>{
        positions.hidden=!positions.hidden;
        toggle.setAttribute("aria-pressed",String(!positions.hidden));
      };
      positions.onclick=e=>{
        const marker=e.target.closest("[data-reference-index]");
        if(!marker)return;
        const actor=by("board").querySelector('.unit[data-index="'+marker.dataset.referenceIndex+'"]');
        if(!actor)return;
        close(false);actor.focus({preventScroll:true});actor.click();
      };
      img.onclick=zoom.onclick=()=>{
        const on=stage.classList.toggle("atlas-magnified");
        stage.tabIndex=on?0:-1;
        zoom.innerHTML=icon(on?"reset":"find",15)+(on?"还原":"放大");
        zoom.setAttribute("aria-pressed",String(on));
        stage.scrollTo((stage.scrollWidth-stage.clientWidth)/2,(stage.scrollHeight-stage.clientHeight)*.42);
      };
    }else layout();
    (toggle.hidden?back:toggle).focus({preventScroll:true});
  }
  function preview(row,field,invoker,fromPicker=false){
    const dlg=modal("atlas-reference",invoker,pic+esc(title(row)));
    if(!dlg)return;
    const footer=field==="normal"?"普通场参考截图，与本次模拟进度无关。":
      "当前为"+FIELD[field]+"。截图展示普通场，出入口和布局可能不同。";
    dlg.insertAdjacentHTML("beforeend",'<div class="atlas-stage">'+illustration(row)+'</div>'+
      '<div class="atlas-note"><span>'+esc(footer)+'</span><button class="atlas-zoom" type="button" aria-pressed="false">'+icon("find",16)+'放大</button></div>');
    const stage=dlg.querySelector(".atlas-stage"), zoom=dlg.querySelector(".atlas-zoom");
    const img=stage.querySelector("img");
    function noShot(){
      delete row.imageVersion;
      stage.innerHTML=schematic(row);
      const kinds=new Set(row.preview?.flat());
      if(kinds.size){
        const legend=[...kinds].filter(k=>Object.hasOwn(palette,k)).map(k=>
          '<span><svg width="10" height="10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="'+palette[k]+'"/></svg>'+
          esc(DEVICE[k]||TYPE[k])+'</span>').join("");
        stage.insertAdjacentHTML("beforeend",'<div class="atlas-legend">'+legend+'</div>');
      }
      dlg.querySelector(".atlas-note span").textContent="未配置本图截图。"+
        (kinds.size?(field!=="normal"?"当前为"+FIELD[field]+"，这里仅展示普通场地形。":"这里显示普通场的地形示意。"):"当前规则暂缺地形资料。");
      zoom.hidden=true;
      dlg.classList.add("atlas-empty");
      if(currentField?.id===row.id)frame({map:row.id,deploy_field:currentField.field});
    }
    if(img){
      img.alt=title(row)+" 的普通场参考截图";
      img.onerror=noShot;
      img.onclick=zoom.onclick=()=>{
        const on=stage.classList.toggle("atlas-magnified");
        stage.tabIndex=on?0:-1;
        stage.setAttribute("aria-label","放大后可拖动滚动条或使用方向键平移");
        zoom.innerHTML=icon(on?"reset":"find",16)+(on?"适应窗口":"放大");
        zoom.setAttribute("aria-pressed",String(on));
        stage.scrollTo((stage.scrollWidth-stage.clientWidth)/2,(stage.scrollHeight-stage.clientHeight)/2);
      };
    }else noShot();
    if(fromPicker)dlg.querySelector(".atlas-close").setAttribute("aria-label","返回选图");
    dlg.showModal();
  }
  async function load(key){
    const result=await api("/api/maps"+RuleVersions.suffix(key));
    if(!Array.isArray(result.maps))throw Error("未能读取该版本的地图。");
    const catalog=result.maps.filter(row=>row&&typeof row.number==="string"&&Object.hasOwn(hints,row.number)&&
      row.id==="act3autochess_m"+row.number&&Array.isArray(row.modes));
    if(Array.isArray(result.images)&&/^[a-f0-9]{16}$/.test(result.version)){
      for(const row of catalog)if(result.images.includes(row.number))row.imageVersion=result.version;
    }
    catalogs.set(key,catalog);
    plans.forEach((plan,i)=>{if(plan&&plan.ruleVersion===key)render(plan,i===1)});
    if(currentField&&game?.baseRuleVersion===key)frame(current());
  }
  function init(key){
    if(catalogs.has(key))return Promise.resolve();
    if(!pending.has(key))pending.set(key,load(key).catch(err=>{
      if(key)throw err; // Existing replays can still run without the optional default atlas.
    }).finally(()=>pending.delete(key)));
    return pending.get(key);
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>init(),{once:true});
  else init();
  return {init,render,frame,allowed,label};
})();
