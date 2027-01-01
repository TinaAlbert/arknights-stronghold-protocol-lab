"use strict";
// Only the public, per-frame projection is available here. Neither this artwork nor a
// descriptive map hint participates in deployment, legal moves, routing, or observations.
window.TerrainUI=(()=>{
  const layouts={
    "01":["三箱折角","sand","crate",3],"02":["双岛回廊","sand","ground",4],
    "03":["双排射击台","sand","platform",4],"04":["感染双道","sand","infection",2],
    "05":["高台折返","ash","high",3],"06":["泥沼斜台","sand","mire",3],
    "09":["草地环台","slate","grass",4],"10":["高台纵列","basalt","high",3],
    "11":["错层双廊","slate","high",1],"12":["加速折道","basalt","speedup",3]
  };
  const colors={path:"#c9b597",floor:"#8b7e72",blocked:"#40434a",ground:"#ca8c54",
    high:"#64bcea",crate:"#63a09c",platform:"#41cfca",mound:"#b78c72",waterPlatform:"#80b9eb",
    grass:"#71bd68",infection:"#ce76dc",mire:"#43a9b1",speedup:"#63dced",spawn:"#ff776c",
    goal:"#74c9ff",portal:"#b299ff",portal_in:"#ce94ff",boss:"#ff8952",unknown:"#505766"};
  const groups=["path","floor","ground","high","crate","platform","waterPlatform","mound","infection","mire",
    "grass","speedup","spawn","portal","portal_in","boss","goal","blocked","unknown"];
  const raised=new Set(["high","crate","platform","waterPlatform","mound","blocked"]);
  // Shared lens for the relief mesh and its 44 HTML hit targets. The far
  // edge is narrower. Row intervals grow towards the viewer. Normalized map
  // coordinates keep the same ray even when the viewport is not 16:9.
  const spread=[.856,.888,.922,.959,1], horizonY=[.18,1.034,1.95,2.935,4];
  const camera=Array.from({length:44},(_,i)=>{
    const row=Math.floor(i/11),left=5.5-i%11,right=left-1;
    const near=1-spread[row+1],far=1-spread[row];
    const x=Math.min(left*far,left*near);
    const extent=1+Math.max(right*far,right*near)-x;
    const values={
      dx:x,dy:horizonY[row]-row,dw:extent-1,dh:horizonY[row+1]-horizonY[row]-1,
      tl:(left*far-x)/extent,tr:(x+extent-1-right*far)/extent,
      bl:(left*near-x)/extent,br:(x+extent-1-right*near)/extent,across:left-.5
    };
    return Object.entries(values).map(([name,v])=>"--"+name+":"+Number(v.toFixed(6))).join(";");
  });
  const elevations={crate:.34,high:.237,ground:.078,waterPlatform:.158,platform:.158,mound:.20,blocked:.231};
  const doorColors={goal:"#5bdeff",spawn:"#ff493b",portal:"#cb77ff",portal_in:"#cb77ff",boss:"#ffa346"};
  const heightAt=kind=>Object.hasOwn(elevations,kind)?elevations[kind]:0;
  const projectedRise=(z,row)=>100*z*spread[row+1];
  const footOffset=(kind,row)=>projectedRise(heightAt(kind),row)/(horizonY[row+1]-horizonY[row]);
  // Tile aliases are hints tied to a public pattern, not official level titles.
  const key=f=>/^act3autochess_m(\d\d)$/.exec(f.map)?.[1]||"";
  const variant=t=>(t.col+3*t.row+Math.floor((t.col+2*t.row)/4))%4;
  const byKey=k=>k==="boss"?"首领入口":DEVICE[k]||TYPE[k];
  let supplied=new Set(),version="",highlight=null,layout="";
  const p=(d,color,opacity=1)=>'<path d="'+d+'" fill="'+color+'" opacity="'+opacity+'"/>';
  const stroke=(d,color,width=1,opacity=1)=>'<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="'+width+'" stroke-linejoin="round" opacity="'+opacity+'"/>';
  const dot=(x,y,r,color,opacity=1)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+color+'" opacity="'+opacity+'"/>';
  const repeat=(n,make)=>Array.from({length:n},(_,i)=>make(i)).join("");
  const white="#fff5db",dark="#130f19";

  const bolts=(x1,y1,x2,y2)=>[x1,x2].map(x=>[y1,y2].map(y=>dot(x,y,3,"#181e25",.9)+dot(x-.5,y-1,1.9,"#e7e2d4",.9)).join("")).join("");
  function rock(v){
    // Broad low-poly terraces with a consistent light source. Different facets meet
    // across tile boundaries without arrows or other marks that could imply routes.
    const shades=["#e0d0ad","#fdedc6","#f6d196","#ffe7b5"];
    const stone=(x,y,w,h,rotation,i)=>{
      const g="translate("+x+" "+y+") scale("+w/100+" "+h/100+") rotate("+rotation+" 50 50)";
      return '<g transform="'+g+'">'+
        p("M-2 27 32 5 76 10 100 38 99 82 75 103 26 100 0 77Z",dark,.55)+
        p("M0 25 28 7 76 8 98 32 96 70 68 92 22 88 0 69Z",shades[(i+v)%4],.46)+
        p("M0 25 28 7 76 8 98 32 73 25 35 24 14 43 6 61 0 69Z",white,.29)+
        p("M35 24 73 25 88 47 76 64 33 70 12 59 14 43Z",white,.08)+
        p("M14 43 35 24 32 29 12 59",white,.24)+
        p("M76 64 88 47 73 25 98 32 96 70 68 92 22 88 0 69 32 73Z",dark,.34)+
        p("M88 47 98 32 96 70 68 92 76 64",dark,.27)+
        stroke("M2 26 29 8 76 9",white,2.8,.5)+'</g>';
    };
    const shapes=[
      [[-12,-14,90,86,-12],[68,-13,46,57,22],[41,39,73,73,7],[-12,63,61,46,13]],
      [[-14,-11,131,123,4],[73,63,38,49,9],[-6,68,38,31,14]],
      [[-14,-15,147,72,-4],[-15,36,131,89,-7]],
      [[-29,-9,82,124,-5],[48,-16,68,90,18],[47,54,76,71,-9]]
    ][v];
    return shapes.map((s,i)=>stone(...s,i)).join("");
  }
  // Four types of wind-smoothed sandstone. Irregular bevels catch the key
  // light from upper left. Never use the facets as a route or a place marker.
  function sandstone(v){
    const slab=(x,y,size,tilt)=>place(x,y,size,
      p("M1 5 17 0 86 -1Q100 1 102 18L104 82 85 105H18L1 94 -4 34Z","#583d32",.76)+
      p("M-1 11Q1 4 9 5L29 1 78 -2 95 4Q101 9 100 24L96 76Q94 90 80 96L16 99 -2 88Z",paint("sandstoneCore"))+
      p("M6 9Q16 1 57 2L84 4Q101 9 94 42L92 67Q90 75 72 84L27 86Q5 85 4 71L1 33Q0 16 6 9Z",paint("sandstoneLight"))+
      p("M1 32Q2 8 12 7L59 1 92 8Q36 1 22 12L10 17Z",white,.36)+
      p("M20 79Q61 83 87 68L96 46 95 76Q91 84 70 92L32 92Z","#6c3b25",.16)+
      p("M75 77Q83 56 93 40L91 67Z","#9a6345",.17)+
      stroke("M4 16Q9 8 15 8L44 4M6 22 3 30","#fff2d4",2,.63),
      tilt);
    const pebble=(x,y,size,tilt)=>place(x,y,size,
      p("M-8 -2Q6 -11 26 -9L40 5 31 18 10 21 -3 14Z",dark,.46)+
      p("M-10 -8 5 -19 26 -16 37 -4 33 10 9 17 -11 6Z","#975b36")+
      p("M-9 -8 5 -19 26 -16 34 -3 19 8 1 7 -10 0Z",paint("sandstone"))+
      stroke("M-8 -9 5 -18 22 -16","#fff0c7",1.8,.73),tilt);
    return p("M0 0H100V100H0Z","#886244")+
      [ slab(-5,1,1.08,-3)+pebble(35,37,1.07,22),
        slab(-2,-2,1.03,1)+pebble(80,81,.43,20),
        slab(-9,-13,1.2,4),
        slab(-18,32,.84,-10)+slab(69,21,.8,18)+pebble(68,39,.95,23)+pebble(31,14,1.1,3)+pebble(8,19,.68,24)+pebble(90,3,.76,12)+pebble(53,97,.43,-17)
      ][v];
  }
  function paving(v,outer=false,tone="sand"){
    const cracks=["M9 0 14 12 11 21 17 24M100 63 92 68 90 75","M68 100 63 89 66 79 54 75M63 89 54 84","M0 76 14 82 26 78M14 82 19 88","M93 0 85 14 74 17M83 15 84 23"];
    const frame=outer?
      stroke("M5 95V5H95V95Z",dark,4,.54)+
      repeat(6,i=>{const q=9+i*14;return p("M"+q+" 2l6 7 6 -7zm0 96 6 -7 6 7zM2 "+q+"l7 6 -7 6zm96 0 -7 6 7 6z","#5b292a",.73)}):"";
    const edge=p("M0 0H100V4H4V99H0Z",white,.24)+p("M96 7H99V99H3V96H96Z",dark,.13);
    const flaws=stroke(cracks[v],dark,.96,.22)+
      repeat(24,i=>dot((i*91+v*13)%99,(i*61+v*47)%100,(i%3+1)*.52,i%2?white:dark,.11));
    if(tone==="slate")return p("M0 0H100V100H0Z","url(#field-snow)",v%2?.88:.68)+
      stroke("M2 100V0H100","#36506c",4,.26)+edge+flaws+(outer?
        stroke("M7 7H93V93H7Z","#718558",3,.9)+stroke("M8 26V7H28M72 93H93V75","#e7d265",4,.7):"");
    if(tone==="basalt")return p("M0 0H100V100H0Z","url(#field-bronze)",v===2?.59:.8)+
      p("M0 0H100L50 49 0 100Z",white,.04)+
      stroke("M0 0 100 100M0 100 100 0",white,1,.08)+
      p("M0 0H18L6 5 0 18ZM100 0V18L94 5 82 0ZM0 100V82L5 94 18 100ZM100 100H82L94 94 100 82Z","#c69243",.92)+
      (outer?stroke("M9 9 91 91M91 9 9 91",dark,10,.45)+stroke("M8 7 90 89M90 7 8 89",white,4,.27):"")+flaws;
    if(tone==="ash")return edge+flaws+
      stroke("M6 91V6H90","#fff4d3",1.9,.42)+
      (outer?p("M3 5H97V95H3Z","#c0842b",.7)+stroke("M7 7H93V93H7Z","#ffce66",4):"");
    const inlay=repeat(4,i=>{
      const x=(i%2)*50+25,y=25+Math.floor(i/2)*50;
      const d="M"+x+" "+(y-24.7)+"l24.7 24.7 -24.7 24.7 -24.7 -24.7Z";
      return p(d,(i+v)%3===0?"#fff0cc":"#6d8392",v===3?.24:.15)+
        stroke(d,"#fff2cf",1.2,v===3?.56:.38);
    });
    // Quiet lanes. Only a few patches of worn inlay remain near crossings.
    return p("M0 0H100V100H0Z",paint("road"))+
      (v===3||outer?inlay:"")+
      p("M0 3 21 0H75L100 8Q51 3 0 19Z",white,.09)+
      p("M82 94 100 86V100H71Z","#a27652",.1)+
      flaws+frame;
  }
  function plant(v,summer){
    const leaf=summer?["#2a4727","#9eab46","#6f8b3e","#415428"]:["#423b19","#bca043","#917937","#594b1a"];
    const enamel=summer?"#acb299":"#b79c53",bloom=summer?"#d8acff":"#fff5b9";
    const base=p("M1 3 8 0H94L99 5V96H2Z","#252628")+
      p("M5 4H95V91H5Z",summer?"#6f735b":"#4d5124")+
      stroke("M6 5H94V91H6Z",enamel,3,.8)+
      p("M11 10H89V86H11Z",paint("pine"))+
      p("M11 10H89V86H11Z",paint("shade-n"),.64);
    if(v===1){
      const pillar=summer?
        p("M20 24H80L85 74H16Z",paint("stoneFace"))+
        p("M21 17H79V65H21Z",paint("cream"))+
        p("M24 20H75V60H24Z","#6d7364")+
        p("M32 27H67V53H32Z",paint("granite"))+
        stroke("M33 54V27H65",white,3,.41):
        p("M17 58 48 1 84 52 53 89Z",paint("bronzeFace"))+
        p("M20 42 49 2 78 42 48 73Z","#c59547")+
        p("M29 42 49 13 70 42 49 63Z","#3f3726")+
        p("M42 42 49 28 56 42 49 54Z",white,.79);
      return base+p("M32 19 88 31 98 83 69 96 22 80Z",dark,.43)+pillar;
    }
    const foliage=repeat(28,i=>{
      const x=11+(i*23+v*i*4)%79,y=15+(i*57+v*13)%75;
      const s=.61+(i*13%11)/19;
      return place(x,y,s,p("M0 0Q-8 -18 -6 -23Q10 -15 0 0",dark,.42)+
          p("M-1 0Q-11 -14 -4 -27Q12 -16 -1 0",leaf[(i+v)%4])+
          p("M-1 0Q-8 -11 -4 -26L2 -12Z",white,.14),
        i*137+v*21);
    });
    const flowers=repeat(6,i=>{
      const x=15+(i*37+v*5)%67,y=12+(i*13+v*26)%67;
      return place(x,y,.9,p("M-6 1Q-6 -6 -1 -4Q3 -8 4 -3Q10 1 3 3Q-1 8 -3 3Z",bloom)+dot(0,0,2.4,"#f8a554"));
    });
    return base+foliage+(v===0?"":flowers)+stroke("M8 92H93",enamel,4,.8);
  }
  function frost(v){
    const spur=(x,y,s)=>place(x,y,s,
      p("M0 18 14 -1 80 -4 103 17 98 76 79 97 16 92 -5 81Z",paint("iceFace"))+
      p("M0 16 14 2 80 -4 99 11 93 63 79 84 15 80 2 67Z","#a9bdce")+
      p("M2 13 20 1 87 2 96 26 84 56 72 72 21 70 -2 56Z",paint("snow"))+
      p("M4 12 26 2 82 4 92 25 85 51 30 61 8 46Z","#eef7ff",.65)+
      p("M75 66 93 44 83 68 62 77 26 74Z","#899fb5",.77)+
      stroke("M2 18 17 4 66 1","#fff",2,.71));
    const crest=repeat(4,i=>place(29+i*10,62-i*4,[.32,.51,.63,.4][i],
      p("M-14 0 -10 -56 1 -79 13 -57 15 3Z",paint("glacier"))+
      p("M-10 -56 1 -79 0 0 -10 -4Z","#8fcdef",.73)+
      stroke("M-9 -56 1 -78 10 -58",white,2,.86),i*14-22));
    return p("M0 0H100V100H0Z","#1b2e47")+
      [spur(0,1,1)+spur(3,40,.54),spur(-1,-1,1.07)+crest,
        spur(-10,-8,1.27),spur(-21,-10,.93)+spur(47,23,.78)+spur(33,22,.46)][v];
  }
  function wall(v,tone){
    if(tone==="slate")return frost(v);
    if(tone==="basalt"||tone==="ash")return plant(v,tone==="ash");
    return sandstone(v);
  }

  function plazaFence(v,tone){
    const steel=tone==="slate",park=tone==="ash";
    const coping=steel?"#619ebf":park?"#b8ad90":"#818147";
    const lip=steel?"#bddbe8":park?"#eee4ce":"#bcb64f";
    const body=steel?"#3c6080":park?"#5c5446":"#3e4322";
    return p("M0 0H100V100H0Z",body)+
      p("M9 11H92V88H9Z",steel?"#97b9d3":park?"#c7af92":"#776b54")+
      p("M7 7H95V85H7Z",paint("shade-n"),.94)+
      p("M4 6H80V86H4Z",paint("shade-w"),.85)+
      stroke("M5 5H95V92H5Z",coping,7)+stroke("M1 91V2H97M12 85H89",lip,2.5)+
      stroke("M10 16V88M10 10H89",dark,2.1,.63)+
      (steel?stroke("M6 5H27M7 13V35M92 79V95H71",white,5,.69):
        park?stroke("M2 9H13M2 88H13M89 9H98M89 88H98","#544e46",6):
        repeat(30,i=>dot((i*21+4*v)%98,4+(i%2)*88,2.1,i%3?"#6a7c3c":"#b9b568",.73)));
  }
  function fence(v,tone){
    if(tone==="sand"){
      return paving(3,false,tone)+
        p("M0 0H100V100H0Z",paint("occlusion"),.6)+
        p("M0 2H100V9H0ZM7 8H12V95H7ZM89 8H94V95H89Z","#664628",.40)+
        stroke("M2 1V95H98V1","#57371e",6)+
        stroke("M2 0V89H98V0","#ac7c46",4)+
        stroke("M2 0V89H98V0","#ffe4a8",2.2)+
        stroke("M1 87H99","#f8da99",6)+
        stroke("M2 91H98","#845734",2.6)+
        stroke("M3 1V11M97 1V11M3 82V91M97 82V91","#815934",6)+
        stroke("M4 1V10M98 1V10M4 80V88M98 80V88","#fff0b8",2.8)+
        stroke("M9 88H20M77 88H89","#ecd6b5",2.4);
    }
    return plazaFence(v,tone);
  }
  function crate(v){
    const slats=repeat(4,i=>{
      const x=4+i*24;
      return p("M"+x+" 7h21v86h-21Z",["#997856","#745a43","#947051","#725643"][(v+i)%4])+
        stroke("M"+(x+1)+" 6V92","#dbb384",2,.75)+
        stroke("M"+(x+7)+" 10v22l3 14v38M"+(x+15)+" 7q-5 22 0 47v26","#eab781",1.1,.3);
    });
    const rim="M5 8H95V92H5ZM26 9V91M74 9V91";
    return p("M0 0H100V100H0Z","#493827")+slats+
      p("M0 0H100V100H0Z",paint("occlusion"),.45)+
      stroke(rim,"#1e1d23",10)+
      stroke(rim,"#666462",7.4)+
      stroke("M3 4H97M3 88H97M2 3V96M22 4V92M71 3V92M92 3V94","#ddd3b9",2.1,.92)+
      stroke("M8 26V74M92 26V74","#c48f3d",4)+
      stroke("M4 23V73M88 23V73","#f4cc89",1.4)+
      stroke("M4 5H32M4 94H32M68 5H96M68 94H96","#4f4842",9)+
      stroke("M2 3H30M2 91H30M70 3H98M70 91H98","#adaba2",5)+
      stroke("M20 19H32M68 19H80M20 81H32M68 81H80","#b5afa8",7)+
      bolts(6,7,94,94)+bolts(26,9,74,92);
  }
  function terrace(){
    // Sunlit board ends, with thin grain lines and a lip visible on all edges.
    return p("M0 0H100V100H0Z",paint("patina"))+
      repeat(5,i=>{
        const y=6+i*18;
        return p("M6 "+y+"h88v17H6Z",["#e2ae75","#edc18f","#eac79a","#dfb789","#efc889"][i])+
          stroke("M7 "+(y+1)+"H91",white,1.9,.55)+
          stroke("M8 "+(y+12)+"q16 -2 34 -1t47 -2",i%2?"#ba8354":white,1,.39)+
          stroke("M6 "+(y+16)+"H94","#775732",1.4,.33);
      })+
      p("M0 0H100V100H0Z",paint("occlusion"),.46)+
      stroke("M5 4H95V94H5Z","#765339",8,.67)+
      stroke("M4 3V91H96V3","#f6ce83",6)+
      stroke("M2 1H98M2 2V89H98","#fff0b9",3,.84)+
      stroke("M7 1H18M82 1H93M75 91H91M8 91H25","#a67540",3,.82)+
      stroke("M8 3H19M81 3H93M76 93H92M8 93H25","#ffdfa0",3,.72);
  }
  function high(tone){
    if(!tone||tone==="sand")return terrace();
    const accent=tone==="basalt"?"#ffd275":tone==="ash"?"#fff4de":tone==="slate"?"#c3e8ff":"#ffe5b1";
    const emblem=tone==="basalt"?
      p("M5 5H95V92H5Z","#3e515a")+stroke("M7 9H93V89H7Z","#c69441",3,.97)+
        p("M50 13 55 42 83 50 55 55 50 83 45 55 16 50 45 42Z","#eabc5a",.95)+dot(50,50,4,white):
      tone==="slate"?
        p("M2 25 11 6 72 1 91 9 99 75 79 91 19 96 3 78Z","#bcd4ee")+
        p("M14 17 67 8 90 20 91 71 76 85 20 86 6 68Z","url(#field-ice)")+
        stroke("M22 18 46 43 62 46 88 79M44 41 22 62M62 43 69 9",white,2,.65):
      p("M6 1H94V94H6Z","#d8d2c3")+stroke("M11 8H89V88H11Z","#837b68",3)+
      stroke("M15 84V12H83",white,3,.9)+stroke("M18 78H83","#f0b54c",4,.96);
    return p("M0 0H100V100H0Z",dark,.19)+emblem+
      stroke("M2 90V3H97",accent,4,.9)+stroke("M98 2V95H4",dark,5,.42)+
      stroke("M12 91H88",accent,3,.85);
  }
  function platform(){
    return p("M3 2H96L99 5V95L96 98H3L1 96V6Z","#222936")+
      p("M9 8H91V92H9Z","#747a7d")+
      repeat(15,i=>stroke("M8 "+(10+i*5.5)+"H92","#323a45",1.4,.44))+
      stroke("M5 5H95V95H5Z","#e6b450",4,.99)+
      stroke("M50 8V92M8 50H92","#333a41",2.5)+
      stroke("M48 9V93M9 49H92","#d3e1dd",1.5)+
      stroke("M31 6H69M31 94H69","#a9f1ea",3.5)+
      stroke("M7 27V7H25M75 7H93V27M7 73V93H25M75 93H93V73","#c3cbcd",7)+bolts(7,7,93,93);
  }
  function grass(v){
    return p("M0 0H100V100H0Z","#264842")+
      p("M5 5H95V95H5Z","url(#field-snow)",.47)+
      repeat(54,i=>{
        const x=(i*29+9*v+Math.floor(i/8)*17)%101,y=Math.floor(i/9)*13+27+(i*11)%12;
        const h=(i*5+v*3)%15+9,s=(i+v)%2?1:-1;
        return p("M"+x+" "+y+"q"+(s*4)+" -10 "+(s*11)+" -"+h+"l"+(-s*6)+" "+(h-1)+"Z",["#b5d789","#527e76","#1d4b4b","#78a87c"][i%4])+
          stroke("M"+x+" "+y+"l"+(s*8)+" -"+(h-3),"#dff3fd",1.45,.5);
      })+stroke("M5 7H95M5 93H95","#b8ecbc",4,.84)+
      repeat(9,i=>dot((i*63+v*7)%98,(i*49+v*17+13)%92,2.35,"#effcff",.95));
  }
  function infection(){
    const shard=(x,y,scale,angle)=>'<g transform="translate('+x+' '+y+') rotate('+angle+') scale('+scale+')">'+
      p("M0 0 20 -41 1 -78 -22 -43Z","#d05de4")+
      p("M0 0 20 -41 1 -78 4 -37Z","#7139ad")+
      p("M-22 -43 1 -78 4 -37Z","#ffadf5")+
      stroke("M-22 -43 1 -78 20 -41 0 0Z","#ffc2ff",2,.82)+'</g>';
    return '<rect width="100" height="100" fill="url(#field-bloom)"/>'+
      stroke("M0 14 32 69 57 57 100 83M59 60 33 100M62 44 77 0M9 99 50 77 96 3","#ffa0eb",2,.75)+
      shard(27,88,.67,-23)+shard(71,85,.72,16)+shard(45,88,1.03,5)+
      repeat(8,i=>dot(10+i*11,8+(31*i)%85,1.8,"#ffe2f4",.93));
  }
  function mire(v){
    return p("M0 0H100V100H0Z",paint("bog"))+
      repeat(8,i=>stroke("M-12 "+(i*13)+"q14 -10 33 2t28 1t28 0t42 -4",i%2?"#10292a":"#829981",i%2?8:1.6,.56))+
      p(["M1 19Q25 17 28 8L70 0 37 24 17 27ZM60 100Q71 81 99 74V100Z",
        "M1 42Q30 75 68 53L53 80 22 85 4 73ZM77 0H99V7L86 25 71 18Z",
        "M33 0Q57 34 92 14L86 33 65 48 38 41L14 1ZM6 90L31 74 48 82 55 97Z",
        "M4 27L11 5 20 15ZM49 65Q81 52 93 38L99 69 71 78 48 70Z"][v],"#a3a559",.47)+
      repeat(7,i=>{const x=8+(i*39+v*7)%88,y=5+(i*37)%90;
        return '<ellipse cx="'+x+'" cy="'+y+'" rx="'+(5+i%4)+'" ry="3" fill="#203336" stroke="#8ed4c3" opacity=".6" stroke-width="1.5"/>'})+
      p("M1 9Q39 38 2 52M91 65 100 56 100 100 78 100 65 96Z","#a4b460",.36)+
      stroke("M3 13 12 24M11 15 12 24M92 87 86 67M92 87 97 71","#c3c272",2.5,.88);
  }
  function speedup(){
    // Accelerated units may travel either way. A wing conveys speed, not lane direction.
    return p("M0 0H100V100H0Z","#45494a")+
      p("M8 2H92L99 47 91 99H11L2 47Z","#584f40")+
      stroke("M10 24 26 7H74L91 24M12 76 27 93H73L88 77","#e2ae53",3,.78)+
      stroke("M12 48H34M5 57H32M15 66H31M63 75H82","#7cfafa",3,.85)+
      p("M25 78 39 53 25 44 77 17 62 48 43 55 57 58 50 69Z","#0d3e56",.83)+
      p("M22 73 37 49 28 40 77 17 60 41 38 51 56 52 47 62Z","#56c5ec")+
      p("M29 40 77 17 53 35 33 44Z","#aefdff")+
      stroke("M64 65 74 54 85 65M64 76 74 65 85 76","#90f6df",4,.9);
  }
  function gate(kind){
    const glow={goal:"#61daff",boss:"#ff963e",spawn:"#ff4936",portal:"#c291ff",portal_in:"#c291ff"}[kind];
    return p("M6 4H94L99 58H1Z",glow,.15)+
      p("M1 58H99V98H1Z",glow,.14)+
      p("M6 4 16 39 16 93 1 98 1 58ZM94 4 84 39 84 93 99 98 99 58Z",glow,.29)+
      stroke("M2 58 7 4H93L98 58V98H2Z",glow,3.8,.96)+
      stroke("M2 58H98M7 4 16 42V93M93 4 84 42V93",glow,2.6,.86)+
      stroke("M7 4H93M2 58H98M2 98H98",white,1.2,.86)+
      stroke("M22 9 33 19M78 9 67 19M23 52 34 43M77 52 66 43",white,2.4,.68);
  }
  function art(kind,v,tone){
    switch(kind){
      case "path":return paving(v,false,tone);
      case "floor":return paving(v,true,tone);
      case "blocked":return tone?wall(v,tone):rock(v);
      case "mound":return rock(v);
      case "ground":return fence(v,tone);
      case "crate":return crate(v);
      case "high":return high(tone);
      case "platform":case "waterPlatform":return platform();
      case "grass":return grass(v);
      case "infection":return infection();
      case "mire":return mire(v);
      case "speedup":return speedup();
      case "goal":case "spawn":case "boss":case "portal":case "portal_in":return gate(kind);
      default:return "";
    }
  }
  const pigments={
    drybank:["#d4bd5c","#d1b276","#996a49"],oasis:["#735141","#ac7749","#dcaa77"],
    sandstone:["#ffdfa3","#efc085","#e3b075"],road:["#dcac70","#ffd597","#ebbc7c"],
    sandstoneFace:["#513427","#a87643","#63412d"],soft:["#fff5d75c","#fff2c314","#fff8cf00"],
    occlusion:["#1b162bc7","#22142a32","#140e2100"],mist:["#fff0d6a1","#ffdf9219","#ffb44300"],
    patina:["#f3cb8d","#9f713e","#664134"],iceFace:["#203755","#3f729d","#16243b"],
    bronzeFace:["#171819","#706046","#28221e"],stoneFace:["#403b38","#8f7d66","#4e463d"],
    salt:["#ffe3b4","#cf9364","#915e3d"],canal:["#1f6d7e","#134154","#1d3345"],
    sandstoneLight:["#fff0d2","#eaba85","#d79c65"],sandstoneCore:["#c48d5b","#ad764a","#8d5f41"],
    headwall:["#402d2c","#936745","#c89969"],bluff:["#a87249","#b9885d","#66432f"],
    ochre:["#ffdea0","#d29962","#a67e5c"],bog:["#39453f","#242e2e","#364341"],
    snow:["#849bbb","#dae6f6","#9cacbd"],cool:["#ffffff88","#f1f9ff08","#50596b12"],
    ice:["#1a4c76","#75b8db","#234369"],bronze:["#544b45","#786852","#524943"],
    timber:["#9b754d","#ac8358","#755436"],granite:["#151c28","#414958","#25212a"],
    glacier:["#183454","#3175aa","#12365e"],cream:["#77736a","#d2ccaf","#806d59"],
    lamp:["#fff1cf","#ffcc6aba","#c7841900"],pine:["#354d22","#6f7c37","#1c271b"]
  };
  function gradients(){
    const shade=[["shade-n","0","0","0","1"],["shade-s","0","1","0","0"],
      ["shade-w","0","0","1","0"],["shade-e","1","0","0","0"]].map(([id,x1,y1,x2,y2])=>
      '<linearGradient id="field-'+id+'" x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'">'+
      '<stop stop-color="#190f24" stop-opacity=".75"/><stop offset=".27" stop-color="#271726" stop-opacity=".42"/>'+
      '<stop offset=".66" stop-color="#281722" stop-opacity=".14"/><stop offset="1" stop-color="#151328" stop-opacity="0"/></linearGradient>'
    ).join("");
    return shade+Object.entries(pigments).map(([id,colors])=>{
      const radial=["lamp","soft","mist"].includes(id),tag=radial?"radialGradient":"linearGradient";
      return '<'+tag+' id="field-'+id+'" '+(radial?'':'x1="0" y1="0" x2=".3" y2="1"')+'>'+
        colors.map((c,i)=>'<stop stop-color="'+c+'" offset="'+[0,.56,1][i]+'"/>').join("")+'</'+tag+'>';
    }).join("");
  }
  const paint=id=>"url(#field-"+id+")";
  const place=(x,y,size,shape,rotation=0)=>'<g transform="translate('+x+' '+y+') scale('+size+') rotate('+rotation+')">'+shape+'</g>';
  function succulent(x,y,size){
    return place(x,y,size,
      p("M-6 4 38 19 80 13 44 0 7 -4Z",dark,.34)+
      stroke("M0 0Q2 -25 -2 -58M0 -18Q-22 -16 -21 -34M0 -30Q16 -31 20 -53","#273822",13)+
      stroke("M-2 0Q0 -25 -5 -57M0 -20Q-24 -18 -23 -35M0 -33Q13 -32 17 -53","#73913d",7)+
      stroke("M-5 -3Q-3 -25 -8 -57M-10 -23Q-25 -23 -25 -36M8 -39Q14 -43 15 -54","#bfc76a",2,.8)+
      dot(-3,-58,6,"#8ca44b")+dot(19,-53,5,"#849342")+dot(-22,-35,5,"#b3bf5e"));
  }
  function sedge(x,y,scale){
    const stems=repeat(13,i=>{
      const dx=(i*13%17)-8,h=17+(i*11)%18,px=(i*19)%31;
      return p("M"+px+" 0q"+dx+" -11 "+dx+" -"+h+"l"+(4-dx)+" "+h+"Z",["#555c22","#a8a43f","#d3c460","#818e47"][i%4])+
        (i%3===1?dot(px+dx,-h,1.75,"#fff7ce"):"");
    });
    return place(x,y,scale,p("M0 0L19 -2 53 3 49 7Z",dark,.24)+stems);
  }
  function bluff(x,y,scale,angle){
    // Wind erosion leaves a broad cap and a succession of softer, darker lips.
    return place(x,y,scale,
      p("M-12 37 -5 13 37 0 117 3 143 14 157 37 143 71 76 90 42 84 4 64Z","#4c352b",.65)+
      p("M-15 28 24 2 83 -7 133 4 155 33Q140 78 89 79L46 76Q13 63 -15 28Z",paint("bluff"))+
      p("M1 43Q55 78 113 56L149 35Q122 85 71 77L16 59Z","#5f382d",.55)+
      p("M8 50Q52 79 113 63L135 47 113 68Q64 84 31 66Z","#f5b876",.42)+
      p("M-8 42 -15 26 5 8 58 -5 101 -7 134 5 155 29 140 43 92 55 31 52Z",paint("ochre"))+
      p("M-12 20 21 6 57 -6 112 -3 143 13 150 28 128 40Q94 47 64 41L20 39Z","#956347",.52)+
      p("M0 17 23 4 58 -4 116 -7 145 16 135 26 98 37 49 29 18 33Z","#795340",.43)+
      p("M-8 19 28 4 38 7 16 13 5 25 39 35 70 46 131 37 93 51 52 49 11 39Z",white,.26)+
      p("M47 4 87 -4 139 12 121 20 78 17 56 20 18 14Z",white,.12)+
      stroke("M-10 29Q23 51 69 52L119 45","#ffe2a4",1.8,.42),angle);
  }
  function canyon(){
    const water=repeat(39,i=>{
      const y=i*37%189+112,x=i*79%254-9,w=4+i*71%21;
      return stroke("M"+x+" "+y+"q5 -2 "+w+" 0l8 -1",i%4?"#bfd7bf":"#132f43",i%3===0?2:.85,.17);
    });
    return p("M0 0H1100V336H0Z",paint("canal"))+water+
      p("M0 0H1100V185L963 162 324 114 199 132 128 112Q35 114 0 176Z",paint("headwall"))+
      p("M0 21 92 0 162 15 193 90 97 111Q8 133 0 192Z",paint("oasis"))+
      p("M0 89Q38 69 94 80L95 106Q10 128 0 171Z",paint("mist"),.79)+
      p("M0 101Q62 83 122 96L148 116Q39 114 0 165Z","#f5dfae",.41)+
      p("M0 128Q44 101 99 100L118 117Q32 123 0 165Z","#cce1ba",.41)+
      p("M0 161Q57 107 100 117L130 122Q28 132 0 184Z","#77b9bd",.38)+
      repeat(6,i=>bluff(i*195+47,-43+i%3*9,1.68,i*3-8))+
      bluff(159,22,1.44,0)+bluff(91,64,1.1,-7)+
      p("M74 138Q106 117 147 123L205 120 182 153 145 154 124 146Z","#2b2734",.34)+
      stroke("M87 139Q126 131 141 137 182 144 201 132","#d3e3b9",1.2,.24)+
      p("M0 165Q93 206 137 190L425 177 349 243 287 268 180 241Q117 231 0 270Z","#8c7c39")+
      p("M0 161Q69 196 127 186L361 167 344 243 195 230Q147 220 96 237L0 257Z",paint("drybank"))+
      p("M0 160Q46 192 124 197L201 185Q165 217 66 207L0 188Z","#e1cd53",.61)+
      p("M0 195Q54 211 104 212L146 230 67 233 0 251Z","#e3c285",.65)+
      p("M39 239Q117 218 184 234L190 238 99 243 34 260 0 255Z","#dfd457",.65)+
      p("M0 272Q38 247 133 242L169 245Q76 256 53 285L0 309Z","#182330",.39)+
      bluff(-104,293,1.03,-17)+bluff(113,268,1.5,-8)+
      bluff(886,63,1.45,-5)+bluff(1023,170,1.37,6)+bluff(976,285,1.1,-15)+
      p("M278 70 382 38H592L645 72 766 39 828 41 931 63 897 97 268 106Z",paint("drybank"))+
      sedge(42,163,.59)+sedge(122,189,.83)+sedge(138,189,.53)+sedge(904,82,.7)+sedge(58,252,.34)+
      succulent(811,64,.69)+succulent(789,72,.37)+succulent(423,64,.49)+
      p("M54 9H300V203H54Z",paint("mist"),.18)+
      p("M110 254Q194 221 306 240L284 304 132 294 76 288Z",paint("shade-n"),.65);
  }
  function snowfield(){
    const cliff=p("M-7 6 74 -5 111 17 114 65 78 111 12 103 -19 61Z",paint("granite"))+
      p("M-1 3 64 -4 103 12 97 45 58 65 9 50 -23 36Z",paint("snow"))+
      p("M18 5 64 2 102 12 71 20 64 46 26 52 8 31Z","#eaf6ff",.54);
    const prism=p("M0 0 7 -59 28 -86 47 -64 54 4 12 13Z",paint("glacier"))+
      p("M8 -58 27 -84 17 6 9 9Z","#80c8fb",.5)+p("M27 -84 46 -64 50 0 35 4Z","#a5e3ff",.27)+
      stroke("M17 -44 5 -33M21 -63 34 -47 34 -38","#acdfff",1,.66);
    const icefall=p("M0 0 62 1 53 78 80 131 46 204 4 231 -7 188 13 141 -9 103Z",paint("glacier"))+
      p("M49 1 65 11 62 74 78 118 48 199 11 223 40 159 54 129 39 76Z","#a5d7fa",.3)+
      p("M12 7 21 31 8 90 23 141 11 174 14 186 -4 209 9 176 21 142 5 88Z","#baecff",.51)+
      stroke("M4 88 13 78 19 90 48 99 61 78M13 186 39 182 41 189M7 9 33 20 48 7","#123254",2,.68);
    return p("M0 0H1100V336H0Z",paint("glacier"))+
      repeat(9,i=>place(i*128,-26+(i%3)*12,1.5,cliff,i*4-18))+
      place(171,-76,1.08,icefall,-22)+place(239,-87,.82,icefall,-17)+
      place(465,83,.63,prism,-13)+place(488,86,.88,prism,5)+place(522,90,.48,prism,21)+
      place(791,97,.8,prism,-16)+place(829,95,1.12,prism,15)+
      place(-8,84,1.52,cliff)+place(8,192,1.25,cliff)+place(139,98,1.01,icefall,18)+
      place(188,130,.53,prism,15)+place(129,260,.45,prism,-23)+place(139,260,.67,prism,6)+
      place(45,272,1.2,cliff)+place(156,234,.94,cliff)+place(207,172,.78,cliff)+
      place(986,123,1.44,cliff)+place(1014,269,1.19,cliff)+
      place(1013,212,.85,prism,-22)+place(1068,241,.62,prism,-27)+place(1003,270,.49,prism,24)+
      repeat(97,i=>dot(i*137%1100,i*53%311,1+i%3*.5,"#f0faff",.52));
  }
  function courtyard(garden){
    const leaf=garden?"#5d792e":"#977634";
    const pillar=p("M-16 0H15L22 -94H-18Z",paint("granite"))+
      stroke("M-11 0 -15 -91M-6 0 -9 -91M11 0 14 -91","#c9a774",2,.65)+
      p("M-24 -5H25V10H-24ZM-26 -98H27V-86H-26Z",paint("cream"))+
      stroke("M-24 -5H25M-25 -98H27","#f5d894",3);
    const leaves=repeat(32,i=>{
      const x=i*17%72-36,y=i*23%66-36;
      return p("M"+x+" "+y+"q-12 -20 18 -13 6 18 -18 13Z",[leaf,"#444814","#736325"][i%3])+
        stroke("M"+x+" "+y+"l12 -9","#f5e880",1,.5);
    });
    const lantern=dot(0,-41,53,paint("lamp"),.79)+
      stroke("M0 12V-34M-12 -46H12M-10 -21H10","#c89958",5)+
      p("M-13 -45H12L9 -23H-9Z","#fff3aa")+p("M-17 -45 0 -61 17 -45Z","#82633b");
    return p("M0 0H1100V336H0Z",paint("granite"))+
      repeat(7,i=>p("M"+(i*160)+" 93v-42q72 -127 144 0v57Z","#121925",.95)+
        place(i*161,85,1.12,pillar)+place(i*161+45,68,.52+i%3*.12,leaves)+
        (i%2?place(i*161+109,71,.49,lantern):place(i*161+107,79,.73,pillar)))+
      repeat(4,i=>place(26,125+74*i,1.26,pillar,-13))+
      p("M75 69H320L233 323H20Z","#26272c")+
      repeat(8,i=>stroke("M25 "+(i*38+62)+"l300 16","#0d1019",3,.8))+
      repeat(6,i=>stroke("M"+(62+i*52)+" 75l-77 239","#15131e",3,.8))+
      p("M88 138 140 152 118 248 93 259 66 233Z",garden?"#33475e":"#4c2e56")+
      stroke("M94 144 133 155 112 241 94 250 75 232Z","#d4b264",4,.85)+
      p("M104 162 109 192 127 203 106 207 92 235 94 205 80 192 98 191Z","#d9b369")+
      place(123,118,.87,leaves)+place(98,283,.73,leaves)+place(176,271,.86,lantern)+
      place(208,119,.78,lantern)+place(1040,165,.94,pillar)+place(1049,94,.79,leaves)+
      place(1031,273,.94,lantern)+place(1092,310,1.18,leaves)+
      p("M174 96 221 111 189 220 145 206Z","#445366")+
      stroke("M174 96 221 111 189 220 145 206ZM159 150 204 164","#ba935a",4)+
      place(198,128,.49,leaves)+place(155,239,.37,leaves)+place(135,301,.62,leaves);
  }
  const specific=new Set(["blocked","path","floor","ground","high"]);
  const themes=["sand","ash","slate","basalt"];
  function panorama(tone){
    const scene=tone==="sand"?canyon():tone==="slate"?snowfield():courtyard(tone==="ash");
    return '<symbol id="ridge-'+tone+'" viewBox="0 0 1100 336" preserveAspectRatio="none">'+scene+'</symbol>';
  }
  const surfaceId=(kind,v,tone)=>"material-"+kind+"-"+(varied.has(kind)?v:0)+
    (tone&&specific.has(kind)?"-"+tone:"");
  const paletteDefs=()=>'<radialGradient id="field-bloom"><stop stop-color="#ff91fe"/><stop offset="1" stop-color="#413451"/></radialGradient>'+gradients();
  function atlas(){
    if(by("field-atlas"))return;
    const sheet=document.createElementNS("http://www.w3.org/2000/svg","svg");
    sheet.id="field-atlas";
    sheet.setAttribute("width","0");sheet.setAttribute("height","0");sheet.setAttribute("aria-hidden","true");
    let symbols=paletteDefs()+themes.map(panorama).join("");
    for(const name of groups){
      for(let v=0;v<(varied.has(name)?4:1);v++){
        for(const tone of (specific.has(name)?[null,...themes]:[null])){
          symbols+='<symbol id="'+surfaceId(name,v,tone)+'" viewBox="0 0 100 100" preserveAspectRatio="none">'+art(name,v,tone)+'</symbol>';
        }
      }
    }
    sheet.innerHTML="<defs>"+symbols+"</defs>";
    document.body.append(sheet);
  }
  const varied=new Set(["path","floor","blocked","ground","crate","mound","grass","mire"]);
  // A reduced version of the relief for the map picker. Each public tile
  // keeps one inspectable rect. The border accommodates the outer gate roofs
  // even when the image is shown at 170 px wide.
  function thumbnail(row){
    const cells=row.preview?.flat(),tone=layouts[row.number]?.[1];
    if(!tone||cells?.length!==44)return "";
    atlas();
    const kinds=cells.map(raw=>Object.hasOwn(colors,raw)?raw:"unknown");
    const parts=projectionMesh(kinds,tone,false,false).sort((a,b)=>a.z-b.z||a.r-b.r);
    const tiles=parts.map(({top,foot,kind,r,col,variation,material,z,door,south})=>{
      const color=kind==="unknown"?colors.unknown:material.floor;
      const symbol=surfaceId(door?"path":kind,variation,tone);
      const side=z>south?p(polygon([top[3],top[2],foot[2],foot[3]]),paint(material.wall)):"";
      return side+'<g transform="matrix('+surfaceMatrix(top,true)+')">'+
        '<rect x="-1" y="-1" width="102" height="102" fill="'+color+'" data-tile="'+(12-r)+','+col+'"/>'+
        '<use href="#'+symbol+'" width="100" height="100"/></g>'+
        stroke(polygon(top),material.edge,1.8,.72);
    }).join("");
    const gates=drawGates(parts,({kind,top,x,r})=>{
      const roof=quad(x,r,.718),tint=doorColors[kind];
      const bars=top.map((v,i)=>joinPoints([v,roof[i]])).join("");
      return p(polygon(top)+polygon(roof),tint,.44)+stroke(polygon(roof)+bars+polygon(top),tint,5.9);
    });
    return '<svg class="atlas-diagram atlas-landscape" viewBox="0 0 1100 618" role="img" aria-label="普通场地形示意">'+
      '<use href="#ridge-'+tone+'" width="1100" height="618"/>'+p("M0 0H1100V618H0Z","#101427",.28)+
      '<g transform="translate(44 113) scale(.92 .98)">'+
      p("M0 380H1100L1097 439H3Z",paint(meshThemes[tone].wall))+tiles+gates+'</g></svg>';
  }
  async function prepare(){
    atlas();
    try{
      const list=await api("/api/terrain");
      if(!/^[a-f0-9]{16}$/.test(list.version)||!Array.isArray(list.ids))return;
      supplied=new Set(list.ids);version=list.version;
    }catch{ /* All built-in vector materials still work without the optional local files. */ }
  }
  function surface(f,t,kind){
    if(!Object.hasOwn(colors,kind)||kind==="unknown")return "";
    const mapKey=key(f)+"."+kind;
    const local=supplied.has(mapKey)?mapKey:supplied.has(kind)?kind:"";
    const custom=local?'<img class="local-material" alt="" draggable="false" src="/tiles/'+local+'.png?v='+version+'">':"";
    const symbol=surfaceId(kind,variant(t),layouts[key(f)]?.[1]);
    return '<span class="tile-side" aria-hidden="true"></span><span class="tile-art" aria-hidden="true" data-surface="'+kind+'"><svg focusable="false" viewBox="0 0 100 100" preserveAspectRatio="none"><use href="#'+symbol+'" width="100" height="100"/></svg>'+custom+'</span>';
  }
  const material=t=>Object.hasOwn(DEVICE,t.device)?t.device:Object.hasOwn(TYPE,t.kind)?t.kind:"unknown";
  function title(f){
    const [hint,biome,feature,n]=layouts[key(f)]||[];
    const selection=by("map"),terrain=f.terrain,mirror=f.deploy_field==="bossR";
    const known=terrain.some(t=>t.kind!=="unknown");
    by("map-stage").dataset.biome=known&&biome?biome:"neutral";
    by("map-stage").dataset.arena=known&&biome?key(f):"";
    if(!known||!f.map_name||!biome){selection.removeAttribute("title");return}
    const label=f.map_name.replace("(规程)","").replace("#"," #");
    const description=terrain.filter(t=>material(t)===feature).length===n?hint:"";
    const mapThumb='<svg class="map-stamp" viewBox="0 0 65 23" aria-hidden="true">'+
      terrain.map(t=>'<rect x="'+(mirror?10-t.col:t.col)*6+'" y="'+(12-t.row)*6+'" width="5" height="5" rx=".6" fill="'+colors[material(t)]+'"/>').join("")+"</svg>";
    const opening=f.opening||game.bandName+"（预选）";
    selection.innerHTML=mapThumb+'<span class="field-label">'+esc(label)+'</span>'+
      (description?'<span class="field-hint">'+esc(description)+'</span>':"")+
      '<span class="field-opening">· '+esc(opening)+'</span>';
    selection.title=label+(description?" · "+description+"（按布局命名）":"")+" · "+opening;
  }
  function mark(key){
    const board=by("board");
    board.classList.toggle("key-focus",!!key);
    board.querySelectorAll(".cell").forEach(cell=>cell.classList.toggle("key-match",cell.dataset.material===key));
  }
  function select(key){
    highlight=key;
    mark(key);
    for(const button of by("terrain-key").querySelectorAll("button"))button.setAttribute("aria-pressed",String(button.dataset.key===key));
  }
  // One mesh under the interactive cells. In the public scene z is an ordinal
  // height. Visual units here are fractions of a tile, not simulation distances.
  const round=n=>Math.round(n*100)/100;
  const project=(x,row,z=0)=>{
    const scale=spread[row],outward=1+.039*z;
    return [round(550+(100*x-550)*scale*outward),round(100*(horizonY[row]-z*scale))];
  };
  const joinPoints=points=>"M"+points.map(point=>point.join(" ")).join(" ");
  const polygon=points=>joinPoints(points)+"Z";
  const quad=(x,r,z=0)=>[project(x,r,z),project(x+1,r,z),project(x+1,r+1,z),project(x,r+1,z)];
  const lerp=(a,b,u)=>[round(a[0]+(b[0]-a[0])*u),round(a[1]+(b[1]-a[1])*u)];

  const meshThemes={
    sand:{wall:"sandstoneFace",floor:"#edba77",edge:"#69482d",glint:"#ffedc0",rim:"#ecc88b"},
    ash:{wall:"stoneFace",floor:"#b8ac98",edge:"#4a4139",glint:"#fff7d7",rim:"#bdb09d"},
    slate:{wall:"iceFace",floor:"#98b1ce",edge:"#1d3350",glint:"#edfaff",rim:"#bbd9f6"},
    basalt:{wall:"bronzeFace",floor:"#726657",edge:"#181416",glint:"#ffdf8a",rim:"#bd9858"}
  };
  function projectionMesh(kinds,tone,trim,mirror){
    const material=meshThemes[tone],skip=x=>trim&&(mirror?x>=9:x<2);
    const get=(x,r)=>x<0||x>10||r<0||r>3?null:kinds[11*r+x];
    const relief=(x,r)=>heightAt(get(x,r));
    const parts=[];
    for(let i=0;i<44;i++){
      const x=i%11,r=Math.floor(i/11);
      if(skip(x))continue;
      const kind=kinds[i],z=heightAt(kind);
      const col=mirror?10-x:x;
      parts.push({i,kind,z,r,x,col,tone,top:quad(x,r,z),foot:quad(x,r),material,
        north:relief(x,r-1),south:relief(x,r+1),west:relief(x-1,r),east:relief(x+1,r),
        door:Object.hasOwn(doorColors,kind),variation:variant({row:12-r,col})});
    }
    return parts;
  }
  // Paths stay in a shared projected space. A narrow mask takes care of the
  // non-affine (<2.1% in either direction) part of projecting a material.
  function surfaceMatrix(top,preview=false){
    const [a,b,c,d]=top;
    const width=preview?(c[0]-d[0]+b[0]-a[0])/2:c[0]-d[0]+.5;
    const height=d[1]-a[1]+.6,skew=((d[0]+c[0])-(a[0]+b[0]))/2;
    return [width/100,0,skew/100,height/100,(a[0]+b[0]-width)/2,a[1]-.3].join(" ");
  }
  function coat(piece,kind){
    const {top,variation,tone,i}=piece;
    const symbol=surfaceId(kind,variation,tone);
    return '<g clip-path="url(#rim-'+i+')"><use href="#'+symbol+'" width="100" height="100" transform="matrix('+surfaceMatrix(top)+')"/></g>';
  }
  // Ambient occlusion is cast only toward a lower neighbour. This keeps a
  // two-by-two fence or a long shelf visually connected rather than striped.
  function occlusion(piece){
    const {north,west,south,east,z,top}=piece;
    const [a,b,c,d]=top;
    const shades=[];
    function wash(v0,v1,v2,v3,extent,opacity,id){
      if(extent<=0)return;
      const perimeter=[v0,v1,lerp(v1,v2,extent),lerp(v0,v3,extent)];
      shades.push(p(polygon(perimeter),paint("shade-"+id),opacity));
    }
    wash(a,b,c,d,(north-z)*1.9,.88,"n");
    wash(a,d,c,b,(west-z)*1.17,.68,"w");
    wash(d,c,b,a,(south-z)*.59,.71,"s");
    wash(b,c,d,a,(east-z)*.52,.49,"e");
    return shades.join("");
  }
  function face(piece){
    const {top,foot,material,kind,z,r,col,tone,door}=piece;
    const [a,b,c,d]=top;
    const outline=polygon(top),lane=door?"path":kind;
    const base=kind==="blocked"?paint(material.wall):material.floor;
    const weave=lane==="grass"||lane==="speedup"||lane==="infection"||lane==="mire";
    const seam=kind==="blocked"?1.05:weave?.94:1.6;
    const glaze=(!z&&!weave?paint("soft"):tone==="sand"?paint("mist"):paint("cool"));
    return '<path data-pave="'+(12-r)+','+col+'" d="'+polygon(foot)+'" fill="'+base+'" stroke="'+material.edge+'" stroke-width="1.6"/>'+
      (z?'<path d="'+outline+'" fill="'+base+'" stroke="'+material.edge+'" stroke-width="1.25"/>':"")+
      coat(piece,lane)+p(outline,glaze,weave?.04:z?.18:.32)+
      stroke(joinPoints([d,a,b]),material.glint,seam,.45)+
      stroke(joinPoints([b,c,d]),material.edge,seam,kind==="blocked"?.36:.64)+
      occlusion(piece);
  }
  function cladding(piece){
    const {x,r,z,top,south,west,east,material,kind}=piece;
    if(!z)return "";
    const [a,b,c,d]=top;
    const bottom=quad(x,r,Math.min(south,z));
    const result=[];
    if(x<5&&z>east){
      const right=quad(x,r,east);
      result.push(p(polygon([b,c,right[2],right[1]]),"#291f1e",.88));
    }
    if(x>5&&z>west){
      const left=quad(x,r,west);
      result.push(p(polygon([a,d,left[3],left[0]]),material.rim),
        p(polygon([a,d,left[3],left[0]]),"#694730",.49));
    }
    if(south>=z)return result.join("");
    const side=polygon([d,c,bottom[2],bottom[3]]),lo=bottom[3],hi=bottom[2];
    const line=t=>joinPoints([lerp(d,lo,t),lerp(c,hi,t)]);
    const strip=(u,v)=>polygon([lerp(d,c,u),lerp(d,c,v),lerp(lo,hi,v),lerp(lo,hi,u)]);
    if(kind==="crate"){
      result.push(p(side,"#5a4335"),p(side,paint("occlusion"),.76),
        stroke(line(.34),"#18151a",2,.69),stroke(line(.39),"#bb8b57",1,.64),
        stroke(line(.7),"#161418",1.6,.69),stroke(line(.76),"#cda46a",1.2,.42));
      for(const x of [.02,.22,.70,.91]){
        result.push(p(strip(x,x+.081),"#27282f"),p(strip(x+.016,x+.062),"#71695d"),
          p(strip(x+.016,x+.024),"#d7c29f"));
      }
      result.push(stroke(line(.1),"#15121b",3,.65),stroke(line(.86),"#d79f49",2.5,.81),
        stroke(line(.94),"#2e2929",3.2,.93));
    }else if(kind==="platform"||kind==="waterPlatform"){
      result.push(p(side,"#334e55"),p(side,paint("occlusion"),.68),stroke(line(.65),"#6b8684",1.5));
      for(const x of [.04,.43,.84])result.push(p(strip(x,x+.12),"#1b282f"),p(strip(x,x+.035),"#739997"));
    }else{
      result.push(p(side,paint(material.wall)));
      if(kind==="blocked"){
        for(const [k,dx] of [[.22,.024],[.76,-.045]]){
          result.push(p(polygon([lerp(d,c,k),lerp(lo,hi,k+dx),lerp(lo,hi,k+.112)]),dark,.15));
        }
      }else{
        result.push(p(strip(.08,.116),dark,.48),p(strip(.89,.93),dark,.54));
        if(kind==="high")result.push(stroke(line(.28),"#211d1b",4,.63),stroke(line(.87),material.rim,1.4,.57));
      }
      result.push(stroke(line(.05),dark,2,.55),stroke(line(.94),dark,2,.54));
    }
    return result.join("");
  }
  function drawGates(parts,draw){
    return parts.filter(q=>q.door).map(q=>{
      const gate=draw(q);
      if(!q.south)return gate;
      // The front tile rises from the gate's near edge. Clip there without
      // trimming the glow (8.2-wide stroke) on the other three sides.
      const cover=round(projectedRise(q.south,q.r));
      return '<g clip-path="inset(-5px -5px '+cover+'px) fill-box">'+gate+'</g>';
    }).join("");
  }
  function beacon(piece){
    const {kind,top,x,r}=piece;
    const tint=doorColors[kind];
    const [a,b,c,d]=top,roof=quad(x,r,.718);
    const [e,f,g,h]=roof;
    const rim=polygon(roof),light=kind==="goal"?"#ecfeff":kind==="spawn"?"#ffc189":"#fff9d2";
    const rail=joinPoints([a,e])+joinPoints([b,f])+joinPoints([c,g])+joinPoints([d,h])+joinPoints([h,g]);
    const caps=roof.map((v,i)=>joinPoints([v,lerp(v,roof[(i+1)%4],.12)])+
      joinPoints([v,lerp(v,roof[(i+3)%4],.17)])).join("");
    return '<g class="relief-beacon">'+
      p(polygon([a,b,f,e]),tint,.09)+p(polygon([a,d,h,e]),tint,.2)+
      p(polygon([c,b,f,g]),tint,.15)+p(polygon([d,c,g,h]),tint,.11)+
      p(polygon(top),tint,.13)+p(rim,tint,.10)+
      stroke(rail,"#260f22",4,.21)+stroke(rail+rim,tint,8.2,.22)+stroke(rail,tint,3.6,.92)+
      stroke(polygon(top),tint,2.6,.78)+stroke(rim,tint,3.9)+stroke(caps,light,1.65,.84)+
      stroke(joinPoints([a,b]),light,2.3,.55)+
      stroke(joinPoints([lerp(d,c,.09),lerp(d,c,.9)]),tint,4.6,.65)+
      stroke(joinPoints([lerp(d,c,.12),lerp(d,c,.85)]),light,1.8,.85)+
      (kind==="goal"?stroke(joinPoints([lerp(e,g,.07),lerp(e,g,.19)])+
        joinPoints([lerp(h,f,.07),lerp(h,f,.19)])+
        joinPoints([lerp(g,e,.07),lerp(g,e,.19)])+
        joinPoints([lerp(f,h,.07),lerp(f,h,.19)]),light,3.2,.95):"")+"</g>";
  }
  // The western outer two columns contain no playable squares in the built-in
  // fields. Continue their geology onto the bank, with no extra active cells.
  function abutment(tone,mirror){
    const palette=meshThemes[tone];
    const sand=tone==="sand",ice=tone==="slate";
    const quay=sand?
      p("M82 240 143 215 268 280 244 340Q176 273 84 304L59 283Z",paint("shade-n"),.54):
      p("M104 199 201 167 284 380 155 358 79 227Z",paint("shade-n"),.79);
    const pillar=(r)=>{
      const [a,b,c,d]=quad(1,r,.231);
      const [g,,j,k]=quad(1,r);
      const spread=c[0]-d[0];
      const upper=polygon([a,b,c,d]);
      const stone=sand?
        '<g transform="matrix('+spread/100+' 0 '+(d[0]-a[0])/100+' '+(d[1]-a[1])/100+' '+a[0]+' '+a[1]+')">'+wallBlock(r)+'</g>':
        p(upper,ice?paint("snow"):paint("granite"))+
        stroke(upper,palette.edge,4,.91)+stroke(joinPoints([d,a,b]),palette.rim,2,.84)+
        p(polygon([lerp(a,b,.13),lerp(b,c,.11),lerp(c,d,.86)]),white,.08);
      return p(polygon([a,d,k,g]),paint(palette.wall))+
        p(polygon([d,c,j,k]),paint(palette.wall))+
        p(upper,palette.floor)+stone+
        stroke(joinPoints([d,a,b]),palette.edge,2.5,.56)+
        stroke(joinPoints([d,c]),palette.glint,2.3,.69);
    };
    const backdrop=sand?
      p("M104 98 171 0 252 -11 291 237 163 305 76 284Z","#482824",.35)+
      p("M164 45 171 -1 266 -17 216 228 164 271 95 256Z",paint("sandstoneCore"))+
      bluff(101,125,.72,-15)+bluff(99,196,.85,-17)+
      p("M75 263Q112 207 106 165L235 236 192 293 95 295Z",paint("shade-n"),.75):"";
    const margin=sand?place(51,265,.81,sedge(0,0,.97))+
      place(65,277,.85,sedge(0,0,.91))+
      p("M109 272 206 271 194 299 93 309Z",paint("occlusion"),.79):
      ice?place(54,314,1.12,frost(0),8)+place(84,325,.87,frost(1),-12):
        place(82,271,.6,p("M-39 -31 42 -22 48 51 -45 55Z",paint("granite"))+
          stroke("M-35 -27 36 -20 44 46 -41 50Z","#bb956a",3)+
          p("M-30 10 -29 -19H29V24L0 41Z",paint("bronzeFace"))+
          dot(0,4,73,paint("lamp"),.84)+dot(0,4,15,"#fff3ad",.9));
    return '<g'+(mirror?' transform="translate(1100 0) scale(-1 1)"':"")+'>'+
      quay+backdrop+repeat(3,pillar)+margin+'</g>';
  }
  function foreground(tone,mirror){
    // The outer plinth belongs to the cutaway diorama, not another row of
    // interactive tiles. Keep it muted and below the 4-row grid.
    const warm=tone==="sand",cold=tone==="slate",palette=meshThemes[tone];
    const ledge=i=>{
      const x=100*i;
      if(cold){
        const corner=i%3===0?"M84 4 98 23 77 62 69 86 93 90 104 42Z":"M7 3 21 6 31 40 25 59 9 51Z";
        return place(x,395+(i%3)*2,1,
          p("M5 5 75 2 95 6 103 41 92 72 11 76 4 68 -7 28Z",paint("iceFace"))+
          p("M7 4 76 0 96 5 97 41 86 64 6 68 -6 21Z",paint("snow"))+
          p(corner,"#677f9b",.52)+
          stroke("M8 7 25 4H81L98 23",white,4,.66));
      }
      const brass=tone==="basalt";
      return place(x,400,1,p("M1 2H99V66H1Z",brass?"#3b454c":paint("timber"))+
        stroke("M2 3H98M94 4V60M6 4V60",palette.rim,2.6,.72)+
        (brass?stroke("M44 5H55M7 5V19H22M90 5V19H77",palette.glint,2.8):
          stroke("M12 17Q40 12 82 17M20 23H93M5 35H53","#48392c",1.2,.94)));
    };
    const coping=warm?
      p("M51 402H1100L1170 533H6L-7 466Z",paint("sandstoneFace"))+
      p("M22 411 63 395 197 397 221 411 199 433 97 453 0 445Z",paint("salt"))+
      p("M70 400 161 391 216 419 142 441 71 431Z",paint("sandstoneCore"),.62)+
      p("M86 401 163 393 190 413 153 428 72 420Z",paint("sandstone"),.96)+
      p("M967 395 1100 398 1148 465 992 450Z",paint("sandstoneCore"))+
      p("M934 409 969 393 1066 396 1093 432 1046 458 990 461Z",paint("ochre"))+
      repeat(5,i=>place(329+i*121,400,1.18,wallBlock(i)))+
      place(197,395,1.34,sandstone(3),4):
      p("M-120 400H1260V480H-120Z",paint(palette.wall))+
      repeat(11,ledge)+
      (cold?place(159,404,.78,frost(3),-7)+place(932,399,.91,frost(0),4):
        place(91,399,.87,plant(2,tone==="ash"))+place(952,397,.93,plant(3,tone==="ash")));
    return '<g'+(mirror?' transform="translate(1100 0) scale(-1 1)"':"")+'>'+coping+
      p("M-2 400H1104V417H0Z",paint("occlusion"),.56)+'</g>';
  }
  function wallBlock(v){
    const chips=["M7 8 28 2 46 9 32 13 19 32 9 67Z","M1 3 55 2 78 9 33 12 21 8 13 20 3 22Z",
      "M77 2 99 2 98 56 90 43 92 23 85 14Z","M0 73 13 61 29 92 20 99H1Z","M55 6 85 2 95 23 91 37 89 15Z"];
    const veins=["M2 43 22 39 32 16 66 9 80 2M22 39 15 80 4 90","M50 3 45 23 77 40 99 40M9 92 21 55 75 42",
      "M86 3 79 36 63 50 59 98M64 44 9 12","M33 1 28 18 14 30 12 51 3 72M29 17 51 21 76 9",
      "M74 2 60 16 66 26 97 62M65 26 37 31 22 45"];
    return p("M1 1H99L100 94 91 99H9L0 88Z","#a09261")+
      p("M5 4H97L99 96 8 98 1 91Z","#d5c4a9")+
      p(chips[v%5],"#a2945a",.71)+stroke(veins[v%5],"#a48c4c",2.4,.65)+
      stroke("M89 98H3V2H96","#967342",2.4,.65)+p("M3 4H98V97H1Z",paint("soft"),.33)+
      repeat(13,i=>dot((i*43+v*7)%95,6+((i*41+v*23)%90),i%2?1.5:.8,i%3?"#867445":white,.25));
  }
  // A projected mesh is static until a device, field or map changes. Serialize
  // its local vector symbols once so replay steps only reattach one image. No
  // pixels from user portraits, material packs or reference pictures enter it.
  function retainedMesh(parts,tone,trim,mirror){
    const used=new Set(parts.map(q=>surfaceId(q.door?"path":q.kind,q.variation,q.tone)));
    const symbols=Array.from(used,id=>by(id).outerHTML).join("");
    const rims=parts.map(q=>'<clipPath id="rim-'+q.i+'"><path d="'+polygon(q.top)+'"/></clipPath>').join("");
    const scene=parts.sort((a,b)=>a.z-b.z||a.r-b.r);
    const relief=scene.map(q=>face(q)+cladding(q)).join("");
    const gates=drawGates(scene,beacon);
    const xml='<svg xmlns="http://www.w3.org/2000/svg" viewBox="-120 -104 1340 608" preserveAspectRatio="none">'+
      '<defs>'+paletteDefs()+symbols+rims+'</defs>'+(trim?abutment(tone,mirror):"")+
      foreground(tone,mirror)+relief+gates+'</svg>';
    const art=new Image(),span=trim?900:1100,origin=trim&&!mirror?200:0;
    const shell=document.createElement("div");
    shell.className="relief-composite";
    shell.setAttribute("aria-hidden","true");
    art.alt="";art.draggable=false;art.className="relief-field";
    art.style.transform="translateX("+(100*(-120-origin)/1340)+"%)";
    art.style.width=(100*1340/span)+"%";
    art.src="data:image/svg+xml,"+encodeURIComponent(xml);
    shell.append(art);
    return shell;
  }
  let mesh=null,meshKey="";
  function layRelief(f,grid,cells){
    const tone=layouts[key(f)]?.[1];
    const kinds=Array.from(cells,c=>c.dataset.material);
    const show=!!tone&&kinds.length===44&&!kinds.includes("unknown");
    if(!show){grid.classList.remove("has-relief");return}
    const trim=grid.classList.contains("has-margin"),mirror=f.deploy_field==="bossR";
    const signature=[tone,trim,mirror,...kinds].join("|");
    if(!mesh||signature!==meshKey){
      const parts=projectionMesh(kinds,tone,trim,mirror);
      mesh=retainedMesh(parts,tone,trim,mirror);
      meshKey=signature;
      mesh.firstChild.onload=function(){
        if(this.isConnected)grid.classList.add("has-relief");
      };
    }
    grid.querySelector(".terrain-plane").prepend(mesh);
    // A blocked data URI or a failed decode leaves the regular material grid.
    const image=mesh.firstChild;
    grid.classList.toggle("has-relief",image.complete&&image.naturalWidth>0);
  }
  // The reserve shares the map's light and materials. Only the five middle
  // seats are equipment slots. The irregular sides never become hit targets.
  function ledge(f){
    const node=by("reserve-ledge"),tone=layouts[key(f)]?.[1]||"";
    if(!node||node.dataset.tone===tone)return;
    node.dataset.tone=tone;
    if(!tone){node.replaceChildren();return}
    const parts=[[0,2],[1,3],[2,0],[3,3],[9,1]];
    node.innerHTML=parts.map(([i,v])=>{
      const slope=(i-5)*.042;
      return '<use href="#'+surfaceId("blocked",v,tone)+'" width="102" height="100" transform="matrix(1 0 '+
        slope+' 1 '+(i*100-100*slope-1)+' 0)"/>';
    }).join("")+p("M0 0H1000V99H0Z",paint("shade-n"),.25)+
      p("M0 96H1000V100H0Z",dark,.37)+stroke("M0 95H1000",white,1.6,.67);
  }
  function decorate(f,grid){
    ledge(f);
    bindHints(grid,f);
    const shown=new Set();
    const code=f.map+"|"+f.deploy_field+"|"+game.id;
    if(code!==layout){layout=code;highlight=null}
    const cells=grid.querySelectorAll(".cell");
    cells.forEach((cell,i)=>{
      const kind=cell.querySelector(".tile-art")?.dataset.surface||"unknown";
      shown.add(kind);
      cell.dataset.material=kind;
      cell.style.cssText+=";"+camera[i]+";--pedestal:"+footOffset(kind,Math.floor(i/11)).toFixed(4)+"%";
      const previous=cells[i-11],next=cells[i+11];
      if(heightAt(kind)&&previous&&Object.hasOwn(doorColors,previous.dataset.material)&&!previous.classList.contains("unit")){
        const cover=footOffset(kind,Math.floor(i/11)-1);
        previous.style.setProperty("--gate-cover",cover.toFixed(4)+"%");
        cell.classList.add("gate-front");
      }
      if(previous?.classList.contains("unit"))cell.classList.add("below-unit");
      if(next?.querySelector(".tile-art")?.dataset.surface===kind)cell.classList.add("same-front");
      if(raised.has(previous?.dataset.material)&&!raised.has(kind))cell.classList.add("shadow-top");
      if(i%11&&raised.has(cells[i-1]?.dataset.material)&&!raised.has(kind))cell.classList.add("shadow-west");
      cell.removeAttribute("title");
      const img=cell.querySelector(".local-material");
      if(img)img.onerror=()=>img.remove();
    });
    layRelief(f,grid,cells);
    const bar=by("terrain-key");
    if(!shown.has(highlight))highlight=null;
    if(!grid.matches(".terrain-only,.terrain-peek"))highlight=null;
    const keys=groups.filter(k=>shown.has(k));
    if(bar.dataset.signature!==keys.join()){
      bar.dataset.signature=keys.join();
      bar.innerHTML=keys.map(k=>'<button type="button" data-key="'+k+'" aria-pressed="false" title="突出显示'+byKey(k)+'">'+
        '<i aria-hidden="true" style="--swatch:'+colors[k]+'"></i>'+byKey(k)+'</button>').join("");
      for(const button of bar.querySelectorAll("button")){
        const id=button.dataset.key;
        button.onclick=()=>select(id===highlight?null:id);
        button.onpointerenter=e=>{if(e.pointerType==="mouse"&&!highlight)mark(id)};
        button.onpointerleave=()=>mark(highlight);
      }
    }
    select(highlight);
  }
  // Geometry is presentation only. The grid owns every hit target, including in
  // mirrored fields. Its backdrop has no game state or route information.
  function stage(f,html){
    const id=key(f),known=layouts[id]&&f.terrain.some(t=>t.kind!=="unknown");
    const horizon=known?'<svg class="field-horizon" viewBox="0 0 1100 336" preserveAspectRatio="none" aria-hidden="true" focusable="false">'+
      '<use href="#ridge-'+layouts[id][1]+'" width="1100" height="336"/></svg>':"";
    return horizon+'<div class="terrain-plane">'+html+'</div>';
  }
  function effect(f,kind){
    const values=game.frames[0].map===f.map?game.terrainParameters?.[kind]:undefined;
    const n=v=>Number(v.toFixed(3)), signed=v=>(v>0?"+":"")+n(v), pct=v=>signed(v*100)+"%";
    switch(kind){
      case "ground":return "地面敌人无法穿过栅栏，飞行敌人可以通过。";
      case "high":return "高于附近的通路，地面敌人无法通过。";
      case "crate":return "引导敌人绕行。若工事挡住了敌人，敌人会将它破坏。";
      case "mound":return "阻隔地面通路。";
      case "platform":return "在地面提供远程部署位。";
      case "waterPlatform":return "在水面提供部署位。";
      case "grass":return "草地上的地面单位获得隐匿，阻挡时失效，离开后解除。";
      case "infection":return values&&values.duration>0?
        "地面单位攻击力 "+pct(values.atk)+"，攻速 "+signed(values.attack_speed)+"，每秒受到 "+n(values.damage)+" 点伤害。离开后持续 "+n(values.duration)+" 秒。":
        "地面单位攻击力和攻速提升，每秒受到伤害。离开后效果仍会持续。";
      case "mire":return values&&values.intervalSec>0&&values.maxStacks>=1?
        "进入时和每 "+n(values.intervalSec)+" 秒叠一层。每层地面单位攻速 "+pct(values.aspdPerStack)+"，敌方移速 "+pct(values.moveMulPerStack)+"。重量 ≥ "+n(values.heavyWeight)+" 的敌人每次叠两层。上限 "+Math.floor(values.maxStacks)+" 层，离开清空。":
        "持续降低地面单位的攻速与敌方移速。较重的敌人叠层更快，离开后清空。";
      case "speedup":return values?
        "干员与召唤物攻速 "+signed(values.attack_speed)+"，地面敌人移速 ×"+n(values.move_speed)+"。离开后保留，同类效果不叠加。":
        "干员与召唤物攻速提升，地面敌人移动加快。离开后保留，同类效果不叠加。";
      default:return "";
    }
  }
  // A single floating layer lives outside the perspective and scrolling contexts.
  let tip=null,anchor=null,frame=null;
  function hideHint(){
    if(!anchor)return;
    anchor.removeAttribute("aria-describedby");
    tip.hidden=true;anchor=null;
  }
  function bindHints(grid,f){
    hideHint();frame=f;
    if(tip)return;
    tip=document.createElement("div");
    tip.id="terrain-tip";tip.hidden=true;tip.setAttribute("role","tooltip");
    document.body.append(tip);
    function open(cell){
      if(!cell||anchor===cell||grid.inert||document.querySelector("dialog:modal"))return;
      hideHint();
      const kind=cell.dataset.material,text=effect(frame,kind);
      const terrain=grid.matches(".terrain-only,.terrain-peek");
      if(!text||(!terrain&&cell.matches(".unit")&&["high","ground","platform"].includes(kind)))return;
      const pos=cell.dataset.position, badge=pos==="ranged"?"仅远程":pos==="melee"?"常规部署位":"";
      tip.innerHTML='<div>'+terrainSymbol(kind)+'<strong>'+esc(byKey(kind))+'</strong>'+
        (badge?'<small>'+badge+'</small>':"")+'</div><p>'+esc(text)+'</p>';
      tip.style.setProperty("--tip-tint",colors[kind]);
      tip.hidden=false;
      const r=cell.getBoundingClientRect(), w=tip.offsetWidth,h=tip.offsetHeight;
      const y=r.top-h-10>=8?r.top-h-10:r.bottom+10;
      tip.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left+(r.width-w)/2))+"px";
      tip.style.top=Math.max(8,Math.min(innerHeight-h-8,y))+"px";
      anchor=cell;cell.setAttribute("aria-describedby",tip.id);
    }
    grid.addEventListener("pointerover",e=>{if(e.pointerType==="mouse"||e.pointerType==="pen")open(e.target.closest(".cell"))});
    grid.addEventListener("pointerout",e=>{if(!anchor?.contains(e.relatedTarget))hideHint()});
    grid.addEventListener("focusin",e=>{if(e.target.matches(".cell:focus-visible"))open(e.target)});
    grid.addEventListener("focusout",hideHint);
    document.addEventListener("pointerdown",hideHint,true);
    document.addEventListener("click",hideHint,true);
    document.addEventListener("keydown",e=>{if(e.key==="Escape")hideHint()},true);
    window.addEventListener("resize",hideHint);
    window.addEventListener("scroll",hideHint,true);
    window.addEventListener("blur",hideHint);
  }
  return {prepare,surface,title,decorate,stage,effect,thumbnail,clear:()=>select(null)};
})();
