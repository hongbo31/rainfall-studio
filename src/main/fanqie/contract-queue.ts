import {randomUUID} from "node:crypto";
import type {BrowserContext, Page} from "playwright-core";
import {fanqieOrigin} from "../../shared/fanqie";
import type {
  ContractQueueStatus,
  ContractSmsSnapshot,
  FanqieSignatureStage,
} from "../../shared/fanqie-downloads";
import {readFanqieSigningPage, verificationErrors, isVerificationError} from "./directory-signature";
import {
  ContractSigningMachine,
  signingFailureIssues,
  type SigningTiming,
} from "./contract-signing";

const listUrl = fanqieOrigin + "/creator/music/contract?menuid=authorize";

type ReportFailure = (page: Page, error: unknown, signingUrl?: string) => Promise<void>;
async function openList(context:BrowserContext, report?:ReportFailure) {
  const page=await context.newPage();
  try {
    const response=await page.goto(listUrl,{waitUntil:"domcontentloaded",timeout:20_000});
    if(!response?.ok())throw Error("FANQIE_EXISTING_CONTRACT_UNAVAILABLE");
    const rows=await pendingRows(page);
    return {page,rows};
  }catch(error){
    await report?.(page,error);
    await page.close().catch(()=>undefined);
    throw error;
  }
}

async function pendingRows(page: Page) {
  if (page.url() !== listUrl) throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  const tab = page.getByText(/^待签约\s*[-·－]?\s*\d+$/u).filter({visible:true});
  await tab.waitFor({timeout:15_000});
  await tab.click({timeout:5000});
  const links = page.getByText("签约合同",{exact:true}).filter({visible:true});
  const total = Number((await tab.innerText()).trim().match(/\d+$/u)?.[0]);
  if (total === 0) {
    await links.first().waitFor({state:"hidden",timeout:5000});
    return [];
  }
  await links.first().waitFor({timeout:10_000});
  await page.locator('[aria-busy="true"]:visible,.ant-spin-spinning:visible,.semi-spin-spinning:visible')
    .first().waitFor({state:"hidden",timeout:10_000});
  const rows = await links.evaluateAll(nodes => nodes.map(link => {
    for(let row=link.parentElement;row && row!==document.body;row=row.parentElement){
      const texts = row.innerText.split(/[\t\n]/u).map(t=>t.trim());
      const ids = texts.filter(text=>/^CT\d{5,30}$/iu.test(text));
      if(ids.length===1 && texts.includes("待签约") && texts.filter(t=>t==="签约合同").length===1) return ids[0];
      if(row.matches("tr,[role=row]")) break;
    }
    return "";
  }));
  if(page.url()!==listUrl)throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  if(!rows.length || rows.includes("") || new Set(rows).size!==rows.length)
    throw Error("FANQIE_CONTRACT_LIST_AMBIGUOUS");
  return rows;
}

async function openContract(page:Page, number:string, guard:()=>void) {
  // The site wraps the status and action in nested spans. Bind the click to the
  // same visible table row as the contract number even when the list reorders.
  const row = page.locator("tr:visible,[role=row]:visible")
    .filter({has:page.getByText(number,{exact:true}).filter({visible:true})})
    .filter({has:page.getByText("待签约",{exact:true}).filter({visible:true})});
  const link = row.getByText("签约合同",{exact:true}).filter({visible:true});
  if(page.url()!==listUrl)throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  if(await row.count()!==1)throw Error("FANQIE_CONTRACT_ROW_UNVERIFIED");
  if(await link.count()!==1)throw Error("FANQIE_CONTRACT_ACTION_UNVERIFIED");
  const rowNumbers = (await row.innerText()).split(/[\t\n]/u).map(value=>value.trim())
    .filter(value=>/^CT\d{5,30}$/iu.test(value));
  if(page.url()!==listUrl)throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  if(rowNumbers.length!==1 || rowNumbers[0]!==number)throw Error("FANQIE_CONTRACT_ROW_UNVERIFIED");
  guard();
  const [popup] =await Promise.all([
    page.waitForEvent("popup",{timeout:15_000}),link.click({timeout:5000}),
  ]);
  guard();
  if(popup.isClosed()||await popup.opener()!==page||page.url()!==listUrl)
    throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  return popup;
}

type ActiveSigning = {popup:Page; machine:ContractSigningMachine};

export class FanqieContractQueue {
  private readonly state:ContractQueueStatus;
  private popup?:Page;
  private list?:Page;
  private openedAt=0;
  private verified=false;
  private documentSeen=false;
  private signing?:ActiveSigning;
  private smsReader?:()=>ContractSmsSnapshot|undefined;
  private timing?:SigningTiming;

  async stopVerification() {
    this.signing?.machine.stop();
    this.signing=undefined;
    this.state.smsWaiting=undefined;
    this.state.signPhase=undefined;
    this.state.signAttempt=undefined;
  }

  setSmsReader(reader:()=>ContractSmsSnapshot|undefined) {
    this.smsReader=reader;
  }

  // Tests shorten the real 1s/1.5s/3s gates; production keeps the official cadence.
  setSignTiming(timing:SigningTiming) {
    this.timing=timing;
  }

  private constructor(private accountKey:string, numbers:string[], private report?:ReportFailure) {
    this.state={id:randomUUID(),entries:numbers.map(number=>({number,state:"pending"}))};
  }
  static async scan(context:BrowserContext, accountKey:string, guard:()=>void, report?:ReportFailure) {
    const {page,rows}=await openList(context,report);
    try {
      guard();
      return new FanqieContractQueue(accountKey,rows,report);
    } catch(error) {
      await report?.(page,error);
      throw error;
    } finally {await page.close().catch(()=>undefined);}
  }
  status() {return structuredClone(this.state);}

  private mapMachinePhase(phase:string):FanqieSignatureStage|undefined {
    if(phase==="first_code")return "complete_signing";
    if(phase==="sign_document")return "review_document";
    if(phase==="second_code")return "confirm_signature";
    if(phase==="receipt"||phase==="done")return "checking_receipt";
    return undefined;
  }

  async step(context:BrowserContext, guard:()=>void, verify:()=>Promise<string>, autoSign=false) {
    const entry=this.state.entries.find(row=>row.state==="pending");
    if(this.state.issue||!entry) return this.status();
    guard();
    if(this.popup){
      const popup=this.popup;
      if(popup.context()!==context || popup.isClosed() || this.list?.url()!==listUrl || this.list.isClosed()){
        await this.stopVerification();
        throw Error("FANQIE_EXISTING_CONTRACT_UNAVAILABLE");
      }
      const signingUrl=popup.url();
      const stage=await readFanqieSigningPage(popup,true).catch(async error=>{
        await this.report?.(popup,error,this.verified?signingUrl:undefined);
        throw error;
      });
      guard();

      if(autoSign){
        // The machine owns clicks, code polling and retries. Link-not-ready is
        // the only pre-verification branch that closes and skips a contract.
        if(stage==="link_not_ready" && !this.verified){
          await popup.close().catch(()=>undefined);
          entry.state="skipped";
        }else{
          if(!this.signing || this.signing.popup!==popup){
            const machine=new ContractSigningMachine(popup,()=>this.smsReader?.(),this.timing);
            this.signing={popup,machine};
          }
          const view=await this.signing.machine.advance();
          guard();
          this.verified=true;
          this.state.signPhase=view.phase==="done"?"receipt":view.phase;
          this.state.signAttempt=view.attempt;
          this.state.smsWaiting=view.waitingSms||undefined;
          const mapped=this.mapMachinePhase(view.phase);
          if(mapped)this.state.stage=mapped;
          if(view.failure){
            const code=signingFailureIssues[view.failure];
            this.state.issue=code;
            await this.report?.(popup,Error(code),signingUrl);
            await this.stopVerification();
            return this.status();
          }
          if(view.phase==="done"){
            entry.state="confirmed";
            await popup.close().catch(()=>undefined);
          }
        }
      }else{
        if(isVerificationError(stage)){
          this.state.issue=verificationErrors[stage];
          await this.report?.(popup,Error(this.state.issue),signingUrl);
          return this.status();
        }
        if(stage==="link_not_ready"&&!this.verified){
          await popup.close();
          entry.state="skipped";
        }else if(stage==="security_verification"){
          this.verified=true;
          this.state.stage=this.documentSeen?"confirm_signature":"complete_signing";
        }else if(this.verified&&stage==="signing"){
          this.documentSeen=true;
          this.state.stage="review_document";
        }else if(this.documentSeen&&stage==="receipt_pending"){
          entry.state="confirmed";
        }
      }

      if(!autoSign && !this.verified && Date.now()-this.openedAt>30_000 && entry.state==="pending"){
        const error=Error("FANQIE_CONTRACT_VERIFICATION_REQUIRED");
        await this.report?.(popup,error,stage?signingUrl:undefined);
        throw error;
      }
      if(entry.state==="pending")return this.status();
      if(this.list && !this.list.isClosed() && this.list.url()===listUrl)
        await this.list.close().catch(()=>undefined);
      this.list=undefined;
      this.popup=undefined;
      this.state.stage=undefined;
      this.state.signPhase=undefined;
      this.state.signAttempt=undefined;
      this.state.smsWaiting=undefined;
      await this.stopVerification();
      this.verified=this.documentSeen=false;
      return this.status();
    }
    if(await verify()!==this.accountKey)throw Error("FANQIE_CATALOG_SCOPE_CHANGED");
    const {page:list,rows:pending}=await openList(context,this.report);
    try {
      guard();
      if(!pending.includes(entry.number))throw Error("FANQIE_CONTRACT_LIST_CHANGED");
      this.popup=await openContract(list,entry.number,guard);
      this.openedAt=Date.now();
      await this.popup.bringToFront().catch(()=>undefined);
      guard();
      this.state.stage="open_signing_page";
      this.state.signPhase=undefined;
      return this.status();
    } catch(error) {
      await this.report?.(list,error);
      throw error;
    } finally {
      if(!this.popup)await list.close().catch(()=>undefined);
      else this.list=list;
    }
  }
}
