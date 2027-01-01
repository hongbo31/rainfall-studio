import type {Page} from "playwright-core";
import {setTimeout as delay} from "node:timers/promises";
import {fanqieOrigin} from "../../shared/fanqie";
import {traceBrowserOperation} from "../browser-step-log";
import type {FanqieCatalogRow} from "../../shared/fanqie-catalog";
import {assertFanqieAuthorizationLocation} from "./authorization";
import {inspectSigningDom} from "./contract-signing";

type ContractWork = Pick<FanqieCatalogRow, "id" | "title">;
export type FanqieExistingSigningPage = {contractId:string; popup:Page};

export function fanqieContractUrl(contractId:string) {
  if (!/^[1-9]\d{4,24}$/u.test(contractId)) throw Error("FANQIE_EXISTING_CONTRACT_UNVERIFIED");
  return fanqieOrigin + "/creator/music/contract?menuid=authorize&contract_task_id=" + contractId;
}

/** Open the official signing link for an already created contract. Legal confirmation stays in the signer. */
export async function openFanqieContractLink(page:Page, contractId:string, works:readonly ContractWork[],
  recheck:()=>Promise<void>) {
  const url=fanqieContractUrl(contractId);
  const assertLocation=()=>{
    if(page.isClosed()||page.url()!==url)throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  };
  if(page.url()!==url)await page.goto(url,{waitUntil:"domcontentloaded",timeout:20_000});
  assertLocation();
  const openSigning=page.getByRole("button",{name:"签约合同",exact:true});
  const viewWorks=page.getByText("查看作品",{exact:true});
  // The official page resolves contract_task_id into its displayed contract number before filtering the initial table.
  const filter=page.getByPlaceholder("请输入合同ID",{exact:true}).filter({visible:true});
  const contractRows=page.getByRole("row").filter({has:openSigning,visible:true}).filter({has:viewWorks});
  const byNumber=(value:string)=>contractRows.filter({has:page.getByRole("cell",{name:value,exact:true})});
  let number="";
  const deadline=Date.now()+20_000;
  while(Date.now()<deadline){
    assertLocation();
    number=await filter.count()===1?(await filter.inputValue()).trim():"";
    if(number&&await byNumber(number).count()===1)break;
    await delay(250);
  }
  if(!number)throw Error("FANQIE_EXISTING_CONTRACT_UNAVAILABLE");
  const row=byNumber(number);
  if(await row.count()!==1||await row.getByText("查看作品",{exact:true}).count()!==1)
    throw Error("FANQIE_EXISTING_CONTRACT_UNVERIFIED");
  assertLocation();
  await traceBrowserOperation('click','fanqie-view-contract-works','view-works-button',30000,
    ()=>row.getByText("查看作品",{exact:true}).click());
  const details=page.getByRole("dialog").filter({has:page.getByText("作品信息",{exact:true}),visible:true});
  await traceBrowserOperation('wait','fanqie-contract-works-ready','works-dialog',10_000,
    ()=>details.waitFor({state:"visible",timeout:10_000}));
  const cells=await details.getByRole("row").filter({has:page.getByRole("cell")}).evaluateAll(rows=>rows.map(row=>
    [...row.querySelectorAll("td")].map(cell=>cell.innerText.trim())));
  const actual=cells.map(([title,id])=>[id,title].join("\n")).sort();
  const expected=works.map(({id,title})=>[id,title].join("\n")).sort();
  if(cells.some(row=>row.length!==2)||JSON.stringify(actual)!==JSON.stringify(expected))
    throw Error("FANQIE_AUTHORIZATION_WORK_MISMATCH");
  await traceBrowserOperation('click','fanqie-close-contract-works','works-dialog-close',30000,
    ()=>details.getByRole("button",{name:"关闭",exact:true}).click());
  await traceBrowserOperation('wait','fanqie-contract-works-closed','works-dialog',5000,
    ()=>details.waitFor({state:"hidden",timeout:5000}));
  await recheck();
  assertLocation();
  const link=row.getByRole("button",{name:"签约合同",exact:true});
  if(await filter.count()!==1||(await filter.inputValue()).trim()!==number||await row.count()!==1||
      await link.count()!==1||!await link.isEnabled())
    throw Error("FANQIE_EXISTING_CONTRACT_UNAVAILABLE");
  const opening=page.waitForEvent("popup",{timeout:15_000});
  void opening.catch(()=>{});
  await traceBrowserOperation('click','fanqie-open-signing-page','sign-contract-button',30000,
    ()=>link.click());
  const popup=await opening.catch(error=>{throw Error("FANQIE_EXISTING_CONTRACT_UNAVAILABLE",{cause:error});});
  assertLocation();
  if(await popup.opener()!==page)throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
  return {contractId,popup};
}

export function isFanqieAuthorizationPage(page: Page) {
  if (page.isClosed()) return false;
  try {
    assertFanqieAuthorizationLocation(page);
    return true;
  } catch {
    return false;
  }
}

export const verificationErrors = {
  invalid_code: "FANQIE_CONTRACT_CODE_INVALID",
  expired_code: "FANQIE_CONTRACT_CODE_EXPIRED",
  send_failed: "FANQIE_CONTRACT_CODE_SEND_FAILED",
  no_countdown: "FANQIE_CONTRACT_CODE_NO_COUNTDOWN",
} as const;
export function isVerificationError(stage: string | undefined): stage is keyof typeof verificationErrors {
  return !!stage && Object.hasOwn(verificationErrors, stage);
}

const linkNotReady = /未(?:进入|到达)签约阶段[，,]\s*签约链接未生成[。.]?/u;

// Observe the user's request button only. A re-rendered page gets a fresh timer.
async function requestDidNotStart(page: Page) {
  const request = page.locator("span > div:visible, button:visible").and(page.getByText("获取验证码", {exact: true}));
  return request.evaluateAll(buttons => {
    if (buttons.length !== 1) return false;
    const button = buttons[0] as HTMLElement & { rainfallRequestTime?: number };
    if (button.rainfallRequestTime === undefined) {
      button.rainfallRequestTime = 0;
      button.addEventListener("click", event => {
        if (event.isTrusted) button.rainfallRequestTime = performance.now();
      }, {capture: true, passive: true});
    }
    return button.rainfallRequestTime > 0 && performance.now() - button.rainfallRequestTime >= 1000;
  });
}

/** Read only the signing page's public status labels. The caller checks its opener. */
export async function readFanqieSigningPage(page: Page, followSigning = false) {
  if (page.isClosed()) return;
  const raw = page.url();
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url?.protocol !== "https:" || url.username || url.password) return;

  try {
    if (linkNotReady.test(url.searchParams.get("text") ?? "") ||
        await page.getByText(linkNotReady).filter({visible: true}).count()) return "link_not_ready";
    const security = page.locator("span").and(page.getByText("数据安全验证", {exact: true})).filter({visible: true});
    const documentTitle = page.getByRole("heading", {name: "文件签署", exact: true, level: 2}).filter({visible: true});
    const signControl = page.locator(".ds-signature-base").or(page.getByRole("button", {name: "签署", exact: true})).filter({visible: true});
    const verifying = await security.count() === 1;
    let stage: "security_verification" | "signing" | "receipt_pending" | "invalid_code" | "expired_code" | "send_failed" | "no_countdown" | undefined;
    if (verifying) {
      stage = "security_verification";
      if (followSigning) {
        // Only classify known public messages. Keep page text and form values out of diagnostics.
        const visible = (text: RegExp) => page.getByText(text).filter({visible: true}).count();
        if (await visible(/^(?:请输入正确的\s*[6六]\s*位验证码|验证码错误|验证码无效)[。！!]?$/u)) stage = "invalid_code";
        else if (await visible(/^验证码已过期[。！!]?$/u)) stage = "expired_code";
        else if (await visible(/^(?:获取|发送)验证码失败|^验证码发送失败/u)) stage = "send_failed";
        else if (await requestDidNotStart(page)) stage = "no_countdown";
      }
    } else if (await documentTitle.count() === 1 && await signControl.count() > 0) stage = "signing";
    else if (followSigning) {
      if (await page.locator("div.ds-signature-base:visible").count() === 1 &&
          await page.getByRole("button", {name: "签署", exact: true}).count() === 1) stage = "signing";
      const receipt = page.locator('img[alt="电子牵 | 签文件就用电子牵"]:visible').locator("../../..")
        .locator("p:visible").and(page.getByText("牵起理想合作", {exact: true}));
      if (!stage && await receipt.count() === 1) stage = "receipt_pending";
    }
    // Tolerant fallback shared with ContractSigningMachine. Current signer
    // releases render the verification title as div/p (or only expose the code
    // controls), so the strict span/heading selectors above can miss the popup
    // and leave the automatic signing machine unattached at “数据安全验证”.
    if (!stage) {
      const info = await page.evaluate(inspectSigningDom).catch(() => undefined);
      if (info && !page.isClosed() && page.url() === raw) {
        if (info.receipt) stage = "receipt_pending";
        else if (info.verificationActive) {
          stage = "security_verification";
          if (followSigning) {
            if (info.toast === "invalid") stage = "invalid_code";
            else if (info.toast === "expired") stage = "expired_code";
            else if (info.toast === "send" || info.toast === "frequency") stage = "send_failed";
            else if (await requestDidNotStart(page)) stage = "no_countdown";
          }
        } else if (info.savedSignature || info.signButton) {
          // Require an actionable control: a bare “文件签署” heading also appears
          // on help/loading pages that must not be adopted as the signer.
          stage = "signing";
        }
      }
    }
    if (stage && !page.isClosed() && page.url() === raw) return stage;
  } catch (error) {
    if (!page.isClosed() && page.url() === raw) throw error;
  }
}
