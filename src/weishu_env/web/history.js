"use strict";

// Export a snapshot entirely in the browser. Neither a file handle nor a path goes to the API.
window.TreeExport = (() => {
  const formats = {
    json: {suffix:".json", mime:"application/json", label:"JSON", note:"完整文档，适合查看或重新解析。"},
    jsonl: {suffix:".jsonl", mime:"application/x-ndjson", label:"JSON Lines", note:"每行一条记录，依次为元数据、节点和路线。"},
    gzip: {suffix:".json.gz", mime:"application/gzip", label:"压缩 JSON", note:"解压后得到完整的 JSON 文档。"}
  };

  function canCompress() {
    try {
      return !!(new CompressionStream("gzip")).readable && !!Blob.prototype.stream && !!window.Response;
    } catch { return false; }
  }

  function makeBlob(snapshot, key) {
    const type=formats[key].mime;
    if (key==="jsonl") {
      const {nodes, routes, ...meta}=snapshot;
      const lines=[];
      function add(type,data) { lines.push(JSON.stringify({type,data})+"\n"); }
      add("meta",meta);
      for (const node of nodes) add("node",node);
      for (const route of routes) add("route",route);
      return new Blob(lines,{type});
    }
    const source=new Blob([JSON.stringify(snapshot)],{type:formats.json.mime});
    if (key==="json") return source;
    return new Response(source.stream().pipeThrough(new CompressionStream("gzip")),
      {headers:{"Content-Type":type}}).blob();
  }

  function fileStem(value) {
    const base=value.trim().replace(/\.(?:json(?:\.gz)?|jsonl)$/i,"").trim();
    if (!base || /[\\/:*?"<>|\x00-\x1f]|\.$/.test(base) ||
        /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base)) return null;
    return base;
  }

  function defaultName() {
    const now=new Date();
    const local=new Date(now.getTime()-now.getTimezoneOffset()*60000);
    return "卫戍操作树-"+local.toISOString().slice(0,19).replace(/[-:]/g,"").replace("T","-");
  }

  function open(makeDocument) {
    if (document.getElementById("tree-export-panel")) return;
    // Create lazily so global handlers for the built-in dialogs never own this one.
    const panel=document.createElement("dialog");
    panel.id="tree-export-panel";
    panel.setAttribute("aria-labelledby","tree-export-title");
    panel.innerHTML=`
      <div class="modal-head">
        <h2 id="tree-export-title"><svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="5" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M7.5 12c6 0 3-7 9-7M7.5 12c6 0 3 7 9 7"/></svg>导出操作树</h2>
        <button class="close" type="button" aria-label="关闭">×</button>
      </div>
      <p class="tree-export-summary"></p>
      <fieldset>
        <legend>文件格式</legend>
        <div class="tree-export-options">
          <label><input type="radio" name="tree-format" value="json" checked><span>JSON</span></label>
          <label><input type="radio" name="tree-format" value="jsonl"><span>JSON Lines</span></label>
          <label><input type="radio" name="tree-format" value="gzip"><span>压缩 JSON</span></label>
        </div>
      </fieldset>
      <p class="tree-export-note"></p>
      <label for="tree-export-name">文件名</label>
      <div class="tree-export-name">
        <input id="tree-export-name" type="text" autocomplete="off" spellcheck="false" maxlength="72" aria-describedby="tree-export-ext">
        <span id="tree-export-ext"></span>
      </div>
      <p class="tree-export-location"></p>
      <p role="status" aria-live="polite"></p>
      <div class="tree-export-actions">
        <span class="tree-export-size"></span>
        <button type="button" class="ghost" data-download>浏览器下载</button>
        <button type="button" class="primary" data-save>另存为…</button>
      </div>`;
    const $=selector=>panel.querySelector(selector);
    const input=$("#tree-export-name"), save=$("[data-save]"), download=$("[data-download]");
    const fieldset=$("fieldset"), status=$('[role="status"]'), close=$(".close");
    const size=$(".tree-export-size");
    input.value=defaultName();
    if (!canCompress()) $('input[value="gzip"]').parentElement.remove();
    let snapshot, current, blob, preparing=0, writing=false;
    const supportsDownload="download" in document.createElement("a") && !!URL.createObjectURL;
    download.hidden=!supportsDownload;

    function message(text="",level="") {
      status.textContent=text;
      status.dataset.level=level;
    }
    function offerPicker(enabled) {
      save.hidden=!enabled;
      download.className=enabled?"ghost":"primary";
      $(".tree-export-location").textContent=!supportsDownload
        ? (enabled ? "可在另存为窗口中选择文件夹。" : "")
        : enabled ? "另存为可选择文件夹。浏览器下载按下载设置保存。"
        : "此处无法选择文件夹，文件将按浏览器下载设置保存。";
    }
    function controls() {
      input.disabled=fieldset.disabled=close.disabled=writing;
      save.disabled=download.disabled=writing || !blob;
    }
    async function prepare() {
      const version=++preparing;
      const key=$("input:checked").value;
      current=formats[key];
      $("#tree-export-ext").textContent=current.suffix;
      $(".tree-export-note").textContent=current.note;
      blob=null;
      size.textContent="正在整理…";
      controls();
      message();
      try {
        const result=await makeBlob(snapshot,key);
        if (version!==preparing || !panel.open) return;
        blob=result;
        const mb=blob.size/1048576;
        size.textContent=mb>=1 ? mb.toFixed(1)+" MB" : Math.ceil(blob.size/1024)+" KB";
      } catch {
        if (version!==preparing) return;
        size.textContent="";
        message("无法生成此格式，请换一种格式再试。","error");
      }
      controls();
    }
    function filename() {
      const name=fileStem(input.value);
      if (!name) {
        message("请填写有效的文件名，不要包含文件夹路径。","error");
        input.focus();
        return null;
      }
      input.value=name;
      return name+current.suffix;
    }
    save.onclick=async()=>{
      const name=filename();
      if (!name || !blob || writing) return;
      writing=true;
      controls();
      message();
      let file, stream;
      try {
        // Enter the native picker directly in the click gesture, before awaiting any I/O.
        file=await window.showSaveFilePicker({
          suggestedName:name,
          types:[{description:current.label,accept:{[current.mime]:[current.suffix]}}]
        });
        message("正在保存…");
        stream=await file.createWritable();
        await stream.write(blob);
        await stream.close();
        message("已保存 "+file.name,"ok");
      } catch (error) {
        if (stream) {
          try { await stream.abort(); } catch { /* already closed by the browser */ }
        }
        if (!file && error?.name==="AbortError") return;
        if (!file && supportsDownload) {
          offerPicker(false);
          message("未能打开另存为窗口，可选择浏览器下载。","error");
        } else {
          message("保存失败，请检查文件权限和剩余空间。","error");
        }
      } finally {
        writing=false;
        controls();
      }
    };
    download.onclick=()=>{
      const name=filename();
      if (!name || !blob || writing) return;
      const a=document.createElement("a");
      let url;
      try {
        url=URL.createObjectURL(blob);
        a.href=url;
        a.download=name;
        panel.append(a);
        a.click();
        message("已请求下载，请在浏览器下载记录中确认。","ok");
      } catch {
        message("下载受限，请检查浏览器的下载权限。","error");
      } finally {
        a.remove();
        if (url) setTimeout(()=>URL.revokeObjectURL(url),30000);
      }
    };
    close.onclick=()=>panel.close();
    panel.oncancel=e=>{ if (writing) e.preventDefault(); };
    panel.onclose=()=>{
      preparing++;
      snapshot=blob=null;
      panel.remove();
    };
    panel.onclick=e=>{
      if (e.target!==panel || writing) return;
      const r=panel.getBoundingClientRect();
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) panel.close();
    };
    panel.onkeydown=e=>{
      e.stopPropagation();
      if (!e.isComposing && e.key==="Enter" && e.target===input && !e.repeat) {
        e.preventDefault();
        (save.hidden ? download : save).click();
      }
    };
    fieldset.onchange=prepare;
    input.oninput=()=>message();
    document.body.append(panel);
    panel.showModal();
    offerPicker(window.isSecureContext && typeof window.showSaveFilePicker==="function");
    try {
      if (save.hidden && download.hidden) {
        message("当前浏览器未开放文件保存，请在桌面浏览器中打开。","error");
        return;
      }
      snapshot=makeDocument();
      if (!snapshot?.nodes?.length || !Array.isArray(snapshot.routes)) throw Error();
      $(".tree-export-summary").textContent=
        "全部分支 · "+snapshot.nodes.length+" 个节点 · "+snapshot.routes.length+" 条路线";
      prepare();
      input.focus();
      input.select();
    } catch {
      message("暂时无法读取操作树，请回到对局后再试。","error");
    } finally {
      if (!snapshot?.nodes?.length || !Array.isArray(snapshot.routes)) {
        fieldset.disabled=input.disabled=save.disabled=download.disabled=true;
      }
    }
  }

  return Object.freeze({open});
})();

// Each generated continuation is one immutable route. Nodes describe states
// AFTER an incoming edge. A route, not a shared node, owns its next action.
window.ActionTree=(()=>{
  const routes=new Map(), nodes=new Map();
  let active=null,root=null,shown=[],lastToggle=null;
  function clear(){routes.clear();nodes.clear();active=root=lastToggle=null;shown=[]}
  function expose(route,through){
    for(let i=route.seen+1;i<=through;i++){
      const n=route.path[i];
      if(!n.visible){n.visible=true;shown.push(n)}
    }
    route.seen=Math.max(route.seen,through);
  }
  function add(state,parent=null){
    const existing=routes.get(state.id);
    if(existing)return existing;
    const fork=parent?state.branch.index:null;
    const route={id:"r"+routes.size,state,parent,fork,path:[],seen:-1,saved:state.branch?.restored?"已从记录库恢复":""};
    if(parent){
      // An edit can be made at a shared ancestor, even above this route's own fork.
      expose(parent,Math.min(fork+1,parent.state.steps));
      route.path=parent.path.slice(0,fork+1);
    }
    for(let i=route.path.length;i<=state.steps;i++){
      const prev=state.frames[i-1], f=state.frames[i], p=route.path[i-1];
      const action=prev?.nextAction??null;
      const node={id:"n"+nodes.size,parent:p?.id??null,children:[],depth:i,
        label:i?(f.action_label||prev.nextLabel||action?.[0]||"已执行"):"开局",
        kind:action?.[0]||"root",round:prev?.round??f.round,action,route,visible:false};
      if(p)p.children.push(node.id);else root=node.id;
      route.path.push(node);nodes.set(node.id,node);
    }
    routes.set(state.id,route);
    return route;
  }
  function connect(state,base){
    if(!routes.has(state.id)){
      if(!base||!routes.has(base.id))clear();
      const parent=base&&state.branch?.baseId===base.id?(routes.get(base.id)||add(base)):null;
      if(!parent&&routes.size)clear();
      active=add(state,parent);
    }else active=routes.get(state.id);
    savedPath=active.saved;
    compare=active.parent?[active.parent.state,state]:null;
    reflectSave();
  }
  function reflectSave(){
    const button=by("save");if(!button)return;
    button.hidden=!active?.parent||by("records").hidden;
    button.disabled=!!savedPath;
    button.title=savedPath||"将当前分支与其直接来源保存到记录库";
    button.setAttribute("aria-label",savedPath?"当前分支已保存":"保存当前分支对照");
    button.onclick=saveBranch;
    let summary=by("route-summary");
    if(!summary){
      summary=document.createElement("button");summary.type="button";summary.id="route-summary";
      summary.textContent="对照";
      summary.title="比较所有分支结果";summary.setAttribute("aria-label",summary.title);
      summary.setAttribute("aria-haspopup","dialog");summary.onclick=compareRoutes;
      button.after(summary);
    }
    summary.hidden=routes.size<2;
  }
  function markSaved(path){active.saved=savedPath=path;reflectSave()}
  function brief(n,visibleOnly){
    return {id:n.id,parent:n.parent,depth:n.depth,label:n.label,round:n.round,kind:n.kind,
      children:visibleOnly?n.children.filter(id=>nodes.get(id).visible):[...n.children]};
  }
  function snapshot(){
    if(!active)return null;
    if(lastToggle?.node!==active.path[cursor])lastToggle=null;
    expose(active,cursor);
    active.path[cursor].displayed=true;
    return {root,current:active.path[cursor].id,nodes:shown.map(n=>brief(n,true))};
  }
  function visit(route,index,step=false){
    stop();window.CardDock?.close();
    if(route===active)show(index,step);
    else setGame(route.state,index,true,step);
  }
  function jump(id){
    if(busy)return;
    const n=nodes.get(id);if(!n?.visible)return;
    // Keep forward playback on this route when the clicked prefix is shared.
    visit(active.path[n.depth]===n?active:n.route,n.depth);
  }
  // A shop click can undo the adjacent manual toggle. Keep both routes intact:
  // playback, export and imported actions must still describe the actual decisions.
  function freezeOrigin(){
    const node=active?.path[cursor];
    if(node?.kind!=="freeze"||node.action.length!==1)return null;
    const owner=node.route;
    // A shared prefix may have been reached from a different continuation.
    const origin=lastToggle?.node===node?lastToggle.route:
      owner.fork===cursor-1&&!owner.state.branch?.restored?owner.parent:null;
    if(!origin||origin.path[cursor-1]!==active.path[cursor-1])return null;
    const a=origin.state.frames[cursor-1],b=current();
    if(!a.canFreeze||!b.canFreeze||b.done||a.round!==b.round||a.phase!==b.phase||
       typeof a.shop_frozen!=="boolean"||b.shop_frozen!==(!a.shop_frozen)||
       a.funds!==b.funds||a.free_refreshes!==b.free_refreshes||a.shop.length!==b.shop.length)return null;
    // Only unsold slots follow the switch. Never fold a change of stock.
    const same=a.shop.every((p,i)=>{
      const q=b.shop[i];
      return p.slot===q.slot&&p.id===q.id&&p.price===q.price&&p.sold===q.sold&&
        (p.sold?p.frozen===q.frozen:p.frozen===a.shop_frozen&&q.frozen===b.shop_frozen);
    });
    return same?origin:null;
  }
  function reuse(action){
    const toggle=action.length===1&&action[0]==="freeze";
    const back=toggle&&freezeOrigin();
    if(back){
      lastToggle=null;
      visit(back,cursor-1,true);
      return back.state;
    }
    const from=active.path[cursor], key=JSON.stringify(action);
    const child=from.children.map(id=>nodes.get(id)).find(n=>JSON.stringify(n.action)===key);
    if(!child)return null;
    const route=active.path[cursor+1]===child?active:child.route;
    if(toggle)lastToggle={node:child,route:active};
    visit(route,cursor+1,true);return route.state;
  }
  function documentData(){
    const {bands,operatorBook,modes,terrainParameters}=nodes.get(root).route.state;
    return {format:"weishu-action-tree/1",exportedAt:new Date().toISOString(),root,
      current:active.path[cursor].id,activeRoute:active.id,
      catalog:{bands,operatorBook,modes,terrainParameters},
      nodes:Array.from(nodes.values(),n=>{
        const f=n.route.state.frames[n.depth];
        // Each outgoing action belongs to its child, not to a shared parent.
        const {nextAction,nextLabel,actor,...frame}=f;
        const before=n.route.state.frames[n.depth-1];
        return {...brief(n,false),route:n.route.id,visited:!!n.displayed,visible:n.visible,action:n.action,
          actor:n.depth===n.route.fork+1&&n.route.parent?"manual":before?.actor??null,
          actionLabel:before?.nextLabel??null,frame};
      }),
      routes:Array.from(routes.values(),r=>{
        const {id,frames,branch,bands,operatorBook,modes,terrainParameters,...settings}=r.state;
        return {id:r.id,base:r.parent?.id??null,fork:r.parent?r.path[r.fork].id:null,
          tip:r.path.at(-1).id,seenThrough:r.seen,settings};
      })};
  }
  function compareRoutes(){
    if(busy||!active||routes.size<2)return;
    const list=Array.from(routes.values());
    // Compare all continuations, including later edits on both sides.
    let step=0;
    while(list[0].path[step]&&list.every(r=>r.path[step]===list[0].path[step]))step++;
    const rows=list.map(r=>{
      const last=r.state.frames.at(-1),first=r.state.frames[step];
      const label=r.parent?"路线 "+(Number(r.id.slice(1))+1):"初始路线";
      const fork=r.parent?r.fork+1:step;
      const name=r.state.frames[fork-1]?.nextLabel||"记录到此";
      const following=r.state.frames[fork];
      const result=last.result;
      const desc=r.parent?"从路线 "+(Number(r.parent.id.slice(1))+1)+" 分出":"";
      return '<section class="route-card"><h3>'+esc(label)+(r===active?" · 当前":"")+
        '<small>'+esc(desc)+'</small></h3><div>'+esc("第 "+fork+" 步 · "+name)+'</div>'+
        (following?row("操作后资金 / 生命",value(following.funds)+" / "+value(following.lp)):"")+
        (first&&step!==fork?row("共同分歧后的资金 / 生命",value(first.funds)+" / "+value(first.lp)):"")+
        (result?row("结算",verdict(last))+row("累计漏怪 / 首领伤害",value(result.leaks)+" / "+value(result.boss_damage)):
          row("可观察至","第 "+last.round+" 回合 · "+last.index+" 步"))+
        '<button type="button" class="link" data-visit-route="'+r.id+'">查看这条路线</button></section>';
    });
    details("分支结果 · "+list.length+" 条路线",
      '<p class="note">第 '+step+' 步首次分歧。后续操作和随机结果可能不同，单局结果只供复盘。</p>'+rows.join(""));
    for(const el of by("detail-body").querySelectorAll("[data-visit-route]")){
      el.onclick=()=>{
        const route=list.find(r=>r.id===el.dataset.visitRoute);
        by("details").close();
        visit(route,Math.min(route.state.steps,route.parent?route.fork+1:step));
      };
    }
  }
  function download(){
    if(!active||busy)return;
    stop();window.TreeExport.open(documentData);
  }
  return Object.freeze({connect,snapshot,jump,reuse,canUndoFreeze:()=>!!freezeOrigin(),
    owns:state=>!!state&&routes.get(state.id)?.state===state,
    download,markSaved,documentData,routeId:()=>active?.id});
})();

// The searchable list is limited to the active prefix. The diagram uses the
// separate tree of visited positions, including branches the player left.
const ReplayHistory = (() => {
  const recent=by("recent"), open=by("history-open");
  const save=by("save")||document.createElement("button");
  recent.innerHTML=
    '<div class="history-head"><strong id="recent-title">此前操作</strong>'+
      '<button id="history-export" type="button" title="导出操作树" aria-label="导出操作树">'+
        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v13m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>导出</button>'+
      '<button id="history-fork" type="button" hidden>'+icon("fork",15)+'上一分叉</button>'+
      '<button id="history-follow" type="button" title="定位当前操作" aria-label="定位当前操作">'+icon("compass",16)+'</button>'+
    '</div>'+
    '<div class="history-map">'+
      '<div id="recent-scroll" role="group" aria-label="操作树，左右键切换前后步，上下键切换分支，回车跳转">'+
        '<div class="history-bounds"><div id="history-graph">'+
          '<svg aria-hidden="true"><path id="history-edges"/><path id="history-route"/></svg>'+
        '</div></div>'+
      '</div>'+
      '<div id="history-caption"><b></b><span></span></div>'+
    '</div>';
  save.id="save";
  save.type="button";
  save.hidden=true;
  save.title="保存对照";
  save.setAttribute("aria-label","保存对照");
  save.innerHTML=icon("save",15);
  by("history-export").after(save);
  const rail=by("recent-scroll"), graph=by("history-graph"), caption=by("history-caption");
  const fork=by("history-fork"), follow=by("history-follow");
  const tip=document.createElement("div");
  tip.id="history-tip";
  tip.hidden=true;
  tip.setAttribute("role","tooltip");
  document.body.append(tip);
  const back=document.createElement("button");
  back.type="button";
  back.id="history-back";
  back.hidden=true;
  back.innerHTML=icon("undo",14)+"返回刚才";
  open.before(back);
  open.setAttribute("aria-haspopup","dialog");

  const panel=document.createElement("dialog");
  panel.id="history-panel";
  panel.setAttribute("aria-labelledby","history-title");
  panel.innerHTML=
    '<div class="modal-head"><h2 id="history-title">'+icon("activity")+'操作记录</h2>'+
      '<button class="close" type="button" aria-label="关闭操作记录">'+icon("close")+'</button></div>'+
    '<div class="history-tools">'+
      '<label>'+icon("find")+'<input type="search" id="history-search" aria-label="搜索操作记录" placeholder="干员、装备、操作或步数"></label>'+
      '<select id="history-type" aria-label="筛选操作类型"></select>'+
      '<select id="history-round" aria-label="筛选回合"></select></div>'+
    '<div class="history-meta"><span id="history-hits" role="status"></span>'+
      '<button class="link" id="history-reset" type="button">清除筛选</button></div>'+
    '<div id="history-list" tabindex="0" role="region" aria-label="已完成的操作"></div>'+
    '<p>点击记录查看操作后的局面。“改这一步”会回到操作前，由你选择新动作。</p>';
  document.body.append(panel);
  const results=by("history-list"), search=by("history-search"), type=by("history-type"), round=by("history-round");
  const types=[
    ["","全部类型"],["buy","购买"],["equip","换装"],["levelUp","升级"],["end","战斗"],
    ["changes","关键变化"],["move","部署与站位"],["trade","刷新与整理"],["choice","选择与指令"]
  ];
  fillSelect("history-type",types,"");
  const group={
    move:["deploy","move","turn","withdraw","layout"],
    trade:["refresh","freeze","reorder","sell","destroy"],
    choice:["pickBand","pickBondGroup","pickDiy","pickCard","pickCommand","pickReward","pickPersonalChoice","useCommand"]
  };
  const normalize=s=>s.toLowerCase().replaceAll("缪尔赛斯","缪尔赛思").replace(/\s/g,"");
  let session, rows=[], origin=null, saved=null;
  function equipmentChange(before,after){
    // The action label names the incoming item. Include the old one too, even
    // when the new equipment is consumed or two items have the same name.
    const uid=before.nextAction[2];
    if(!Number.isInteger(uid))return "";
    function held(frame){
      const unit=["board","hand","temp"].flatMap(z=>frame[z]||[]).find(p=>p?.uid===uid);
      if(!Array.isArray(unit?.items))return null;
      const names=unit.items.map(item=>typeof item==="string"?item:item?.name);
      return names.every(Boolean)?names.join("、")||"无":null;
    }
    const first=held(before), last=held(after);
    return first&&last&&first!==last?"装备 "+first+" → "+last:"";
  }
  function record(i){
    const before=game.frames[i-1], after=game.frames[i];
    const kind=before.nextAction?.[0], label=after.action_label||before.nextLabel||"已执行操作";
    const gear=kind==="equip"?equipmentChange(before,after):"";
    const changes=(after.changes||[]).join(" · ");
    const info=after.done?verdict(after):kind==="end"&&after.round!==before.round?"进入"+timeName(after):"";
    const detail=[info,gear,changes].filter(Boolean).join(" · ");
    const when=timeName(before);
    return {
      i,when,kind,label,detail,changes,funds:after.funds,edit:!!kind&&before.actionCount>1,
      words:normalize([label,when,KIND[kind]||"",detail,"第"+i+"步"].join(" "))
    };
  }
  function line(r,full){
    const name="第 "+r.i+" 步 · "+r.label;
    const edit=r.edit?"改这一步":"仅此选项";
    const detail=full&&r.detail?"<small>"+esc(r.detail)+"</small>":"";
    const funds=full&&r.funds!=null?'<span class="history-funds" title="操作后资金">'+icon("coin",14)+esc(value(r.funds))+'</span>':"";
    return '<div class="history-line"><button type="button" data-history="'+r.i+'"'+
      (r.i===cursor?' aria-current="step"':"")+' title="'+esc(name)+'" aria-label="查看'+esc(name)+'完成后的局面">'+
      '<b>'+r.i+'</b><span>'+esc(r.label)+detail+'</span>'+funds+'</button>'+
      '<button type="button" data-history-edit="'+r.i+'" '+(r.edit?"":"disabled")+
      ' title="'+edit+'" aria-label="'+edit+' · '+esc(name)+'">'+(full?edit:icon("fork",14))+'</button></div>';
  }
  function grouped(list,full){
    let html="", last=null;
    for(const r of list){
      if(last!==r.when){
        if(last!==null)html+="</div></section>";
        html+='<section class="history-group"><h3>'+esc(r.when)+'</h3><div>';
        last=r.when;
      }
      html+=line(r,full);
    }
    return html+(last===null?"":"</div></section>");
  }
  const coarse=matchMedia("(pointer:coarse)"), reduced=matchMedia("(prefers-reduced-motion:reduce)");
  let tree, drag, hint;
  const dots=new Map();

  // Fit the available space first. Leave one full hit area for each node,
  // with half an area beyond both outermost centres. No recursive walks.
  function layout(snapshot,width,height){
    const {root,current,nodes}=snapshot;
    const all=new Map(nodes.map(n=>[n.id,{...n}]));
    const path=new Set();
    let previousFork=null;
    for(let p=all.get(current);p;p=all.get(p.parent)){
      path.add(p.id);
      if(p.id!==current&&previousFork===null&&p.children.length>1)previousFork=p.id;
    }
    const stack=[root], levels=[], lines=["",""], order=[];
    let lanes=0;
    while(stack.length){
      const n=all.get(stack.pop());
      order.push(n);
      const peers=levels[n.depth]??=[];
      n.index=peers.length;
      peers.push(n);
      for(let i=n.children.length-1;i>=0;i--)stack.push(n.children[i]);
      if(!n.children.length)n.lane=lanes++;
    }
    // The five visible lanes and ten recent moves retain 24 px targets at
    // minimum. Longer games pan naturally without shrinking the dots.
    const xMax=coarse.matches?40:34,yMax=coarse.matches?44:36;
    const dx=Math.max(24,Math.min(xMax,Math.floor(width/Math.min(levels.length,11))));
    const dy=Math.max(24,Math.min(yMax,Math.floor(height/Math.min(lanes,5))));
    for(let i=order.length-1;i>=0;i--){
      const n=order[i];
      if(n.children.length){
        const first=all.get(n.children[0]), last=all.get(n.children.at(-1));
        const preferred=lanes*dy>height&&n.children.find(id=>path.has(id));
        n.lane=preferred?all.get(preferred).lane:(first.lane+last.lane)/2;
      }
      n.x=Math.round(dx*(n.depth+.5));
      n.y=Math.round(dy*(n.lane+.5));
    }
    for(const n of order){
      const parent=all.get(n.parent);
      if(!parent)continue;
      const diff=n.y-parent.y;
      lines[+path.has(n.id)]+="M"+parent.x+" "+parent.y+
        (diff?"c"+dx*.5+" 0 "+dx*.5+" "+diff+" "+dx+" "+diff:"h"+dx);
    }
    return {root,current,all,path,previousFork,levels,lines,dx,dy,width:levels.length*dx,height:lanes*dy};
  }
  function describe(n){
    const at=n.depth?"第 "+n.depth+" 步":"开局";
    const round=n.round>0?"第 "+n.round+" 回合":"";
    const branches=n.children.length>1?n.children.length+" 个分支":"";
    return [at,round,branches].filter(Boolean).join(" · ");
  }

  function hideHint(){
    tip.hidden=true;
    hint=null;
  }
  function placeHint(){
    if(!hint)return;
    const box=hint.getBoundingClientRect(), viewport=rail.getBoundingClientRect();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    if(x<viewport.left||x>viewport.right||y<viewport.top||y>viewport.bottom||
       y<0||y>innerHeight||!hint.isConnected)return hideHint();
    const w=tip.offsetWidth,h=tip.offsetHeight;
    // Never cover a neighbouring branch. Use the gutter outside the graph
    // on desktop, or the space directly above the diagram on a narrow screen.
    let left=x-w/2,top=y-h/2;
    if(viewport.left>=w+18)left=viewport.left-w-10;
    else if(innerWidth-viewport.right>=w+18)left=viewport.right+10;
    else if(viewport.top>=h+16)top=viewport.top-h-8;
    else top=viewport.bottom+8;
    tip.style.left=Math.max(8,Math.min(left,innerWidth-w-8))+"px";
    tip.style.top=Math.max(8,Math.min(top,innerHeight-h-8))+"px";
  }
  function preview(dot){
    const n=tree.all.get(dot.dataset.historyNode);
    if(!n)return;
    hint=dot;
    tip.innerHTML="<small>"+esc(describe(n))+"</small>"+esc(n.label);
    tip.hidden=false;
    placeHint();
  }
  function center(id,animate=true){
    const n=tree?.all.get(id);
    if(!n||!rail.clientWidth)return;
    const parentFork=id===tree.current&&tree.all.get(tree.previousFork);
    const width=rail.clientWidth,height=rail.clientHeight;
    const focusX=parentFork?Math.max((n.x+parentFork.x)/2,n.x-width*.30):n.x;
    const left=focusX-width/2,top=n.y-height/2;
    rail.scrollTo({left,top,behavior:animate&&!reduced.matches?"smooth":"instant"});
  }
  function focusNode(id){
    const dot=dots.get(id);
    if(!dot)return;
    center(id,false);
    dot.focus({preventScroll:true});
    preview(dot);
  }
  function draw(snapshot,reset=false){
    const last=tree;
    const lanes=snapshot.nodes.reduce((n,node)=>n+Number(!node.children.length),0);
    const steps=snapshot.nodes.reduce((depth,node)=>Math.max(depth,node.depth),0);
    const minHeight=Math.min(lanes,5)*24+(rail.offsetWidth<(steps+1)*24?10:0);
    rail.style.minHeight=minHeight+"px";
    const width=rail.offsetWidth-(lanes*24>rail.offsetHeight?10:0);
    const height=rail.offsetHeight-((steps+1)*24>width?10:0);
    tree=layout(snapshot,width,height);
    tree.snapshot=snapshot;
    graph.style.setProperty("--hit-x",tree.dx+"px");
    graph.style.setProperty("--hit-y",tree.dy+"px");
    const {all,current,path,lines,previousFork}=tree;
    const focus=rail.contains(document.activeElement)&&document.activeElement.matches(":focus-visible");
    const changed=reset||current!==last?.current||tree.root!==last?.root;
    if(changed)hideHint();
    graph.style.width=tree.width+"px";
    graph.style.height=tree.height+"px";
    by("history-edges").setAttribute("d",lines[0]);
    by("history-route").setAttribute("d",lines[1]);
    // Preserve existing buttons, including keyboard focus and the panned
    // viewport, when a replay simply adds one more position.
    for(const [id,dot] of dots){
      if(!all.has(id)){dot.remove();dots.delete(id)}
    }
    const fragment=document.createDocumentFragment();
    for(const n of all.values()){
      let dot=dots.get(n.id);
      if(!dot){
        dot=document.createElement("button");
        dot.type="button";
        dot.dataset.historyNode=n.id;
        dots.set(n.id,dot);
        fragment.append(dot);
      }
      const now=n.id===current;
      const cls="history-node"+(path.has(n.id)?" on-route":"")+
        (n.id===tree.root?" is-root":"")+(n.children.length>1?" is-fork":"")+
        (n.kind==="end"?" is-battle":"");
      const name=describe(n)+" · "+n.label;
      if(dot.className!==cls)dot.className=cls;
      if(dot.getAttribute("aria-label")!==name)dot.setAttribute("aria-label",name);
      if(dot.dataset.depth!==String(n.depth))dot.dataset.depth=n.depth;
      if(dot.style.left!==n.x+"px")dot.style.left=n.x+"px";
      if(dot.style.top!==n.y+"px")dot.style.top=n.y+"px";
      if(dot.tabIndex!==(now?0:-1))dot.tabIndex=now?0:-1;
      if(now)dot.setAttribute("aria-current","step");
      else dot.removeAttribute("aria-current");
    }
    graph.append(fragment);
    fork.hidden=previousFork===null;
    if(!fork.hidden)fork.title="回到上一个分叉 · "+describe(all.get(previousFork));
    const n=all.get(current);
    caption.firstElementChild.textContent=n.depth?"第 "+n.depth+" 步":"开局";
    caption.lastElementChild.textContent=n.depth||n.label!=="开局"?n.label:n.round>0?"第 "+n.round+" 回合":"";
    caption.title=describe(n)+" · "+n.label;
    if(changed){
      if(focus)focusNode(current);
      else center(current,!!last&&last.root===tree.root);
    }
  }
  async function visit(id,keyboard){
    if(busy||!tree?.all.has(id))return;
    hideHint();
    stop();
    await window.ActionTree.jump(id);
    if(keyboard&&tree.current===id)focusNode(id);
  }
  by("history-export").onclick=()=>{if(!busy)window.ActionTree.download()};
  fork.onclick=e=>visit(tree.previousFork,e.detail===0);
  follow.onclick=e=>{
    if(!tree)return;
    if(e.detail===0)focusNode(tree.current);
    else center(tree.current);
  };
  rail.onclick=e=>{
    const dot=e.target.closest("[data-history-node]");
    if(dot)visit(dot.dataset.historyNode,e.detail===0);
  };
  rail.onpointerover=e=>{
    if(drag?.moved||e.pointerType==="touch")return;
    const dot=e.target.closest("[data-history-node]");
    if(dot)preview(dot);
  };
  rail.onpointerout=e=>{if(e.target===hint)hideHint()};
  rail.onfocusin=e=>{if(e.target.matches(":focus-visible[data-history-node]"))preview(e.target)};
  rail.onfocusout=hideHint;
  rail.onkeydown=e=>{
    if(!tree||e.ctrlKey||e.altKey||e.metaKey)return;
    const n=tree.all.get(e.target.dataset.historyNode);
    if(!n)return;
    const child=p=>p.children.find(x=>tree.path.has(x))??p.children[0];
    let id;
    switch(e.key){
      case "ArrowLeft": id=n.parent;break;
      case "ArrowRight": id=child(n);break;
      case "ArrowUp":
      case "ArrowDown":{
        const delta=e.key==="ArrowDown"?1:-1;
        // A short alternative may end before the current depth. Look up a
        // level in that case, so both branches remain keyboard-reachable.
        for(let p=n;p;p=tree.all.get(p.parent)){
          const sibling=tree.levels[p.depth][p.index+delta];
          if(sibling){id=sibling.id;break}
        }
        break;
      }
      case "Home": id=tree.root;break;
      case "End":
        id=n.id;
        while(tree.all.get(id).children.length)id=child(tree.all.get(id));
        break;
      case "Escape": hideHint();return;
      default:return;
    }
    e.preventDefault();e.stopPropagation();
    if(id!=null)focusNode(id);
  };

  // Touch and trackpads use native scrolling. Convert vertical wheel motion
  // only on a single horizontal overflow and let the page scroll at its ends.
  rail.addEventListener("wheel",e=>{
    if(e.ctrlKey||e.shiftKey||e.deltaX||rail.scrollHeight>rail.clientHeight)return;
    const max=rail.scrollWidth-rail.clientWidth;
    if(e.deltaY>0?rail.scrollLeft>=max-1:rail.scrollLeft<=0)return;
    e.preventDefault();
    rail.scrollLeft+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?rail.clientWidth:1);
  },{passive:false});
  rail.onpointerdown=e=>{
    if(e.pointerType!=="mouse"||e.button!==0||!e.isPrimary)return;
    if(rail.scrollWidth<=rail.clientWidth&&rail.scrollHeight<=rail.clientHeight)return;
    if(e.clientX>=rail.getBoundingClientRect().left+rail.clientWidth||
       e.clientY>=rail.getBoundingClientRect().top+rail.clientHeight)return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:rail.scrollLeft,top:rail.scrollTop};
  };
  rail.onpointermove=e=>{
    if(e.pointerId!==drag?.id||!(e.buttons&1))return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved){
      if(Math.abs(dx)+Math.abs(dy)<5)return;
      hideHint();
      drag.moved=true;
      rail.setPointerCapture(e.pointerId);
      rail.classList.add("panning");
    }
    rail.scrollTo(drag.left-dx,drag.top-dy);
  };
  rail.onpointerup=rail.onpointercancel=rail.onlostpointercapture=()=>{
    drag=null;
    rail.classList.remove("panning");
  };
  window.addEventListener("scroll",placeHint,true);
  function resizeTree(){
    if(!tree||!rail.clientWidth)return;
    draw(tree.snapshot);
    center(tree.current,false);
  }
  if(window.ResizeObserver)new ResizeObserver(resizeTree).observe(rail);
  else window.addEventListener("resize",resizeTree);
  function filter(reset=true){
    const terms=search.value.trim().split(/\s+/).map(normalize).filter(Boolean);
    const k=type.value;
    const matches=rows.filter(r=>
      (!round.value||round.value===r.when) &&
      (!k||(k==="changes"?r.changes:k===r.kind||group[k]?.includes(r.kind))) &&
      terms.every(t=>/^#?\d+$/.test(t)?Number(t.replace("#",""))===r.i:r.words.includes(t))
    );
    by("history-hits").textContent="截至第 "+cursor+" 步 · "+matches.length+" 条";
    by("history-reset").hidden=!terms.length&&!k&&!round.value;
    results.innerHTML=grouped(matches,true)||'<div class="history-empty">'+
      (rows.length?"没有匹配的操作，试试其他筛选条件。":"尚未执行操作。")+'</div>';
    results.scrollTop=reset?0:saved?.index===cursor?saved.top:results.scrollHeight;
  }
  function expand(){
    if(!game||busy||panel.open)return;
    stop();
    const rounds=[...new Set(rows.map(r=>r.when))];
    fillSelect("history-round",[["","全部回合"],...rounds.map(r=>[r,r])],
      rounds.includes(saved?.round)?saved.round:"");
    panel.showModal();
    filter(false);
    search.focus({preventScroll:true});
  }
  open.onclick=expand;
  search.oninput=type.onchange=round.onchange=()=>filter();
  by("history-reset").onclick=()=>{
    search.value=type.value=round.value="";
    filter();search.focus({preventScroll:true});
  };
  function close(){
    saved={index:cursor,round:round.value,top:results.scrollTop};
    panel.close();
    by("history-hits").textContent="";
    results.replaceChildren();
    round.replaceChildren();
  }
  panel.querySelector(".close").onclick=close;
  panel.onkeydown=e=>{
    // A search input can otherwise consume Escape just to clear its text.
    if(e.key==="Escape"&&!e.isComposing){e.preventDefault();e.stopPropagation();close()}
  };
  panel.oncancel=e=>{e.preventDefault();close()};
  panel.onclick=e=>{
    if(e.target!==panel)return;
    const rect=panel.getBoundingClientRect();
    if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)close();
  };

  function jump(e){
    const button=e.target.closest("button");
    if(!button||button.disabled||busy||session!==game)return;
    const edit=button.hasAttribute("data-history-edit");
    const i=Number(edit?button.dataset.historyEdit:button.dataset.history);
    if(!rows[i-1]||i>cursor||edit&&!rows[i-1].edit)return;
    const target=edit?i-1:i;
    if(panel.open)close();
    if(target!==cursor&&origin===null)origin=cursor;
    go(target);
    if(edit)window.DirectPlay?.prepare();
  }
  results.onclick=jump;
  back.onclick=()=>{
    if(busy||origin===null||session!==game)return;
    go(origin);
  };

  function render(f){
    const reset=session!==game;
    if(reset){
      if(panel.open)close();
      session=game;rows=[];origin=saved=null;
      search.value=type.value="";
    }
    if(origin!==null&&cursor>=origin)origin=null;
    back.hidden=origin===null;
    back.title=origin===null?"":"返回第 "+origin+" 步";
    recent.hidden=false;
    if(f.index<rows.length)rows.length=f.index;
    while(rows.length<f.index)rows.push(record(rows.length+1));
    const snapshot=window.ActionTree?.snapshot();
    if(snapshot?.nodes.length)draw(snapshot,reset);
    else {hideHint();recent.hidden=true}
  }
  return {render};
})();
