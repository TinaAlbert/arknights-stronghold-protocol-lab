"use strict";
window.WeishuFigure=(()=>{
  // Keep existing personal art for regular and elite forms. A substitute or
  // a DIY pick uses its own public character ID, never the displaced card's ID.
  let originals=null;
  function remember(rows){
    if(Array.isArray(rows)&&rows.length)originals=new Map(rows.filter(p=>p.iconId).map(p=>[p.id,p.iconId]));
  }
  function identity(p){
    const id=p?.base_id||p?.id;
    return originals&&p?.kind==="chess"&&p.figure_id&&originals.get(id)!==p.figure_id?p.figure_id:id;
  }
  function roster(cards,rows){
    remember(rows);
    const result=new Map();
    for(const p of cards){
      if(p.kind&&p.kind!=="chess")continue;
      const id=identity(p);
      if(!id||result.has(id))continue;
      result.set(id,{id,name:p.name,profession:p.profession,figure_id:p.figure_id,iconId:p.figure_id});
    }
    for(const p of rows){
      const actual=result.get(p.id);
      result.set(p.id,actual?.figure_id&&p.iconId!==actual.figure_id?
        {...p,...actual,iconId:actual.figure_id,charId:actual.figure_id}:{...actual,...p});
    }
    return result;
  }
  function artKey(p,kind="figure"){
    const id=identity(p);
    if(typeof id!=="string"||!id)return "";
    if(kind==="avatar")return id;
    return kind==="figure"||kind==="illustration"?kind+":"+id:"";
  }
  function source(p,kind){
    const key=artKey(p,kind);
    return (key&&typeof Portraits!=="undefined"&&Portraits.get(key))||"";
  }
  // The last nonzero alpha sample is the foot, even if it is a faint shadow.
  // Scan bounded strips so a large upload never needs a second full-size canvas.
  function inkBox(image){
    const w=image.naturalWidth||image.width,h=image.naturalHeight||image.height;
    const rows=Math.min(h,Math.max(1,Math.floor(262144/w)));
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=rows;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    let left=w,top=h,right=0,bottom=0;
    try{
      for(let y=0;y<h;y+=rows){
        const n=Math.min(rows,h-y);
        ctx.clearRect(0,0,w,n);
        ctx.drawImage(image,0,y,w,n,0,0,w,n);
        const data=ctx.getImageData(0,0,w,n).data;
        for(let i=0;i<n;i++){
          const start=4*w*i+3;
          let a=0,b=w;
          while(a<w&&!data[start+4*a])a++;
          if(a===w)continue;
          while(b>a&&!data[start+4*(b-1)])b--;
          left=Math.min(left,a);right=Math.max(right,b);
          top=Math.min(top,y+i);bottom=y+i+1;
        }
      }
    }finally{canvas.width=canvas.height=1}
    if(!right||(!left&&!top&&right===w&&bottom===h))return null;
    return [left,top,right-left,bottom-top];
  }
  // Replays recreate the field every step. Measure a saved thumbnail only once
  // and leave the stored pixels, preview, parent zoom and CSS mirroring intact.
  const measured=new Map();
  function fit(event){
    const img=event.target;
    if(!(img instanceof HTMLImageElement)||!img.matches(".ws-figure[data-local]>img"))return;
    const src=img.getAttribute("src");
    if(!src?.startsWith("data:image/"))return;
    if(!measured.has(src)){
      if(measured.size>=64)measured.delete(measured.keys().next().value);
      measured.set(src,inkBox(img));
    }
    const box=measured.get(src);
    if(!box)return;
    const [x,y,w,h]=box,W=img.naturalWidth,H=img.naturalHeight;
    const edges=[y,W-x-w,H-y-h,x];
    // Retain the narrow antialias guard of already fitted setup poses.
    if(Math.max(...edges)<=Math.min(2,Math.max(W,H)*.01))return;
    if(CSS.supports("object-view-box","inset(0px)")){
      img.style.setProperty("object-view-box","inset("+edges.map(n=>n+"px").join(" ")+")");
    }else if(CSS.supports("container-type","size")&&CSS.supports("width","1cqh")){
      // Older engines can still fit the same window using the existing image.
      // Mirror about the visible centre rather than the padded canvas centre.
      const host=img.parentElement;
      const center=(x+w/2)/W;
      Object.assign(host.style,{position:"relative",containerType:"size",overflow:"clip"});
      Object.assign(img.style,{position:"absolute",left:"50%",bottom:"0",height:"auto",
        width:"min("+100*W/w+"cqw,"+100*W/h+"cqh)",
        translate:-100*(host.hasAttribute("data-mirror")?1-center:center)+"% "+100*(H-y-h)/H+"%"});
    }
  }
  document.addEventListener("load",fit,true);
  window.addEventListener("player-portraits",()=>measured.clear());
  async function open(p,kind="figure"){
    if(!artKey(p,kind)||p.kind&&p.kind!=="chess")return false;
    const state=game;
    let rows=[];
    try{rows=(await window.setupDesk.catalog()).operators}
    catch{ /* A local custom card is still editable without a catalogue. */ }
    if(state!==game||by("art-panel").open)return false;
    const actual=roster([p],rows);
    PortraitView.open([...actual.values()],"干员",identity(p),kind);
    return true;
  }
  // Only the pre-rendered poses chosen by the local server are available here.
  // Never resolve an identity by name, rank or a partial filename.
  const cast=new Map(),bad=new Set(),motion=matchMedia("(prefers-reduced-motion: reduce)");
  const preference="weishu.bench-motion.1";
  let enabled=true;
  try{enabled=localStorage.getItem(preference)!=="off"}catch{}
  function register(actors){
    cast.clear();bad.clear();framing.clear();legacyPins.clear();
    for(const [id,actor] of Object.entries(actors||{})){
      if(!/^(?:char|token)_[A-Za-z0-9_]{1,59}$/.test(id)||!actor?.front)continue;
      if(Object.values(actor).every(r=>/^[0-9a-f]{64}$/.test(r?.key)))cast.set(id,actor);
    }
  }
  const url=entry=>entry&&!bad.has(entry.key)?"/figures/"+entry.key+".png":"";
  const poster=id=>url(cast.get(id)?.front);
  function stop(host){
    host.removeAttribute("data-playing");
    const sheet=host.querySelector(".ws-strip");
    sheet?.getAnimations().forEach(anim=>anim.cancel());
    sheet?.parentElement.remove();
  }
  // Long weapons may extend far outside the first pose later in the loop.
  // Fit the fallback poster to the loop camera once. Use the alpha centroid
  // and RMS radius of the same pose, never follow a moving head frame by frame.
  const framing=new Map();
  function silhouette(img,w,h){
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    if(!ctx)return;
    ctx.drawImage(img,0,0,w,h,0,0,w,h);
    const pixels=ctx.getImageData(0,0,w,h).data;
    canvas.width=canvas.height=1;
    let mass=0,x=0,y=0,d=0;
    for(let i=3;i<pixels.length;i+=4){
      const a=pixels[i];
      if(!a)continue;
      const j=i>>2,u=j%w+.5,v=h-Math.floor(j/w)-.5;
      mass+=a;x+=a*u;y+=a*v;d+=a*(u*u+v*v);
    }
    if(!mass)return;
    x/=mass;y/=mass;
    return {x:x-w/2,y,r:Math.sqrt(Math.max(0,d/mass-x*x-y*y))};
  }
  const clipFor=(host,actor)=>host.dataset.view==="back"?actor?.idleBack:actor?.idle;
  const legacyPins=new Map();
  // Older installs only have a PNG. Look at the narrow contact strip, ignoring
  // fine transparent fringes. This fallback is never used for calibrated packs.
  function legacyPin(pic,still){
    if(legacyPins.has(still.key))return legacyPins.get(still.key);
    let x=.5,y=1;
    try{
      const {w,h}=still,c=document.createElement("canvas");
      c.width=w;c.height=h;
      const ctx=c.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(pic,0,0,w,h);
      const a=ctx.getImageData(0,0,w,h).data;
      const centers=[];
      let floor=0;
      for(let j=h-1;j>=.72*h&&centers.length<Math.max(3,h*.042);j--){
        const ink=[];
        for(let i=0;i<w;i++)if(a[4*(j*w+i)+3]>130)ink.push(i);
        if(ink.length<Math.max(2,w*.044))continue;
        if(!floor)floor=j+1;
        const cut=Math.floor(ink.length*.07);
        centers.push((ink[cut]+ink[ink.length-cut-1]+1)/(2*w));
      }
      if(centers.length&&floor>.80*h){
        x=Math.max(.23,Math.min(.77,centers.sort((a,b)=>a-b)[centers.length>>1]));
        y=floor/h;
      }
    }catch{} // A static picture can still be displayed if canvas readback is unavailable.
    legacyPins.set(still.key,{x,y});
    return {x,y};
  }
  // A long lance and an upright body may use the same canvas. Measure the
  // middle 94% of the ink and its area, never the empty margins or attack arc.
  // A single small read per still also works before any motion sheet arrives.
  const bodies=new WeakMap(),gearScales=new Map(),clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
  function opticalInk(img){
    try{
      const canvas=document.createElement("canvas"),long=Math.max(img.naturalWidth,img.naturalHeight);
      if(!long)return;
      const w=canvas.width=Math.max(1,Math.round(64*img.naturalWidth/long));
      const h=canvas.height=Math.max(1,Math.round(64*img.naturalHeight/long));
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      if(!ctx)return;
      ctx.imageSmoothingQuality="high";
      ctx.drawImage(img,0,0,w,h);
      const p=ctx.getImageData(0,0,w,h).data;
      const rows=new Uint16Array(h),cols=new Uint16Array(w);
      let mass=0;
      for(let y=0,i=3;y<h;y++)for(let x=0;x<w;x++,i+=4){
        const a=p[i];rows[y]+=a;cols[x]+=a;mass+=a;
      }
      if(mass<255)return;
      function trim(bins,step,ratio){
        let remain=ratio*mass,i=step>0?0:bins.length-1,count=0;
        while(remain>0&&i>=0&&i<bins.length){
          if(remain<bins[i])return (count+remain/bins[i])/bins.length;
          remain-=bins[i];i+=step;count++;
        }
        return count/bins.length;
      }
      const span=bins=>1-trim(bins,1,.03)-trim(bins,-1,.03);
      return {x:span(cols),y:span(rows),area:mass/(255*w*h),
        left:trim(cols,1,.001),right:1-trim(cols,-1,.001)};
    }catch{return} // Private contexts may deny canvas reads. Keep the original fit.
  }
  function bodyMetrics(pic,still){
    if(!bodies.has(still)){
      const ink=opticalInk(pic);
      // Height carries most of the human silhouette. Area tempers bulky
      // clothing without letting a horizontal weapon dictate the scale.
      const size=ink?.y ? .72*ink.y*still.uh+.28*Math.sqrt(ink.area*still.uw*still.uh)/.72 : 0;
      bodies.set(still,{size,left:ink?.left??0,right:ink?.right??1});
    }
    return bodies.get(still);
  }
  function gearSize(img){
    if(!img.matches("#temp .stowed img.face,#shop .shop-card[data-gear] img.face"))return;
    const src=img.currentSrc||img.src;
    if(!gearScales.has(src)){
      const ink=opticalInk(img);
      let scale=0;
      if(ink){
        const w=img.naturalWidth,h=img.naturalHeight;
        const extent=(.6*Math.max(ink.x*w,ink.y*h)+.4*Math.sqrt(ink.area*w*h)/.70)/Math.max(w,h);
        // Let the rack carry a little more weight than a shop thumbnail.
        scale=.82/extent;
      }
      if(gearScales.size>=128)gearScales.delete(gearScales.keys().next().value);
      gearScales.set(src,scale);
    }
    const rack=img.closest("#temp");
    const scale=gearScales.get(src);
    if(scale)img.style.scale=String(rack?clamp(scale,.88,1.15):clamp(scale*.95,.86,1.12));
  }
  window.addEventListener("player-portraits",()=>gearScales.clear());
  // The idle camera is wider than the poster when props swing. Seat both
  // around the same foot mark without sampling or decoding the loop on pause.
  function seat(host,pic,still,idle){
    const clip=host.querySelector(".ws-idle");
    if(pic.style.translate&&(!clip||clip.style.translate))return;
    const {size,left,right}=bodyMetrics(pic,still);
    const w=idle.uw,h=w*idle.h/idle.w;
    // Allow a small guard around the central 99.8% of the poster in wide
    // frames. A trailing particle can cross the window, never another card.
    const width=size?Math.max(w*.79,still.uw*.92,still.uw*(right-left+2/64),size/.735):w;
    const height=clamp(size/.75,h,1.26*h),visible=Math.min(width,w);
    const frame=-idle.ax*w/10000,foot=still.ax*still.uw/10000;
    const margin=clamp(frame+(w-visible)/2,right*still.uw-foot-visible,left*still.uw-foot);
    const spare=(w-visible)*.18;
    const start=clamp(margin,frame+spare,frame+w-visible-spare),offset=start-frame;
    const drop=Math.max(0,.94-idle.ay/10000)*h;
    const pixels=n=>"min("+100*n/width+"cqw,"+100*n/height+"cqh)";
    const common={position:"absolute",left:"50%",bottom:"0",height:"auto"};
    if(!pic.style.translate){
      // The crop protects the visible weapon. It must not decide where
      // the body stands. Place the foot pin at the seat origin in both views.
      const dx=-100*foot/still.uw;
      const dy=100-still.ay/100-100*drop/(still.uw*still.h/still.w);
      Object.assign(pic.style,common,{width:pixels(still.uw),translate:dx+"% "+dy+"%"});
      if(visible<w){
        const a=100*(start+foot)/still.uw,b=100-a-100*visible/still.uw;
        pic.style.clipPath="inset(0 "+Math.max(0,b)+"% 0 "+Math.max(0,a)+"%)";
      }
    }
    if(clip&&!clip.style.translate){
      const dy=100-idle.ay/100-100*drop/h;
      Object.assign(clip.style,common,{width:pixels(visible),aspectRatio:visible+"/"+h,
        translate:100*start/visible+"% "+dy+"%"});
      if(visible<w)Object.assign(clip.firstChild.style,{position:"relative",
        left:-100*offset/visible+"%",width:100*idle.cols*w/visible+"%"});
    }
  }
  function ground(host,clip){
    const actor=cast.get(host.dataset.baked),pic=host.querySelector(".ws-still");
    const still=actor?.[host.dataset.view],idle=clipFor(host,actor);
    if(!pic?.naturalWidth||!still||!CSS.supports("width","1cqh"))return false;
    const mirrored=host.hasAttribute("data-mirror");
    if(!still.uw){
      const {x,y}=legacyPin(pic,still),k=mirrored?-1:1;
      // Shift inside the cell, leaving the button and its shadow stationary.
      const distance=(.5-x)*100*k;
      const dx=distance<0?"-":"";
      host.style.left="calc("+dx+"1 * min("+Math.abs(distance)+"%,"+
        Math.abs(distance)*still.w/still.h+"cqh))";
      host.style.top=100*(1-y)+"%";
      return false;
    }
    const arrival=host.querySelector(".ws-deploy");
    if(pic.style.translate&&(!clip||clip.style.translate)&&(!arrival||arrival.style.translate))return true;
    const views=[still,idle].filter(v=>v?.uw);
    // Size from the shared world scale. Reserve space for a long reach without
    // shrinking the body to fit the centred bounding box of a sweeping weapon.
    const summon=host.dataset.baked.startsWith("token_");
    let width=Math.max(summon?3200:3880,...views.map(v=>
      v.uw*Math.max(.88,1.46*Math.max(v.ax/10000,1-v.ax/10000))));
    let height=Math.max(summon?3450:3950,...views.map(v=>v.uh*v.ay/10000*.99));
    const size=summon?0:bodyMetrics(pic,still).size;
    if(size){
      // Bounded corrections. Keep the deployment arc out of the calculation.
      width=clamp(size/.86,width*.94,width*1.10);
      height=clamp(size/.815,Math.min(height*.947,Math.max(height*.82,still.uh*.99)),height*1.11);
    }
    function pin(node,view){
      if(!node||!view?.uw)return;
      const x=mirrored?10000-view.ax:view.ax;
      Object.assign(node.style,{position:"absolute",left:"50%",bottom:"0",height:"auto",
        width:"min("+100*view.uw/width+"cqw,"+100*view.uw/height+"cqh)",
        translate:(-x/100)+"% "+(100-view.ay/100)+"%"});
    }
    host.style.left="";host.style.top="";
    pin(pic,still);
    pin(clip,idle);
    pin(arrival,deployFor(host,actor));
    return true;
  }
  function framePoster(host){
    if(host?.hasAttribute("data-board")){
      if(ground(host,host.querySelector(".ws-idle")))return;
      if(host.dataset.view==="back"||host.hasAttribute("data-mirror"))return;
    }
    if(!host?.hasAttribute("data-rest"))return;
    const pic=host.querySelector(".ws-still"),actor=cast.get(host.dataset.baked);
    if(!pic?.naturalWidth||!actor?.idle||!CSS.supports("width","1cqh"))return;
    const {idle,front}=actor;
    if(front.uw&&idle.uw&&host.closest(".bench-unit")&&!host.dataset.baked.startsWith("token_")){
      seat(host,pic,front,idle);
      return;
    }
    if(!framing.has(idle.key)){
      const strip=host.querySelector(".ws-strip");
      if(!strip?.naturalWidth)return;
      let a,b;
      try{a=silhouette(pic,front.w,front.h);b=silhouette(strip,idle.w,idle.h)}
      catch{return} // Pixel readback may be disabled. Playback is still usable.
      if(!a||!b||!(a.r>0&&b.r>0))return;
      const k=b.r/a.r,w=front.w*k,h=front.h*k;
      if(w>idle.w*1.08||h>idle.h*1.08||Math.min(w,h)<1)return;
      const dx=(b.x-a.x*k)/w,dy=(a.y*k-b.y)/h;
      framing.set(idle.key,{position:"absolute",left:"50%",bottom:"0",height:"auto",
        width:"min("+100*w/idle.w+"cqw,"+100*w/idle.h+"cqh)",
        translate:100*(dx-.5)+"% "+100*dy+"%"});
    }
    Object.assign(pic.style,framing.get(idle.key));
  }
  const deployFor=(host,actor)=>host.dataset.view==="back"?actor?.deployBack:actor?.deploy;
  // A loop has a duplicated first pose at t=1. A deployment includes the
  // sampled pose at t=1, so the last interval lands on its original endpoint.
  const paths=new WeakMap();
  function positionsFor(view,loop){
    // Reuse the immutable path, not a running player. Copies keep independent phases.
    if(paths.has(view))return paths.get(view);
    const {frames,cols}=view;
    const rows=Math.ceil(frames/cols),steps=loop?frames:Math.max(1,frames-1);
    const path=Array.from({length:steps+1},(_,i)=>{
      const j=loop?i%frames:Math.min(i,frames-1);
      const x=-100*(j%cols)/cols,y=-100*Math.floor(j/cols)/rows;
      return {offset:i/steps,transform:"translate("+x+"%,"+y+"%)",easing:"steps(1,end)"};
    });
    paths.set(view,path);
    return path;
  }
  // One accepted action can move two operators. Each landing owns its
  // pending load and timeline, while navigation cancels the entire step.
  const entrances=new Map();
  function cancelDeploy(){
    for(const dispose of entrances.values())dispose();
  }
  function enter(hosts,rate=1){
    cancelDeploy();
    if(!enabled||motion.matches||document.hidden||!Element.prototype.animate)return;
    for(const host of Array.isArray(hosts)?hosts:[hosts]){
      if(host?.isConnected&&host.matches("#board .unit .ws-figure[data-baked][data-board]")&&
         !entrances.has(host))land(host,rate);
    }
  }
  function land(host,rate){
    const actor=cast.get(host.dataset.baked),action=deployFor(host,actor);
    const src=url(action),poster=host.querySelector(".ws-still"),view=host.dataset.view;
    if(!src||!poster||!action.uw||!actor?.[view]?.uw||!CSS.supports("width","1cqh"))return;
    const {cols,frames,w,h,ms}=action,rows=Math.ceil(frames/cols);
    const clip=document.createElement("span"),img=document.createElement("img");
    clip.className="ws-deploy";clip.style.aspectRatio=w+"/"+h;
    img.className="ws-entrance";img.draggable=false;img.alt="";
    img.style.width=100*cols+"%";img.style.height=100*rows+"%";
    clip.append(img);
    let player;
    function dispose(){
      if(entrances.get(host)!==dispose)return;
      entrances.delete(host);
      clearTimeout(limit);
      poster.removeEventListener("load",begin);
      poster.removeEventListener("error",dispose);
      img.onload=img.onerror=null;
      if(player){player.onfinish=null;player.cancel()}
      clip.remove();
      host.removeAttribute("data-arriving");
      host.removeAttribute("data-deploying");
    }
    entrances.set(host,dispose);
    // A delayed picture must never cover a unit after the player moved on.
    const limit=setTimeout(dispose,350);
    function begin(){
      if(entrances.get(host)!==dispose||player)return;
      if(!host.isConnected||view!==host.dataset.view||!enabled||motion.matches||document.hidden)return dispose();
      if(!poster.complete||!img.complete)return;
      if(img.naturalWidth!==cols*w||img.naturalHeight!==rows*h||!poster.naturalWidth)return dispose();
      host.append(clip);
      if(!ground(host,host.querySelector(".ws-idle")))return dispose();
      clearTimeout(limit);
      player=img.animate(positionsFor(action,false),{duration:ms,iterations:1,fill:"forwards"});
      player.playbackRate=rate;
      host.setAttribute("data-deploying","");
      host.removeAttribute("data-arriving");
      player.onfinish=()=>{
        if(entrances.get(host)!==dispose)return;
        // Pose zero of this exact view is the intended landing pose.
        host.querySelector(".ws-strip")?.getAnimations().forEach(a=>a.currentTime=0);
        dispose();
      };
    }
    host.setAttribute("data-arriving","");
    poster.addEventListener("load",begin);
    poster.addEventListener("error",dispose);
    img.onload=begin;img.onerror=dispose;
    img.src=src;
  }
  function start(host,img,idle){
    if(!host.isConnected||host.querySelector(".ws-strip")!==img||
       !enabled||motion.matches||!img.complete||img.getAnimations().length)return;
    const {cols,frames,w,h,ms}=idle,rows=Math.ceil(frames/cols);
    if(img.naturalWidth!==cols*w||img.naturalHeight!==rows*h){
      bad.add(idle.key);stop(host);return;
    }
    framePoster(host);
    const positions=positionsFor(idle,true);
    // A duplicate card keeps its own phase. Reattaching a pending image after
    // cancelling a try-on must not create a second timeline.
    const phase=Number(host.dataset.rest)||0;
    const player=img.animate(positions,{duration:ms,iterations:Infinity});
    player.currentTime=(performance.now()+phase*613)%ms;
    if(document.hidden)player.pause();
    host.setAttribute("data-playing","");
  }
  function play(host){
    if(!host.isConnected||!host.hasAttribute("data-rest"))return;
    const sheet=host.querySelector(".ws-strip");
    if(!enabled||motion.matches){stop(host);return}
    if(document.hidden){
      sheet?.getAnimations().forEach(anim=>anim.pause());
      return;
    }
    const idle=clipFor(host,cast.get(host.dataset.baked));
    if(!url(idle)||!Element.prototype.animate)return;
    if(sheet){
      for(const anim of sheet.getAnimations())if(anim.playState==="paused")anim.play();
      start(host,sheet,idle);
      return;
    }
    const {cols,frames,w,h}=idle,rows=Math.ceil(frames/cols);
    const clip=document.createElement("span"),img=document.createElement("img");
    clip.className="ws-idle";
    clip.style.aspectRatio=w+"/"+h;
    clip.style.width="min(100cqw,"+100*w/h+"cqh)";
    img.className="ws-strip";img.draggable=false;img.alt="";
    img.decoding="async";
    img.style.width=100*cols+"%";
    img.style.height=100*rows+"%";
    img.onerror=()=>{
      if(!host.isConnected||host.querySelector(".ws-strip")!==img)return;
      bad.add(idle.key);stop(host);
    };
    img.onload=()=>start(host,img,idle);
    clip.append(img);host.append(clip);
    if(host.hasAttribute("data-board"))ground(host,clip);
    img.src=url(idle);
  }
  function resync(){
    if(!enabled||motion.matches||document.hidden)cancelDeploy();
    for(const host of document.querySelectorAll(".ws-figure[data-rest]")){
      if(host.querySelector(".ws-still")?.naturalWidth)play(host);
    }
    const input=document.querySelector("#bench-motion");
    if(input){input.disabled=motion.matches;input.checked=enabled&&!motion.matches}
  }
  document.addEventListener("visibilitychange",resync);
  motion.addEventListener("change",resync);
  function preferenceControl(parent){
    if(!cast.size)return;
    const label=document.createElement("label"),input=document.createElement("input");
    label.className="bench-motion";
    input.id="bench-motion";input.type="checkbox";
    input.disabled=motion.matches;input.checked=enabled&&!motion.matches;
    label.title="同时控制部署与待机动画。系统开启减少动态效果时，自动显示静态姿态";
    input.onchange=()=>{
      enabled=input.checked;
      try{localStorage.setItem(preference,enabled?"on":"off")}catch{}
      resync();
    };
    label.append(input,"部署与待机动画");parent.append(label);
  }
  // Try-on temporarily detaches original cards. Ignore late events from old
  // requests, and only restore the image belonging to the current UID.
  function displayCard(host){
    const actor=host.closest(".board-actor,.bench-unit");
    const btn=actor?.closest("[data-index]");
    if(!btn||!host.isConnected||!actor.contains(host))return;
    const zone=btn.dataset.zone;
    const card=current()?.[zone]?.[Number(btn.dataset.index)];
    if(!card||host.dataset.baked&&card.figure_id!==host.dataset.baked)return;
    return {card,btn,actor,zone};
  }
  function alternative(state){
    const fallback=PortraitView.operator(state.card);
    return state.zone==="hand"?fallback:'<span class="portrait">'+fallback+'</span>';
  }
  function imageFailed(img){
    const host=img?.parentElement;
    if(!host?.matches(".ws-figure")||!host.isConnected)return;
    const match=/\/figures\/([0-9a-f]{64})\.png$/.exec(img.src);
    if(match){
      bad.add(match[1]);
      const front=poster(host.dataset.baked);
      if(front){
        stop(host);
        host.dataset.view="front";img.removeAttribute("style");img.src=front;
        return;
      }
    }
    const state=displayCard(host);
    if(!state){host.remove();return}
    const {card,btn,actor,zone}=state;
    if(host.hasAttribute("data-local")){
      const next=render(card,{facing:host.dataset.faceDir,reserve:zone==="hand",preview:""});
      if(next){actor.innerHTML=next;return}
    }
    btn.classList.remove("has-sprite");
    actor.innerHTML=alternative(state);
    if(zone==="hand")btn.querySelector(":scope>.class-mark")?.remove();
  }
  function restore(){
    for(const img of document.querySelectorAll(".ws-figure>.ws-still,.ws-figure[data-local]>img")){
      if(!img.complete)continue;
      if(!img.naturalWidth){imageFailed(img);continue}
      const host=img.parentElement;
      host.querySelector(".ws-loading")?.remove();
      if(host.hasAttribute("data-local"))fit({target:img});
      else framePoster(host);
    }
    resync();
  }
  let pending;
  function slowFallback(){
    if(pending)return;
    pending=setTimeout(()=>{
      pending=0;
      for(const img of document.querySelectorAll("#board .ws-still,#hand .ws-still")){
        const host=img.parentElement;
        if(img.complete||host.querySelector(".ws-loading"))continue;
        const state=displayCard(host);
        if(!state)continue;
        const preview=document.createElement("span");
        preview.className="ws-loading";preview.innerHTML=alternative(state);
        host.append(preview);
      }
    },140);
  }
  document.addEventListener("load",event=>{
    const img=event.target;
    if(!(img instanceof HTMLImageElement))return;
    if(img.classList.contains("face"))return gearSize(img);
    if(!img.classList.contains("ws-still"))return;
    img.parentElement.querySelector(".ws-loading")?.remove();
    framePoster(img.parentElement);
    play(img.parentElement);
  },true);
  document.addEventListener("error",event=>{
    const img=event.target;
    if(img instanceof HTMLImageElement&&img.matches(".ws-figure>.ws-still,.ws-figure[data-local]>img"))imageFailed(img);
  },true);
  function render(p,opt={}){
    if(!p||p.kind&&!["chess","token"].includes(p.kind))return "";
    const face=String(opt.facing).toLowerCase();
    const dir=["left","right","up","down"].includes(face)?face:"right";
    const tag='<span class="ws-figure" style="min-width:0;min-height:0" aria-hidden="true" data-face-dir="'+dir+'"'+
      (dir==="left"?' data-mirror':'');
    const local=opt.preview!==undefined?
      (/^data:image\/(?:webp|png|jpeg);base64,/.test(opt.preview)?opt.preview:""):
      p.kind!=="token"&&source(p,"figure");
    if(local)return tag+' data-local><img draggable="false" alt="" src="'+esc(local)+'"></span>';
    const id=p.figure_id,actor=cast.get(id);
    if(!actor)return "";
    const back=dir==="up"&&url(actor.back);
    const src=back||url(actor.front);
    if(!src)return "";
    slowFallback();
    const phase=Number.isSafeInteger(p.uid)?p.uid:p.slot||0;
    const idle=!opt.still&&(back?actor.idleBack:actor.idle)?' data-rest="'+esc(String(phase))+'"':"";
    const board=opt.reserve?"":" data-board";
    return tag+' data-baked="'+esc(id)+'" data-view="'+(back?"back":"front")+'"'+board+idle+
      '><img class="ws-still" alt="" draggable="false" src="'+src+'"></span>';
  }
  return Object.freeze({render,enter,cancelDeploy,source,artKey,open,inkBox,register,poster,preferenceControl,restore,remember,identity,roster});
})();

// Read only the setup pose from a player-selected Spine 3.8 export.
// The measurement UI never loads code, URLs, animation events or audio from a file.
// The same internal records are used for checked JSON and binary input.
window.SetupPose=(()=>{
  const mib=1024*1024, utf=new TextDecoder("utf-8",{fatal:true});
  const fail=m=>{throw new Error(m)};
  const expect=(test,msg="文件内容不完整或超出预览限制。")=>{if(!test)fail(msg)};
  const num=(n,d=0)=>{n??=d;expect(Number.isFinite(n)&&Math.abs(n)<=1e6);return n};
  const name=s=>{expect(typeof s==="string"&&s.length&&s.length<1024);return s};
  const checkVersion=v=>expect(/^3\.8(?:\.|$)/.test(v),"仅支持 Spine 3.8 骨骼。");
  const typenames=["region","boundingbox","mesh","linkedmesh","path","point","clipping"];
  function binary(bytes,onMotion){
    let p=0;
    const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    function take(n){
      expect(n>=0&&p+n<=bytes.length);
      p+=n;
      return p-n;
    }
    const byte=()=>bytes[take(1)],f32=()=>num(dv.getFloat32(take(4)));
    function uint(cap=500000){
      let n=0;
      for(let k=1;k<=2**28;k*=128){
        const b=byte();
        n+=(b&127)*k;
        if(b<128){expect(n<=cap);return n}
      }
      fail("骨骼索引过长。");
    }
    const many=(n,make)=>Array.from({length:n},(_,i)=>make(i));
    function str(){
      const n=uint(65536)-1;
      if(n<=0)return "";
      const i=take(n);
      return utf.decode(bytes.subarray(i,i+n));
    }
    function color(){return dv.getUint32(take(4)).toString(16).padStart(8,"0")}
    function shorts(){return many(uint(160000),()=>dv.getUint16(take(2)))}
    function coords(n){
      if(!byte())return many(n*2,f32);
      const a=[];
      for(let i=0;i<n;i++){
        const count=uint(128);
        expect(count>0&&a.length+count*4<500000);
        a.push(count);
        for(let j=0;j<count;j++)a.push(uint(2047),f32(),f32(),f32());
      }
      return a;
    }
    str();checkVersion(str());take(16);
    const withExtras=byte();
    if(withExtras){take(4);str();str()}
    const strings=["",...many(uint(32768),str)];
    const ref=()=>strings[uint(strings.length-1)];
    const bones=many(uint(2048),i=>{
      const key=name(str()),parent=i?uint(i-1):-1;
      const [rotation,x,y,scaleX,scaleY,shearX,shearY]=many(7,f32);
      const length=f32(),transform=uint(4);
      take(withExtras?5:1);
      return {name:key,parent,rotation,x,y,scaleX,scaleY,shearX,shearY,transform,length};
    });
    const slots=many(uint(4096),()=>{
      const key=name(str()),bone=uint(bones.length-1),tint=color();
      take(4);
      return {name:key,bone,color:tint,attachment:ref(),blend:uint(3)};
    });
    // The manual import is a setup preview. The offline baker can request the
    // constraint table and the cursor after skins to sample a named motion.
    const links=[[],[],[]];
    let constraints=0;
    for(const kind of [0,1,2]){
      const n=uint(2048);
      constraints+=n;
      for(let i=0;i<n;i++){
        const label=str(),order=uint(),skin=byte();
        const ids=many(uint(2048),()=>uint(bones.length-1)),target=uint();
        const link={label,order,skin,ids,target,kind};
        if(kind===0){
          Object.assign(link,{mix:f32(),soft:f32(),bend:byte()===1?1:-1,
            compress:byte(),stretch:byte(),uniform:byte()});
        }else if(kind===1){
          link.local=byte();link.relative=byte();
          link.offset=many(6,f32);link.weights=many(4,f32);
        }else{uint();uint();uint();take(20)}
        links[kind].push(link);
      }
    }
    function attachment(key){
      const label=ref()||key,type=typenames[byte()];
      expect(type);
      const a={name:label,type};
      switch(type){
        case "region":
          a.path=ref()||label;
          [a.rotation,a.x,a.y,a.scaleX,a.scaleY,a.width,a.height]=many(7,f32);
          a.color=color();
          break;
        case "mesh":{
          a.path=ref()||label;a.color=color();
          const n=uint(32000);
          a.uvs=many(2*n,f32);a.triangles=shorts();a.vertices=coords(n);
          uint();
          if(withExtras){shorts();take(8)}
          break;
        }
        case "linkedmesh":
          a.path=ref()||label;a.color=color();a.skin=ref();a.parent=ref();
          take(withExtras?9:1);break;
        case "path":{
          take(2);const n=uint(32000);coords(n);
          take(4*Math.floor(n/3)+(withExtras?4:0));break;
        }
        case "point":take(withExtras?16:12);break;
        default:
          if(type==="clipping")a.end=slots[uint(slots.length-1)].name;
          a.vertexCount=uint(32000);a.vertices=coords(a.vertexCount);
          if(withExtras)take(4);
      }
      return a;
    }
    function skin(){
      const out=Object.create(null);
      const count=uint(slots.length);
      for(let i=0;i<count;i++){
        const slot=slots[uint(slots.length-1)].name;
        const map=Object.create(null);
        const n=uint(8192);
        for(let j=0;j<n;j++){
          const key=name(ref());
          expect(!Object.hasOwn(map,key));map[key]=attachment(key);
        }
        out[slot]=map;
      }
      return out;
    }
    const skins=[{name:"default",attachments:skin()}];
    const n=uint(512);
    for(let i=0;i<n;i++){
      const key=name(ref());
      for(let j=0;j<4;j++){
        let size=uint(4096);
        while(size--)uint();
      }
      skins.push({name:key,attachments:skin()});
    }
    const rig={bones,slots,skins,constraints};
    return onMotion?onMotion(rig,links,{take,uint,f32,str,ref,byte,color,many}):rig;
  }
  function decode(bytes){
    expect(bytes.length>4&&bytes.length<=8*mib,"骨骼文件必须小于 8 MiB。");
    const start=bytes.subarray(0,Math.min(bytes.length,64));
    const header=new TextDecoder().decode(start).trimStart();
    if(!header.startsWith("{"))return binary(bytes);
    const data=JSON.parse(utf.decode(bytes));
    checkVersion(data?.skeleton?.spine);
    const {bones,slots,skins}=data;
    expect(Array.isArray(bones)&&bones.length>0&&bones.length<=2048&&
      Array.isArray(slots)&&slots.length<=4096&&Array.isArray(skins)&&skins.length<=512);
    return {bones,slots,skins,constraints:["ik","transform","path"].some(k=>data[k]?.length)};
  }
  // A texture page can carry hundreds of disjoint pieces. They must never go
  // through the ordinary avatar import one by one.
  function parseAtlas(text){
    expect(text.length<=2*mib);
    const pages=[],regions=new Map();
    let page=null,entry=null;
    for(const raw of text.replace(/^\uFEFF/,"").split(/\r?\n/)){
      const line=raw.trim();
      if(!line){page=entry=null;continue}
      const split=line.indexOf(":");
      if(!page){
        expect(!/[\/\\:]/.test(line)&&/\.png$/i.test(line),"图集只能引用当前目录的 PNG 文件。");
        expect(pages.length<8,"每套最多支持 8 张纹理。");
        entry=page=Object.assign(Object.create(null),{filename:line});pages.push(page);
      }else if(split<0){
        expect(!regions.has(line)&&regions.size<16000,"图集中部件重名或数量过多。");
        entry=Object.create(null);regions.set(name(line),{page,fields:entry});
      }else{
        const k=line.slice(0,split).trim();
        if(["size","pma","rotate","xy","orig","offset","bounds","offsets"].includes(k)){
          entry[k]=line.slice(split+1).trim();
        }
      }
    }
    expect(regions.size,"没有找到图集中的部件。");
    return {pages,regions};
  }
  function numbers(s,n){
    const parts=String(s).split(",").map(x=>x.trim());
    expect(parts.length===n&&parts.every(x=>/^-?\d+$/.test(x)&&Number.isSafeInteger(Number(x))),
      "图集的坐标和尺寸需要完整的整数像素值。");
    return parts.map(x=>num(Number(x)));
  }
  function region(record,images){
    expect(record,"图集缺少当前姿态需要的部件。");
    const {page,fields:f}=record;
    const image=images.get(page);
    const [x,y,w,h]=f.bounds?numbers(f.bounds,4):[...numbers(f.xy,2),...numbers(f.size,2)];
    const rotation=({false:0,true:90})[f.rotate]??Number(f.rotate||0);
    expect([0,90,180,270].includes(rotation),"图集旋转须为 90° 的整数倍。");
    const rotated=rotation===90||rotation===270;
    expect(w>0&&h>0&&x>=0&&y>=0&&x+(rotated?h:w)<=image.width&&y+(rotated?w:h)<=image.height,
      "部件超出纹理边界，请核对图集和纹理版本。");
    const [ox,oy,ow,oh]=f.offsets?numbers(f.offsets,4):
      [...(f.offset?numbers(f.offset,2):[0,0]),...(f.orig?numbers(f.orig,2):[w,h])];
    expect(ow>0&&oh>0&&ox>=0&&oy>=0&&ox+w<=ow&&oy+h<=oh,
      "裁边位置超出原图，请核对部件尺寸和偏移。");
    return {image,x,y,w,h,ox,oy,ow,oh,rotation};
  }
  // Local bone coordinates use a positive vertical axis. The final image flips
  // that axis exactly once, after all parent and mesh weights have been applied.
  const rad=Math.PI/180;
  const xy=([a,b,c,d,x,y],u,v)=>[a*u+c*v+x,b*u+d*v+y];
  const identity=[1,0,0,1,0,0];
  function transform(parent,b){
    const r=num(b.rotation),u=(r+num(b.shearX))*rad,v=(90+r+num(b.shearY))*rad;
    const sx=num(b.scaleX,1),sy=num(b.scaleY,1),p=xy(parent,num(b.x),num(b.y));
    const basis=b.transform===1||b.transform==="onlyTranslation"?identity:parent;
    const [a,c,d,e]=basis;
    const col=(angle,k)=>[(a*Math.cos(angle)+d*Math.sin(angle))*k,(c*Math.cos(angle)+e*Math.sin(angle))*k];
    const mat=[...col(u,sx),...col(v,sy),...p];
    expect(mat.every(n=>Number.isFinite(n)&&Math.abs(n)<1e7),"骨骼的变换超出范围。");
    return mat;
  }
  function rgb(s){
    if(!s)return [1,1,1,1];
    expect(/^[a-f0-9]{8}$/i.test(s));
    return [0,2,4,6].map(i=>parseInt(s.slice(i,i+2),16)/255);
  }
  function vertices(a,bone,all,n){
    const v=a.vertices;
    expect(n>0&&Number.isInteger(n)&&n<=32000&&Array.isArray(v)&&v.length>0&&v.length<500000);
    const pts=[];
    let k=0;
    for(let i=0;i<n;i++){
      if(v.length===n*2){pts.push(xy(bone,num(v[k++]),num(v[k++])));continue}
      const c=v[k++];
      expect(Number.isInteger(c)&&c>0&&c<=128);
      let x=0,y=0;
      for(let j=0;j<c;j++){
        const idx=v[k++];
        expect(Number.isInteger(idx)&&all[idx]&&k+3<=v.length);
        const p=xy(all[idx],num(v[k++]),num(v[k++])),w=num(v[k++]);
        x+=w*p[0];y+=w*p[1];
      }
      pts.push([x,y]);
    }
    expect(k===v.length);
    return pts;
  }
  function shape(a,bone,all,r){
    const {ox,oy,ow,oh,w,h}=r;
    if(a.type==="mesh"){
      const uv=a.uvs,indices=a.triangles;
      expect(Array.isArray(uv)&&Array.isArray(indices)&&indices.length<=160000&&indices.length%3===0);
      const pts=vertices(a,bone,all,uv.length/2);
      expect(indices.every(i=>Number.isInteger(i)&&i>=0&&i<pts.length));
      const tex=pts.map((v,i)=>[ow*num(uv[2*i])-ox,oh*num(uv[2*i+1])-oh+oy+h]);
      return {pts,tex,indices};
    }
    const mat=transform(bone,a),width=num(a.width,ow),height=num(a.height,oh);
    const tex=[[0,0],[w,0],[w,h],[0,h]];
    const pts=tex.map(([s,t])=>xy(mat,width*((ox+s)/ow-.5),height*((oy+h-t)/oh-.5)));
    return {pts,tex,indices:[0,1,2,0,2,3]};
  }
  function layout(rig,atlas,images,skinName){
    const named=new Map(),all=[],layers=[];
    let approximate=!!rig.constraints;
    for(const b of rig.bones){
      const {parent:id,transform:mode}=b;
      expect(!named.has(name(b.name)));
      const parent=id==null||id===-1?identity:Number.isInteger(id)?all[id]:named.get(id);
      expect(parent,"未找到父骨骼。");
      if(mode&&!["normal","onlyTranslation",1].includes(mode))approximate=true;
      const mat=rig.world?.[all.length]||transform(parent,b);
      all.push(mat);named.set(b.name,mat);
    }
    const skins=new Map(rig.skins.map(s=>[name(s.name),s.attachments]));
    const first=skinName||([...skins.keys()].find(k=>k!=="default"&&!skins.has("default"))||"default");
    expect(skins.has(first),"没有可显示的默认皮肤。");
    function lookup(s,key,skin=first){
      for(const id of [skin,"default"]){
        const slots=skins.get(id);
        if(slots&&Object.hasOwn(slots,s)&&Object.hasOwn(slots[s],key))return slots[s][key];
      }
      return null;
    }
    let count=0;
    for(const slot of rig.slots){
      const {attachment:key,name:sn}=slot;
      if(!key)continue;
      const bone=Number.isInteger(slot.bone)?all[slot.bone]:named.get(slot.bone);
      expect(bone,"没有找到插槽对应的骨骼。");
      let a=lookup(sn,key);
      if(!a)continue;
      if(a.type==="linkedmesh"){
        const mesh=lookup(sn,a.parent,a.skin||"default");
        expect(mesh?.type==="mesh","没有找到关联的网格。");
        a={...mesh,color:a.color||mesh.color,path:a.path||a.name||key};
      }
      if(["point","boundingbox","path"].includes(a.type))continue;
      if(a.type==="clipping"){approximate=true;continue}
      expect(!a.type||a.type==="region"||a.type==="mesh","不支持这种骨骼部件。");
      const tint=rgb(a.color),color=rgb(slot.color).map((c,i)=>tint[i]*c);
      if(!color[3])continue;
      const r=region(atlas.regions.get(a.path||a.name||key),images);
      const part=shape(a,bone,all,r);
      count+=part.indices.length;
      expect(count<=320000,"网格过于复杂，无法生成静态预览。");
      layers.push({...part,r,color,blend:slot.blend,name:sn});
    }
    expect(layers.length,"默认姿态没有可见部件，请提供完整静态图。");
    return {layers,approximate};
  }
  async function pixels(page,file,alpha){
    expect(file&&file.size>0&&file.size<=8*mib,"纹理缺失或超过 8 MiB。");
    const bitmap=await Portraits.texture(file);
    try{
      const {width,height}=bitmap;
      if(page.size){
        const size=numbers(page.size,2);
        expect(width===size[0]&&height===size[1],"图集与 PNG 的宽高不一致。");
      }
      const canvas=document.createElement("canvas");
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(bitmap,0,0);
      const bytes=ctx.getImageData(0,0,width,height).data;
      canvas.width=canvas.height=1;
      let pma=alpha==="pma";
      if(alpha==="auto"){
        if(page.pma!=null)pma=page.pma==="true";
        else{
          // A non-opaque pixel with any channel greater than alpha cannot be PMA.
          let partial=0,straight=0;
          for(let i=0;i<bytes.length;i+=4){
            const a=bytes[i+3];
            if(a<16||a>239)continue;
            partial++;
            if(Math.max(bytes[i],bytes[i+1],bytes[i+2])>a+6)straight++;
          }
          pma=partial>=16&&straight/partial<.002;
        }
      }
      return {bytes,width,height,pma};
    }finally{bitmap.close()}
  }
  // Rasterise in premultiplied space. A consistent top-left edge test assigns a
  // sample on a shared diagonal to exactly one triangle (no dark mesh seams).
  function paint({layers,approximate},kind,frame){
    let x1=Infinity,y1=Infinity,x2=-Infinity,y2=-Infinity;
    for(const {pts} of layers)for(const [x,y] of pts){
      x1=Math.min(x,x1);x2=Math.max(x,x2);y1=Math.min(y,y1);y2=Math.max(y,y2);
    }
    if(frame)({x1,y1,x2,y2}=frame);
    const size=Math.max(x2-x1,y2-y1);
    expect(Number.isFinite(size)&&size>.001&&size<1e7);
    const cap=frame?frame.cap:kind==="illustration"?960:kind==="avatar"?320:448;
    expect(Number.isInteger(cap)&&cap>6&&cap<=960);
    const scale=(cap-6)/size;
    const w=kind==="avatar"?cap:Math.ceil(scale*(x2-x1))+6;
    const h=kind==="avatar"?cap:Math.ceil(scale*(y2-y1))+6;
    const dx=(w-(x2-x1)*scale)/2,dy=(h-(y2-y1)*scale)/2;
    const acc=new Float32Array(4*w*h);
    let work=0,visible=false;
    function edge(a,b,x,y){return (b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0])}
    function inclusive(a,b){return a[1]===b[1]?a[0]<b[0]:a[1]>b[1]}
    for(const part of layers){
      const {pts,tex,indices,r,blend,color}=part;
      const dst=pts.map(([x,y])=>[(x-x1)*scale+dx,(y2-y)*scale+dy]);
      const {bytes,width,pma}=r.image;
      const add=blend===1||blend==="additive";
      const multiply=blend===2||blend==="multiply";
      const screen=blend===3||blend==="screen";
      const clamp=(f,n)=>Math.max(0,Math.min(n-1,Math.floor(f)));
      for(let i=0;i<indices.length;i+=3){
        const ai=indices[i];
        let bi=indices[i+1],ci=indices[i+2];
        const a=dst[ai];
        let d=edge(a,dst[bi],...dst[ci]);
        if(Math.abs(d)<1e-6)continue;
        if(d<0){[bi,ci]=[ci,bi];d=-d}
        const b=dst[bi],c=dst[ci],ta=tex[ai],tb=tex[bi],tc=tex[ci];
        const left=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0])));
        const top=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1])));
        const right=Math.min(w,Math.ceil(Math.max(a[0],b[0],c[0])));
        const bottom=Math.min(h,Math.ceil(Math.max(a[1],b[1],c[1])));
        work+=(right-left)*(bottom-top);
        expect(work<=40000000,"当前模型的重叠面数超出预览上限。");
        const includeA=inclusive(b,c),includeB=inclusive(c,a),includeC=inclusive(a,b);
        for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
          const ea=edge(b,c,x+.5,y+.5),eb=edge(c,a,x+.5,y+.5),ec=edge(a,b,x+.5,y+.5);
          if(ea<0||eb<0||ec<0||(!ea&&!includeA)||(!eb&&!includeB)||(!ec&&!includeC))continue;
          const u=(ea*ta[0]+eb*tb[0]+ec*tc[0])/d;
          const v=(ea*ta[1]+eb*tb[1]+ec*tc[1])/d;
          if(!(u>=0&&u<r.w&&v>=0&&v<r.h))continue;
          const i0=clamp(u,r.w),j0=clamp(v,r.h);
          const row=r.y+(r.rotation===90?r.w-1-i0:r.rotation===180?r.h-1-j0:r.rotation===270?i0:j0);
          const col=r.x+(r.rotation===90?j0:r.rotation===180?r.w-1-i0:r.rotation===270?r.h-1-j0:i0);
          const from=4*(row*width+col),to=4*(y*w+x);
          const alpha=bytes[from+3]/255*color[3],baseA=acc[to+3];
          if(alpha<=0)continue;
          visible=true;
          for(let k=0;k<3;k++){
            const bg=acc[to+k];
            const fg=Math.min(alpha,bytes[from+k]/255*(pma?color[3]:alpha))*color[k];
            const value=add?Math.min(1,bg+fg):screen?bg+fg-bg*fg:
              multiply?bg*(1-alpha)+fg*(1-baseA)+fg*bg:fg+bg*(1-alpha);
            acc[to+k]=value;
          }
          acc[to+3]=add?Math.min(1,alpha+baseA):alpha+baseA*(1-alpha);
        }
      }
    }
    expect(visible,"默认姿态完全透明，请改用可见的静态图片。");
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext("2d"),out=ctx.createImageData(w,h);
    for(let k=0;k<acc.length;k+=4){
      const a=acc[k+3];
      if(a>0){
        for(let j=0;j<3;j++)out.data[k+j]=acc[k+j]*255/a;
        out.data[k+3]=a*255;
      }
    }
    ctx.putImageData(out,0,0);
    return {canvas,approximate};
  }
  const norm=s=>s.trim().normalize("NFC").toLowerCase();
  const base=s=>norm(s).replace(/\.(?:atlas|skel|json)(?:\.txt)?$/,"");
  function groups(files){
    expect(files.length<=12000,"文件过多，请选择较小的子目录。");
    const dirs=new Map(),rejected=[],packs=[];
    for(const file of files){
      if(!/\.(?:atlas|skel|json|png)(?:\.txt)?$/i.test(file.name))continue;
      const path=file.webkitRelativePath||file.name;
      const dir=path.slice(0,-file.name.length);
      if(!dirs.has(dir))dirs.set(dir,new Map());
      const entries=dirs.get(dir),k=norm(file.name);
      entries.set(k,entries.has(k)?null:file);
    }
    for(const [dir,entries] of dirs){
      if([...entries.values()].includes(null)){rejected.push(dir+" · 同一目录有重名文件");continue}
      const atlases=[...entries.keys()].filter(k=>/\.atlas(?:\.txt)?$/.test(k));
      const skeletons=[...entries.keys()].filter(k=>/\.(skel|json)(?:\.txt)?$/.test(k));
      for(const atlas of atlases){
        const key=base(atlas),matches=skeletons.filter(k=>base(k)===key);
        const models=!matches.length&&atlases.length===1?skeletons:matches;
        if(models.length!==1){
          rejected.push(atlas+(models.length?" · 存在多份骨骼":" · 缺少对应骨骼"));continue;
        }
        packs.push({name:key,atlas:entries.get(atlas),skeleton:entries.get(models[0]),entries});
      }
    }
    expect(packs.length||rejected.length,"请同时选择 .atlas、.skel 或 .json、PNG 纹理页。");
    return {packs,rejected};
  }
  const previews=new WeakSet();
  async function prepare(pack,alpha="auto",onMotion){
    expect(pack.skeleton.size<=8*mib&&pack.atlas.size<=2*mib,"骨骼或图集文件过大。");
    const bytes=new Uint8Array(await pack.skeleton.arrayBuffer());
    const rig=onMotion?binary(bytes,onMotion):decode(bytes);
    const atlas=parseAtlas(await pack.atlas.text());
    const images=new Map();
    let total=0;
    for(const page of atlas.pages){
      const file=pack.entries.get(norm(page.filename));
      expect(file,"缺少纹理页 "+page.filename);
      const image=await pixels(page,file,alpha);
      total+=image.width*image.height;
      expect(total<=18000000,"总纹理面积过大，请使用静态图片。");
      images.set(page,image);
    }
    return {rig,atlas,images};
  }
  async function preview(pack,kind,alpha="auto"){
    const {rig,atlas,images}=await prepare(pack,alpha);
    const {canvas,approximate}=paint(layout(rig,atlas,images),kind);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    expect(blob,"无法生成预览。");
    const file=new File([blob],"preview.png",{type:"image/png"});
    previews.add(file);
    return {image:await Portraits.thumbnail(file,kind),approximate};
  }
  const baker=Object.freeze({prepare,layout,paint,transform,xy});
  return Object.freeze({groups,preview,parseAtlas,decode,baker,isPreview:file=>previews.has(file)});
})();
