import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {chromium} from "playwright-core";
import {launchHeadlessChromium} from "../scripts/lib/headless-chromium.mjs";

const {outputFiles}=await build({stdin:{contents:`
  export {FanqieContractQueue} from "./src/main/fanqie/contract-queue";
  export {fanqieOrigin} from "./src/shared/fanqie";
`,resolveDir:process.cwd()},write:false,bundle:true,platform:"node",format:"cjs"});
const mod={exports:{}};
new Function("require","module","exports",outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const {FanqieContractQueue,fanqieOrigin}=mod.exports;
const guard=()=>{};
const verify=async()=>"account";

const fastTiming={
  countdownCheckMs:0,smsPollIntervalMs:0,smsMaxPolls:40,submitSettleMs:0,
  controlTimeoutMs:8_000,receiptTimeoutMs:8_000,postSignatureDelayMs:0,
  resendClickIntervalMs:0,clockSkewMs:2_000,
};

async function site(t,ids,{render=body=>body,report,signingOrigin="https://contracts.invalid",form}={}) {
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const links=[];
  const base=fanqieOrigin+"/creator/music/contract?menuid=authorize";
  await context.route("**/*",route=>{
    const url=new URL(route.request().url());
    let body;
    if(url.href===base){
      body='<button>待签约·'+ids.length+'</button><table>'+
        ids.map(id=>'<tr><td><div><span>'+id+'</span></div></td><td><div><span>待签约</span></div></td><td><button onclick="window.open(\'https://contracts.invalid/'+id+'\')"><span>签约合同</span></button></td></tr>').join("")+'</table>';
      body=render(body).replaceAll('https://contracts.invalid',signingOrigin);
    }else if(url.origin===signingOrigin){
      links.push(url.pathname.slice(1));
      body=form??(url.pathname==="/CT20261228110321"?'<div>未进入签约阶段，签约链接未生成。</div>':
        '<span>数据安全验证</span><button onclick="window.interacted=true">获取验证码</button>');
    }else return route.abort();
    return route.fulfill({contentType:"text/html; charset=utf-8",body});
  });
  const job=await FanqieContractQueue.scan(context,"account",guard,report);
  const step=(autoSign=false)=>job.step(context,guard,verify,autoSign);
  return {context,job,step,links};
}

function fullSigningForm({firstValid="222222",secondValid="333333",initialStage="code",authTitle="数据安全验证"}={}) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  .ds-signature-base{display:flex;width:320px;height:140px;border:1px solid #999;align-items:center;justify-content:center;}
  .signature-list{display:flex;gap:16px;padding:24px;}
  .signature-card{width:112px;height:156px;border:1px solid #d8d8d8;border-radius:8px;text-align:center;cursor:pointer;}
  .signature-card .ds-signature-base{width:100%;height:96px;border:0;}
  .signature-card small{display:block;margin-top:8px;color:#666;}
  </style></head><body><div id="app"></div><script>
  window.sent=0;window.checked=0;window.signClicks=0;window.savedClicks=0;window.addClicks=0;
  function addSignatureClick(){window.addClicks++;}
  function selectSavedSignature(){
    window.savedClicks++;
    var card=document.getElementById("savedCard");
    if(card)card.classList.add("selected");
    var button=document.getElementById("signBtn");
    if(button)button.disabled=false;
  }
  function signatureChooser(){
    return '<h2>文件签署</h2><div class="signature-list">'+
      '<div class="signature-card add-card">'+
        '<div class="ds-signature-base" onclick="addSignatureClick()">+</div>'+
        '<span>添加</span><small>手写签名</small>'+
      '</div>'+
      '<div class="signature-card saved-card" id="savedCard">'+
        '<div class="ds-signature-base" onclick="selectSavedSignature()">李小蒙</div>'+
        '<small>最近手写签名</small>'+
      '</div>'+
    '</div><button id="signBtn" disabled onclick="sign()">签署</button>';
  }
  function showError(){
    var t=document.getElementById("toast");
    if(t)t.textContent="请输入正确的6位验证码";
    var input=document.querySelector("input");if(input)input.value="";
    var req=document.getElementById("req");
    if(req){req.removeAttribute("disabled");req.textContent="获取验证码";}
  }
  function send(){window.sent++;var r=document.getElementById("req");r.textContent="59s";r.setAttribute("disabled","");}
  function sign(){window.signClicks++;security(2);}
  function confirm(){
    window.checked++;
    var value=document.querySelector("input").value;
    if(window.round===1){
      if(value===${JSON.stringify(firstValid)}){
        document.getElementById("app").innerHTML=signatureChooser();
      }else showError();
    }else if(value===${JSON.stringify(secondValid)}){
      document.getElementById("app").innerHTML='<div><div><div><img alt="电子牵 | 签文件就用电子牵"></div><p>牵起理想合作</p></div></div>';
    }else showError();
  }
  function security(round){
    window.round=round;
    document.getElementById("app").innerHTML='<span>${authTitle}</span>'+
      '<input maxlength="6" placeholder="数字验证码">'+
      '<span><div id="req" onclick="send()">获取验证码</div></span>'+
      '<button onclick="confirm()">确定</button><div id="toast"></div>';
  }
  if(${JSON.stringify(initialStage)}==="document"){
    window.round=1;
    document.getElementById("app").innerHTML=signatureChooser();
  }else{
    security(1);
  }
  </script></body></html>`;
}

test("five pending contracts open the original number after reordering and split status labels",async t=>{
  const ids=["CT20990101000015","CT20261228110321","CT20261228106967","CT20261227102997","CT20990101000012"];
  const {context,job,step,links}=await site(t,ids,{
    render:body=>body.replaceAll("<span>待签约</span>","<span>待<span>签约</span></span>"),
  });
  assert.deepEqual(job.status().entries.map(entry=>entry.number),ids);
  ids.reverse();
  await step();
  assert.deepEqual(links,["CT20990101000015"]);
  assert.equal((await step()).stage,"complete_signing");
  const popup=context.pages().find(page=>page.url().includes("contracts.invalid"));
  assert.equal(await popup.evaluate(()=>window.interacted),undefined);
  assert.ok(job.status().entries.every(entry=>entry.state==="pending"));
});

test("independent contracts count the current page, skip only missing links and wait for the signer",async t=>{
  const ids=["CT20261228110321","CT20261228106967","CT20261227102997"];
  const {context,job,step,links}=await site(t,ids);
  assert.equal(job.status().entries.length,3);
  assert.deepEqual(links,[]);
  await step();
  assert.equal((await step()).entries[0].state,"skipped");
  assert.equal(context.pages().length,0);
  ids.shift();
  await step();
  assert.equal((await step()).stage,"complete_signing");
  const popup=context.pages().find(tab=>tab.url().startsWith("https://contracts.invalid/"));
  assert.equal(await popup.evaluate(()=>window.interacted),undefined);
  await popup.setContent('<h2>文件签署</h2><button onclick="window.interacted=true">签署</button>');
  assert.equal((await step()).stage,"review_document");
  assert.equal(await popup.evaluate(()=>window.interacted),undefined);
  await popup.setContent('<span>数据安全验证</span>');
  assert.equal((await step()).stage,"confirm_signature");
  await popup.setContent('<p>牵起理想合作</p>');
  assert.equal((await step()).entries[1].state,"pending");
  await popup.setContent('<div><div><div><img alt="电子牵 | 签文件就用电子牵"></div></div><p>牵起理想合作</p></div>');
  assert.equal((await step()).entries[1].state,"confirmed");
  await step();
  assert.deepEqual(links,["CT20261228110321","CT20261228106967","CT20261227102997"]);
  await step();
  const last=context.pages().find(tab=>tab.url().endsWith(ids[1]));
  await last.setContent('<span>数据安全验证</span><div class="error-msg">请输入正确的6位验证码</div>');
  assert.equal((await step()).issue,"FANQIE_CONTRACT_CODE_INVALID");
  assert.equal((await step()).entries[2].state,"pending");
  assert.equal(links.length,3);
});

test("autoSign queue run reads pushed SMS snapshots, signs and confirms without manual stages",async t=>{
  const ids=["CT20990101000015"];
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const base=fanqieOrigin+"/creator/music/contract?menuid=authorize";
  await context.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.href===base){
      return route.fulfill({contentType:"text/html; charset=utf-8",body:'<button>待签约·1</button><table><tr><td><span>'+ids[0]+'</span></td><td><span>待签约</span></td><td><button onclick="window.open(\'https://www.letsign.com/'+ids[0]+'\')"><span>签约合同</span></button></td></tr></table>'});
    }
    if(url.origin==="https://www.letsign.com"){
      return route.fulfill({contentType:"text/html; charset=utf-8",body:fullSigningForm({authTitle:"意愿认证"})});
    }
    return route.abort();
  });

  const job=await FanqieContractQueue.scan(context,"account",guard);
  job.setSignTiming(fastTiming);
  let codes=[];
  job.setSmsReader(()=>({hasSms:true,codes,observedAt:Date.now()}));

  let status=await job.step(context,guard,verify,true); // opens the popup
  assert.equal(status.stage,"open_signing_page");
  const popup=context.pages().find(page=>page.url().startsWith("https://www.letsign.com/"));
  assert.ok(popup);

  let counters=[0,0,0];
  for(let i=0;i<400;i++){
    counters=await popup.evaluate(()=>[window.sent,window.checked,window.signClicks]).catch(()=>counters);
    const sent=counters[0];
    if(sent===1)codes=[{code:"222222",receivedAt:Date.now()}];
    else if(sent>=2)codes=[{code:"333333",receivedAt:Date.now()}];
    status=await job.step(context,guard,verify,true);
    if(status.issue||status.entries[0].state==="confirmed")break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }

  assert.equal(status.issue,undefined);
  assert.equal(status.entries[0].state,"confirmed");
  assert.equal(status.signPhase,undefined);
  assert.deepEqual(counters,[2,2,1]);
  assert.equal(context.pages().some(page=>page.url().includes("letsign.com")),false);
});

test("autoSign handles the direct file-signing branch opened from the contract list",async t=>{
  const ids=["CT20990101000016"];
  const {context,job,step}=await site(t,ids,{
    signingOrigin:"https://www.letsign.com",
    form:fullSigningForm({initialStage:"document",secondValid:"333333"}),
  });
  job.setSignTiming(fastTiming);
  let codes=[];
  job.setSmsReader(()=>({hasSms:true,codes,observedAt:Date.now()}));

  let status=await step(true);
  assert.equal(status.stage,"open_signing_page");
  const popup=context.pages().find(page=>page.url().startsWith("https://www.letsign.com/"));
  assert.ok(popup);

  let counters=[0,0,0,0,0];
  for(let i=0;i<400;i++){
    counters=await popup.evaluate(()=>[
      window.sent,window.checked,window.signClicks,window.savedClicks,window.addClicks,
    ]).catch(()=>counters);
    if(counters[0]>=1)codes=[{code:"333333",receivedAt:Date.now()}];
    status=await step(true);
    if(status.issue||status.entries[0].state==="confirmed")break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }

  assert.equal(status.issue,undefined);
  assert.equal(status.entries[0].state,"confirmed");
  assert.deepEqual(counters,[1,1,1,1,0]);
  assert.equal(context.pages().some(page=>page.url().includes("letsign.com")),false);
});

test("contract scan refuses account changes and duplicate numbers",async t=>{
  const ids=["CT20261228106967"];
  const {context,job,links,step}=await site(t,ids);
  await assert.rejects(job.step(context,guard,async()=>"another"),/FANQIE_CATALOG_SCOPE_CHANGED/);
  ids[0]="CT20261227102997";
  await assert.rejects(step(),/FANQIE_CONTRACT_LIST_CHANGED/);
  ids.push(ids[0]);
  await assert.rejects(FanqieContractQueue.scan(context,"account",guard),/FANQIE_CONTRACT_LIST_AMBIGUOUS/);
  assert.deepEqual(links,[]);
  ids.length=0;
  assert.deepEqual((await FanqieContractQueue.scan(context,"account",guard)).status().entries,[]);
});

test("a hidden copy of a contract number in a different pending row cannot redirect the click",async t=>{
  const ids=["CT20990101000015","CT20261228110321"];
  const {job,step,links}=await site(t,ids,{
    render:body=>body.replace(ids[1],ids[1]+'<span hidden>'+ids[0]+'</span>'),
  });
  await step();
  assert.equal(job.status().stage,"open_signing_page");
  assert.deepEqual(links,[ids[0]]);
});

test("a visible number outside a table row cannot be matched with another row's action",async t=>{
  const ids=["CT20990101000015","CT20261228110321"];
  let grouped=false;
  const {job,step,links}=await site(t,ids,{render:body=>grouped
    ? body.replaceAll("<tr>",'<div class="list-item">').replaceAll("</tr>","</div>")
      .replaceAll(/<\/?(?:table|td)>/gu,"") : body});
  grouped=true;
  await assert.rejects(step(),/FANQIE_CONTRACT_ROW_UNVERIFIED/);
  assert.deepEqual(links,[]);
  assert.equal(job.status().entries[0].state,"pending");
});

test("duplicate signing controls block the whole page before opening any contract",async t=>{
  let duplicated=false;
  const {job,step,links}=await site(t,["CT20990101000015","CT20261228110321"],{
    render:body=>duplicated?body.replace("</button></td>", "</button><button>签约合同</button></td>"):body,
  });
  duplicated=true;
  await assert.rejects(step(),/FANQIE_CONTRACT_LIST_AMBIGUOUS/);
  assert.deepEqual(links,[]);
  assert.ok(job.status().entries.every(row=>row.state==="pending"));
});

test("a changed list reports the failure before closing and never opens a substitute contract",async t=>{
  const ids=["CT20990101000015","CT20261228110321"];
  const failures=[];
  const {job,step,links}=await site(t,ids,{report:async(page,error)=>{
    failures.push([error.message,page.isClosed(),await page.locator("tr").count()]);
  }});
  ids.shift();
  await assert.rejects(step(),/FANQIE_CONTRACT_LIST_CHANGED/);
  assert.deepEqual(failures,[["FANQIE_CONTRACT_LIST_CHANGED",false,1]]);
  assert.deepEqual(links,[]);
  assert.deepEqual(job.status().entries.map(row=>row.state),["pending","pending"]);
});

test("closing an unresolved signing window stops the queue, re-scan reads only remaining rows",async t=>{
  const ids=["CT20261228106967","CT20261227102997"];
  const {context,job,step,links}=await site(t,ids);
  await step();
  await step();
  await context.pages().find(page=>page.url().includes("contracts.invalid")).close();
  await assert.rejects(step(),/FANQIE_EXISTING_CONTRACT_UNAVAILABLE/);
  assert.equal(links.length,1);
  ids.shift();
  const retry=await FanqieContractQueue.scan(context,"account",guard);
  assert.notEqual(retry.status().id,job.status().id);
  assert.deepEqual(retry.status().entries.map(row=>row.number),ids);
});

test("contract panel pushes SMS snapshots and starts an autoSign queue run",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const ui=await build({stdin:{contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import FanqieContracts from "./src/renderer/components/FanqieContracts";
    createRoot(document.getElementById("app")).render(<FanqieContracts accountId="fixture" onBusy={()=>{}}/>);
  `,loader:"tsx",resolveDir:process.cwd()},bundle:true,write:false});
  await page.setContent('<div id="app"></div>');
  await page.evaluate(()=>{
    window.calls=[];
    window.smsPushes=0;
    window.rainfall={
      internetRemoteAssist:async (action)=>{
        if(action==="contractSms"){window.smsPushes++;return {ok:true,value:{accepted:true}};}
        return {ok:false,error:{code:"UNEXPECTED_REMOTE_ACTION"}};
      },
      fanqieUpload:async (action,input)=>{
      window.calls.push([action,input.accountId,input.operation,input.autoSign===true]);
      if(action==="contractSms"){return {ok:true,accepted:true};}
      return {ok:true,value:{id:"test",stage:input.operation==="step"?"complete_signing":undefined,
        entries:[{number:"CT20261228106967",state:"pending"}]}};
    }};
  });
  await page.addScriptTag({content:ui.outputFiles[0].text});
  const click=name=>page.getByRole("button",{name,exact:true}).click({timeout:4000});
  await click("扫描待签约合同");
  await page.getByRole("status").filter({hasText:/本页共 1/u}).waitFor({timeout:4000});
  const automatic=page.getByRole("checkbox",{name:/自动获取远控短信验证码/u});
  assert.equal(await automatic.isChecked(),false);
  await automatic.check();
  await click("逐份打开合同");
  await page.waitForFunction(()=>window.smsPushes>0,undefined,{timeout:4000});
  await click("停止逐份打开");
  await page.waitForTimeout(1350);
  const queueCalls=await page.evaluate(()=>window.calls.filter(call=>call[0]==="contractQueue"));
  assert.deepEqual(queueCalls.map(call=>[call[2],call[3]]),[
    ["scan",false],["step",true],["stop",false],
  ]);

  await page.evaluate(()=>{
    const original=window.rainfall.fanqieUpload;
    window.rainfall.fanqieUpload=(action,input)=>action==="contractSms"?Promise.resolve({ok:true}):
      input.operation==="scan"?original(action,input)
      : Promise.resolve({ok:false,error:{code:"FANQIE_CONTRACT_LIST_CHANGED"}});
  });
  await click("逐份打开合同");
  const alert=page.getByRole("alert");
  await alert.waitFor({timeout:4000});
  assert.match(await alert.innerText(),/CT20261228106967.*待签约列表.*重新扫描/u);
  await click("扫描待签约合同");
  await page.getByRole("button",{name:"逐份打开合同"}).waitFor({timeout:4000});
  assert.equal(await alert.count(),0);
  assert.equal(await automatic.isChecked(),false);
});
