"use strict";

// The page owns the queue. The server owns the verified checkpoints, independent
// of the eight interactive replay roots. Closing this panel never drops the queue.
(() => {
  const launch=by("welcome-batch");
  if(!launch)return;
  const entry=document.createElement("button"), group=document.createElement("div");
  group.className="run-actions";
  entry.id="batch-open";entry.type="button";entry.setAttribute("aria-haspopup","dialog");
  entry.innerHTML=icon("layers",16)+"<span>批量</span>";
  by("generate").before(group);group.append(by("generate"),entry);
  launch.innerHTML=icon("layers",17)+"批量对局";launch.hidden=false;
  document.querySelector(".landing-copy p").textContent="选好开局、难度和地图后再开始。可以先玩一局，也可以批量生成多局，逐局复盘。";
  const panel=document.createElement("dialog");
  panel.id="batch-panel";panel.setAttribute("aria-labelledby","batch-title");
  panel.innerHTML=`
    <div class="batch-heading"><h2 id="batch-title">${icon("layers",21)} 批量对局</h2>
      <button class="close" aria-label="收起批量对局">${icon("close",21)}</button></div>
    <form id="batch-config">
      <div class="batch-modes">
        <button id="batch-fresh" type="button" aria-pressed="true">${icon("grid",19)}<span>按赛前设置<small>每局重新开局</small></span></button>
        <button id="batch-here" type="button" aria-pressed="false">${icon("fork",19)}<span>从当前步续演<small>保持此前操作</small></span></button>
      </div>
      <div class="batch-plan"><strong id="batch-plan"></strong><p id="batch-info"></p></div>
      <div class="batch-fields">
        <label>局数 <input type="number" id="batch-count" min="1" max="100" required value="10"></label>
        <label><span id="batch-seed-label">首局种子</span>
          <span class="batch-random"><input type="number" id="batch-seed" min="0" max="4294967295" required>
          <button type="button" id="batch-shuffle" class="link">换一个</button></span></label>
      </div>
      <p id="batch-rule"></p>
      <div class="batch-foot">
        <button type="button" class="link" id="batch-settings">调整赛前设置</button>
        <button class="primary" type="submit" id="batch-start">${icon("play")} 开始生成</button>
      </div>
    </form>
    <section id="batch-review" hidden>
      <div class="batch-heading batch-progress"><div><strong id="batch-counter" role="status"></strong>
        <p id="batch-source"></p></div><button class="ghost" id="batch-pause">本局后暂停</button></div>
      <progress id="batch-meter" aria-label="对局进度" value="0" max="1"></progress>
      <div class="batch-toolbar"><div class="batch-stats"></div>
        <select id="batch-filter" aria-label="按结果筛选">
          <option value="">所有结果</option><option value="won">胜利</option><option value="lost">落败</option>
          <option value="partial">未结算</option><option value="error">生成失败</option>
        </select>
      </div>
      <div class="batch-list" tabindex="0" aria-label="逐局结果">
        <table><thead><tr><th>序号</th><th>开局 / 地图</th><th id="batch-seed-head">实际种子</th><th>结局</th><th>通过回合</th><th>漏怪</th><th>操作</th><th>复盘</th></tr></thead>
          <tbody id="batch-rows"></tbody></table>
      </div>
      <p id="batch-note"></p>
      <div class="batch-foot" id="batch-tools"><button class="ghost" id="batch-new">新建批次</button>
        <div class="batch-files">
          <select id="batch-format" aria-label="整批导出格式"><option value="zip">ZIP · 逐局文件</option><option value="jsonl">JSONL · 每行一局</option></select>
          <button class="primary" id="batch-export">${icon("down",16)} 导出整批</button>
          <button class="link" id="batch-download">浏览器下载</button>
        </div>
      </div>
      <div id="batch-confirm" hidden><span>当前批次尚未导出。新建后将替换列表。</span>
        <button id="batch-stay" class="secondary">保留</button><button class="ghost" id="batch-replace">确认替换</button></div>
    </section>
    <p id="batch-feedback" role="status" hidden></p>
    <p id="batch-error" role="alert" hidden></p>`;
  document.body.append(panel);
  const $=s=>panel.querySelector(s);
  const random=()=>crypto.getRandomValues(new Uint32Array(1))[0];
  const number=v=>v===null||v===undefined?"—":value(v);
  const picker=typeof window.showSaveFilePicker==="function";
  const showError=e=>{
    by("batch-feedback").hidden=true;
    by("batch-error").textContent=e?.message||e||"";
    by("batch-error").hidden=!e;
  };
  let model,plan,here,fromHere=false,run=null,serial=0;
  // Independent draw and environment words prevent equal-sized map and opening
  // pools from locking together. Keep the first configured draw reproducible.
  function word(x){
    x=Math.imul(x^(x>>>16),0x7feb352d);
    x=Math.imul(x^(x>>>15),0x846ca68b);
    return (x^(x>>>16))>>>0;
  }
  function seeds(first,count){
    const out=[first];
    for(let k=1;out.length<count;k++){
      const s=word(first+Math.imul(k,0x9e3779b9));
      // Map selection may search the following 511 seeds, with uint32 wrap.
      if(out.every(other=>Math.min((s-other)>>>0,(other-s)>>>0)>=512))out.push(s);
    }
    return out;
  }
  function buttonText(){
    const label=run?"批量对局 · "+run.rows.filter(x=>x.summary).length+"/"+run.seeds.length:"批量对局";
    entry.title=label;entry.setAttribute("aria-label",label);
    entry.classList.toggle("has-results",!!run);
    launch.innerHTML=icon("layers",17)+(run?"查看批次":"批量对局");
  }
  function mode(active){
    fromHere=active;
    by("batch-here").setAttribute("aria-pressed",String(active));
    by("batch-fresh").setAttribute("aria-pressed",String(!active));
    by("batch-seed-label").textContent=active?"首个续演种子":"首局种子";
    by("batch-seed").value=!active&&plan?.fixed?plan.setup.seed:random();
    by("batch-settings").hidden=active;
    by("batch-start").disabled=active?!here:!plan?.setup;
    by("batch-plan").textContent=active?here.label:plan?.label||"正在读取已应用的配置…";
    by("batch-info").textContent=active?
      "保持当前商店、阵容和已发生的操作，由固定策略继续。只改变后续随机结果，多个分支仍可能相同。":
      plan?.error||[model?"已接入 "+model.name:"平台固定策略",plan?.draft?"草稿未应用":"",plan?.setup?.openingDraw?"每局从开局池抽取":"",plan?.setup?.mapPool?"每局从地图池抽取":""].filter(Boolean).join(" · ");
    by("batch-rule").textContent=active?"每批 1–100 局。所有续演同属一个父局，划分训练集时请放在同一组。":
      "每批 1–100 局。后续种子由首局种子派生，可复跑同一批。"+(plan?.fixed?"固定设置只用于第一局。":"");
  }
  async function configure(){
    const ticket=++serial;
    run=null;plan=null;buttonText();showError();
    by("batch-review").hidden=true;by("batch-config").hidden=false;
    const f=current();
    here=f&&!f.done&&f.actionCount?{id:game.id,index:cursor,label:game.bandName+" · "+timeName(f)+" · 第 "+cursor+" 步"}:null;
    model=window.TrialDrive?.batchAgent?.();
    by("batch-here").disabled=!here;
    by("batch-here").querySelector("small").textContent=here?"第 "+cursor+" 步 · 固定策略":f?"回到可操作的节点":"进入对局后可用";
    mode(false);
    let next;
    try{next=await setupDesk.batchPlan()}
    catch(e){next={label:"配置待调整",error:e.message}}
    if(ticket!==serial||!panel.open)return;
    plan=next;
    if(!fromHere)mode(false);
  }
  function open(){
    if(busy||!game||panel.open)return;
    stop();panel.showModal();
    if(!run)configure();
    else draw();
  }
  launch.onclick=entry.onclick=open;
  $(".close").onclick=()=>panel.close();
  panel.addEventListener("close",()=>{serial++});
  by("batch-fresh").onclick=()=>mode(false);
  by("batch-here").onclick=()=>mode(true);
  by("batch-shuffle").onclick=()=>{by("batch-seed").value=random()};
  by("batch-settings").onclick=()=>{panel.close();by("setup").click()};
  by("batch-config").onsubmit=e=>{
    e.preventDefault();
    if(run||by("batch-start").disabled||!e.target.reportValidity())return;
    const first=by("batch-seed").valueAsNumber,count=by("batch-count").valueAsNumber;
    if(!OpeningPlans.uint32(first)||!Number.isInteger(count)||count<1||count>100)return;
    run={origin:fromHere?here:null,plan:fromHere?null:plan,agent:fromHere?null:model,
         label:by("batch-plan").textContent,seeds:seeds(first,count),rows:[],paused:false,active:false,
         exported:0,reading:false,saving:false,stop:false,keep:game?.id||pausedGame?.game?.id};
    by("batch-config").hidden=true;by("batch-review").hidden=false;
    by("batch-filter").value="";by("batch-confirm").hidden=true;by("batch-tools").hidden=false;
    $(".batch-list").scrollTop=0;
    pump();
  };
  async function one(r,i){
    const seed=r.seeds[i];
    if(r.origin)return api("/api/batch-continue",{id:r.origin.id,index:r.origin.index,seed},205000);
    const setup={...r.plan.setup,seed};
    if(setup.openingDraw){
      const base=r.plan.fixed?r.plan.setup.openingDraw.seed:word(r.seeds[0]^0xa511e9b3);
      setup.openingDraw={seed:i?word(base+Math.imul(i,0xd1b54a35)):base};
    }
    const agent=r.agent||{kind:"reference"},id=crypto.randomUUID().replaceAll("-","");
    return api("/api/batch-run",{id,agent,setup},205000);
  }
  async function pump(){
    const r=run;
    if(r.active||r.reading||r.saving)return;
    r.active=true;r.stop=false;showError();draw();
    while(!r.stop&&r.rows.length<r.seeds.length){
      const i=r.rows.length;
      try{
        const row=await one(r,i);
        r.rows.push({summary:row,kind:!row.done?"partial":row.victory?"won":"lost"});
      }catch(e){
        // A lost request has no trustworthy result. Never call it a loss or
        // silently change its seed. Leave completed games available for export.
        r.rows.push({kind:"error",message:e.name==="TimeoutError"?"本局请求超时":e.message||"本局未能生成"});
        r.stop=true;
      }
      draw();
    }
    r.active=false;
    draw();
    if(!panel.open)notice("批量对局"+(r.rows.length<r.seeds.length?"已暂停":"已结束")+"，点「批量」查看。");
  }
  const labels={won:"胜利",lost:"落败",partial:"未结算",error:"失败"};
  function draw(){
    const r=run;if(!r)return;
    buttonText();
    const n=r.rows.length,total=r.seeds.length,finished=n===total;
    const good=r.rows.filter(x=>x.summary),won=good.filter(x=>x.kind==="won").length;
    const done=good.filter(x=>x.summary.done).length,failed=n-good.length;
    const retry=r.rows.at(-1)?.kind==="error",blocked=r.reading||r.saving;
    const meter=by("batch-meter"),pause=by("batch-pause");
    meter.max=total;meter.value=n;
    by("batch-counter").textContent=(r.active?r.stop?"本局结束后暂停":"生成中":retry?"生成遇阻":finished?"批次完成":"已暂停")+"　"+good.length+" / "+total+" 局";
    by("batch-source").textContent=(r.origin?"同源续演 · ":"独立开局 · ")+r.label+" · "+(r.agent?.name||"固定策略")+
      (r.plan?.fixed?"":" · 首个种子 "+r.seeds[0]);
    pause.hidden=finished&&!retry;
    pause.disabled=blocked||r.stop&&r.active;
    pause.textContent=r.active?"本局后暂停":retry?"重试本局":"继续生成";
    by("batch-seed-head").textContent=r.origin?"续演种子":"实际种子";
    $(".batch-stats").textContent="已结算 "+done+"　胜 "+won+"　负 "+(done-won)+"　未结算 "+(good.length-done)+(failed?"　生成失败 "+failed:"");
    const filter=by("batch-filter").value,rows=[];
    r.rows.forEach(({summary:g,kind,message},i)=>{
      if(filter&&filter!==kind)return;
      const tr=document.createElement("tr");
      const cell=(v,cls="")=>{const td=tr.insertCell();td.textContent=v;td.className=cls;return td};
      cell(String(i+1).padStart(2,"0"));
      if(!g){const td=cell("种子 "+r.seeds[i]+" · "+message,"error");td.colSpan=7;rows.push(tr);return}
      const lead=cell(g.bandConfirmed===false?"未定开局":g.bandName);
      lead.dataset.number=String(i+1).padStart(2,"0");
      const map=document.createElement("small");map.textContent=g.mapName?.replace("(规程)","")||g.map||"地图待定";lead.append(map);
      const seed=g.continuation?.seed??g.seed,source=cell(seed);
      if(g.continuation)source.title="原局种子 "+g.seed+" · 第 "+g.continuation.index+" 步";
      else if(seed!==r.seeds[i])source.title="请求种子 "+r.seeds[i]+" · 按地图筛选后得到实际种子 "+seed;
      const outcome=cell(labels[kind],kind);
      if(!g.done){
        const why=document.createElement("small");
        why.textContent=g.detail||g.trial?.detail||"未完整结算";outcome.append(why);
      }
      cell(number(g.result?.rounds_passed));cell(number(g.result?.leaks));cell(number(g.steps));
      const review=document.createElement("button");
      review.type="button";review.className="link";review.dataset.row=i;
      review.setAttribute("aria-label","查看第 "+(i+1)+" 局");
      review.textContent="查看 ↗";review.disabled=r.active||blocked;
      cell("").append(review);rows.push(tr);
    });
    if(!rows.length){
      const tr=document.createElement("tr"),td=tr.insertCell();
      td.colSpan=8;td.className="empty";td.textContent=n?"没有符合条件的结果":"正在生成第一局…";rows.push(tr);
    }
    by("batch-rows").replaceChildren(...rows);
    by("batch-note").textContent=r.active?"收起面板可继续生成。暂停后可逐局查看或导出已有结果。":
      (failed?"失败的请求没有回放。":"")+(r.origin?"同源分支，":"")+
      "查看会在新标签页打开。导出全部 "+good.length+" 局，含未结算局，不受筛选影响。"+
      (r.exported!==good.length?"刷新前请先导出。":"");
    by("batch-new").disabled=r.active||blocked;
    for(const name of ["batch-export","batch-format","batch-download"])by(name).disabled=r.active||blocked||!good.length;
    by("batch-download").hidden=!picker;
    by("batch-export").title=picker?"选择文件名及保存位置":"按浏览器下载设置保存";
    by("batch-format").title=by("batch-format").value==="zip"?"包含清单和每局独立的检查点文件":"每行包含摘要和完整检查点";
  }
  by("batch-filter").onchange=by("batch-format").onchange=draw;
  by("batch-pause").onclick=()=>{
    if(run.active){run.stop=true;draw();return}
    if(run.rows.at(-1)?.kind==="error")run.rows.pop();
    pump();
  };
  by("batch-new").onclick=()=>{
    if(run.rows.filter(x=>x.summary).length===run.exported){configure();return}
    by("batch-tools").hidden=true;by("batch-confirm").hidden=false;by("batch-stay").focus();
  };
  by("batch-stay").onclick=()=>{by("batch-tools").hidden=false;by("batch-confirm").hidden=true};
  by("batch-replace").onclick=()=>{if(!run.active&&!run.reading&&!run.saving)configure()};
  by("batch-rows").onclick=async e=>{
    const btn=e.target.closest("[data-row]");
    if(!btn||run.active||run.reading||run.saving)return;
    const g=run.rows[Number(btn.dataset.row)]?.summary;
    if(!g)return;
    showError();
    const tab=window.open("about:blank","_blank");
    if(!tab){showError("请允许此本地页面打开新标签页，再点查看。");return}
    tab.opener=null;
    const r=run;
    r.reading=true;draw();
    try{
      const keep=game?.id||pausedGame?.game?.id||r.keep;
      const opened=await api("/api/batch-open",keep?{id:g.id,keep}:{id:g.id});
      if(!tab.closed)tab.location.replace("/#trial="+opened.id+"&step="+(g.continuation?.index??0));
    }catch(e){
      if(!tab.closed)tab.close();
      showError(e);
    }finally{
      r.reading=false;draw();
      by("batch-rows").querySelector('[data-row="'+btn.dataset.row+'"]')?.focus({preventScroll:true});
    }
  };
  async function save(choose){
    const r=run;
    if(!r||r.active||r.saving||r.reading)return;
    const ids=r.rows.flatMap(row=>row.summary?[row.summary.id]:[]);
    if(!ids.length)return;
    const format=by("batch-format").value,mime=format==="zip"?"application/zip":"application/x-ndjson";
    const name="卫戍"+(r.origin?"续演":"对局")+"-"+r.seeds[0]+"-"+ids.length+"局."+format;
    r.saving=true;showError();draw();
    let stream;
    try{
      const file=choose?await showSaveFilePicker({suggestedName:name,
        types:[{description:"卫戍对局 · "+format.toUpperCase(),accept:{[mime]:["."+format]}}]}):null;
      by("batch-note").textContent="正在整理 "+ids.length+" 局…";
      const res=await fetch("/api/batch-export",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({ids,format}),cache:"no-store",signal:AbortSignal.timeout(120000)});
      if(!res.ok)throw Error((await res.json()).error||"导出失败。");
      if(res.headers.get("Content-Type")?.split(";")[0]!==mime)throw Error("文件类型不匹配，请重试。");
      const blob=await res.blob();
      if(!blob.size)throw Error("没有收到文件，请重试。");
      if(file){
        stream=await file.createWritable();await stream.write(blob);await stream.close();stream=null;
      }else{
        const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }
      r.exported=ids.length;
      by("batch-feedback").textContent=file?"已保存 "+file.name:"已交给浏览器下载 "+name;
      by("batch-feedback").hidden=false;
    }catch(e){
      if(stream)try{await stream.abort()}catch{}
      if(e.name!=="AbortError")showError(e);
    }finally{r.saving=false;draw()}
  }
  by("batch-export").onclick=()=>save(picker);
  by("batch-download").onclick=()=>save(false);
  window.addEventListener("beforeunload",e=>{
    if(run&&(run.active||run.saving||run.exported<run.rows.filter(x=>x.summary).length)){
      e.preventDefault();e.returnValue=true;
    }
  });
  buttonText();
})();
