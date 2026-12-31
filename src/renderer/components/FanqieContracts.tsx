import React, {useEffect, useRef, useState} from "react";
import {fanqieDownloadIssues, type ContractQueueStatus} from "../../shared/fanqie-downloads";
import {useContractSmsPush} from "../use-contract-sms-push";

const instructions:Partial<Record<NonNullable<ContractQueueStatus["stage"]>,string>> = {
  open_signing_page: "正在等待官网打开签约页",
  complete_signing: "正在获取远控新短信并完成首次验证",
  review_document: "正在手写签名并点击签署",
  confirm_signature: "正在完成签署后的短信验证",
  checking_receipt: "正在等待官网签署完成回执",
};
const labels = {pending:"待签约",skipped:"签约链接未生成，已跳过",confirmed:"官网已显示签署完成"};

export default function FanqieContracts({accountId,onBusy}:{accountId:string;onBusy:(busy:boolean)=>void}) {
  const [batch,setBatch]=useState<ContractQueueStatus>();
  const [working,setWorking]=useState(false);
  const [issue,setIssue]=useState("");
  const busy=useRef(false);
  const mounted=useRef(true);
  const current=batch?.entries.find(item=>item.state==="pending");
  const [active,setActive]=useState(false);
  const [autoSign,setAutoSign]=useState(false);
  const running=active && !!current && !issue;
  useContractSmsPush(running&&autoSign,accountId);

  useEffect(()=>{
    onBusy(working||running);
  },[onBusy,working,running]);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;onBusy(false);};
  },[onBusy]);
  useEffect(()=>{
    if(!running || !autoSign || !batch?.id)return;
    const id=batch.id;
    return ()=>{void window.rainfall.fanqieUpload("contractQueue",{accountId,operation:"stop",id}).catch(()=>undefined);};
  },[accountId,autoSign,batch?.id,running]);

  async function request(id?:string){
    if(busy.current)return;
    busy.current=true;
    const background=active && !!id;
    if(!id) {
      setActive(false);
      setIssue("");
      setBatch(undefined);
      setAutoSign(false);
    }
    if(!background)setWorking(true);
    try {
      const reply=await window.rainfall.fanqieUpload("contractQueue",
        id?{accountId,operation:"step",id,...(autoSign && {autoSign:true})}:{accountId,operation:"scan"});
      if(!mounted.current)return;
      if(!reply.ok){
        const code=reply.error.code;
        const message=code==="FANQIE_EXISTING_CONTRACT_UNVERIFIED"
          ? "无法唯一核对待签约合同，请核对官网列表后重新扫描。"
          : !id && code==="FANQIE_BROWSER_PAGE_CLOSED"
          ? "番茄工作窗口连接已断开。请关闭此账号在其他实例中的工作窗口后重新扫描。"
          : fanqieDownloadIssues[code]??reply.error.message;
        setActive(false);
        setIssue(id && current ? `${current.number} · ${message}` : message);
        return;
      }
      const status:ContractQueueStatus=reply.value;
      setBatch(status);
      if(!background)setActive(id!==undefined);
      setIssue(status.issue?fanqieDownloadIssues[status.issue]??"请核对签约页面。":"");
    }catch{
      if(mounted.current)setIssue("读取合同失败，请重新扫描待签约列表。");
    }finally{
      busy.current=false;
      if(mounted.current&&!background)setWorking(false);
    }
  }

  useEffect(()=>{
    if(!batch || !running || working)return;
    const timer=setTimeout(()=>void request(batch.id),1000);
    return ()=>clearTimeout(timer);
  },[batch,running,working]);

  const attempt=batch?.signAttempt && batch.signAttempt>1 ? `（第 ${batch.signAttempt} 次）` : "";
  const hint=batch?.smsWaiting
    ? `等待远控同步本次请求后的新验证码，每 1.5 秒读取一次，最多约 60 秒${attempt}`
    : batch?.stage ? instructions[batch.stage] : undefined;
  return <section className="fanqie-downloads" aria-label="授权合同">
    <div className="section-title fanqie-download-heading">
      <h3>授权合同</h3>
      <div>
        <button type="button" disabled={working||running} onClick={()=>void request()}>扫描待签约合同</button>
        {running && <button type="button" onClick={()=>setActive(false)}>停止逐份打开</button>}
        {batch && current && !running && !issue &&
          <button type="button" className="primary" disabled={working} onClick={()=>void request(batch.id)}>逐份打开合同</button>}
      </div>
    </div>
    {batch && current && !issue && !running && !batch.stage && <label className="check">
      <input type="checkbox" checked={autoSign} disabled={working}
        onChange={event=>setAutoSign(event.currentTarget.checked)}/>
      自动获取远控短信验证码、手写签名并完成两段验证
    </label>}
    {issue && <p role="alert" className="notice">{issue}</p>}
    {batch && <>
      <p role="status">本页共 {batch.entries.length} 份 · 待处理 {batch.entries.filter(row=>row.state==="pending").length} 份 ·
        已完成 {batch.entries.filter(row=>row.state==="confirmed").length} 份 · 已跳过 {batch.entries.filter(row=>row.state==="skipped").length} 份</p>
      {current && batch.stage && running && <p>{current.number} · {hint}</p>}
      <ul className="fanqie-download-list" aria-label="本页授权合同">
        {batch.entries.map(row=><li key={row.number}><strong>{row.number}</strong><span>{labels[row.state]}</span></li>)}
      </ul>
    </>}
  </section>;
}
