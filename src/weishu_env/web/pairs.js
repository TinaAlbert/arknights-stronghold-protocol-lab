"use strict";
// A request seed can select the same realized source as another request.
// Keep the first occurrence even if its controller failed. Never pick the better retry.
function pairSeeds(text){
  const list=[];
  for(const part of text.trim().split(/[\s,，、;；]+/).filter(Boolean)){
    const found=/^(\d{1,10})(?:[-–~至](\d{1,10}))?$/.exec(part);
    if(!found)throw Error("请输入整数种子或连续范围，如 17, 28, 51-55。");
    const start=Number(found[1]),end=Number(found[2]??start);
    if(start>end||end>4294967295)throw Error("种子范围须递增，数值在 0 至 4294967295 之间。");
    if(end-start+list.length>=100)throw Error("一次最多评估 100 个请求种子。");
    for(let i=start;i<=end;i++)list.push(i);
  }
  if(!list.length)throw Error("请先填写种子清单。");
  return list;
}
// Mix the opening ticket separately from the map index, avoiding lockstep modulo draws.
function pairTicket(seed){
  let x=(seed+0x9e3779b9)>>>0;
  x=Math.imul(x^(x>>>16),0x85ebca6b);
  x=Math.imul(x^(x>>>13),0xc2b2ae35);
  return (x^(x>>>16))>>>0;
}
function pairAnalysis(rows){
  const seen=new Map(),groups=new Map();
  const summary={requested:rows.length,attempted:0,sources:0,accepted:0,duplicates:0,incomplete:0,
    mismatch:0,aOnly:0,bOnly:0,bothWon:0,bothLost:0,metrics:{}};
  const details=rows.map(({seed,a,b,error},index)=>{
    if(!a&&!b&&!error)return {status:"pending"};
    summary.attempted++;
    const attested=x=>x&&[x.engineVersion,x.ruleVersion,x.opening].every(v=>/^[0-9a-f]{64}$/.test(v))&&
      Number.isInteger(x.seed)&&x.seed>=0&&x.seed<2**32&&x.map&&x.band&&x.mode;
    const source=attested(a)?a:attested(b)?b:null;
    const key=source?JSON.stringify([source.engineVersion,source.ruleVersion,source.mode,source.seed]):null;
    const first=seen.get(key);
    if(key&&!first)seen.set(key,{index,seed});
    const mismatch=a&&b&&(!attested(a)||!attested(b)||
      ["engineVersion","ruleVersion","mode","seed","band","map","opening"].some(k=>a[k]!==b[k]));
    const complete=x=>x?.done===true&&x.trial?.reason==="complete"&&x.bandConfirmed===true&&
      typeof x.result?.victory==="boolean"&&x.victory===x.result.victory;
    const ok=!error&&complete(a)&&complete(b);
    if(!ok)summary.incomplete++;
    if(mismatch)summary.mismatch++;
    if(first)summary.duplicates++;
    if(!ok||mismatch||first)return {status:mismatch?"mismatch":!ok?"incomplete":"duplicate",sameAs:first?.seed};
    const outcome=a.victory?(b.victory?"bothWon":"aOnly"):(b.victory?"bOnly":"bothLost");
    summary[outcome]++;
    summary.accepted++;
    const group=JSON.stringify([a.band,a.map]);
    groups.set(group,(groups.get(group)||0)+1);
    const delta={};
    const push=(key,x,y)=>{
      if(!Number.isFinite(x)||!Number.isFinite(y))return;
      const m=summary.metrics[key]??={n:0,a:0,b:0,diff:0};
      m.n++;m.a+=x;m.b+=y;delta[key]=y-x;m.diff+=delta[key];
    };
    push("win",Number(a.victory),Number(b.victory));
    if([a,b].every(g=>typeof g.bossEntered==="boolean"))push("boss",Number(a.bossEntered),Number(b.bossEntered));
    for(const k of ["leaks","rounds_passed","kills","activated_layers","perfect_rounds"])
      push(k,a.result[k],b.result[k]);
    if(a.bossEntered&&b.bossEntered)push("boss_damage",a.result.boss_damage,b.result.boss_damage);
    push("steps",a.steps,b.steps);
    if(![a,b].some(g=>g.trial.kind==="sequence"))push("decisionMeanMs",a.trial.meanMs,b.trial.meanMs);
    return {status:"accepted",outcome,delta};
  });
  for(const m of Object.values(summary.metrics)){m.a/=m.n;m.b/=m.n;m.diff/=m.n}
  summary.sources=seen.size;
  summary.coverage=[...groups].map(([key,n])=>({band:JSON.parse(key)[0],map:JSON.parse(key)[1],n}));
  return {summary,details};
}
function pairDifference(a,b){
  const n=Math.min(a?.actions.length||0,b?.actions.length||0);
  for(let i=0;i<n;i++)if(JSON.stringify(a.actions[i])!==JSON.stringify(b.actions[i]))return i;
  return n;
}

window.PairEvaluation=function(ctx){
  const {$,el,api,lock,message,unit,packet,modeName}=ctx;
  const base={title:"平台默认策略",agent:{kind:"reference"},info:{control:"all"}};
  const caption=model=>model.title+" · "+(model.info.control==="play"?"局内接管":"从简报接管");
  const show=(id,v)=>$(id).hidden=!v;
  const signed=n=>Number.isFinite(n)?(n>0?"+":"")+unit(n):"—";
  const reportError=text=>{$("pair-warning").textContent=text;show("pair-warning",!!text)};
  const jump=()=>{$("pairs").focus({preventScroll:true});$("pairs").scrollIntoView({block:"start"})};
  let fixed=base,batch=null,running=false,stop=false,active=null,poll;
  let jumpWhenReady=new URLSearchParams(location.hash.slice(1)).has("pairs");
  function sync(){
    const selected=ctx.selected,ready=selected&&!selected.replay&&ctx.plan?.bandPool?.length;
    show("pair-toggle",true);
    $("pair-a").textContent=caption(fixed);
    $("pair-b").textContent=selected?.replay?"原局仅限复现，请先更换模型":selected?caption(selected):"请先选择模型";
    $("pair-info").textContent=!ready?"请先选择可用的模型与开局。":fixed.agent===selected.agent?
      "两边相同，可验证复现或更换 B。":fixed.info.control!==selected.info.control?
      "接管阶段不同，本次比较含赛前操作。":"两边从同一局面各走一次。";
    for(const id of ["pair-pin","pair-reset","pair-file","pair-seeds","pair-start","pair-generate","pair-edit","pair-resume","pair-export"])
      $(id).disabled=ctx.busy;
    $("pair-pin").disabled=ctx.busy||!selected||!!selected.replay;
    $("pair-start").disabled=ctx.busy||!ready;
    show("pair-reset",fixed!==base);
    show("pair-start",!running);show("pair-stop",running);
    show("pair-resume",batch&&!running&&batch.rows.some(r=>!r.finished));
    $("pair-toggle").disabled=running;
    if(jumpWhenReady&&!ctx.busy&&selected){
      jumpWhenReady=false;
      requestAnimationFrame(()=>toggle(true));
    }
  }
  function toggle(open){
    show("pairs",open);show("pair-return",open);
    $("pair-toggle").setAttribute("aria-expanded",String(open));
    if(open){sync();jump()}
  }
  function settings(){
    const setup=packet({...ctx.plan,seed:0,drawSeed:0,fixedSeed:true});
    const seeds=pairSeeds($("pair-seeds").value);
    const models=[fixed,ctx.selected];
    const rows=seeds.map(seed=>{
      const config={...setup,seed};
      if(setup.openingDraw)config.openingDraw={seed:pairTicket(seed)};
      return {seed,setup:config};
    });
    return {models,rows,created:new Date().toISOString(),label:[$("studio-version").selectedOptions[0].text,modeName(setup.mode),$("selected-band").textContent,
      $("selected-map").textContent,caption(fixed)+"  →  "+caption(ctx.selected)].join(" · ")};
  }
  function metric(label,value,explain){
    const box=el("div");box.append(el("small","",label),el("b","",value),el("span","",explain));return box;
  }
  function describe(m,rate=false){
    if(!m)return "无可比数据";
    const f=n=>rate?unit(100*n)+"%":unit(n);
    return "A "+f(m.a)+"　B "+f(m.b)+" · "+m.n+" 对";
  }
  const outcome={aOnly:"仅 A 胜",bOnly:"仅 B 胜",bothWon:"均胜",bothLost:"均负"};
  function render(line=""){
    const {rows}=batch,{summary:s,details}=pairAnalysis(rows),n=s.accepted,m=s.metrics;
    const done=rows.filter(row=>row.finished).length;
    show("pair-output",true);
    $("pair-progress").textContent=(running?"评估中":done===rows.length?"已结束":"已暂停")+"　"+done+" / "+rows.length+(line?"　"+line:"");
    $("pair-bar").max=rows.length;$("pair-bar").value=done;
    $("pair-frozen").textContent="本批 · "+batch.label;
    $("pair-kpis").replaceChildren(
      metric("有效配对",n+" / "+rows.length,s.sources+" 个实际来源 · "+s.coverage.length+" 种开局与地图组合"),
      metric("胜率差",n?signed(m.win.diff*100)+" 个百分点":"—",describe(m.win,true)),
      metric("进入首领战",m.boss?signed(m.boss.diff*100)+" 个百分点":"—",describe(m.boss,true)),
      metric("平均过关回合差",signed(m.rounds_passed?.diff),describe(m.rounds_passed)),
      metric("场均漏怪差",signed(m.leaks?.diff),describe(m.leaks)),
      metric("双方进入首领战 · 伤害差",signed(m.boss_damage?.diff),describe(m.boss_damage)));
    $("pair-evidence").textContent=["仅 A 胜 "+s.aOnly,"仅 B 胜 "+s.bOnly,"均胜 "+s.bothWon,"均负 "+s.bothLost,
      "重复来源 "+s.duplicates,"未完整结算 "+s.incomplete,"起点不符 "+s.mismatch].join("　")+
      (n?"。回合少也可能漏得少，请结合过关回合解读。":"。尚无完整且同源的配对。");
    const body=$("pair-results"),filter=$("pair-filter").value;
    const lines=[];
    rows.forEach((row,i)=>{
      const d=details[i],{a,b}=row;
      if(filter==="split"&&!["aOnly","bOnly"].includes(d.outcome)||filter==="excluded"&&d.status==="accepted")return;
      const line=el("tr",d.status),g=a||b;
      const cell=value=>{const td=el("td","",value);line.append(td);return td};
      cell(row.seed+(g&&g.seed!==row.seed?" → "+g.seed:""));
      cell(g?g.bandName+" · #"+g.map.slice(-2):"—");
      for(const [side,game] of [["A",a],["B",b]]){
        const td=cell();
        if(!game){td.textContent=row.failedSide===side?"失败":"—";continue}
        const btn=el("button","link",game.done?(game.victory?"胜":"负")+" · 漏 "+unit(game.result?.leaks):"中止");
        btn.title=side+" · "+game.trial.name+" · "+game.trial.detail+" · 打开动作复演";
        btn.setAttribute("aria-label",row.seed+" "+btn.title);
        btn.disabled=ctx.busy||!game.replay;
        btn.onclick=()=>openGame(game,pairDifference(a,b));
        td.append(btn);
      }
      for(const field of ["leaks","rounds_passed","boss_damage"])cell(signed(d.delta?.[field]));
      const why=[a,b].map((g,i)=>g&&g.trial.reason!=="complete"?(i?"B ":"A ")+g.trial.detail:"").filter(Boolean);
      const note=d.status==="accepted"?outcome[d.outcome]:d.status==="pending"?"待运行":d.status==="mismatch"?"起点不符":
        d.status==="duplicate"?"与 "+d.sameAs+" 同源":row.error||why.join(" / ")||"未完成";
      cell(note);
      lines.push(line);
    });
    if(!lines.length){const line=el("tr"),td=el("td","","暂无符合条件的结果");td.colSpan=8;line.append(td);lines.push(line)}
    body.replaceChildren(...lines);
  }
  async function openGame(game,index){
    if(ctx.busy)return;
    const target=window.open("about:blank","_blank");
    if(!target){reportError("请允许打开新标签页后重试。");return}
    target.opener=null;
    lock(true);reportError("");
    try{
      const res=await api("/api/pair-open",{id:game.replay},45000);
      target.location.replace("/#trial="+res.id+"&step="+Math.min(res.steps,index));
    }catch(e){target.close();reportError(message(e))}
    finally{lock(false)}
  }
  async function run(resume){
    if(ctx.busy)return;
    reportError("");
    try{if(!resume)batch=settings()}catch(e){reportError(message(e));return}
    running=true;stop=false;lock(true);$("pair-stop").disabled=false;
    render();jump();
    try{
      for(const row of batch.rows){
        if(row.finished||stop)continue;
        delete row.error;delete row.failedSide;
        for(const index of [0,1]){
          const key=index?"b":"a",side=key.toUpperCase();
          if(stop)break;
          if(row[key]&&row[key].trial.reason!=="cancelled")continue;
          const {agent}=batch.models[index];
          active=crypto.randomUUID().replaceAll("-","");
          render(side+" · 种子 "+row.seed);
          try{
            const game=await api("/api/pair-trial",{agent,id:active,setup:row.setup},205000);
            row[key]=game;
            ctx.recordTrial(agent,game.trial);
            if(game.trial.reason==="cancelled")stop=true;
          }catch(e){
            row.error=side+" · "+message(e);row.failedSide=side;
            ctx.recordTrial(agent,{reason:"request",detail:message(e)});
            if(e instanceof TypeError||e.name==="TimeoutError"||e.status===409||e.status===422){
              stop=true;reportError(row.error+"　已暂停，请核对后继续。");
            }
            break;
          }finally{active=null}
        }
        row.finished=!stop||!!(row.a&&row.b&&row.b.trial.reason!=="cancelled"&&row.a.trial.reason!=="cancelled");
        render();
      }
    }finally{
      clearInterval(poll);running=false;lock(false);render();
    }
  }
  async function describeModel(model){
    const {agent}=model;
    const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(agent)));
    const spec=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
    return {name:model.title,kind:agent.kind,control:model.info.control,
      ...(agent.kind==="adapter"?{adapter:agent.id}:{}),
      ...(model.sha256?{weightsSha256:model.sha256}:{specSha256:spec})};
  }
  const csvCell=x=>{
    let s=String(x??"");
    if(typeof x==="string"&&/^[\s]*[=+\-@]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  };
  function csv(rows,details,models){
    const data=[["请求种子","实际种子","开局","地图","难度","计入情况","同源请求","A","B","A胜","B胜","A漏怪","B漏怪","漏怪差","过关回合差","A进首领","B进首领","双方进首领伤害差","A状态","B状态","错误","内核","规则"]];
    rows.forEach(({seed,a,b,error,setup},i)=>{
      const d=details[i],g=a||b;
      data.push([seed,g?.seed,g?.bandName,g?.map,setup.mode,d.status,d.sameAs,models[0].name,models[1].name,
        a?.result?.victory,b?.result?.victory,a?.result?.leaks,b?.result?.leaks,d.delta?.leaks,d.delta?.rounds_passed,
        a?.bossEntered,b?.bossEntered,d.delta?.boss_damage,a?.trial.reason,b?.trial.reason,error,g?.engineVersion,g?.ruleVersion]);
    });
    return "\uFEFF"+data.map(r=>r.map(csvCell).join(",")).join("\r\n");
  }
  async function save(){
    if(ctx.busy||!batch)return;
    const fmt=$("pair-format").value,name="weishu-pairs-"+batch.created.slice(0,10)+"."+fmt;
    const mime=fmt==="csv"?"text/csv":"application/json";
    lock(true);reportError("");
    try{
      const handle=window.showSaveFilePicker?await window.showSaveFilePicker({suggestedName:name,types:[{description:fmt.toUpperCase(),accept:{[mime]:["."+fmt]}}]}):null;
      const models=await Promise.all(batch.models.map(describeModel));
      const {summary,details}=pairAnalysis(batch.rows);
      const text=fmt==="csv"?csv(batch.rows,details,models):JSON.stringify({format:"weishu-pairs/1",
        created:batch.created,models,comparison:"B-A",deduplication:"first-source",summary,
        rows:batch.rows.map((r,i)=>({...r,...details[i]}))},(k,v)=>k==="replay"?undefined:v,2);
      const blob=new Blob([text],{type:mime});
      if(handle){const stream=await handle.createWritable();await stream.write(blob);await stream.close()}
      else{
        const a=el("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),5000);
      }
    }catch(e){if(e.name!=="AbortError")reportError("报告未保存。"+message(e))}
    finally{lock(false)}
  }
  $("pair-toggle").onclick=()=>toggle($("pairs").hidden);
  $("pair-return").onclick=jump;
  $("pair-edit").onclick=()=>$("choices").scrollIntoView({block:"start"});
  $("pair-pin").onclick=()=>{fixed=ctx.selected;sync()};
  $("pair-reset").onclick=()=>{fixed=base;sync()};
  $("pair-file").onclick=()=>$("policy-file").click();
  $("pair-generate").onclick=()=>{
    const seeds=new Set();
    while(seeds.size<20)seeds.add(crypto.getRandomValues(new Uint32Array(1))[0]);
    $("pair-seeds").value=[...seeds].join(", ");$("pair-seeds").scrollLeft=0;
  };
  $("pair-start").onclick=()=>run(false);
  $("pair-stop").onclick=()=>{
    stop=true;$("pair-stop").disabled=true;
    const id=active;
    if(!id)return;
    const cancel=()=>api("/api/trial-stop",{id}).catch(()=>{});
    cancel();poll=setInterval(cancel,600);
  };
  $("pair-resume").onclick=()=>run(true);
  $("pair-export").onclick=save;
  $("pair-filter").onchange=()=>render();
  window.addEventListener("hashchange",()=>{if(location.hash==="#pairs")toggle(true)});
  return {sync};
};
