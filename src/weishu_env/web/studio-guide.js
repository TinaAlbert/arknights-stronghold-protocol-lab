"use strict";

for(const block of document.querySelectorAll("pre")){
  const head=document.createElement("div"),title=document.createElement("span"),button=document.createElement("button");
  head.className="row code-head";
  const code=block.querySelector("code");
  title.textContent=code.textContent.startsWith(".")?"PowerShell":"Python";
  button.type="button";button.textContent="复制";
  button.onclick=async()=>{
    try{await navigator.clipboard.writeText(code.textContent);button.textContent="已复制"}
    catch{window.getSelection().selectAllChildren(code);button.textContent="请手动复制"}
    setTimeout(()=>button.textContent="复制",2500);
  };
  head.append(title,button);block.before(head);
}
if(location.hash.length>1)document.getElementById(location.hash.slice(1))?.scrollIntoView();
