import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {chromium} from "playwright-core";
import {launchHeadlessChromium} from "../scripts/lib/headless-chromium.mjs";

const {outputFiles}=await build({stdin:{contents:`
  export {ContractSigningMachine, ContractSmsInbox, signingFailureIssues} from "./src/main/fanqie/contract-signing";
  export {rememberContractSms, getContractSmsSnapshot, contractSmsConnection, resetContractSmsSnapshot} from "./src/renderer/fanqie-contract-sms";
`,resolveDir:process.cwd()},write:false,bundle:true,platform:"node",format:"cjs"});
const mod={exports:{}};
new Function("require","module","exports",outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const {ContractSigningMachine,signingFailureIssues,
  rememberContractSms,getContractSmsSnapshot,contractSmsConnection,resetContractSmsSnapshot}=mod.exports;

const official="https://www.letsign.com";
const smsBody=code=>"【电子牵】验证码："+code+"，5分钟内有效。请勿将验证码泄露给他人！";

function signingPage({firstValid="222222",secondValid="333333",countdown=true,initialStage="code",authTitle="数据安全验证",requestReadyDelayMs=0,embeddedCountdown=false}={}) {
  const initialCountdown = typeof countdown === "number" ? countdown : undefined;
  const initialRequestLabel = initialCountdown === undefined ? "获取验证码" : `${initialCountdown}s`;
  const initialRequestAttributes = initialCountdown === undefined ? "" : "disabled";
  const sendCountdownLabel = "59s";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  .ds-signature-base{display:flex;width:320px;height:140px;border:1px solid #999;align-items:center;justify-content:center;}
  .signature-list{display:flex;gap:16px;padding:24px;}
  .signature-card{width:112px;height:156px;border:1px solid #d8d8d8;border-radius:8px;text-align:center;cursor:pointer;}
  .signature-card .ds-signature-base{width:100%;height:96px;border:0;font-size:16px;}
  .signature-card small{display:block;margin-top:8px;color:#666;}
  button,div{font-size:14px;}
  </style></head><body><div id="app"></div><script>
  window.sent=0;window.checked=0;window.signClicks=0;window.savedClicks=0;window.addClicks=0;
  window.actions=[];window.filledCodes=[];window.savedTargetAttribute="";window.firstInput="";
  function addSignatureClick(){
    window.addClicks++;
    window.actions.push("add-signature");
  }
  function selectSavedSignature(event){
    window.savedClicks++;
    window.savedTargetAttribute=event.currentTarget.getAttribute("data-rainfall-sign-target");
    window.actions.push("saved-signature-base");
    const card=document.getElementById("savedCard");
    if(card)card.classList.add("selected");
    const button=document.getElementById("signBtn");
    if(button)button.disabled=false;
  }
  function signatureChooser(){
    return '<h2>文件签署</h2><div class="signature-list">'+
      '<div class="signature-card add-card">'+
        '<div class="ds-signature-base add-preview" onclick="addSignatureClick()">+</div>'+
        '<span>添加</span><small>手写签名</small>'+
      '</div>'+
      '<div class="signature-card saved-card" id="savedCard">'+
        '<div class="ds-signature-base" id="savedSignatureBase" onclick="selectSavedSignature(event)">李小蒙</div>'+
        '<small>最近手写签名</small>'+
      '</div>'+
    '</div>'+
    '<button id="signBtn" disabled onclick="sign()">签署</button>';
  }
  function showError(){
    const t=document.getElementById("toast");
    if(t)t.textContent="请输入正确的6位验证码";
    const input=document.querySelector("input");
    if(input)input.value="";
    const req=document.getElementById("req");
    const embedded=document.getElementById("embeddedCountdown");
    if(embedded){embedded.hidden=true;embedded.textContent="";}
    if(req){req.style.display="";req.removeAttribute("disabled");req.textContent="获取验证码";}
  }
  function send(){
    window.sent++;
    const req=document.getElementById("req");
    const embedded=document.getElementById("embeddedCountdown");
    if(${countdown !== false}){
      if(${embeddedCountdown}){
        if(req){req.style.display="none";req.removeAttribute("disabled");}
        if(embedded){embedded.hidden=false;embedded.textContent=${JSON.stringify(sendCountdownLabel)};}
      }else if(req){req.textContent=${JSON.stringify(sendCountdownLabel)};req.setAttribute("disabled","");}
    }
    else{const t=document.getElementById("toast");if(t)t.textContent="获取验证码失败，请稍后再试";}
  }
  function sign(){window.signClicks++;window.actions.push("sign");security(2);}
  function confirm(){
    window.checked++;
    const value=document.querySelector("input").value;
    if(window.round===1){
      if(value===${JSON.stringify(firstValid)}){
        document.getElementById("app").innerHTML=signatureChooser();
      }else showError();
    }else if(value===${JSON.stringify(secondValid)}){
      document.getElementById("app").innerHTML='<div><div><div><img alt="电子牵 | 签文件就用电子牵"></div><p>牵起理想合作</p></div></div>';
    }else showError();
  }
  function requestControlHtml(){
    return '<div id="req" ${initialRequestAttributes} onclick="send()">${initialRequestLabel}</div>';
  }
  function security(round){
    window.round=round;
    document.getElementById("app").innerHTML='<span>${authTitle}</span>'+
      '<div class="code-wrap"><input maxlength="6" placeholder="数字验证码" oninput="window.filledCodes.push(this.value)">'+
      '<span id="embeddedCountdown" hidden></span></div>'+
      '<span id="requestSlot">'+(${requestReadyDelayMs} > 0 ? "" : requestControlHtml())+'</span>'+
      '<button id="ok" onclick="confirm()">确定</button><div id="toast"></div>';
    if(${requestReadyDelayMs} > 0){
      setTimeout(()=>{
        const slot=document.getElementById("requestSlot");
        if(slot)slot.innerHTML=requestControlHtml();
      },${requestReadyDelayMs});
    }
  }
  if(${JSON.stringify(initialStage)}==="document"){
    window.round=1;
    document.getElementById("app").innerHTML=signatureChooser();
  }else{
    security(1);
  }
  </script></body></html>`;
}

const fastTiming={
  countdownCheckMs:0,smsPollIntervalMs:0,smsMaxPolls:40,submitSettleMs:0,
  controlTimeoutMs:5_000,receiptTimeoutMs:5_000,postSignatureDelayMs:0,
  resendClickIntervalMs:0,clockSkewMs:2_000,
};

async function drive(machine,page,{codesForSent,maxLoops=200}={}) {
  const sentCodes=[];
  for(let i=0;i<maxLoops;i++){
    const sent=await page.evaluate(()=>window.sent);
    if(codesForSent && sent>sentCodes.length){
      for(let n=sentCodes.length+1;n<=sent;n++){
        const code=codesForSent(n);
        if(code)sentCodes.push({code,receivedAt:Date.now()});
      }
    }
    const state=await machine.advance();
    if(state.phase==="done"||state.failure)return {state,sentCodes};
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  throw new Error("signing machine did not finish");
}

test("full auto flow uses the new remote code, signs, passes the second check and reaches receipt",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:signingPage()}));
  const page=await context.newPage();
  await page.goto(official+"/sign");

  // An old code already present before the request must never be reused.
  const oldAt=Date.now()-120_000;
  let codes=[{code:"999999",receivedAt:oldAt},{code:"888888",receivedAt:oldAt-1000}];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:n=>{
    const code=n===1?"111111":n===2?"222222":"333333";
    codes=[...codes.filter(c=>c.receivedAt>Date.now()-5_000),{code,receivedAt:Date.now()}];
    return code;
  }});

  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.deepEqual(await page.evaluate(()=>[
    window.sent,window.checked,window.signClicks,window.savedClicks,window.addClicks,
  ]),[3,3,1,1,0]);
  assert.deepEqual(await page.evaluate(()=>window.actions),["saved-signature-base","sign"]);
  assert.equal(await page.evaluate(()=>window.savedTargetAttribute),"saved-signature");
  assert.equal(await page.locator("input").count(),0);
});

test("a direct file-signing page signs without requesting the first SMS code",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({initialStage:"document",secondValid:"333333"}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/open/sign?signCode=direct-document");

  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:()=>{
    codes=[{code:"333333",receivedAt:Date.now()}];
    return "333333";
  }});

  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.deepEqual(await page.evaluate(()=>[
    window.sent,window.checked,window.signClicks,window.savedClicks,window.addClicks,
  ]),[1,1,1,1,0]);
  assert.deepEqual(await page.evaluate(()=>window.actions),["saved-signature-base","sign"]);
});

test("a delayed signing document renders after a blank transition without early failure",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",body:"<!doctype html><html><body></body></html>",
  }));
  const page=await context.newPage();
  await page.goto(official+"/open/sign?signCode=loading");

  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:codes.length>0,codes,observedAt:Date.now()}),fastTiming);
  for(let i=0;i<20;i++){
    const waiting=await machine.advance();
    assert.equal(waiting.failure,undefined);
    await new Promise(resolve=>setTimeout(resolve,2));
  }
  assert.equal(await page.evaluate(()=>window.savedClicks||0),0);

  await page.setContent(signingPage({initialStage:"document",secondValid:"333333"}));
  const result=await drive(machine,page,{codesForSent:()=>{
    codes=[{code:"333333",receivedAt:Date.now()}];
    return "333333";
  }});

  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.deepEqual(await page.evaluate(()=>window.actions),["saved-signature-base","sign"]);
});

test("attaching to an active countdown accepts the SMS that arrived before automation",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({firstValid:"136082",countdown:42}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");

  const receivedAt=Date.now()-18_000;
  const codes=[{code:"136082",receivedAt}];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  for(let i=0;i<100;i++){
    await machine.advance();
    if(await page.evaluate(()=>window.checked>0)) break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }

  assert.equal(await page.evaluate(()=>window.checked),1);
  assert.equal(await page.locator("input").count(),0);
});

test("an input-suffix countdown keeps SMS polling and completes both signing rounds",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({embeddedCountdown:true}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");

  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:n=>{
    const code=n===1?"111111":n===2?"222222":"333333";
    codes=[{code,receivedAt:Date.now()}];
    return code;
  }});

  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.deepEqual(await page.evaluate(()=>[window.sent,window.checked,window.signClicks]),[3,3,1]);
});

test("a silent request control is retried before surfacing no countdown",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    // No toast and no countdown: the click handler intentionally does nothing.
    body:signingPage({countdown:true}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");
  await page.evaluate(()=>{
    window.send=()=>{window.sent=(window.sent||0)+1;};
  });

  const timing={...fastTiming,sendConfirmationTimeoutMs:0,controlTimeoutMs:0,resendClickIntervalMs:0};
  const machine=new ContractSigningMachine(page,()=>({hasSms:false,codes:[],observedAt:Date.now()}),timing);
  const result=await drive(machine,page);

  assert.equal(result.state.failure,"no_countdown");
  assert.equal(await page.evaluate(()=>window.sent),3);
});

test("missing a recent saved signature fails instead of drawing on the add card",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",body:signingPage(),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");
  await page.setContent(`<!doctype html><html><body>
    <h2>选择签署</h2>
    <div class="signature-list">
      <div class="signature-card add-card">
        <div class="ds-signature-base" onclick="window.addClicks=(window.addClicks||0)+1">+</div>
        <span>添加</span><small>手写签名</small>
      </div>
    </div>
    <button disabled>签署</button>
  </body></html>`);

  let currentTime=Date.now();
  const timing={...fastTiming,signatureMissingTimeoutMs:1_000};
  const machine=new ContractSigningMachine(
    page,()=>({hasSms:false,codes:[],observedAt:currentTime}),timing,()=>currentTime);
  machine.phase="sign_document";

  let state=await machine.advance();
  assert.equal(state.failure,undefined);
  currentTime+=1_001;
  state=await machine.advance();

  assert.equal(state.failure,"saved_signature_unavailable");
  assert.equal(signingFailureIssues[state.failure],"FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING");
  assert.equal(await page.evaluate(()=>window.addClicks||0),0);
});

test("a rejected first code requests a new SMS and retries within three attempts",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    // First SMS code is rejected by the page; the resent code succeeds.
    body:signingPage({firstValid:"222222"}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");
  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:n=>{
    const code=n===1?"111111":n===2?"222222":"333333";
    const receivedAt=Date.now();
    codes=[
      ...(n>1?[{code:"111111",receivedAt:receivedAt-1_000}]:[]),
      ...(n>2?[{code:"222222",receivedAt:receivedAt-500}]:[]),
      {code,receivedAt},
    ];
    return code;
  }});
  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.equal(result.state.attempt,1); // second round resets the per-round attempt counter
  assert.deepEqual(await page.evaluate(()=>[window.sent,window.checked]),[3,3]);
  assert.deepEqual(await page.evaluate(()=>window.filledCodes),["111111","222222","333333"]);
});

test("three rejected verification attempts exhaust without entering signing",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({firstValid:"999999"}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/open/sign");
  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:n=>{
    const code=["111111","222222","333333"][n-1];
    codes=[{code,receivedAt:Date.now()}];
    return code;
  }});

  assert.equal(result.state.failure,"retry_exhausted");
  assert.deepEqual(await page.evaluate(()=>[window.sent,window.checked]),[3,3]);
  assert.deepEqual(await page.evaluate(()=>window.filledCodes),["111111","222222","333333"]);
});

test("missing countdown after requesting a code terminates with the send error",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",body:signingPage({countdown:false}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");
  let smsReads=0;
  const machine=new ContractSigningMachine(page,()=>{
    smsReads += 1;
    return {hasSms:false,codes:[],observedAt:Date.now()};
  },fastTiming);
  const result=await drive(machine,page);
  assert.equal(result.state.phase,"receipt");
  assert.equal(result.state.failure,"send_failed");
  assert.equal(signingFailureIssues.send_failed,"FANQIE_CONTRACT_CODE_SEND_FAILED");
  // Constructor baseline and pre-send baseline are the only inbox reads; a
  // missing countdown must not enter SMS polling.
  assert.equal(smsReads,2);
});

test("the request control waits to appear before the first click",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({requestReadyDelayMs:500}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/sign");
  const machine=new ContractSigningMachine(page,()=>({hasSms:false,codes:[],observedAt:Date.now()}),fastTiming);

  for(let i=0;i<2;i++){
    await machine.advance();
    assert.equal(await page.evaluate(()=>window.sent),0);
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  for(let i=0;i<100;i++){
    await machine.advance();
    if(await page.evaluate(()=>window.sent>0))break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }

  assert.equal(await page.evaluate(()=>window.sent),1);
  assert.equal(machine.state().waitingSms,true);
});

test("the意愿认证 modal uses the same code, countdown and confirm flow",async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.route(official+"/**",route=>route.fulfill({
    contentType:"text/html; charset=utf-8",
    body:signingPage({authTitle:"意愿认证",firstValid:"222222",secondValid:"333333"}),
  }));
  const page=await context.newPage();
  await page.goto(official+"/open/sign?signCode=will-auth");
  let codes=[];
  const machine=new ContractSigningMachine(page,()=>({hasSms:true,codes,observedAt:Date.now()}),fastTiming);
  const result=await drive(machine,page,{codesForSent:n=>{
    const code=n===1?"222222":"333333";
    codes=[{code,receivedAt:Date.now()}];
    return code;
  }});

  assert.equal(result.state.failure,undefined);
  assert.equal(result.state.phase,"done");
  assert.deepEqual(await page.evaluate(()=>[window.sent,window.checked]),[2,2]);
});

test("SMS snapshot keeps current-channel credential codes, including signing wording, and dedupes broadcasts",()=>{
  resetContractSmsSnapshot();
  contractSmsConnection("phone",true);
  try{
    const at=Date.now();
    rememberContractSms("other",smsBody("111111"),at);
    assert.deepEqual(getContractSmsSnapshot().codes,[]);

    // Order/contract numbers without credential wording are not verification codes.
    rememberContractSms("phone","您的合同订单号为 123456，请勿泄露",at);
    assert.deepEqual(getContractSmsSnapshot().codes,[]);

    rememberContractSms("phone","【其他平台】您的验证码为 222222，5 分钟内有效",at);
    rememberContractSms(
      "phone",
      "【电子牵】您正在签署授权合同，验证码：333333。签署链接：https://example.test/s",
      at+1_000,
    );
    rememberContractSms("phone",smsBody("444444"),at+2_000);
    rememberContractSms("phone",smsBody("444444"),at+2_050);

    const snapshot=getContractSmsSnapshot();
    assert.equal(snapshot.hasSms,true);
    assert.deepEqual(snapshot.codes.map(entry=>entry.code),["444444","333333","222222"]);
    assert.equal(snapshot.codes[0].receivedAt,at+2_050);
  }finally{
    contractSmsConnection("phone",false);
    resetContractSmsSnapshot();
  }
});

test("SMS snapshot reuses the remote table extraction result",()=>{
  resetContractSmsSnapshot();
  contractSmsConnection("phone",true);
  try{
    const at=Date.now();
    rememberContractSms("phone","您的动态密码是 555555，用于合同签署",at,"555555");
    assert.deepEqual(getContractSmsSnapshot().codes.map(entry=>entry.code),["555555"]);
  }finally{
    contractSmsConnection("phone",false);
    resetContractSmsSnapshot();
  }
});
