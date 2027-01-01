"use strict";
(() => {
  const $=id=>document.getElementById(id);
  const names={
    waiting:"等待首次上报",running:"近期有上报",saving:"上次状态 · 保存中",evaluating:"上次状态 · 评估中",
    stale:"上报中断",completed:"已完成",stopped:"已停止",failed:"训练器报告异常"
  };
  const versions={model:"模型版本",code:"代码版本",rules:"规则版本",engine:"模拟内核",data:"数据版本",
    observation:"观察版本",reward:"奖励版本",evaluation:"评估条件",schedule:"学习率策略",metrics:"自定义指标版本"};
  // Display names and definitions for the scalar protocol, never demonstration values.
  const builtinMetrics={
    loss:["训练损失","","训练器报告的目标函数值。先确认目标和统计窗口一致，再看变化。损失下降不保证通关率提升。"],
    decisions_per_s:["决策速度","步/秒","同一窗口内所有采样进程的环境决策总增量除以经过的秒数。这里不含玩家端识图和点击。"],
    reward_mean:["平均回报","","最近统计窗口内完整训练局的总奖励均值。只在奖励定义相同时比较，另看固定条件的评估。"],
    learning_rate:["学习率","","本次更新使用的学习率。若突然变化，请先核对调度器和恢复点。"],
    grad_norm:["梯度范数","","更新前、裁剪前的全局梯度二范数。大幅波动时可核对异常样本和学习率。"],
    policy_loss:["策略损失","","策略目标对应的损失。符号和尺度取决于具体算法，不能当作战绩。"],
    value_loss:["价值损失","","价值预测与训练目标的误差指标。奖励尺度改变也会影响这个值。"],
    entropy:["策略熵","","动作概率分布在训练批次上的平均熵。下降可能表示选择更集中，也可能是可选动作变少。"],
    approx_kl:["近似 KL","","新旧策略分布的近似相对熵，反映单次更新改变动作概率的程度。"],
    clip_fraction:["裁剪比例","%","训练批次中触发策略裁剪的样本占比。数值较高时可检查学习率和同一批数据的重复更新次数。"],
    step_ms_p95:["环境单步 P95","毫秒","同一统计窗口内，95% 的环境单步用时不超过此值。不能直接平均多个进程的分位数。"],
    cpu_percent:["CPU 使用率","%","由训练器采集，按整机可用算力折算到 0 至 100。"],
    gpu_percent:["GPU 使用率","%","由训练器采集，所监测设备在采样窗口内的利用率。"],
    ram_mib:["内存占用","MiB","训练器上报的进程常驻内存。"],
    vram_mib:["已用显存","MiB","记录器报告的设备显存占用。没有硬件读数时留空。"],
    episodes:["训练结算局数","局","截至该点完成正常结算的训练局累计数，含落败，排除截断和异常。"],
    samples:["训练样本数","个","更新实际使用的累计样本数。重复采样会重复计数，与环境决策次数不同。"],
    eval_win_rate:["评估胜率","%","该次评估的胜局数除以发起局数。评估条件和分母见独立评估。"],
    eval_boss_rate:["评估首领到达率","%","该次评估进入首领战的局数除以发起局数。没有评估的上报点留空。"]
  };
  let metrics=builtinMetrics;
  const fmt=new Intl.NumberFormat("zh-CN",{maximumFractionDigits:5});
  const num=n=>n==null?"—":n!==0&&Math.abs(n)<0.0001?n.toExponential(3):fmt.format(n);
  // Preserve small changes in actual rates, including custom optimizer groups.
  const reading=(key,n)=>n!=null&&(key==="learning_rate"||key.startsWith("custom_"))?String(n):num(n);
  const time=t=>new Date(t).toLocaleString("zh-CN",{hour12:false});
  const clock=t=>new Date(t).toLocaleTimeString("zh-CN",{hour12:false});
  const note=(id,text)=>{ $(id).textContent=text; $(id).hidden=!text };
  const option=(name,value)=>new Option(name,value);
  const records=id=>"/#records=models&run="+encodeURIComponent(id);
  const storage="weishu.training.run.v1";
  let wanted=new URLSearchParams(location.hash.slice(1)).get("run");
  try {wanted??=localStorage.getItem(storage)} catch {/* Browser storage is optional. */}
  let state=null,run=null,selected=null,axis="",timer=0,pending=false,plot=null,disconnected=false;
  const managed=!$("new-job").hidden;
  let jobs=null,launching=false,reference=null,wentOffline=false,started=null,chosenMetric="";
  let revision=0;
  const phases={starting:"正在启动",running:"教学训练中",saving:"正在保存权重",stopping:"正在停止",completed:"教学已完成",
    stopped:"教学已停止",failed:"教学训练失败"};
  const live=job=>!!job&&["starting","running","saving","stopping"].includes(job.phase);
  const scheduleName={fixed:"固定",linear:"线性衰减",cosine:"余弦衰减"};
  const modeName=mode=>mode==="mode_single_funny"?"极速模拟":"单人 "+mode.slice("mode_single_".length);
  const tag=(name,text)=>{const node=document.createElement(name);node.textContent=text;return node};
  const encodeId=id=>encodeURIComponent(id);
  function save(data,name){
    const file=data instanceof Blob?data:new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
    const a=document.createElement("a");
    a.href=URL.createObjectURL(file);a.download=name+".json";a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }
  async function request(url,payload){
    const options=payload?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}:{};
    const response=await fetch(url,{...options,cache:"no-store",signal:AbortSignal.timeout(8000)});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||"请求未完成。");
    return data;
  }
  function taskError(e){
    return e.name==="TimeoutError"||e instanceof TypeError?"本机服务连接中断，请刷新核对作业状态。":e.message;
  }
  function showJob(){
    if(!managed)return;
    const job=jobs?.job,active=live(job);
    $("new-job").disabled=active||launching||disconnected||!jobs||wentOffline;
    $("job").hidden=!job||(!active&&job.phase!=="failed"&&run?.id!==job.id&&wanted!==job.id);
    if(job){
      $("job-name").textContent=phases[job.phase]||"教学作业";
      $("job-id").textContent=job.id;
      $("job-go").hidden=job.id===run?.id||!state?.runs.some(r=>r.id===job.id);
      $("job-count").textContent=job.completed+" / "+job.total+" 局";
      $("job-progress").max=job.total;$("job-progress").value=job.completed;
      $("job").dataset.phase=job.phase;
      $("cancel-job").hidden=!active||job.phase==="saving";
      $("cancel-job").disabled=job.phase==="stopping"||disconnected||wentOffline;
      $("job-description").textContent=job.phase==="failed"?"请检查本机终端、模拟内核与训练目录。":
        [modeName(job.mode),job.bands?.length?job.bands.length+" 种开局 × "+job.cycles+" 组":"",
          "起始种子 "+job.seed,job.schedule&&job.schedule!=="fixed"?
            scheduleName[job.schedule]+" "+job.learningRate+" → "+job.endLearningRate+" · 更新 "+job.decayUpdates:"固定学习率 "+job.learningRate,
          active?"关闭页面后继续训练":"模仿学习"].filter(Boolean).join("　·　");
    }
    if($("lesson").open)updateLessonCount();
    const item=jobs?.models?.find(m=>m.id===run?.id);
    const issue=jobs?.modelErrors?.find(m=>m.id===run?.id);
    $("artifact").hidden=(!item&&!issue)||run?.status!=="completed"||disconnected||wentOffline;
    $("artifact").dataset.status=issue?"error":item?.verified?"verified":"unknown";
    for(const key of ["artifact-actions","artifact-digest","artifact-games"])$(key).hidden=!item||!!issue;
    if(issue){
      $("artifact-name").textContent="核对失败，已停用试跑与导出";
      $("artifact-check").textContent=issue.message;
    }else if(item){
      $("artifact-name").textContent=item.name;
      const step=item.update==null?"":(item.verified?"更新 ":"日志末步 ")+num(item.update)+" · ";
      $("artifact-check").textContent=step+(item.verified?"已核对训练回执":"无回执，权重来源未核验");
      $("artifact-digest").querySelector("summary").textContent="SHA-256　"+item.sha256.slice(0,12)+"…";
      $("artifact-digest").querySelector("code").textContent=item.sha256;
      $("artifact-trial").href="/studio#run="+encodeId(item.id)+"&sha256="+item.sha256;
      $("artifact-games").href=records(item.id)+"&weights="+item.sha256+
        (item.verified&&item.update!=null?"&update="+item.update:"")+(item.ruleVersion?"&rules="+item.ruleVersion:"");
      $("artifact-games").textContent=item.ruleVersion?"查找同权重、同规则的对局 ↗":"查找同权重的对局 ↗";
    }
  }
  function selectRun(id){
    wanted=id;
    try{localStorage.setItem(storage,id)}catch{/* Optional. */}
    history.replaceState(null,"","#run="+encodeId(id));
    if(state)render(state);
  }
  $("artifact-save").onclick=async()=>{
    const item=jobs?.models?.find(m=>m.id===run?.id);
    if(!item)return;
    $("artifact-save").disabled=true;
    try{
      const reply=await fetch("/api/policy?id="+encodeId(item.id)+"&sha256="+item.sha256,
        {cache:"no-store",signal:AbortSignal.timeout(8000)});
      if(!reply.ok)throw Error((await reply.json()).error||"权重读取失败。");
      const bytes=await reply.arrayBuffer();
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
        part=>part.toString(16).padStart(2,"0")).join("");
      if(digest!==item.sha256)throw Error("权重摘要与所选模型不符，请刷新服务后重试。");
      save(new Blob([bytes],{type:"application/json"}),item.id+"-agent");
    }
    catch(e){note("job-error",taskError(e))}
    finally{$("artifact-save").disabled=false}
  };
  // Load the viewer's actual rules only when the editable form opens. The
  // stand-alone monitor and chart refreshes never need the player catalog.
  let lessonCatalog=null,lessonPool=[],onlyPicked=false,lessonRequest=0;
  const canUse=row=>!row.disabledModes.includes($("lesson-mode").value);
  const chosen=()=>lessonPool.filter(id=>lessonCatalog?.some(row=>row.id===id&&canUse(row)));
  const commonPool=()=>lessonCatalog.filter(row=>row.common>=0&&canUse(row))
    .sort((a,b)=>a.common-b.common).map(row=>row.id);
  const normalize=value=>value.toLowerCase().replace(/[“”「」"\s]/g,"").replaceAll("缪尔赛斯","缪尔赛思");
  function matchingBands(){
    const q=normalize($("lesson-search").value);
    const rows=lessonCatalog.filter(row=>canUse(row)&&row.keywords.includes(q));
    return onlyPicked?rows.filter(row=>lessonPool.includes(row.id))
      .sort((a,b)=>lessonPool.indexOf(a.id)-lessonPool.indexOf(b.id)):rows;
  }
  function updateLessonCount(){
    const ready=!$("lesson-setup").hidden&&lessonCatalog;
    const count=ready?chosen().length:0,cycles=Number($("cycles").value),total=count*cycles;
    $("launch").disabled=!total||launching||live(jobs?.job)||disconnected||wentOffline;
    if(!ready)return;
    $("lesson-seed").max=3901000000-Math.max(1,total);
    $("lesson-picked").textContent="只看已选 "+count;
    const summary=total?count+" 种 × "+cycles+" 组，共 "+total+" 局":"请至少选择一种开局";
    if($("lesson-total").textContent!==summary)$("lesson-total").textContent=summary;
    $("lesson-clear").disabled=!lessonPool.length;
    const notes=[];
    if($("lesson-mode").value==="mode_single_15")notes.push("难度 15 的敌人强度含估计值。");
    if(lessonPool.length>count)notes.push(lessonPool.length-count+" 种开局在当前难度停用，切回原难度可恢复。");
    note("lesson-rule-note",notes.join(" "));
  }
  const lessonTips=managed&&typeof EffectText!=="undefined"&&!!EffectText.openingTips;
  if(lessonTips)EffectText.openingTips($("lesson-bands"),"[data-lesson-band]",target=>{
    const band=lessonCatalog?.find(row=>row.id===target.dataset.lessonBand);
    return band?{band}:null;
  });
  function drawLessonBands(keepPosition=false){
    if(!lessonCatalog)return;
    const current=chosen(),common=commonPool(),matches=matchingBands(),box=$("lesson-bands");
    const before=keepPosition?box.scrollTop:0;
    const focused=document.activeElement?.dataset.lessonBand;
    const index=focused?[...box.children].indexOf(document.activeElement):-1;
    const buttons=matches.map(row=>{
      const button=tag("button",""),position=current.indexOf(row.id);
      button.type="button";button.dataset.lessonBand=row.id;
      button.setAttribute("aria-pressed",position>=0);
      if(!lessonTips)button.title=[row.name,row.command].filter(Boolean).join(" · ");
      const order=tag("span",position<0?"":position+1);
      order.setAttribute("aria-hidden","true");
      button.append(order,tag("b",row.name));
      button.setAttribute("aria-label",row.name+(position<0?"":"，每组第 "+(position+1)+" 局"));
      return button;
    });
    box.replaceChildren(...buttons);box.scrollTop=before;box.hidden=!buttons.length;
    const cursor=buttons.find(button=>button.dataset.lessonBand===focused)||buttons[Math.min(Math.max(0,index),buttons.length-1)];
    for(const button of buttons)button.tabIndex=button===cursor?0:-1;
    if(index>=0){
      (cursor||$("lesson-picked")).focus({preventScroll:true});
    }
    $("lesson-pool-heading").textContent="可用开局 · "+lessonCatalog.filter(canUse).length;
    note("lesson-no-match",buttons.length?"":onlyPicked&&!current.length?"还没有选择开局。点击「只看已选」返回全部。":"没有匹配的可用开局。");
    $("lesson-picked").setAttribute("aria-pressed",onlyPicked);
    $("lesson-common").textContent="常用池 · "+common.length;
    $("lesson-common").title="替换为 "+common.map(id=>lessonCatalog.find(row=>row.id===id).name).join("、");
    $("lesson-common").disabled=!common.length;
    $("lesson-all").textContent=normalize($("lesson-search").value)&&!onlyPicked?"加入结果":"全选";
    $("lesson-all").disabled=onlyPicked||matches.every(row=>current.includes(row.id));
    updateLessonCount();
  }
  function resetLessonFilter(){
    $("lesson-search").value="";onlyPicked=false;
    note("form-error","");drawLessonBands();
  }
  $("connect-trainer").onclick=()=>{
    $("guide").open=true;
    $("guide").querySelector("summary").focus({preventScroll:true});
    $("guide").scrollIntoView({block:"start"});
  };
  function ratePreview(){
    const schedule=$("schedule").value;
    const custom=schedule!=="default",decay=["linear","cosine"].includes(schedule);
    $("rate-settings").hidden=$("rate").disabled=!custom;
    $("rate-end-field").hidden=$("rate-end").disabled=!decay;
    $("rate-duration").hidden=$("rate-steps").disabled=!decay;
    $("rate-preview").hidden=!decay;
    $("rate-label").textContent=decay?"初始学习率":"固定学习率";
    const start=$("rate").valueAsNumber,end=$("rate-end").valueAsNumber,n=$("rate-steps").valueAsNumber;
    const min=Number($("rate").min);
    let msg="";
    if(custom&&!(start>0&&start<=.1&&start>=min)){
      msg=$("rate-label").textContent+(min>0?"应在 "+min+" 至 0.1 之间。":"应大于 0 且不超过 0.1。");
    }else if(decay&&!(end>=0&&end<start))msg="结束学习率应非负且低于初始值。";
    else if(decay&&!(Number.isInteger(n)&&n>=2&&n<=1000000))msg="结束更新步须为 2 至 1000000 的整数。";
    const valid=!msg;
    $("rate-note").textContent=msg||(decay?"第 1 次更新用 "+start+"，第 "+num(n)+" 次起用 "+end+"。训练提前结束时按实际进度停止。":"整个教学作业使用相同学习率。");
    $("rate-note").classList.toggle("invalid",!valid);
    $("rate-path").setAttribute("d",valid&&decay?Array.from({length:41},(_,i)=>{
      const t=i/40,portion=schedule==="linear"?t:(1-Math.cos(Math.PI*t))/2;
      return (i?"L":"M")+(5+111*t)+" "+(5+36*portion*(1-end/start));
    }).join(" "):"");
    return valid;
  }
  for(const id of ["schedule","rate","rate-end","rate-steps"])$(id).oninput=ratePreview;
  $("new-job").onclick=async()=>{
    if(!managed||launching||live(jobs?.job))return;
    const ticket=++lessonRequest,previous=$("lesson-mode").value;
    $("lesson-setup").hidden=true;$("launch").disabled=true;$("lesson-total").textContent="";
    note("form-error","");note("lesson-loading","正在读取可用开局…");
    $("lesson").showModal();
    try{
      const {modes,bands,trainingPool,learningSchedules}=await request("/api/studio");
      if(ticket!==lessonRequest||!$("lesson").open)return;
      for(const opt of $("schedule").options){
        if(["linear","cosine"].includes(opt.value))opt.disabled=!learningSchedules?.includes(opt.value);
      }
      if($("schedule").selectedOptions[0]?.disabled)$("schedule").value="default";
      $("rate").min=learningSchedules?"0":".001";
      ratePreview();
      if(!modes?.length||!bands?.length||!Array.isArray(trainingPool))throw Error("暂时没有可用的开局。");
      const mode=modes.includes(previous)?previous:modes[0];
      $("lesson-mode").replaceChildren(...modes.map(m=>option(modeName(m),m)));
      $("lesson-mode").value=mode;
      lessonCatalog=bands.map(row=>({...row,common:trainingPool.indexOf(row.id),
        keywords:normalize([row.name,row.id,row.command].filter(Boolean).join(" "))}));
      lessonPool=lessonPool.filter(id=>lessonCatalog.some(row=>row.id===id));
      if(!lessonPool.length){
        const first=lessonCatalog.find(canUse);
        if(first)lessonPool=[first.id];
      }
      // Reserve enough room for any selection and six groups without changing
      // the seed the user sees when adding a new opening.
      const span=Math.max(1,1000001-6*bands.length);
      $("lesson-seed").value=3900000000+crypto.getRandomValues(new Uint32Array(1))[0]%span;
      $("lesson-setup").hidden=false;
      resetLessonFilter();
      $("lesson").scrollTop=0;
      $("lesson-mode").focus({preventScroll:true});
    }catch(e){
      if(ticket===lessonRequest)note("form-error",taskError(e));
    }finally{
      if(ticket===lessonRequest)note("lesson-loading","");
    }
  };
  $("lesson-mode").onchange=resetLessonFilter;
  $("cycles").onchange=updateLessonCount;
  $("lesson-search").oninput=()=>drawLessonBands();
  $("lesson-search").onkeydown=e=>{if(e.key==="Enter"&&!e.isComposing)e.preventDefault()};
  $("lesson-picked").onclick=()=>{onlyPicked=!onlyPicked;$("lesson-search").value="";drawLessonBands()};
  $("lesson-clear").onclick=()=>{lessonPool=[];resetLessonFilter()};
  $("lesson-common").onclick=()=>{lessonPool=commonPool();resetLessonFilter()};
  $("lesson-all").onclick=()=>{
    lessonPool=[...new Set([...lessonPool,...matchingBands().map(row=>row.id)])];
    drawLessonBands(true);
  };
  $("lesson-bands").onkeydown=e=>{
    const box=e.currentTarget,items=[...box.children],at=items.indexOf(e.target);
    if(at<0)return;
    const columns=getComputedStyle(box).gridTemplateColumns.split(" ").length;
    const moves={ArrowRight:at+1,ArrowLeft:at-1,ArrowUp:at-columns,ArrowDown:at+columns,Home:0,End:items.length-1};
    if(!Object.hasOwn(moves,e.key))return;
    e.preventDefault();
    const target=items[Math.max(0,Math.min(items.length-1,moves[e.key]))];
    e.target.tabIndex=-1;target.tabIndex=0;target.focus();
  };
  $("lesson-bands").onclick=e=>{
    const id=e.target.closest("button")?.dataset.lessonBand;
    if(!id)return;
    if(lessonPool.includes(id))lessonPool=lessonPool.filter(key=>key!==id);
    else lessonPool.push(id);
    note("form-error","");drawLessonBands(true);
  };
  $("cancel-form").onclick=()=>$("lesson").close();
  $("lesson-form").onsubmit=async event=>{
    event.preventDefault();
    if(launching||live(jobs?.job)||$("launch").disabled)return;
    if(!ratePreview()){$("optimizer-settings").open=true;return}
    const body={mode:$("lesson-mode").value,cycles:Number($("cycles").value),seed:$("lesson-seed").valueAsNumber,
      learningRate:$("schedule").value==="default" ? 0.05 : $("rate").valueAsNumber,bands:chosen()};
    if(["linear","cosine"].includes($("schedule").value)){
      Object.assign(body,{schedule:$("schedule").value,endLearningRate:$("rate-end").valueAsNumber,decayUpdates:$("rate-steps").valueAsNumber});
    }
    launching=true;$("launch").disabled=true;note("form-error","");
    try{
      const job=await request("/api/training-start",body);
      revision++;
      jobs={job,models:jobs?.models||[]};started=job.id;
      selectRun(job.id);$("lesson").close();
    }catch(e){
      note($("lesson").open?"form-error":"job-error",taskError(e));
    }finally{
      launching=false;showJob();refresh();
    }
  };
  $("job-go").onclick=()=>selectRun(jobs.job.id);
  $("cancel-job").onclick=async()=>{
    const id=jobs.job.id;
    $("cancel-job").disabled=true;
    try{
      const stopped=await request("/api/training-stop",{id});
      revision++;
      if(jobs.job?.id===id)jobs.job=stopped;
      showJob();
    }catch(e){note("job-error",taskError(e))}
    refresh();
  };
  const scalar=(m,key)=>{
    if(key==="eval_win_rate"||key==="eval_boss_rate"){
      if(m.eval_wins>m.eval_boss_entries)return null;
      return m.eval_episodes?100*m[key==="eval_win_rate"?"eval_wins":"eval_boss_entries"]/m.eval_episodes:null;
    }
    if(m[key]==null)return null;
    return key==="clip_fraction"?m[key]*100:m[key];
  };
  function showGuide(first,waiting){
    $("content").hidden=!run;
    $("empty").hidden=!!run;
    $("chooser").hidden=!state.runs.length;
    $("empty-invite").hidden=!managed||waiting;
    if(!run){
      $("run").selectedIndex=-1;
      if(first&&!waiting)$("guide").open=true;
      $("empty-title").textContent=state.unavailable?"无法读取训练目录":
        waiting?(live(jobs?.job)?"等待教学作业首次上报":"暂时没有这项作业的日志"):
        state.skipped?"暂时没有可核对的实验":"还没有训练记录";
    }
  }
  function setting(label,value){
    if(value==null)return "未上报";
    if(typeof value==="number")return String(value);
    if(!/^[0-9a-f]{64}$/.test(value))return value;
    const short=value.slice(0,12)+"…"+value.slice(-5);
    const button=tag("button",short);
    button.type="button";button.className="text digest";button.title=value;
    button.setAttribute("aria-label",label+"，展开或收起版本摘要");
    button.setAttribute("aria-expanded","false");
    button.onclick=()=>{
      const expand=button.textContent===short;
      button.setAttribute("aria-expanded",String(expand));button.textContent=expand?value:short;
    };
    return button;
  }
  function evaluationTable(points){
    const byStep=new Map();
    for(const point of points)if(point.metrics.eval_episodes)byStep.set(point.step,point);
    const entries=Array.from(byStep.values()).reverse();
    $("eval-history").hidden=!entries.length;
    if(!entries.length)return;
    const pc=v=>(100*v).toFixed(1)+"%";
    $("eval-count").textContent=(run.trimmed?"最近窗口 · ":"")+num(entries.length)+" 个更新点";
    $("eval-caption").textContent="评估条件　"+run.versions.evaluation;
    const body=document.createDocumentFragment();
    for(const p of entries){
      const {eval_episodes:n,eval_wins:w,eval_boss_entries:b}=p.metrics;
      const row=tag("tr",""),jump=tag("button",num(p.step)),cell=tag("td","");
      jump.type="button";jump.className="text";jump.title="查看更新 "+p.step+" 的评估胜率";
      jump.disabled=w>b;
      jump.onclick=()=>{trendFocus=p.step;openTrend("eval_win_rate")};
      cell.append(jump);
      const z=1.95996398454,mean=w/n,den=1+z*z/n;
      const mid=(mean+z*z/(2*n))/den,radius=z*Math.sqrt((mean*(1-mean)+z*z/(4*n))/n)/den;
      const range=pc(Math.max(0,mid-radius))+" – "+pc(Math.min(1,mid+radius));
      if(w>b)row.dataset.error="";
      row.append(cell,tag("td",num(n)),tag("td",num(b)+" · "+pc(b/n)),tag("td",num(w)+" · "+pc(mean)),
        tag("td",w>b?"胜局超过首领战局数，请核对":range),tag("td",time(p.atMs)));
      body.append(row);
    }
    $("eval-rows").replaceChildren(body);
  }
  function overview(){
    const points=run.points,last=points.at(-1);
    const current=run.status;
    $("state").textContent=disconnected?"上次记录":names[current];
    $("state").dataset.state=disconnected?"stale":current;
    $("model").textContent=run.model;
    $("algorithm").textContent=run.algorithm;
    $("updated").textContent="最后记录　"+time(run.updatedUtc);
    $("env-steps").textContent=num(last?.envSteps);
    $("step").textContent=num(last?.step);
    const latest=key=>points.findLast(p=>p.metrics[key]!=null);
    function showReading(id,key,unavailable=false){
      const point=unavailable?null:latest(key);
      const value=point?.metrics[key];
      $(id).textContent=reading(key,key==="decisions_per_s"&&value>=1?Number(value.toFixed(2)):value);
      $(id).title=point?"更新 "+num(point.step)+" · "+time(point.atMs):"暂无对应上报";
      let stamp=$(id).parentElement.querySelector(".metric-step");
      if(!stamp){
        stamp=document.createElement("small");
        stamp.className="metric-step";
        $(id).after(stamp);
      }
      stamp.hidden=!point||point.step===last?.step;
      stamp.textContent=stamp.hidden?"":"上次上报 · 更新 "+num(point.step);
      return point;
    }
    showReading("throughput","decisions_per_s",disconnected||current==="stale");
    showReading("latest-loss","loss");
    const resources=$("resources");
    resources.replaceChildren();
    for(const key of ["cpu_percent","gpu_percent","ram_mib","vram_mib"]){
      const point=latest(key);
      if(!point)continue;
      const [label,unit]=metrics[key],button=tag("button",label+"　"+num(point.metrics[key])+" "+unit);
      button.title="更新 "+num(point.step)+" · "+time(point.atMs)+" · 查看变化";
      if(point.step!==last.step)button.append(tag("small","更新 "+num(point.step)));
      button.type="button";
      button.onclick=()=>openTrend(key);
      resources.append(button);
    }
    resources.hidden=!resources.childElementCount;
    $("sample-cell").hidden=!showReading("samples","samples");
    $("reward-cell").hidden=!showReading("reward","reward_mean");
    const warning=[];
    if(current==="stale")warning.push("已超过 90 秒未收到完整上报。请核对记录器，无法据此判断训练进程是否停止。");
    if(run.pendingTail)warning.push("末行尚未写完，暂时保留之前的完整记录。");
    note("stale",warning.join(" "));
    const info=$("info");
    info.replaceChildren();
    for(const [label,value] of [["创建时间",time(run.createdUtc)],
      ...Object.entries(run.versions).map(([key,value])=>[versions[key],value])]){
      const line=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd");
      dt.textContent=label;
      dd.append(setting(label,value));
      line.append(dt,dd);info.append(line);
    }
    $("run-link").href=records(run.id);
    evaluationTable(points);
    const evaluation=points.findLast(p=>p.metrics.eval_episodes);
    $("evaluation").hidden=!evaluation;
    $("no-eval").hidden=!!evaluation;
    $("no-eval").textContent=run.trimmed?"当前窗口内没有评估计数。":"尚未上报独立评估。训练回报和损失不能代替通关率。";
    if(evaluation){
      const {eval_episodes:n,eval_wins:w,eval_boss_entries:b}=evaluation.metrics;
      const rate=k=>(100*k/n).toFixed(1)+"% · "+num(k)+"/"+num(n);
      $("eval-note").textContent=run.versions.evaluation+" · 发起 "+num(n)+" 局";
      $("win-rate").textContent=w>b?"胜局超过首领战局数":rate(w);
      $("boss-rate").textContent=w>b?"请核对计数":rate(b);
      $("eval-time").textContent="更新 "+num(evaluation.step)+" · "+time(evaluation.atMs);
      $("eval-link").href=records(run.id)+"&update="+evaluation.step;
    }
  }
  function shape(tag,attrs,text){
    const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
    if(text!=null)node.textContent=text;
    $("chart").append(node);
    return node;
  }
  const status={running:"训练",saving:"保存",evaluating:"评估"};
  function logs(){
    if(!run)return;
    const key=$("metric").value;
    const query=$("log-search").value.trim().toLowerCase();
    const rows=filteredRows(query).reverse();
    $("log-filtered").hidden=!rows.length||rows.length===run.points.length;
    $("log-filtered").textContent="导出筛选 "+rows.length+" 条";
    const title=metrics[key]?.[0]||"指标";
    $("log-metric").textContent=title;
    $("log-count").textContent=" 当前显示 "+rows.length+" 条";
    $("log-export").textContent="导出窗口 "+run.points.length+" 条";
    note("log-none",rows.length?"":query?"没有匹配的上报记录。":run.points.length?"当前窗口没有附加消息。":"尚未收到完整日志。");
    $("log-window").hidden=!rows.length;
    $("log-export").disabled=!run.points.length;
    $("log-all").hidden=!run.trimmed;
    const body=document.createDocumentFragment();
    for(const point of rows){
      const row=document.createElement("tr");
      const link=tag("button",clock(point.atMs));
      link.type="button";link.className="text";
      link.dataset.seq=point.seq;link.title="定位更新 "+point.step+" · "+time(point.atMs);
      link.setAttribute("aria-label",link.title);
      const moment=document.createElement("td");
      moment.append(link);
      const value=scalar(point.metrics,key);
      row.append(moment,tag("td",num(point.step)),tag("td",num(point.envSteps)),
        tag("td",reading(key,value)+(value!=null&&metrics[key][1]?" "+metrics[key][1]:"")),
        tag("td",point.message||status[point.status]||"上报"));
      ["","更新","环境决策",title,""].forEach((key,i)=>row.children[i].dataset.label=key);
      body.append(row);
    }
    $("log-rows").replaceChildren(body);
  }
  function filteredRows(query){
    return run.points.filter(p=>(!$("messages").checked||p.message)&&(!query||
      [p.message,status[p.status],String(p.step)].some(v=>v?.toLowerCase().includes(query))));
  }
  $("log-search").oninput=logs;
  $("log-filtered").onclick=()=>save({schema:1,filtered:true,sourceCount:run.points.length,
    run:{...run,points:filteredRows($("log-search").value.trim().toLowerCase())}},run.id+"-filtered");
  $("messages").onchange=logs;
  $("log-rows").onclick=event=>{
    const button=event.target.closest("[data-seq]");
    if(!button)return;
    selected=Number(button.dataset.seq);displayPoint(activeIndex());
    $("sample").focus({preventScroll:true});
    $("chart").scrollIntoView({block:"center"});
  };
  $("log-export").onclick=()=>save({schema:1,run},run.id+"-window");
  $("log-all").onclick=async()=>{
    const id=run.id;
    $("log-all").disabled=true;note("history-status","");
    try{
      const data=await request("/api/training-history?run="+encodeId(id));
      if(data.run?.id!==id||data.run.trimmed)throw Error("未能取得完整日志。");
      save(data,id+"-history");
      if(run?.id===id&&data.run.pendingTail)note("history-status","已导出全部完整记录，正在写入的末行未计入。");
    }catch(error){if(run?.id===id)note("history-status",taskError(error))}
    finally{$("log-all").disabled=false}
  };
  let conditionsStamp="";
  function showConditions(step){
    const rows=[
      ["算法",run.algorithm,reference.algorithm],["模型名称",run.model,reference.model],
      ...Object.entries(versions).map(([k,label])=>[label,run.versions[k],reference.versions[k]])
    ];
    const rateLabel="学习率 · 更新 "+num(step);
    if(step!=null){
      const rate=item=>item.points.findLast(p=>p.step===step&&p.metrics.learning_rate!=null)?.metrics.learning_rate;
      rows.push([rateLabel,rate(run),rate(reference)]);
    }
    const stamp=JSON.stringify(rows);
    if(stamp===conditionsStamp)return;
    conditionsStamp=stamp;
    const body=document.createDocumentFragment();
    let changes=0,missing=0;
    // Put known differences above missing metadata, then matching fields.
    const rank=([,a,b])=>a==null||b==null?1:a===b?2:0;
    for(const [label,a,b] of rows.sort((a,b)=>rank(a)-rank(b))){
      if(a==null&&b==null)continue;
      const tr=document.createElement("tr"),name=tag("th",label);
      if(label===rateLabel){
        name.replaceChildren("学习率",tag("span","更新 "+num(step)));
      }
      name.scope="row";tr.append(name);
      if(a==null||b==null)missing++;
      else if(a!==b){tr.dataset.different="";changes++}
      for(const [title,value] of [["当前实验",a],["对比实验",b]]){
        const cell=document.createElement("td");
        cell.append(setting(title+label,value));tr.append(cell);
      }
      body.append(tr);
    }
    $("compare-rows").replaceChildren(body);
    $("compare-caption").textContent=changes?changes+" 项设置不同":missing?"部分设置缺失":"核对设置";
    $("compare-toggle").toggleAttribute("data-attention",!!(changes||missing));
  }
  function expandConditions(open){
    $("compare-conditions").hidden=!open;
    $("compare-toggle").setAttribute("aria-expanded",String(open));
  }
  $("compare-toggle").onclick=()=>expandConditions($("compare-conditions").hidden);
  $("last-shared").onclick=()=>{
    const i=plot?.lastShared;
    if(i==null)return;
    selected=run.points[i].seq;displayPoint(i);
    $("sample").focus({preventScroll:true});
  };
  function referenceSeries(key){
    if(!reference)return [];
    // The reference marker and its line use the same value. A replacement at
    // the same step must not create a fictitious vertical spike. Preserve gaps
    // when none of the reports at a step contains this metric.
    const byStep=new Map();
    for(const point of reference.points){
      const {step}=point,value=scalar(point.metrics,key);
      if(value!=null||!byStep.has(step))byStep.set(step,{step,value});
    }
    return Array.from(byStep.values());
  }
  function align(values,comparison,blocked){
    $("comparison").hidden=!reference;
    $("compare-value").hidden=true;
    if(!reference)return {};
    // Reports are ordered by step. Each Map retains the last observed value
    // for a step, including zero. A later message without it has no effect.
    const byStep=new Map(),current=new Map();
    for(const row of comparison)if(row.value!=null)byStep.set(row.step,row.value);
    values.forEach((v,i)=>{if(v!=null)current.set(run.points[i].step,i)});
    const enabled=byStep.size>0&&!blocked;
    $("aligned-steps").hidden=$("compare-value").hidden=!enabled;
    note("compare-note",!byStep.size?"对比实验没有上报此指标。":
      blocked?blocked+"，已隐藏对比线和差值。":"");
    if(!enabled){showConditions(null);return {}}
    let shared=0,lastShared;
    for(const [step,index] of current){
      if(byStep.has(step)){shared++;lastShared=index}
    }
    const step=run.points[lastShared]?.step;
    $("current-count").textContent="当前 "+current.size;
    $("reference-count").textContent="对比 "+byStep.size;
    $("shared-count").textContent=shared?shared+" 个共同更新点":"无共同更新点";
    const jump=$("last-shared");
    jump.hidden=step==null;
    if(!jump.hidden){
      jump.textContent="定位更新 "+num(step);
      jump.title="跳到最后一个共同更新点";
      jump.setAttribute("aria-label",jump.title+"，更新 "+num(step));
    }
    showConditions(step);
    return {byStep,lastShared};
  }
  function displayPoint(index){
    if(!plot)return;
    const {values,means,x,y,line,dot}=plot, p=run.points[index], v=values[index];
    const key=$("metric").value;
    $("value").textContent=reading(key,v);
    $("mean-value").textContent="均值 "+num(means[index]);
    $("point-time").textContent=time(p.atMs)+" · 更新 "+num(p.step);
    $("point-link").href=records(run.id)+"&update="+p.step;
    $("sample").value=index;
    $("sample").setAttribute("aria-valuetext",$("point-time").textContent+"，"+metrics[key][0]+" "+reading(key,v));
    $("follow").disabled=selected==null;
    if(plot.byStep){
      const other=plot.byStep.get(p.step);
      const delta=other!=null&&v!=null?v-other:null;
      const unit=metrics[key][1];
      const suffix=unit==="%"?" 个百分点":"";
      $("compare-value").textContent=other!=null?"对比值 "+reading(key,other)+(unit==="%"?"%":"")+
        (delta!=null?"　差 "+(delta>0?"+":"")+num(delta)+suffix:"　当前点缺测"):"该步无对比值";
      plot.marker.setAttribute("visibility",other!=null?"visible":"hidden");
      plot.marker.setAttribute("cx",x[index]);
      plot.marker.setAttribute("cy",other!=null?y(other):0);
    }
    line.setAttribute("x1",x[index]);line.setAttribute("x2",x[index]);
    dot.setAttribute("visibility",v==null?"hidden":"visible");
    dot.setAttribute("cx",x[index]);dot.setAttribute("cy",v==null?0:y(v));
  }
  function activeIndex(){
    const i=run.points.findIndex(p=>p.seq===selected);
    if(i<0&&selected!=null){
      selected=null;
      note("chart-note","已选的上报记录已移出窗口，现跟随最新记录。");
    }
    return i<0?run.points.length-1:i;
  }
  function drawChart(){
    if(!run?.points.length)return;
    const chart=$("chart"),w=chart.clientWidth,h=chart.clientHeight;
    if(!w||!h)return;
    const key=$("metric").value,points=run.points;
    const [name,unit,help]=metrics[key];
    const values=points.map(p=>scalar(p.metrics,key)),numbers=values.filter(v=>v!=null);
    $("unit").textContent=unit;
    $("explain").textContent=help;
    $("smooth").disabled=key.startsWith("eval_")||values.length<5;
    const smooth=!$("smooth").disabled&&$("smooth").checked;
    $("mean-value").hidden=!smooth;
    const means=values.map((v,i)=>{
      if(!smooth||i<4)return null;
      const span=values.slice(i-4,i+1);
      return span.includes(null)?null:span.reduce((s,n)=>s+n,0)/5;
    });
    chart.replaceChildren();
    chart.setAttribute("aria-label",name+"，"+numbers.length+" 个有效点，使用下方滑块逐点查看");
    const comparison=referenceSeries(key);
    const evalDiff=!!reference&&key.startsWith("eval_")&&run.versions.evaluation!==reference.versions.evaluation;
    let blocked=evalDiff?"评估条件不同":"";
    if(reference&&key==="reward_mean"){
      const a=run.versions.reward,b=reference.versions.reward;
      if(!a||!b)blocked="缺少奖励版本，无法核对回报";
      else if(a!==b)blocked="奖励版本不同";
    }
    if(reference&&key.startsWith("custom_")&&(!run.versions.metrics||
       run.versions.metrics!==reference.versions.metrics||
       run.customMetrics?.[key]!==reference.customMetrics?.[key])){
      blocked="自定义指标口径不同或未声明版本";
    }
    const aligned=align(values,comparison,blocked),comparing=!!aligned.byStep;
    if(comparing)numbers.push(...comparison.filter(p=>p.value!=null).map(p=>p.value));
    const low=Math.min(...numbers),high=Math.max(...numbers),pad=high===low?Math.abs(high)*0.05||1:(high-low)*0.08;
    const left=w<450?64:84,right=w-9,top=15,bottom=h-28;
    const y=v=>bottom-(v-low+pad)/(high-low+2*pad)*(bottom-top);
    const axisKey=$("axis").value;
    const ticks=points.map(p=>p[axisKey]);
    const start=comparing?Math.min(ticks[0],comparison[0].step):ticks[0];
    const end=comparing?Math.max(ticks.at(-1),comparison.at(-1).step):ticks.at(-1);
    const range=end-start;
    const at=n=>left+(range?(n-start)/range:0.5)*(right-left);
    const x=ticks.map(at);
    for(let i=0;i<=4;i++){
      const v=high+pad-(high-low+2*pad)*i/4;
      let label=num(Number(v.toPrecision(4)));
      if(label.length>9)label=v.toExponential(2);
      shape("line",{class:"grid",x1:left,x2:right,y1:y(v),y2:y(v)});
      shape("text",{x:left-8,y:y(v)+4,"text-anchor":"end"},label);
    }
    const ticksToShow=range?Math.min(w<520?2:4,Math.max(2,points.length),range+1):1;
    for(let i=0;i<ticksToShow;i++){
      const f=range?i/(ticksToShow-1):0.5,n=start+f*range;
      const label=axisKey==="atMs"?clock(n):num(Math.round(n));
      shape("text",{x:left+f*(right-left),y:h-5,"text-anchor":f===0?"start":f===1?"end":"middle"},label);
    }
    function series(data,cls,positions=x){
      let path="";
      data.forEach((v,i)=>{
        if(v==null)return;
        path+=(data[i-1]==null?"M":"L")+positions[i]+" "+y(v)+" ";
        if(cls!=="mean"&&(data.length<36||data[i-1]==null||data[i+1]==null))
          shape("circle",{class:cls==="reference"?"reference-dot":"dot",cx:positions[i],cy:y(v),r:2.4});
      });
      if(path)shape("path",{class:cls,d:path});
    }
    if(comparing)series(comparison.map(p=>p.value),"reference",comparison.map(p=>at(p.step)));
    series(values,"line");
    if(smooth)series(means,"mean");
    const line=shape("line",{class:"cursor",y1:top,y2:bottom});
    const marker=comparing?shape("circle",{class:"reference-focus",r:5}):null;
    const dot=shape("circle",{class:"focus",r:5});
    plot={values,means,x,y,line,dot,marker,...aligned};
    displayPoint(activeIndex());
  }
  function plotControls(){
    const points=run.points,choice=$("metric");
    $("plot-area").hidden=choice.hidden=!points.length;
    $("no-points").hidden=!!points.length;
    if(!reference||!points.length){
      $("comparison").hidden=true;
      expandConditions(false);
    }
    plot=null;
    if(!points.length)return;
    const available=Object.keys(metrics).filter(key=>points.some(p=>scalar(p.metrics,key)!=null));
    choice.replaceChildren(...available.map(k=>option(metrics[k][0],k)));
    if(available.includes(chosenMetric))choice.value=chosenMetric;
    if(chosenMetric&&!available.includes(chosenMetric)){
      note("chart-note","之前选择的指标在当前窗口没有读数，暂时显示"+(metrics[choice.value]?.[0]||"其他指标")+"。");
    }else if($("chart-note").textContent.startsWith("之前选择"))note("chart-note","");
    const valid=[];
    for(const item of $("axis").options){
      const k=item.value;
      item.disabled=k!=="seq"&&(!points.every(p=>p[k]!=null)||points[0][k]===points.at(-1)[k]);
      if(!item.disabled)valid.push(k);
    }
    if(reference)$("axis").querySelector('[value="step"]').disabled=false;
    $("axis").disabled=!!reference;
    $("axis").value=reference?"step":valid.includes(axis)?axis:valid[0];
    $("window").textContent=(run.trimmed?"最近 ":"共 ")+points.length+" 次上报 · 逐条显示";
    $("sample").max=points.length-1;
    drawChart();
  }
  // Every mini-chart shares the same update axis. Reduce duplicate journal
  // rows per metric, preserving explicit zero and leaving missing steps blank.
  let allTrends=false,trendRun=null,trendFocus=null;
  const priority=["loss","reward_mean","grad_norm","policy_loss","value_loss","entropy",
    "eval_win_rate","eval_boss_rate","approx_kl","clip_fraction"];
  const shades=["#61e4c2","#88baff","#f1c179","#bba7ff","#7cd6ef","#f6a8b0"];
  const svgNode=(kind,attrs)=>{
    const node=document.createElementNS("http://www.w3.org/2000/svg",kind);
    for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);
    return node;
  };
  function openTrend(key){
    if(!$("metric").querySelector('option[value="'+key+'"]'))return;
    const point=run.points.findLast(p=>p.step===trendFocus&&scalar(p.metrics,key)!=null);
    selected=point?.seq??null;
    $("metric").value=key;$("metric").onchange();
    $("metric").focus({preventScroll:true});
    document.querySelector(".chart-panel").scrollIntoView({block:"center",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  }
  function showTrendState(){
    const el=$("live-status"),receiving=!disconnected&&["running","saving","evaluating"].includes(run.status);
    el.dataset.live=String(receiving);
    el.textContent=disconnected?"连接中断":receiving?"自动更新":names[run.status];
  }
  function trendBoard(){
    if(trendRun!==run.id){allTrends=false;trendRun=run.id;trendFocus=null}
    const grid=$("live-grid"),byStep=new Map();
    const keys=[...new Set([...priority,...Object.keys(run.customMetrics||{}),...Object.keys(metrics)])];
    for(const p of run.points){
      if(!byStep.has(p.step))byStep.set(p.step,{step:p.step,values:{}});
      const {values}=byStep.get(p.step);
      for(const k of keys){
        const v=scalar(p.metrics,k);
        if(Number.isFinite(v))values[k]=v;
      }
    }
    const rows=[...byStep.values()].slice(-Number($("live-span").value));
    const available=keys.filter(k=>rows.some(r=>r.values[k]!=null));
    $("live-panel").hidden=!available.length;
    if(!available.length){grid.replaceChildren();return}
    const toggle=$("live-toggle");
    toggle.hidden=available.length<=6;
    toggle.setAttribute("aria-expanded",allTrends?"true":"false");
    toggle.textContent=allTrends?"收起":"全部 "+available.length+" 项";
    showTrendState();
    const first=rows[0].step,last=rows.at(-1).step,span=last-first;
    $("live-note").textContent=(run.trimmed?"最近窗口 · ":"")+"更新 "+num(first)+(span?" – "+num(last):"")+
      "　同一步取各指标最后一次读数。空缺不连线，点图查看明细。";
    const x=step=>span?4+302*((step-first)/span):155;
    const cards=new Map(Array.from(grid.children,n=>[n.dataset.metric,n]));
    const shown=allTrends?available:available.slice(0,6);
    for(const [key,el] of cards)if(!shown.includes(key))el.remove();
    for(const [index,key] of shown.entries()){
      const [title,unit,help]=metrics[key],values=rows.map(r=>r.values[key]);
      const nums=values.filter(v=>v!=null);
      const lo=Math.min(...nums),hi=Math.max(...nums);
      const y=v=>hi===lo?43:77-68*((v-lo)/(hi-lo));
      let btn=cards.get(key);
      if(!btn){
        btn=tag("button","");btn.type="button";btn.dataset.metric=key;
        btn.onclick=()=>openTrend(key);
        btn.innerHTML='<span class="trend-key"></span><b></b><span class="trend-read"></span><svg viewBox="0 0 310 86" preserveAspectRatio="none" aria-hidden="true"></svg><span class="trend-range"></span>';
      }
      if(grid.children[index]!==btn)grid.insertBefore(btn,grid.children[index]||null);
      btn.style.setProperty("--ink",shades[index%shades.length]);
      btn.dataset.count=String(nums.length);
      btn.title=help;
      btn.querySelector(".trend-key").textContent=title.replace(/^自定义 · /,"");
      btn.querySelector(".trend-range").textContent=hi===lo?"恒定 "+reading(key,lo):"最低 "+reading(key,lo)+"　最高 "+reading(key,hi);
      const svg=btn.querySelector("svg");
      svg.replaceChildren(svgNode("path",{d:"M4 9H306M4 43H306M4 77H306",class:"trend-grid"}));
      let d="";
      for(const [i,v] of values.entries()){
        if(v==null)continue;
        const px=x(rows[i].step),py=y(v);
        d+=(values[i-1]==null?"M":"L")+px.toFixed(2)+" "+py.toFixed(2);
        if(values[i-1]==null&&values[i+1]==null)svg.append(svgNode("circle",{cx:px,cy:py,r:2.6}));
      }
      const line=svgNode("path",{"data-line":"",d,class:"trend-line"});
      const cursor=svgNode("path",{class:"trend-at"}),dot=svgNode("circle",{r:3.6});
      svg.append(line,cursor,dot);
      const recent=values.findLastIndex(v=>v!=null);
      btn.setAttribute("aria-label",title+" "+reading(key,values[recent])+unit+"，更新 "+rows[recent].step+"，查看详情");
      btn.updateTrend=target=>{
        const i=target??recent,v=values[i],px=x(rows[i].step);
        btn.querySelector("b").textContent=reading(key,v)+(v==null?"":unit);
        btn.querySelector(".trend-read").textContent=(v==null?"缺测 · ":target==null&&i<rows.length-1?"上次 · ":"")+"更新 "+num(rows[i].step);
        cursor.setAttribute("d",target==null?"":"M"+px+" 1V85");
        dot.setAttribute("cx",px);dot.setAttribute("cy",v==null?-20:y(v));
      };
    }
    const point=i=>{for(const b of grid.children)b.updateTrend(i)};
    const focusIndex=rows.findIndex(r=>r.step===trendFocus);
    point(focusIndex<0?null:focusIndex);
    grid.onpointermove=e=>{
      if(e.pointerType==="touch")return;
      const chart=e.target.closest("svg");
      if(!chart){if(trendFocus!=null){trendFocus=null;point(null)}return}
      const rect=chart.getBoundingClientRect(),px=(e.clientX-rect.left)/rect.width*310;
      const i=rows.reduce((best,r,i)=>Math.abs(x(r.step)-px)<Math.abs(x(rows[best].step)-px)?i:best,0);
      if(rows[i].step!==trendFocus){trendFocus=rows[i].step;point(i)}
    };
    grid.onpointerleave=()=>{trendFocus=null;point(null)};
  }
  $("live-span").onchange=()=>{trendFocus=null;trendBoard()};
  $("live-toggle").onclick=()=>{allTrends=!allTrends;trendBoard()};
  function render(snapshot){
    const first=state==null;
    state=snapshot;
    const options=state.runs;
    // Job admission and the first journal write are independent. A direct link or
    // reload during this interval must not show the previous experiment as finished.
    const requested=options.find(r=>r.id===wanted);
    const waiting=!requested&&!!wanted&&wanted===jobs?.job?.id;
    const missing=wanted&&!requested&&!waiting;
    const next=requested||(waiting||missing?null:options[0]);
    if(next?.id!==run?.id){selected=null;axis="";reference=null;note("chart-note","")}
    for(const link of document.querySelectorAll(".lab"))link.hidden=!!state.standalone;
    $("independent").hidden=!state.standalone;
    const warnings=[];
    if(missing)warnings.push("所选实验 "+wanted.slice(0,80)+" 暂不在可读取的窗口内。可选择其他实验，或等待它再次上报。");
    if(state.unavailable)warnings.push("目录不可用或位置不安全，请核对本机目录设置。");
    if(state.skipped)warnings.push("已跳过 "+state.skipped+" 项无法核对的记录。");
    if(state.limited)warnings.push("当前只展示部分实验。可通过 --training-root 指向其他实验目录。");
    note("notice",warnings.join(" "));
    const chooser=$("run");
    if(Array.from(chooser.options).map(o=>o.value).join("|")!==options.map(r=>r.id).join("|"))
      chooser.replaceChildren(...options.map(r=>option(r.id,r.id)));
    if(next&&!run)$("guide").open=false;
    const priorReference=reference;
    reference=options.find(r=>r.id===reference?.id&&r!==next)||null;
    const compare=$("compare-run"),others=options.filter(r=>r!==next&&r.points.length);
    if(!others.includes(reference))reference=null;
    $("compare-bar").hidden=!others.length||!next?.points.length;
    if(Array.from(compare.options).slice(1).map(o=>o.value).join("|")!==others.map(r=>r.id).join("|")||!compare.options.length)
      compare.replaceChildren(option("不对比",""),...others.map(r=>option(r.id,r.id)));
    compare.value=reference?.id||"";
    const unchanged=next&&JSON.stringify(next)===JSON.stringify(run)&&$("error").hidden&&JSON.stringify(reference)===JSON.stringify(priorReference);
    if(next?.id!==run?.id){
      $("log-search").value="";note("history-status","");
      $("artifact-digest").open=false;
    }
    run=next;
    metrics={...builtinMetrics};
    for(const [id,title] of Object.entries(run?.customMetrics||{})){
      metrics[id]=["自定义 · "+title,"","训练器上报的 "+id+"。对比前请确认单位和统计范围一致。"];
    }
    showGuide(first,waiting);showJob();
    if(!run){
      if(missing)$("empty-title").textContent="等待所选实验";
      plot=null;if(!live(jobs?.job))started=null;return;
    }
    chooser.value=run.id;
    if(!started||started===run.id||!live(jobs?.job)){wanted=run.id;started=null}
    if(unchanged)return;
    overview();trendBoard();plotControls();logs();
  }
  $("run").onchange=()=>{started=null;selectRun($("run").value)};
  $("compare-run").onchange=()=>{reference=state.runs.find(r=>r.id===$("compare-run").value)||null;plotControls()};
  $("smooth").onchange=drawChart;
  $("metric").onchange=()=>{chosenMetric=$("metric").value;note("chart-note","");drawChart();logs()};
  $("axis").onchange=()=>{axis=$("axis").value;drawChart()};
  $("sample").oninput=()=>{selected=run.points[Number($("sample").value)].seq;displayPoint(activeIndex())};
  $("follow").onclick=()=>{selected=null;displayPoint(activeIndex())};
  function inspect(event){
    if(!plot)return;
    const pos=event.clientX-$("chart").getBoundingClientRect().left;
    const i=plot.x.reduce((best,x,j)=>Math.abs(x-pos)<=Math.abs(plot.x[best]-pos)?j:best,0);
    if(event.type==="click")selected=run.points[i].seq;
    displayPoint(i);
  }
  $("chart").onpointermove=$("chart").onclick=inspect;
  $("chart").onpointerleave=()=>{if(plot)displayPoint(activeIndex())};
  new ResizeObserver(drawChart).observe($("chart"));
  $("copy").onclick=async()=>{
    try{
      await navigator.clipboard.writeText($("snippet").textContent);
      $("copy").textContent="已复制";
    }catch{
      window.getSelection().selectAllChildren($("snippet"));
      $("copy").textContent="已选中，请手动复制";
    }
    setTimeout(()=>{$("copy").textContent="复制代码"},3000);
  };
  async function refresh(){
    clearTimeout(timer);
    if(pending||document.hidden)return;
    const requested=revision;
    let resync=false;
    pending=true;$("refresh").disabled=true;
    try{
      const [data,jobData]=await Promise.all([request("/api/training"),
        managed?request("/api/jobs").catch(()=>null):null]);
      if(requested!==revision)return;
      if(data.schema!==1||!Array.isArray(data.runs)||!data.runs.every(r=>Object.hasOwn(names,r.status)&&Array.isArray(r.points)))throw Error();
      if(managed){
        wentOffline=!jobData;
        if(jobData&&!launching){
          // The two GETs may straddle final publication. A durable end row
          // takes precedence over an earlier active phase for that exact job.
          const job=jobData.job,entry=job&&data.runs.find(r=>r.id===job.id);
          if(live(job)&&entry&&["completed","stopped","failed"].includes(entry.status)){
            const count=entry.points.findLast(p=>p.metrics.episodes!=null)?.metrics.episodes;
            jobData.job={...job,phase:entry.status,completed:count??job.completed};
            resync=true;
          }else if(job&&!live(job)&&entry?.status!==job.phase&&(!jobs||live(jobs.job))){
            resync=true;
          }
          jobs=jobData;
        }
        note("job-error",wentOffline?"作业状态暂时不可用。训练指标仍可查看。":"");
      }
      disconnected=false;
      render(data);
      note("error","");
      $("sync").textContent="核对于 "+clock(Date.now());
    }catch{
      if(requested!==revision)return;
      disconnected=true;
      $("sync").textContent="连接中断";
      note("error",run?"当前显示上次核对的记录，可能已过期。连接恢复后将自动刷新。":"暂时无法读取训练记录。请检查本机查看器，页面将自动重试。");
      if(run){overview();showTrendState()}
      showJob();
    }finally{
      pending=false;$("refresh").disabled=false;
      if(!document.hidden)timer=setTimeout(refresh,requested!==revision?0:resync||live(jobs?.job)||started?650:state?.runs.some(r=>["running","saving","evaluating"].includes(r.status))?1200:5000);
    }
  }
  $("refresh").onclick=refresh;
  document.addEventListener("visibilitychange",()=>document.hidden?clearTimeout(timer):refresh());
  window.addEventListener("pageshow",e=>{if(e.persisted)refresh()});
  refresh();
})();
