"use strict";

// Browser-only player assets. Neither the source file nor its path is persisted.
const Portraits = (() => {
  const edge=128, maxBytes=8*1024*1024, store="thumbnails";
  // Existing portrait keys and 128px square thumbnails stay valid. The two
  // additional namespaces hold fitted artwork, never the original files.
  const sizes=Object.freeze({avatar:edge,figure:256,illustration:960});
  const kindOf=id=>id.startsWith("figure:")?"figure":id.startsWith("illustration:")?"illustration":"avatar";
  const cache=new Map(), dirty=new Map();
  let db, loading, writes=Promise.resolve(), decoding=Promise.resolve();

  function check(ok,message="图片损坏或格式不受支持，请换一张静态 PNG、JPEG 或 WebP。"){
    if(!ok)throw Error(message);
  }
  function bounds(w,h){
    check(w>0&&h>0);
    check(w<=8192&&h<=8192&&w*h<=16000000,"图片过大，请缩至 1600 万像素以内，且单边不超过 8192 像素。");
    return [w,h];
  }
  function tag(b,i){
    return String.fromCharCode(b[i],b[i+1],b[i+2],b[i+3]);
  }

  // Reject excessive dimensions before decoding. Ignore PNG metadata, including
  // compressed text and color profiles, instead of passing it to the decoder.
  function png(b,v){
    check(v.getUint32(4)===0x0d0a1a0a&&v.getUint32(8)===13&&tag(b,12)==="IHDR");
    const dims=bounds(v.getUint32(16),v.getUint32(20));
    const parts=[b.subarray(0,33)];
    let i=33, chunks=0, pixels=false;
    while(i+12<=b.length){
      const n=v.getUint32(i), kind=tag(b,i+4), end=i+n+12;
      check(end<=b.length&&++chunks<=8192);
      check(!["acTL","fcTL","fdAT"].includes(kind),"请选择静态图片，暂不支持动图。");
      if(["PLTE","tRNS","IDAT","IEND"].includes(kind))parts.push(b.subarray(i,end));
      else check((b[i+4]&32)!==0);
      if(kind==="IDAT")pixels=true;
      if(kind==="IEND"){
        check(!n&&pixels&&end===b.length);
        return {type:"image/png",dims,parts};
      }
      i=end;
    }
    check(false);
  }

  function jpeg(b,v){
    let i=2, dims, scan=false;
    while(i<b.length){
      if(scan){
        i=b.indexOf(255,i);
        check(i>=0);
      }
      check(b[i++]===255);
      while(b[i]===255)i++;
      const code=b[i++];
      if(scan&&(code===0||(code>=0xd0&&code<=0xd7)))continue;
      if(code===0xd9){
        check(scan&&i===b.length);
        return {type:"image/jpeg",dims};
      }
      check(i+2<=b.length);
      const n=v.getUint16(i);
      check(n>=2&&i+n<=b.length);
      if(code===0xc0||code===0xc1||code===0xc2){
        check(!dims&&n>=11);
        dims=bounds(v.getUint16(i+5),v.getUint16(i+3));
      }else if(code===0xda){
        check(dims&&n>=8);
        scan=true;
      }else{
        // Tables, restart interval, application data and comments only.
        check([0xc4,0xdb,0xdd,0xfe].includes(code)||(code>=0xe0&&code<=0xef));
      }
      i+=n;
    }
    check(false);
  }

  function webp(b,v){
    check(v.getUint32(4,true)+8===b.length&&tag(b,8)==="WEBP");
    const u24=i=>b[i]+(b[i+1]<<8)+(b[i+2]<<16);
    let i=12, chunks=0, canvas, dims;
    while(i+8<=b.length){
      const kind=tag(b,i), n=v.getUint32(i+4,true), p=i+8;
      i=p+n+(n&1);
      check(i<=b.length&&++chunks<=64);
      if(kind==="VP8X"){
        check(p===20&&n===10);
        check(!(b[p]&2),"请选择静态图片，暂不支持动图。");
        canvas=bounds(1+u24(p+4),1+u24(p+7));
      }else if(kind==="VP8 "){
        check(!dims&&n>=10&&!(b[p]&1)&&u24(p+3)===0x2a019d);
        dims=bounds(v.getUint16(p+6,true)&16383,v.getUint16(p+8,true)&16383);
      }else if(kind==="VP8L"){
        check(!dims&&n>=5&&b[p]===47);
        const packed=v.getUint32(p+1,true);
        dims=bounds(1+(packed&16383),1+((packed>>>14)&16383));
      }else check(["ALPH","ICCP","EXIF","XMP "].includes(kind));
    }
    check(i===b.length&&dims&&(!canvas||(canvas[0]===dims[0]&&canvas[1]===dims[1])));
    return {type:"image/webp",dims};
  }
  function inspect(b){
    check(b.length>=24);
    const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
    if(v.getUint32(0)===0x89504e47)return png(b,v);
    if(v.getUint16(0)===0xffd8)return jpeg(b,v);
    if(tag(b,0)==="RIFF")return webp(b,v);
    check(false);
  }

  async function convert(file,kind){
    check(Object.hasOwn(sizes,kind),"无法识别图片用途。");
    check(file instanceof File&&file.size>0,"请选择本机图片文件。");
    check(file.size<=maxBytes,"单张图片不能超过 8 MiB。");
    const type={png:"image/png",jpeg:"image/jpeg",jpg:"image/jpeg",webp:"image/webp"}[
      file.name.split(".").pop().toLowerCase()];
    check(type&&(!file.type||file.type===type),"请选择 PNG、JPEG 或 WebP 图片。");
    const bytes=new Uint8Array(await file.arrayBuffer());
    const info=inspect(bytes);
    check(info.type===type,"文件内容与扩展名不符。");
    let bitmap;
    try {
      bitmap=await createImageBitmap(new Blob(info.parts||[bytes],{type}));
      const {width,height}=bitmap;
      bounds(width,height);
      // Keep the full resolution of a small subject on a large transparent
      // sheet. Generated atlas poses have already been fitted with a guard.
      const fit=kind==="figure"&&type!=="image/jpeg"&&Math.max(width,height)>sizes.figure&&
        !window.SetupPose?.isPreview?.(file)&&window.WeishuFigure?.inkBox(bitmap);
      const [x,y,w,h]=fit||[0,0,width,height];
      const canvas=document.createElement("canvas"),side=Math.min(w,h);
      // Re-sample the source, not an already compressed preview, if the
      // stored data would exceed the original per-record size limit.
      const square=kind==="avatar";
      let cap=Math.min(sizes[kind],Math.max(w,h));
      for(;;){
        const scale=cap/Math.max(w,h);
        canvas.width=square?edge:Math.max(1,Math.round(w*scale));
        canvas.height=square?edge:Math.max(1,Math.round(h*scale));
        const ctx=canvas.getContext("2d");
        ctx.imageSmoothingQuality="high";
        if(square)ctx.drawImage(bitmap,(w-side)/2,(h-side)/2,side,side,0,0,edge,edge);
        else if(fit)ctx.drawImage(bitmap,x,y,w,h,0,0,canvas.width,canvas.height);
        else ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        let value=canvas.toDataURL("image/webp",.91);
        if(value.length>100000)value=canvas.toDataURL("image/webp",.78);
        if(value.length<=100000){
          check(valid(value,kind));
          return value;
        }
        if(square||cap<=edge)break;
        cap=Math.max(edge,Math.floor(cap*.75));
      }
      throw Error();
    }catch{
      throw Error("无法生成预览，请换一张完整的静态图片。");
    }finally{bitmap?.close()}
  }
  function thumbnail(file,kind="avatar"){
    // Bound peak decoded memory even when the caller uses Promise.all().
    const task=decoding.then(()=>convert(file,kind));
    decoding=task.catch(()=>{});
    return task;
  }

  function valid(value,kind){
    if(typeof value!=="string"||value.length>100000)return false;
    const prefix=/^data:(image\/(?:webp|png));base64,/.exec(value);
    if(!prefix)return false;
    const body=value.slice(prefix[0].length);
    if(!/^[A-Za-z0-9+/]+={0,2}$/.test(body))return false;
    try {
      const raw=atob(body), bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
      const {type,dims,parts}=inspect(bytes);
      const shape=kind==="avatar"?dims[0]===edge&&dims[1]===edge:Math.max(...dims)<=sizes[kind];
      return type===prefix[1]&&shape&&
        (!parts||parts.reduce((n,p)=>n+p.length,0)===bytes.length);
    }catch{return false}
  }
  const validKey=id=>typeof id==="string"&&id.length>0&&id.length<=256;
  function open(){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open("weishu.player-portraits.v1",1);
      let expired=false;
      const timer=setTimeout(fail,3000);
      function fail(){clearTimeout(timer);expired=true;reject()}
      request.onblocked=request.onerror=fail;
      request.onupgradeneeded=()=>request.result.createObjectStore(store);
      request.onsuccess=()=>{
        clearTimeout(timer);
        if(expired)request.result.close();
        else resolve(request.result);
      };
    });
  }
  function transact(connection,mode,run){
    return new Promise((resolve,reject)=>{
      const tx=connection.transaction(store,mode);
      tx.oncomplete=()=>resolve(true);
      tx.onabort=()=>reject();
      try {run(tx.objectStore(store))}
      catch(err){tx.abort();reject(err)}
    });
  }
  async function restore(){
    let connection;
    try {
      connection=await open();
      connection.onversionchange=()=>{connection.close();db=null};
      connection.onclose=()=>{db=null};
      await transact(connection,"readonly",records=>{
        const cursor=records.openCursor();
        cursor.onsuccess=()=>{
          const row=cursor.result;
          if(!row)return;
          if(validKey(row.key)&&valid(row.value,kindOf(row.key)))cache.set(row.key,row.value);
          row.continue();
        };
      });
      db=connection;
      return true;
    }catch{connection?.close();return false}
  }
  async function ready(){
    loading??=restore();
    await loading;
    return Boolean(db);
  }
  function commit(changes){
    const batch=new Map(changes);
    const task=writes.then(async()=>{
      for(const [id,value] of batch)check(validKey(id)&&(value===null||valid(value,kindOf(id))),"图片格式无效，请重新选择。");
      await ready();
      for(const [id,value] of batch){
        if(value===null)cache.delete(id);
        else cache.set(id,value);
        dirty.set(id,value);
      }
      if(!db)return false;
      try {
        // Retry earlier quota failures together with this edit, including removals.
        await transact(db,"readwrite",records=>{
          for(const [id,value] of dirty){
            if(value===null)records.delete(id);
            else records.put(value,id);
          }
        });
        dirty.clear();
        return true;
      }catch{return false}
    });
    writes=task.catch(()=>{});
    return task;
  }

  function key(text){
    return typeof text==="string"?text.trim().replace(/^[「『“"'‘]+|[」』”"'’]+$/g,"")
      .trim().toLowerCase().replaceAll("缪尔赛斯","缪尔赛思"):"";
  }
  function match(files,rows,kind="avatar"){
    const index=new Map(), aliases=new Map();
    function put(map,k,id){
      if(!k)return;
      if(!map.has(k))map.set(k,new Set());
      map.get(k).add(id);
    }
    for(const row of rows){
      if(!validKey(row.id))continue;
      for(const field of [row.id,row.name,row.iconId,row.charId]){
        const k=key(field);
        put(index,k,row.id);
        const char=/^char_\d+_(\w+)$/.exec(k);
        if(char){
          put(aliases,"icon_"+char[1],row.id);
          // Some owners keep the first illustration as char_123_name_1.
          // An exact catalogue id takes precedence over this optional alias.
          if(kind==="illustration")put(aliases,k+"_1",row.id);
        }
      }
    }
    const unmatched=[], ambiguous=[], candidates=[], counts=new Map(), matched=new Map();
    for(const file of files){
      const k=key(file.name.replace(/\.(png|jpe?g|webp)$/i,""));
      const char=/^char_\d+_(\w+)$/.exec(k);
      const ids=index.get(k)||aliases.get(k)||(char&&index.get("icon_"+char[1]));
      if(!ids?.size){unmatched.push(file);continue}
      if(ids.size!==1){ambiguous.push(file);continue}
      const [id]=ids;
      candidates.push([id,file]);
      counts.set(id,(counts.get(id)||0)+1);
    }
    for(const [id,file] of candidates){
      if(counts.get(id)>1)ambiguous.push(file);
      else matched.set(id,file);
    }
    return {matched,unmatched,ambiguous};
  }

  async function texture(file){
    check(file instanceof File&&file.size>0&&file.size<=maxBytes);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const info=inspect(bytes);
    check(info.type==="image/png","纹理页必须为静态 PNG。");
    return createImageBitmap(new Blob(info.parts||[bytes],{type:info.type}),{colorSpaceConversion:"none"});
  }
  return Object.freeze({ready,get:id=>cache.get(id)||"",thumbnail,commit,match,texture});
})();
