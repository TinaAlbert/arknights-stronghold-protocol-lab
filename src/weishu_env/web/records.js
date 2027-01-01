/* Fixed evidence folders and saved branches are resolved on the server, never by a browser path. */
"use strict";
(() => {
  const groupName={models:"模型对局",saved:"保存的对照"};
  const size=8;
  const panel=by("records-panel");
  const clear=by("clear-model-filter");
  let selection=null,limited=false,legacy=false;
  let all=[],filteredRecords=[],start=0,skipped=0,request=0;
  const normal=s=>s.trim().toLowerCase().replaceAll("缪尔赛斯","缪尔赛思").replace(/[“”「」]/g,"");
  const kind=item=>groupName[item.group]||"本机记录";
  const short=digest=>digest?digest.slice(0,10)+"…"+digest.slice(-4):"未记录";
  by("records-search").placeholder="开局、地图、种子或权重与规则摘要";
  function identity(item){
    if(item.group!=="models")return "";
    const text="权重 "+short(item.weightsSha256)+" · 规则 "+short(item.rulesVersion);
    const full="权重 "+(item.weightsSha256||"未记录")+"\n规则 "+(item.rulesVersion||"未记录");
    return '<small class="record-identity" title="'+esc(full)+'">'+esc(text)+'</small>';
  }
  function conflicts(field){
    const seen=new Map();
    return filteredRecords.some(item=>{
      if(item.group!=="models"||!item[field])return false;
      const key=item.runId+"@"+item.update;
      if(seen.has(key))return item[field]!==seen.get(key);
      seen.set(key,item[field]);
      return false;
    });
  }
  function drawRecords(page=0){
    const count=filteredRecords.length, pages=Math.max(1,Math.ceil(count/size));
    start=Math.max(0,Math.min(page,pages-1));
    const rows=filteredRecords.slice(start*size,start*size+size);
    by("record-count").textContent="找到 "+count+" 条";
    by("records-page").textContent=(start+1)+" / "+pages;
    by("records-prev").disabled=start===0;
    by("records-next").disabled=start+1>=pages;
    const different=[conflicts("weightsSha256")&&"权重",conflicts("rulesVersion")&&"规则"].filter(Boolean);
    by("records-note").textContent=[
      different.length?"同一实验的同一更新步存在不同"+different.join("和")+"，请按摘要区分。":"",
      skipped?"已跳过 "+skipped+" 条缺少材料或校验异常的记录。":"",
      limited?"已达到模型记录读取上限，可能还有匹配的对局。":"",
      legacy?"旧服务仅能筛选已列出的记录，重启查看器后可按完整摘要检索。":""
    ].filter(Boolean).join(" ");
    by("records-list").innerHTML=rows.map((item,i)=>{
      const result=item.win===true?"胜利":item.win===false?"落败":"片段";
      return '<button data-record="'+i+'"><div><b>'+esc(item.title||item.opening)+'</b><span>'+esc(kind(item))+'</span>'+
        '<small>'+esc(item.detail||item.opening)+'</small>'+identity(item)+'</div><div><b class="'+(item.win===true?"won":"")+'">'+
        esc(result+" · "+item.steps+" 步")+'</b><small>'+esc(modeLabel(item.mode)+" · 种子 "+item.seed)+
        '</small></div>'+icon("arrow")+'</button>';
    }).join("")||'<p class="empty">'+(by("records-group").value==="models"?
      legacy&&(selection?.weights||selection?.rules)?"旧服务无法核实指定的权重或规则摘要。":
      selection?"本次检索范围内没有匹配的模型对局。训练指标和对局需要分别保存。":"暂无匹配的模型对局。保存模型评估记录后可在这里回放。":
      all.length?"未匹配到记录，试试其他开局或种子。":"暂无可打开的记录。可在此前操作旁保存一组分支。")+'</p>';
    by("records-list").scrollTop=0;
  }
  function filterRecords(){
    const group=by("records-group").value, terms=normal(by("records-search").value).split(/\s+/);
    filteredRecords=all.filter(r=>{
      if(group && group!==r.group)return false;
      if(selection&&(r.group!=="models"||r.runId!==selection.run||
        (selection.update!=null&&String(r.update)!==selection.update)||
        (selection.weights&&r.weightsSha256!==selection.weights)||
        (selection.rules&&r.rulesVersion!==selection.rules)))return false;
      const text=normal([r.title,r.detail,kind(r),r.opening,r.seed,modeLabel(r.mode),
        r.runId,r.update,r.modelVersion,r.weightsSha256,r.rulesVersion,
        r.win===true?"胜利":r.win===false?"落败":"片段"].join(" "));
      return terms.every(t=>text.includes(t));
    });
    drawRecords();
  }
  async function loadRecords(group,experiment){
    const token=++request;
    selection=experiment;legacy=false;
    clear.hidden=!selection;
    clear.textContent=selection&&!selection.invalid?[
      "实验 "+selection.run,selection.update!=null&&"更新 "+selection.update,
      selection.weights&&"权重 "+short(selection.weights),selection.rules&&"规则 "+short(selection.rules)
    ].filter(Boolean).join(" · ")+"　×":"清除筛选　×";
    clear.setAttribute("aria-label","清除模型对局筛选");
    by("record-count").textContent="正在核对记录索引…";
    by("records-list").replaceChildren();
    by("records-note").textContent=by("records-page").textContent="";
    by("records-group").disabled=by("records-prev").disabled=by("records-next").disabled=true;
    all=filteredRecords=[];
    by("records-search").disabled=true;
    try{
      if(selection?.invalid)throw Error("模型对局链接的筛选参数无效，请清除筛选。");
      let response;
      if(selection){
        try{response=await api("/api/records?"+new URLSearchParams(selection))}
        catch(err){
          if(token!==request||!panel.open)return;
          // Older viewers reject more than two query fields before routing the request.
          if(err.status!==404&&!(err.status===400&&Object.keys(selection).length>2))throw err;
          legacy=true;
        }
      }
      if(!response)response=await api("/api/records");
      if(token!==request||!panel.open)return;
      all=response.rows;
      skipped=response.skipped;
      limited=!!response.modelsLimited;
      const groups=Object.entries(groupName).map(([id,name])=>[id,name,all.filter(r=>r.group===id).length]);
      fillSelect("records-group",selection?[["","全部来源"],...Object.entries(groupName)]:
        [["","全部来源 ("+all.length+")"],...groups.filter(r=>r[2]||r[0]===group||r[0]==="models").map(([id,name,n])=>[id,name+" ("+n+")"])],group);
      by("records-group").disabled=by("records-search").disabled=false;
      filterRecords();
    }catch(err){
      if(token!==request||!panel.open)return;
      by("record-count").textContent="读取失败";by("records-note").textContent=err.message;
    }
  }
  async function openRecords(group="",opening="",experiment=null){
    if(!game||busy||panel.open)return;
    stop();
    by("records-search").value=opening;
    panel.showModal();
    await loadRecords(group,experiment);
  };
  by("records").onclick=()=>openRecords();
  const route=new URLSearchParams(location.hash.slice(1));
  const selectedGroup=route.get("records");
  if(selectedGroup==="models"){
    const names=["run","update","weights","rules"].filter(name=>route.has(name));
    const query=Object.fromEntries(names.map(name=>[name,route.get(name)]));
    const invalid=names.some(name=>route.getAll(name).length!==1)||
      !query.run||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(query.run)||
      query.run.includes("..")||query.run.endsWith(".")||/^(CON|NUL|AUX|PRN|COM[1-9]|LPT[1-9])($|\.)/i.test(query.run)||
      (query.update!=null&&(!/^(0|[1-9][0-9]{0,15})$/.test(query.update)||!Number.isSafeInteger(Number(query.update))))||
      [query.weights,query.rules].some(value=>value!=null&&!/^[a-f0-9]{64}$/.test(value));
    window.reviewRecords=()=>openRecords("models","",!names.length?null:invalid?{invalid:true}:query);
  }else if(["saved","all"].includes(selectedGroup)){
    window.reviewRecords=()=>openRecords(selectedGroup==="all"?"":selectedGroup,(route.get("opening")||"").slice(0,60));
  }
  by("records-prev").onclick=()=>drawRecords(start-1);
  by("records-next").onclick=()=>drawRecords(start+1);
  async function resetFilter(group){
    clearRoute();
    await loadRecords(group,null);
    if(panel.open)by("records-search").focus();
  }
  clear.onclick=()=>resetFilter("models");
  by("records-group").onchange=()=>selection?resetFilter(by("records-group").value):filterRecords();
  by("records-search").oninput=filterRecords;
  by("records-list").onclick=async e=>{
    const button=e.target.closest("[data-record]");
    if(!button||busy)return;
    const item=filteredRecords[start*size+Number(button.dataset.record)];
    locked(true);
    panel.inert=true;
    by("records-note").textContent="正在核对规则、引擎和原始回执…";
    try{
      const state=await api("/api/open",{id:item.id});
      let pair=null;
      if(state.branch?.restored){
        const base=await api("/api/state?id="+encodeURIComponent(state.branch.baseId));
        pair=[base,state];
      }
      compare=pair;
      savedPath=pair?"已从本机记录库恢复":"";
      setGame(state,pair?state.branch.index+1:0,true);
      panel.close();
      window.scrollTo(0,0);
      notice(pair?"已恢复这组分支，点击操作树节点切换。":"已复核 "+state.bandName+" · "+state.steps+" 步。按 End 查看记录末尾。");
    }catch(err){
      by("records-note").textContent=err.message||"载入失败，当前记录已保留。";
      if(!panel.open)notice(by("records-note").textContent,true);
    }finally{panel.inert=false;locked(false)}
  };
})();
