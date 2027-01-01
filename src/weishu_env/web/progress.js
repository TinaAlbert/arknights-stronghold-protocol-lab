/* Read summaries on demand. The browser never provides a file path or starts a run. */
"use strict";
(() => {
  const $=id=>document.getElementById(id);
  const states={waiting:"等待记录",partial:"核对中",reported:"已结批",failed:"发现采集失败",invalid:"无法核对"};
  const policy={"coverage-v1":"固定策略","explore-v1":"探索策略"};
  const integer=n=>n.toLocaleString("zh-CN");
  const messages={
    waiting:"暂未找到这批采集的清单。可以在下方查看如何指定采集目录。",
    failed:"检测到失败标记。只统计已核对的摘要，未完成的对局不计入总数。",
    invalid:"文件缺失、损坏或与清单不符。本批数据暂不展示，请检查采集输出后刷新。",
    partial:"只显示已核对的摘要。缺少结批报告或尚未核对完毕，无法判断采集进程是否仍在运行。"
  };
  let batch=null,metric="decisions",loading=false,timer=0,contentKey="";
  function part(tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!=null)node.textContent=text;
    return node;
  }
  function renderBands(batch){
    const steps=metric==="decisions";
    $("metric-caption").textContent=steps?"决策占比 · 决策数":"本开局已核对比例";
    for(const button of $("metric").children)button.setAttribute("aria-pressed",button.dataset.metric===metric);
    const rows=$("rows");
    rows.dataset.metric=metric;
    rows.replaceChildren();
    for(const band of batch.bands){
      const wrapper=part("div","band");
      const name=part("span","band-name",band.name);
      const denominator=steps?batch.decisions:band.expected;
      const ratio=denominator?band[metric]*100/denominator:null;
      const bar=part("div","bar"),track=part("span","track"),fill=part("i");
      const percent=ratio===null?"—":ratio.toFixed(1)+"%";
      const label=part("span","bar-label",percent);
      if(steps)label.append(part("em","",integer(band.decisions)+" 步"));
      fill.style.width=(ratio||0)+"%";
      track.append(fill);
      bar.append(track,label);
      wrapper.setAttribute("role","group");
      wrapper.setAttribute("aria-label",band.name+"，已核对 "+band.episodes+" 局，计划 "+band.expected+
        " 局，决策 "+band.decisions+" 步，进入首领战 "+band.bossEntries+" 局，胜利 "+band.wins+" 局");
      wrapper.append(name,bar,part("span","count",integer(band.episodes)+" / "+integer(band.expected)),
        part("span","boss",integer(band.bossEntries)),part("span","wins",integer(band.wins)));
      rows.append(wrapper);
    }
    $("tip").textContent=steps?"占比按已核对的决策总数计算。":"每条进度按该开局的计划局数计算。";
  }
  function render(){
    $("unconfigured").hidden=!!batch;
    $("rollout").hidden=!batch;
    if(!batch){
      contentKey="";
      return;
    }
    const signature=metric+JSON.stringify(batch);
    if(signature===contentKey)return;
    contentKey=signature;
    const status=batch.status,known=batch.expected!=null;
    $("state").dataset.state=status;
    const verifying=status==="partial"&&Number.isInteger(batch.reportChecked);
    $("state").textContent=verifying?"复核结批报告":states[status];
    $("context").textContent=known?[policy[batch.policy]||batch.policy,batch.mode==="mode_single_funny"?"极速模拟":
      "单人 "+batch.mode.slice("mode_single_".length),batch.workers+" 个采集进程"].join(" · "):"";
    $("explain").textContent=verifying?"报告已写入，已复查 "+integer(batch.reportChecked)+" / "+integer(batch.expected)+
      " 局。核对完成后显示耗时。":messages[status]||"";
    $("explain").hidden=!messages[status];
    $("numbers").hidden=!known;
    $("distribution").hidden=!known;
    $("latest").hidden=!batch.lastResultUtc;
    $("speed").hidden=status!=="reported";
    if(!known)return;
    for(const id of ["episodes","decisions","terminated","truncated","bossEntries","wins"])$(id).textContent=integer(batch[id]);
    $("expected").textContent="/ "+integer(batch.expected);
    if(batch.lastResultUtc)$("latest").textContent="最近摘要写入　"+new Date(batch.lastResultUtc).toLocaleString("zh-CN",{hour12:false});
    if(status==="reported"){
      for(const id of ["seconds","decisionsPerSecond","stepMsP95"])$(id).textContent=batch[id].toFixed(2);
    }
    renderBands(batch);
  }
  function live(){
    return batch?.status==="partial"||batch?.status==="waiting";
  }
  function schedule(){
    clearTimeout(timer);
    if(document.hidden||loading||!live())return;
    timer=setTimeout(refresh,!$("error").hidden?8000:Number.isInteger(batch.reportChecked)?1250:2500);
  }
  async function refresh(){
    clearTimeout(timer);
    if(loading||document.hidden)return;
    loading=true;
    $("refresh").disabled=true;
    try{
      const response=await fetch("/api/progress",{cache:"no-store",signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(data?.schema!==1||!Array.isArray(data.batches))throw Error();
      // Older servers can include unrelated entries. Only an explicit watch is eligible.
      const rows=data.batches.filter(row=>row?.id==="watch");
      if(rows.length>1||(rows.length&&!Object.hasOwn(states,rows[0].status)))throw Error();
      batch=rows[0]||null;
      render();
      $("error").hidden=true;
      const time=new Date().toLocaleTimeString("zh-CN",{hour12:false});
      $("sync").textContent=batch?(live()?"自动刷新 · ":"核对于 ")+time:"未连接";
    }catch{
      $("sync").textContent="同步中断";
      $("error").textContent=batch?"当前显示上次核对的结果，可能已过期。请检查本地查看器后刷新。":"暂时无法读取采集进度。请检查本地查看器后刷新。";
      $("error").hidden=false;
    }finally{
      loading=false;
      $("refresh").disabled=false;
      schedule();
    }
  }
  $("metric").onclick=e=>{if(e.target.dataset.metric){metric=e.target.dataset.metric;render()}};
  $("refresh").onclick=refresh;
  document.addEventListener("visibilitychange",()=>document.hidden?clearTimeout(timer):refresh());
  window.addEventListener("pageshow",e=>{if(e.persisted)refresh()});
  refresh();
})();
