"use strict";

// Optional, display-only assets. The research environment never imports this client.
const PortraitView = (() => {
  const dialog=by("art-panel"), server=new Set(), broken=new Set(),enemySources=new Map();
  const guide=by("art-guide").textContent;
  let pending=new Map(), rows=[], target="", busy=false, session=0, readyPromise, version="";
  function ready(){
    if(!readyPromise){
      readyPromise=Promise.allSettled([
        Portraits.ready(),
        api("/api/figures").then(async data=>{
          WeishuFigure.register(data.actors);
          if(Object.keys(data.actors||{}).length&&window.setupDesk?.catalog){
            WeishuFigure.remember((await window.setupDesk.catalog()).operators);
          }
        }),
        api("/api/portraits").then(data=>{
          if(/^[0-9a-f]{16}$/.test(data.version))version="?v="+data.version;
          for(const key of data.ids??[])if(typeof key==="string")server.add(key);
        })
      ]);
    }
    return readyPromise;
  }
  function registerEnemies(table){
    if(!/^[a-f0-9]{16}$/.test(table?.version))return;
    for(const [id,entry] of Object.entries(table.enemies)){
      if(entry?.image===true&&/^enemy_[a-z0-9_]{1,64}$/.test(id)){
        enemySources.set(id,"/enemies/"+id+".png?v="+table.version);
      }
    }
  }
  function local(id){
    if(broken.has(id))return "";
    if(id.startsWith("figure:")){
      const card=rows.find(row=>row.id===id.slice(7));
      return card&&!card.custom&&!card.weishuCustom?WeishuFigure.poster(card.figure_id||card.iconId||card.charId):"";
    }
    if(id.startsWith("char_")&&window.WeishuFigure?.poster(id))return WeishuFigure.poster(id);
    return enemySources.get(id)||(server.has(id)?"/portraits/"+encodeURIComponent(id)+".png"+version:"");
  }
  const override=(id,preview=false)=>preview&&pending.has(id)?pending.get(id):Portraits.get(id);
  const source=(id,preview=false)=>override(id,preview)||local(id);
  function picture(id,preview=false,lazy=false,css="face"){
    const url=source(id,preview);
    if(!url)return "";
    return '<img aria-hidden="true" class="'+css+'" alt="" draggable="false"'+
      (lazy?' loading="lazy"':"")+' decoding="async" data-face="'+esc(id)+'" src="'+esc(url)+'">';
  }
  // Preserve the underlying name and profession even if a local file disappears.
  document.addEventListener("error",e=>{
    const node=e.target;
    if(!(node instanceof HTMLImageElement)||!node.hasAttribute("data-face"))return;
    if(/^\/(portraits|enemies|figures)\//.test(node.getAttribute("src")))broken.add(node.dataset.face);
    node.remove();
  },true);
  // Some local references have an icy overlay. Adjust contrast only for a washed-out
  // blue background, leaving ordinary and transparent profession marks untouched.
  const contrast=new Map();
  function coolTint(img){
    if(!contrast.has(img.src)){
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=10;
      const ctx=canvas.getContext("2d");
      if(!ctx)return false;
      ctx.drawImage(img,0,0,10,10);
      const rgba=ctx.getImageData(0,0,10,10).data;
      let blue=0;
      for(let i=0;i<rgba.length;i+=4){
        if(rgba[i+3]===255&&rgba[i]>=64&&rgba[i]<135&&rgba[i+2]-rgba[i]>55)blue++;
      }
      contrast.set(img.src,blue>=75);
    }
    return contrast.get(img.src);
  }
  document.addEventListener("load",e=>{
    const img=e.target;
    if(img instanceof HTMLImageElement&&img.classList.contains("class-sigil")&&coolTint(img)){
      img.classList.add("cool-tint");
    }
  },true);
  function profession(p,size=18) {
    const [key]=roleOf(p);
    if(!key)return icon(p.kind==="item"?"box":"diamond",size);
    return '<span aria-hidden="true" class="class-mark" title="'+esc(p.profession)+'">'+
      '<span>'+esc(p.profession.slice(0,1))+'</span>'+picture("role_"+key,false,false,"class-sigil")+'</span>';
  }
  function operator(p){
    const key=p.kind==="item"?p.item_detail?.base_id:window.WeishuFigure?.identity(p)||p.base_id||p.id;
    const portrait=key?picture(key):"";
    if(!portrait)return profession(p);
    return '<span class="role-face">'+portrait+(p.kind==="chess"?profession(p):"")+'</span>';
  }
  const tabs=by("art-types"),grid=by("art-grid"),inspector=by("art-inspector");
  const names={avatar:"头像",figure:"战场小人",illustration:"立绘"};
  const hints={
    avatar:"用于商店、配装和干员列表。图片居中裁成正方形。",
    figure:"点击预览图更换，或将透明底全身图直接拖到棋盘、手牌上的干员。保存后生效。",
    illustration:"用于干员详情。可选精一立绘，保留整张图片和透明背景。"
  };
  let team=false,enemies=false,kind="avatar",selected="",visible=[],review=false,fileSession=0;
  let originCard=null,tryout=null,request=0;
  const keyOf=(id,type=kind)=>type==="avatar"?id:WeishuFigure.artKey({id},type);
  const status=key=>pending.has(key)?pending.get(key)?"待保存":"待还原":
    Portraits.get(key)?"已替换":local(key)?"本机":"未添加";
  const queryKey=s=>String(s??"").trim().toLowerCase().replaceAll("缪尔赛斯","缪尔赛思");
  function notify(text="",error=false){
    by("art-notice").classList.toggle("problem",error);
    by("art-notice").textContent=text;
    by("art-notice").hidden=!text;
    const feedback=by("art-feedback");
    feedback.hidden=true;feedback.open=false;
    feedback.querySelector("ul").replaceChildren();
  }
  function problems(files){
    if(!files.length)return;
    const feedback=by("art-feedback"),list=feedback.querySelector("ul");
    for(const text of files){
      const li=document.createElement("li");
      li.textContent=text;list.append(li);
    }
    feedback.hidden=false;
  }
  function renderTabs(){
    const counts=new Map();
    for(const key of pending.keys()){
      const type=key.startsWith("figure:")?"figure":key.startsWith("illustration:")?"illustration":"avatar";
      counts.set(type,(counts.get(type)||0)+1);
    }
    const current=counts.get(kind)||0;
    if(!current)review=false;
    by("art-review").hidden=!team||!current;
    by("art-review").disabled=busy;
    by("art-review").setAttribute("aria-pressed",String(review));
    if(!team)return;
    dialog.dataset.kind=kind;
    by("art-guide").textContent=hints[kind];
    if(kind==="figure")WeishuFigure.preferenceControl(by("art-guide"));
    by("art-stage").setAttribute("aria-labelledby","art-tab-"+kind);
    for(const [i,tab] of [...tabs.children].entries()){
      const type=tab.dataset.artKind,on=type===kind,amount=counts.get(type)||0;
      tab.toggleAttribute("data-pending",amount>0);
      tab.setAttribute("aria-label",names[type]+(amount?"，"+amount+" 项待保存":""));
      tab.tabIndex=on?0:-1;
      tab.setAttribute("aria-selected",String(on));
      tab.disabled=busy;
      if(on)tabs.style.setProperty("--art-index",i);
    }
  }
  function cards(){
    grid.innerHTML=visible.map(item=>{
      const id=esc(item.id),name=esc(item.name),enemy=id.startsWith("enemy_");
      return '<div class="art-tile"><button data-upload="'+id+'" title="更换'+name+'的头像">'+
        '<span class="art-preview">'+icon(enemy?"plus":"person",22)+picture(item.id,true,true)+'</span><b>'+name+'</b>'+
        (enemy?'<small class="art-code">'+id+'</small>':"")+'<small>'+status(item.id)+'</small></button>'+
        ((Portraits.get(item.id)||pending.has(item.id))?'<button class="link" data-clear="'+id+'" aria-label="恢复'+name+'的头像">'+
        (pending.has(item.id)?"撤销":"还原")+'</button>':"")+'</div>';
    }).join("")||'<div class="empty-prep">未找到匹配项</div>';
  }
  function select(id,focus=false){
    const current=visible.find(row=>row.id===id);
    selected=current?.id||"";
    for(const row of grid.querySelectorAll("[data-art-op]")){
      const active=row.dataset.artOp===selected;
      row.setAttribute("aria-pressed",String(active));
      row.tabIndex=active?0:-1;
      if(active&&focus){row.focus({preventScroll:true});row.scrollIntoView({block:"nearest"})}
    }
    const key=keyOf(selected),name=names[kind],src=current&&source(key,true);
    const canvas=by("art-canvas");
    by("art-try").hidden=kind!=="figure"||!src||!window.WeishuFigure||!game||!!document.querySelector("dialog[open]:not(#art-panel)");
    by("art-try").disabled=busy;
    canvas.disabled=!current||busy;
    canvas.setAttribute("aria-label",current?"选择"+current.name+"的"+name:"更换预览图片");
    canvas.innerHTML=src?picture(key,true,false,"art-image"):
      '<span class="art-empty">'+icon("import",28)+'<span>'+(current?"尚未添加"+name:"请先选择干员")+'</span>'+
        (current?'<small>可将一张图片拖到这里</small>':"")+'</span>';
    const pack=kind==="figure"&&src&&src.startsWith("/figures/");
    if(pack){
      const id=current.figure_id||current.iconId||current.charId;
      const full=WeishuFigure.render({id:selected,figure_id:id},{facing:"right",reserve:true,preview:src});
      if(full)canvas.innerHTML=full;
    }
    by("art-selected-name").textContent=current?.name||"";
    const ids=[current?.iconId,current?.charId,selected].filter(Boolean);
    by("art-ids").textContent=[...new Set(ids)].join("\n");
    const upload=by("art-upload"),reset=by("art-restore");
    upload.disabled=!current||busy;
    upload.innerHTML=icon("import",15)+(src?"更换":"选择")+name;
    upload.setAttribute("aria-label",(current?.name||"")+"，"+(src?"更换":"选择")+name);
    reset.textContent=pending.has(key)?"撤销修改":"还原";
    reset.hidden=!current||!pending.has(key)&&!Portraits.get(key);
    reset.disabled=busy;
  }
  function operators(){
    grid.innerHTML=visible.map(item=>{
      const id=esc(item.id),key=keyOf(item.id);
      const avatar=picture(item.id,true,true),label=status(key);
      const badge=kind==="figure"&&label==="未添加"?"":'<small>'+label+'</small>';
      return '<button class="art-row" type="button" data-art-op="'+id+'"'+(pending.has(key)?" data-pending":"")+'>'+
        '<span class="art-identity">'+(avatar||esc((item.profession||item.name||"").slice(0,1)))+'</span>'+
        '<b>'+esc(item.name)+'</b>'+badge+'</button>';
    }).join("")||'<div class="empty-prep">未找到匹配项</div>';
    select(visible.some(op=>op.id===selected)?selected:visible[0]?.id);
  }
  function reveal(){
    const active=grid.querySelector("[aria-pressed=true]");
    if(!active||!dialog.open||!team)return;
    const rect=active.getBoundingClientRect(),view=grid.getBoundingClientRect();
    if(rect.top<view.top||rect.bottom>view.bottom){
      grid.scrollTop+=rect.top-view.top+(rect.height-view.height)/2;
    }
  }
  new ResizeObserver(reveal).observe(grid);
  function render(){
    renderTabs();
    const q=queryKey(by("art-search").value);
    visible=rows.filter(item=>(!review||pending.has(keyOf(item.id)))&&
      [item.name,item.id,item.iconId,item.charId].some(t=>queryKey(t).includes(q)));
    if(team)operators();else cards();
    const count=rows.filter(r=>source(keyOf(r.id),true)).length;
    const changes=pending.size;
    by("art-summary").textContent=changes?changes+" 项待保存":"已有 "+count+" / "+rows.length+" 张";
    by("art-save").disabled=!changes||busy;
    by("art-save").textContent=team?"保存图片":"保存头像";
    by("art-many").disabled=by("art-search").disabled=busy;
    const pose=by("pose-tools");
    if(pose){
      pose.hidden=!window.SetupPose||!(enemies||team&&kind!=="avatar");
      const pick=by("pose-single");
      const entry=team?rows.find(r=>r.id===selected):enemies&&visible.length===1?visible[0]:null;
      pick.hidden=!team&&!entry;
      pick.textContent=entry?"为"+entry.name+"选择":"为当前角色选择";
      pick.disabled=busy||!entry;
      by("pose-batch").disabled=by("pose-alpha").disabled=busy;
    }
    grid.inert=busy;
  }
  function changeKind(tab,focus=false){
    if(!team||busy||!tab)return;
    kind=tab.dataset.artKind;
    review=false;notify();render();reveal();
    if(focus)tab.focus({preventScroll:true});
  }
  tabs.onclick=e=>changeKind(e.target.closest("[data-art-kind]"));
  tabs.onkeydown=e=>{
    const options=[...tabs.children],i=options.indexOf(e.target);
    const next={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:options.length-1}[e.key];
    if(next==null)return;
    e.preventDefault();changeKind(options[(next+options.length)%options.length],true);
  };
  function choose(id){
    if(busy)return;
    target=id;fileSession=session;
    const input=by("art-file");
    input.value="";input.multiple=!id;
    input.click();
  }
  function reset(id){
    const key=keyOf(id);
    if(pending.has(key))pending.delete(key);
    else if(Portraits.get(key))pending.set(key,null);
    notify();render();reveal();
  }
  by("art-search").oninput=()=>{render();grid.scrollTop=0;reveal()};
  by("art-many").onclick=()=>choose("");
  const canvas=by("art-canvas");
  canvas.onclick=by("art-upload").onclick=()=>{if(selected)choose(selected)};
  dialog.addEventListener("dragover",e=>{
    if(!e.dataTransfer.types.includes("Files"))return;
    e.preventDefault();
    const over=team&&!canvas.disabled&&canvas.contains(e.target);
    canvas.toggleAttribute("data-drag",over);
    e.dataTransfer.dropEffect=over?"copy":"none";
  });
  dialog.addEventListener("dragleave",e=>{
    if(!(e.relatedTarget instanceof Node)||!canvas.contains(e.relatedTarget))canvas.removeAttribute("data-drag");
  });
  dialog.addEventListener("drop",e=>{
    e.preventDefault();canvas.removeAttribute("data-drag");
    if(!team||canvas.disabled||!canvas.contains(e.target))return;
    const files=[...e.dataTransfer.files];
    if(files.length!==1){notify("单张预览只接收一张图片。多张图片请点「批量匹配」。",true);return}
    fileSession=session;target=selected;
    prepare(files);
  });
  by("art-restore").onclick=()=>{if(selected)reset(selected)};
  by("art-review").onclick=()=>{review=!review;by("art-search").value="";render();reveal()};
  grid.onclick=e=>{
    const btn=e.target.closest("button");
    if(!btn||busy)return;
    if(btn.dataset.artOp)select(btn.dataset.artOp);
    else if(btn.dataset.upload)choose(btn.dataset.upload);
    else if(btn.dataset.clear)reset(btn.dataset.clear);
  };
  grid.onkeydown=e=>{
    if(!team||busy||e.isComposing)return;
    const i=visible.findIndex(row=>row.id===selected);
    const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:visible.length-1}[e.key];
    if(next==null)return;
    e.preventDefault();select(visible[Math.max(0,Math.min(next,visible.length-1))]?.id,true);
  };
  by("art-file").onchange=()=>prepare([...by("art-file").files]);
  function bindPosePicker(button,input,manual){
    const chooser=by(input);
    if(!chooser)return;
    by(button).onclick=()=>{
      const id=team?selected:enemies&&visible.length===1?visible[0].id:"";
      if(busy||manual&&!id)return;
      target=manual?id:"";fileSession=session;
      chooser.value="";chooser.click();
    };
    chooser.onchange=async()=>{
      const files=[...chooser.files];
      chooser.value="";
      if(!files.length||busy||!dialog.open||fileSession!==session||by("pose-tools").hidden)return;
      const token=session,alpha=by("pose-alpha").value;
      const current=()=>token===session&&dialog.open;
      busy=true;render();
      try{
        const {packs,rejected}=SetupPose.groups(files);
        let pairs=[];
        if(manual){
          if(packs.length!==1||rejected.length){
            notify("请选择一套完整的骨骼文件。",true);problems(rejected);return;
          }
          pairs=[[target,packs[0]]];
        }else{
          const labels=packs.map(pack=>({name:pack.name.replace(/^build_(?=char_)/i,"")+".png",pack}));
          const {matched,unmatched,ambiguous}=Portraits.match(labels,rows,kind);
          for(const row of unmatched)rejected.push(row.pack.name+" · 未匹配，单独选择可指定角色");
          for(const row of ambiguous)rejected.push(row.pack.name+" · 同一角色有多套文件");
          pairs=Array.from(matched,([key,row])=>[key,row.pack]);
        }
        if(pairs.length>500){notify("每批最多匹配 500 套，建议按文件夹分批选择。",true);return}
        let n=0,approximate=0,first;
        for(const [i,[key,pack]] of pairs.entries()){
          if(!current())return;
          notify("正在生成静态图 · "+(i+1)+" / "+pairs.length);
          try{
            const result=await SetupPose.preview(pack,kind,alpha);
            if(!current())return;
            pending.set(keyOf(key),result.image);first??=key;n++;
            if(result.approximate)approximate++;
          }catch(err){
            const msg=err instanceof SyntaxError||err instanceof TypeError?"无法读取骨骼数据":err.message;
            rejected.push(pack.name+" · "+msg);
          }
        }
        if(!current())return;
        if(n){
          if(!manual){by("art-search").value="";review=team;if(team)selected=first}
          by("pose-tools").open=false;
        }
        const issue=rejected.length===1?rejected[0]:rejected.length+" 份未采用";
        notify([n?n+" 张静态图待检查":"",approximate?approximate+" 张含约束或裁剪，默认姿态可能有偏差":"",
          rejected.length?issue:""].filter(Boolean).join(" · "),!n);
        problems(rejected);
      }catch(err){if(current())notify(err.message,true)}
      finally{if(current()){busy=false;render();reveal()}}
    };
  }
  bindPosePicker("pose-single","pose-files",true);
  bindPosePicker("pose-batch","pose-directory",false);
  async function prepare(files){
    if(!files.length||busy||!dialog.open||fileSession!==session)return;
    if(files.length>500){notify("每次最多匹配 500 张图片，请分批选择。",true);return}
    const token=session;
    busy=true;render();
    try{
      const {matched,unmatched,ambiguous}=target?
        {matched:new Map([[target,files[0]]]),unmatched:[],ambiguous:[]}:Portraits.match(files,rows,kind);
      const rejected=[...unmatched.map(f=>f.name+" · 未找到对应名称"),...ambiguous.map(f=>f.name+" · 同名冲突")];
      let n=0,bad=0,last="",first;
      for(const [key,file] of matched){
        if(token!==session||!dialog.open)return;
        notify("正在准备预览 · "+(n+bad+1)+" / "+matched.size);
        try{
          const thumb=await Portraits.thumbnail(file,kind);
          if(token!==session||!dialog.open)return;
          pending.set(keyOf(key),thumb);first??=key;n++;
        }catch(err){last=err.message;bad++;rejected.push(file.name+" · "+last)}
      }
      if(token!==session||!dialog.open)return;
      if(!target&&n){
        by("art-search").value="";
        review=team;if(team)selected=first;
      }
      notify([n?n+" 张可预览":"",unmatched.length?unmatched.length+" 张未匹配":"",
        ambiguous.length?ambiguous.length+" 张存在同名冲突，请逐张指定":"",
        bad?bad+" 张未采用。"+last:""].filter(Boolean).join(" · "),!n);
      problems(rejected);
    }finally{
      if(token===session){busy=false;by("art-file").value="";render();reveal()}
    }
  }
  // A try-on borrows the two existing display slots. It never writes to the
  // image cache, changes the replay, or rebuilds the board and its listeners.
  const launch=by("board-art"),fit=by("art-fit");
  const targets="#board .unit[data-chess-id],#hand .reserve[data-chess-id]";
  function release(){
    if(!tryout)return;
    for(const {card,host,children,sprite} of tryout.replaced){
      if(!card.isConnected||!card.contains(host))continue;
      host.replaceChildren(...children);
      card.classList.toggle("has-sprite",sprite);
    }
    tryout=null;
    window.WeishuFigure?.restore();
    dialog.removeAttribute("data-fit");fit.hidden=true;
    dialog.setAttribute("aria-labelledby","art-title");
    by("art-fit-board").replaceChildren();by("art-fit-hand").replaceChildren();
    by("art-fit-name").textContent="";
  }
  function sizePreview(){
    if(!tryout)return;
    const {anchor}=tryout;
    const measured=el=>el?.getBoundingClientRect();
    const pick=zone=>tryout.replaced.find(x=>x.card===anchor&&x.card.dataset.zone===zone)||
      tryout.replaced.find(x=>x.card.dataset.zone===zone);
    const cell=measured(by("board").querySelector(".cell"));
    const actor=measured(pick("board")?.host.querySelector(".ws-figure"));
    const bench=measured(pick("hand")?.host.querySelector(".ws-figure")||by("hand").querySelector(".bench-unit"));
    const slot=measured(by("hand").querySelector(".hand-slot"));
    const width=bench?.width||Math.min((slot?.width||52)*.92,(slot?.height||76)*.635);
    function size(id,w,h){
      Object.assign(by(id).style,{width:w+"px",height:h+"px"});
    }
    size("art-fit-board",actor?.width||cell?.width*.94||50,actor?.height||cell?.height*1.17||62);
    size("art-fit-hand",width,bench?.height||width*76/64);
    // Keep the target visible even near an edge, including a portrait phone.
    const rect=measured(anchor)||measured(by("board"));
    const panel=measured(dialog),pad=12;
    const freeX=innerWidth-panel.width-pad,freeY=innerHeight-panel.height-pad;
    const side=rect.right+pad<=freeX?rect.right+pad:
      rect.left-pad-panel.width>=pad?rect.left-pad-panel.width:null;
    const x=side??(innerWidth-panel.width)/2;
    const y=side!==null?rect.top+(rect.height-panel.height)/2:
      rect.top+rect.height/2>innerHeight/2?rect.top-panel.height-pad:rect.bottom+pad;
    dialog.style.setProperty("--fit-x",Math.max(pad,Math.min(x,freeX))+"px");
    dialog.style.setProperty("--fit-y",Math.max(pad,Math.min(y,freeY))+"px");
  }
  function preview(){
    const id=selected,src=source(keyOf(id),true);
    if(!src||!team||kind!=="figure"||busy||tryout||!window.WeishuFigure)return;
    const matches=[...document.querySelectorAll(targets)].filter(c=>(c.dataset.artId||c.dataset.chessId)===id);
    const anchor=matches.includes(originCard)?originCard:matches[0];
    const scene=current();
    const reference=anchor?.dataset.zone==="board"?anchor:matches.find(c=>c.dataset.zone==="board");
    const facing=card=>worldFacing(scene.deploy_field,scene.board[Number(card.dataset.index)]?.dir)||"RIGHT";
    const dir=reference?facing(reference):"RIGHT";
    const entry=rows.find(row=>row.id===id);
    const tag=(direction,reserve)=>WeishuFigure.render(
      {id,figure_id:entry?.figure_id||entry?.iconId||entry?.charId},{facing:direction,reserve,preview:src});
    const replaced=[];
    tryout={anchor,replaced};
    for(const card of matches){
      const hand=card.dataset.zone==="hand";
      const host=card.querySelector(hand?".bench-unit":".board-actor");
      if(!host)continue;
      replaced.push({card,host,children:[...host.childNodes],sprite:card.classList.contains("has-sprite")});
      if(!hand)card.classList.add("has-sprite");
      host.innerHTML=tag(hand?"RIGHT":facing(card),hand);
    }
    by("art-fit-board").innerHTML=tag(dir,false);
    by("art-fit-hand").innerHTML=tag("RIGHT",true);
    by("art-fit-direction").textContent="棋盘 · 朝"+FACE[dir];
    by("art-fit-name").textContent=(rows.find(r=>r.id===id)?.name||id)+" · 预览";
    fit.hidden=false;dialog.dataset.fit="";
    dialog.setAttribute("aria-labelledby","art-fit-name");
    sizePreview();by("art-fit-edit").focus({preventScroll:true});
    requestAnimationFrame(sizePreview);
  }
  by("art-try").onclick=preview;
  by("art-fit-edit").onclick=()=>{
    release();render();reveal();by("art-upload").focus({preventScroll:true});
  };
  window.addEventListener("resize",sizePreview);
  by("hand").addEventListener("transitionend",e=>{
    if(tryout&&e.target.matches(".bench-unit,.reserve"))sizePreview();
  });
  // Opening here selects the exact unit (including custom IDs) and lists the
  // current formation first. A dropped file is never matched by a guessed name.
  async function fromField(card,files=[]){
    if(!game||busy||document.querySelector("dialog[open]")||!window.WeishuFigure)return;
    stop();
    const task=++request,frame=current(),former=session;
    let catalogue=[];
    try{catalogue=(await window.setupDesk.catalog()).operators}
    catch{ /* Unlisted cards still support a manual selection. */ }
    const roster=WeishuFigure.roster([...frame.board,...frame.hand],catalogue);
    // Decode before opening the dialog to avoid flashing the full picker
    // between dropping a single image and seeing the compact preview.
    let draft,problem;
    if(card&&files.length===1){
      try{draft=await Portraits.thumbnail(files[0],"figure")}
      catch(err){problem=err.message}
    }
    if(task!==request||session!==former||!game||frame!==current()||document.querySelector("dialog[open]"))return;
    if(!roster.size){notice("暂时没有可选干员。",true);return}
    const focus=card||document.querySelector("#board .card-picked[data-chess-id],#hand .card-picked[data-chess-id]");
    const id=focus?.dataset.artId||focus?.dataset.chessId||roster.keys().next().value;
    const all=[...roster.values()];
    open(all,"干员",id,"figure");
    originCard=focus;
    if(!files.length)return;
    if(card&&files.length!==1){notify("一位干员只需一张图。多张图请使用「批量匹配」。",true);return}
    if(problem){notify(problem,true);return}
    if(draft){pending.set(keyOf(id),draft);render();preview();return}
    fileSession=session;target="";
    await prepare(files);
  }
  document.addEventListener("DOMContentLoaded",()=>{launch.hidden=!window.WeishuFigure});
  launch.onclick=()=>fromField();
  let highlighted;
  function mark(el){
    if(highlighted===el)return;
    highlighted?.removeAttribute("data-art-drop");
    highlighted=el;el?.setAttribute("data-art-drop","");
  }
  for(const area of [by("board"),by("hand"),launch]){
    const targetOf=e=>area===launch?launch:e.target.closest(targets);
    area.addEventListener("dragover",e=>{
      if(!e.dataTransfer?.types.includes("Files"))return;
      e.preventDefault();
      const over=targetOf(e);
      e.dataTransfer.dropEffect=over?"copy":"none";mark(over);
    });
    area.addEventListener("dragleave",e=>{
      if(!(e.relatedTarget instanceof Node)||!highlighted?.contains(e.relatedTarget))mark(null);
    });
    area.addEventListener("drop",e=>{
      if(!e.dataTransfer?.types.includes("Files"))return;
      e.preventDefault();mark(null);
      const el=targetOf(e),files=[...e.dataTransfer.files];
      if(el&&files.length)fromField(el===launch?null:el,files);
    });
  }
  window.addEventListener("dragend",()=>mark(null));
  // The shared Escape and backdrop handlers call close() directly. Restore
  // the board in this microtask, before the asynchronous close event paints.
  new MutationObserver(()=>{if(!dialog.open)release()}).observe(dialog,{attributes:true,attributeFilter:["open"]});
  dialog.addEventListener("cancel",e=>{if(dialog.inert)e.preventDefault();else release()});
  by("art-cancel").onclick=()=>{release();dialog.close()};
  by("art-save").onclick=async()=>{
    if(busy||!pending.size)return;
    busy=true;dialog.inert=true;
    try{
      const saved=await Portraits.commit(pending);
      const ids=new Set(pending.keys());
      release();
      dialog.close();
      if(ids.size)window.dispatchEvent(new CustomEvent("player-portraits",{detail:{saved,ids}}));
    }catch(err){release();notify(err.message,true)}
    finally{busy=false;dialog.inert=false}
  };
  dialog.addEventListener("close",()=>{
    if(dialog.open)return;
    release();originCard=null;
    session++;pending.clear();busy=false;rows=[];visible=[];selected=target="";
    grid.replaceChildren();canvas.replaceChildren();canvas.removeAttribute("data-drag");by("art-file").value="";notify();
  });
  function open(items,label,query="",type="avatar"){
    if(dialog.open)return;
    release();originCard=null;
    rows=items;
    pending=new Map();session++;busy=false;review=false;target="";
    team=label==="干员";enemies=label==="敌人";kind=team&&Object.hasOwn(names,type)?type:"avatar";
    if(by("pose-tools"))by("pose-tools").open=false;
    selected=team?query:"";
    dialog.toggleAttribute("data-operators",team);
    if(!team)delete dialog.dataset.kind;
    tabs.hidden=inspector.hidden=by("art-help").hidden=!team;
    by("art-help").open=false;
    const stage=by("art-stage");
    if(team)stage.setAttribute("role","tabpanel");
    else{stage.removeAttribute("role");stage.removeAttribute("aria-labelledby")}
    by("art-title").textContent=team?"干员图片":label+"头像";
    by("art-guide").textContent=label==="敌人"?"按图鉴编号或唯一名称匹配，重名时请使用完整编号。请选择有权使用的本地静态 PNG、JPEG 或 WebP，每张最多 8 MiB。":guide;
    const search=by("art-search");
    search.value=team?"":query;
    search.placeholder=team?"搜索干员或编号":"搜索名称或编号";
    search.setAttribute("aria-label",search.placeholder);
    by("art-save").textContent=team?"保存图片":"保存头像";
    notify();render();dialog.showModal();
    grid.scrollTop=0;reveal();
  }
  return {ready,picture,operator,profession,open,registerEnemies};
})();
