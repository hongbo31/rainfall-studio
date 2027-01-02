import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const fixture = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { Context } from "./src/renderer/context";
  import PlatformManagement from "./src/renderer/pages/PlatformManagement";
  import PlatformAccounts from "./src/renderer/pages/PlatformAccounts";
  import PlanWorkflowForm from "./src/renderer/components/PlanWorkflowForm";
  import { DoubaoPlanRecord } from "./src/renderer/components/DoubaoLyricAutomation";
  import { workflowNodesCatalog } from "./src/shared/platform-directory";
  import "./src/renderer/ui-system.css";
  import "./src/renderer/plan-center.css";
  import "./src/renderer/platform-management.css";
  const root = createRoot(document.getElementById("app"));
  const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const accounts = [{id:id(1),provider:"doubao_web",name:"甲账号"},{id:id(2),provider:"doubao_web",name:"乙账号"},
    {id:id(3),provider:"fanqie",name:"发布账号甲"},{id:id(4),provider:"yourmusic",name:"作曲账号"}];
  const artist = {id:id(5),name:"创作艺人",accountId:id(3),accountLocalArtist:true,revision:1,
    promptTemplateId:id(6),defaults:{voice:"female"},profile:{singer:"甲歌手",gender:"female"}};
  const engine = { id:id(6),name:"江南词引擎",revision:1 };
  const jobs = new Map();
  const latest = new Map();
  window.ids = accounts.map(a => a.id);
  window.calls = [];
  window.engine = engine.id;
  window.configuredScore = (score,analysis) => {
    const run = [...jobs.values()].at(-1);
    if (!run.reviewSettings || run.phase !== "review") throw Error("请先开始自定义评审");
    const round = run.round + 1;
    const reviews = [...(run.reviews ?? []),{round,score,analysis,lyrics:"[Verse] 原词"}];
    const targetMet=score>=run.reviewSettings.targetScore;
    Object.assign(run,{round,score,reviews,targetMet,phase:targetMet || round>=run.reviewSettings.maxRounds ? "title" : "review"});
  };
  window.completeReview = (score,analysis) => {
    const run = [...jobs.values()].at(-1);
    Object.assign(run,{phase:"title",round:1,score,reviews:[{round:1,score,analysis,lyrics:"[Verse] 原词"}]});
  };
  window.finish = () => {
    const run = [...jobs.values()].at(-1);
    if(run.phase!=="title") throw Error("豆包仍在评审");
    Object.assign(run,{state:"completed",
      result:{title:"石桥",alternateTitle:"青瓦",style:"江南民谣",lyrics:"[Verse 1 | 弱]\\n原词‿~",blueprints:["蓝本甲"]} });
    window.latestId = run.requestId;
  };
  window.capped = () => {
    const run = jobs.get(window.latestId);
    const reviews = [76,83,88,86].map((score,i)=>({round:i+1,score,analysis:"记录"+i,lyrics:"[Verse] 稿"+i}));
    Object.assign(run,{round:4,score:88,selectedRound:3,reviews,targetMet:false,
      reviewSettings:{maxRounds:3,targetScore:90},result:{...run.result,lyrics:reviews[2].lyrics}});
  };
  window.historical = () => {
    const old={...jobs.get(window.latestId),reviewSettings:undefined,requestId:id(8),round:1,score:76,
      reviews:[{round:1,score:76,analysis:"旧版单轮反馈"}]};
    jobs.set(old.requestId,old);window.latestId=old.requestId;
  };
  const call = async (method,input) => {
    window.calls.push({method,input});
    if (method === "doubaoLyrics.start" || method === "doubaoLyrics.startReviewed") {
      if (window.rejectBefore) { window.rejectBefore=false; throw Error("DOUBAO_ENGINE_REQUIRED"); }
      const run = {...input,state:"running",phase:"review",round:0};
      jobs.set(input.requestId,run); latest.set(input.accountId,input.requestId);
      if (window.loseReply) { window.loseReply=false; throw Error("连接已断开"); }
      return structuredClone(run);
    }
    if (method === "doubaoLyrics.stop") {
      const run=jobs.get(input.requestId); run.state="stopped"; return structuredClone(run);
    }
    if (method === "doubaoLyrics.status") {
      if (window.failRead) throw Error("读取暂时失败");
      const run=jobs.get(input.requestId ?? latest.get(input.accountId));
      if (input.requestId && !run) throw Error("DOUBAO_RUN_MISSING");
      return structuredClone(run ?? null);
    }
    if (method === "promptLibrary.list") return window.noEngines ? [] : [engine];
    if (method === "accountLocalArtist.list") return !input.accountId||input.accountId===artist.accountId ? [artist]:[];
    if (method === "accountLocalArtist.read") return input.id === artist.id ? artist:null;
    if (method === "accountSession.open"||method === "accountSession.status") return {opened:true,savedProfile:true,loginState:"valid"};
    if (method === "platform.workflowCatalog") return {nodes:workflowNodesCatalog,profiles:[],defaults:{}};
    return [];
  };
  window.rainfall = {call:async(method,input)=>({ok:true,value:await call(method,input)})};
  let key=0;
  window.fixtureScreen = (view,initial) => {
    const data = { mode:"production",accounts:window.noAccounts ? [] : accounts,artists:[artist],accountLocalArtists:[artist],
      platformWorkflow:{nodes:workflowNodesCatalog,profiles:[],defaults:{}},platformConfigurations:[]};
    const go = (page,id)=>{window.destination=[page,id]};
    root.render(<Context.Provider value={{data,runtime:{offlineAcceptance:false},call,go,notify:()=>{}}}>
      <React.Fragment key={++key}>{view === "manage" ? <PlatformManagement/> : view === "accounts" ? <PlatformAccounts initialProvider="doubao_web"/> :
        view === "review" ? <DoubaoPlanRecord accountId={id(2)} requestId={window.latestId}/> :
        <PlanWorkflowForm initial={initial} busy={false} error="" onClose={()=>{}} onSave={plan=>window.savedPlan=plan}/>}</React.Fragment>
    </Context.Provider>);
  };
`;

test("豆包网页版的账号、执行结果与计划字段", async t => {
  const bundle = await build({ stdin:{resolveDir:project,loader:"tsx",contents:fixture}, bundle:true,
    outdir:"virtual",write:false,logLevel:"silent",loader:{".woff2":"dataurl",".png":"dataurl",".svg":"dataurl"} });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:900,height:640} });
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.route("**/*", route => route.request().url() === "http://127.0.0.1/"
    ? route.fulfill({contentType:"text/html",body:'<!doctype html><html><body><div id="app"></div><div id="root"></div></body></html>'}) : route.abort());
  await page.goto("http://127.0.0.1/");
  await page.addStyleTag({content:bundle.outputFiles.find(file => file.path.endsWith(".css")).text});
  await page.addScriptTag({content:bundle.outputFiles.find(file => file.path.endsWith(".js")).text});
  const [first,second,publication,music] = await page.evaluate(() => window.ids);
  const engine = await page.evaluate(() => window.engine);
  const card = page.getByRole("article", {name:"豆包网页版"});
  const open = () => card.getByRole("button",{name:"执行",exact:true}).click();
  const dialog = page.getByRole("dialog",{name:"豆包网页版作词"});
  const starts = () => page.evaluate(() => window.calls.filter(entry=>entry.method==="doubaoLyrics.startReviewed").map(entry=>entry.input));

  await t.test("账号使用专属登录窗口，平台卡片按账号运行并恢复评审", async () => {
    await page.evaluate(()=>window.fixtureScreen("accounts"));
    await expect(page.getByRole("combobox",{name:"账号平台",exact:true})).toHaveValue("doubao_web");
    await expect(page.getByRole("button",{name:"打开专属登录窗口"})).toBeVisible();
    await expect(page.getByText("默认发布账号",{exact:true})).toHaveCount(0);
    await expect(page.getByRole("button",{name:/艺人|账号密码/})).toHaveCount(0);
    await page.getByRole("button",{name:"打开专属登录窗口"}).click();
    await expect.poll(()=>page.evaluate(()=>window.calls.filter(entry=>entry.method==="accountSession.open").at(-1)?.input.accountId)).toBe(first);
    await page.evaluate(()=>window.fixtureScreen("manage"));
    await expect(card).toBeVisible();
    const titles=await page.locator("section[aria-labelledby]>h2").allTextContents();
    assert.ok(titles.includes("歌曲生成") && titles.indexOf("作词") === titles.indexOf("歌曲生成")+1);
    await card.getByLabel("豆包账号").selectOption(second);
    await open();
    await expect(dialog.getByRole("textbox",{name:"提示词引擎",exact:true})).toBeVisible();
    await dialog.getByRole("textbox",{name:"提示词引擎",exact:true}).press("Tab");
    await expect(dialog.getByText("从提示词库选择",{exact:true})).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("已保存的引擎",{exact:true})).toBeFocused();
    await dialog.getByLabel("已保存的引擎",{exact:true}).selectOption(engine);
    await dialog.getByLabel("模式",{exact:true}).selectOption("expert");
    await expect(dialog.getByLabel("循环次数",{exact:true})).toHaveValue("1");
    await expect(dialog.getByLabel("自定义评分",{exact:true})).toHaveValue("90");
    await page.evaluate(()=>{window.loseReply=true});
    await dialog.getByRole("button",{name:"开始作词"}).press("Enter");
    await expect(dialog.getByRole("button",{name:"停止作词"})).toBeEnabled();
    const [input] = await starts();
    assert.deepEqual(input,{accountId:second,mode:"expert",maxRounds:1,targetScore:90,promptTemplateId:engine,requestId:input.requestId,reviewSettings:{maxRounds:1,targetScore:90}});
    await dialog.getByRole("button",{name:"关闭"}).click();
    await open();
    await expect(dialog.getByLabel("已保存的引擎",{exact:true})).toHaveValue(engine);
    await expect(dialog.getByLabel("模式",{exact:true})).toHaveValue("expert");
    await expect(dialog.getByRole("button",{name:"停止作词"})).toBeEnabled();
    await page.evaluate(()=>window.completeReview(80,"保留段落结构并调整句尾"));
    await expect(dialog.getByRole("status").filter({hasText:"正在生成歌名"})).toBeVisible();
    await page.evaluate(()=>window.finish());
    await expect(dialog.getByLabel("歌名一")).toHaveValue("石桥");
    await expect(dialog.getByLabel("歌名二")).toHaveValue("青瓦");
    await expect(dialog.getByRole("textbox",{name:"歌词",exact:true})).toHaveValue("[Verse 1 | 弱]\n原词‿~");
    await dialog.getByText("借鉴蓝本 · 1 首").press("Enter");
    await expect(dialog.getByText("蓝本甲",{exact:true})).toBeVisible();
    await dialog.getByText("歌词评分记录（1 轮）").press("Enter");
    await expect(dialog.getByText("保留段落结构并调整句尾")).toBeVisible();
    await page.setViewportSize({width:420,height:660});
    const fits = await dialog.evaluate(node => {
      const body = node.querySelector(".scroll-panel-body");
      body.scrollTop = body.scrollHeight;
      const close = node.querySelector("button").getBoundingClientRect();
      return body.scrollTop > 0 && close.y >= 0 && close.bottom < window.innerHeight && body.scrollWidth <= body.clientWidth + 1;
    });
    assert.ok(fits, "窄屏可滚动至结果且标题栏关闭按钮可见");
    await page.setViewportSize({width:900,height:640});
    assert.equal((await starts()).length,1);
    await dialog.getByRole("button",{name:"关闭"}).click();
    await page.evaluate(()=>window.fixtureScreen("review"));
    await page.getByText("查看豆包作词记录").click();
    await expect(page.getByLabel("风格描述")).toHaveValue("江南民谣");
    await page.evaluate(()=>{window.historical();window.fixtureScreen("review")});
    await page.getByText("查看豆包作词记录").press("Enter");
    await expect(page.getByText("歌词评分 · 76 分",{exact:true})).toBeVisible();
    await expect(page.getByRole("textbox",{name:"歌词分析",exact:true})).toHaveValue("旧版单轮反馈");
  });

  await t.test("读取错误可恢复，失败请求沿用请求号，已接收任务可以停止", async () => {
    await page.evaluate(()=>{window.failRead=true;window.fixtureScreen("manage")});
    await open();
    await dialog.getByLabel("提示词引擎").fill("先输入再选择账号");
    await dialog.getByLabel("自定义评分").fill("88");
    await dialog.getByLabel("豆包账号").selectOption(first);
    await expect(dialog.getByLabel("提示词引擎")).toHaveValue("先输入再选择账号");
    await expect(dialog.getByLabel("自定义评分")).toHaveValue("88");
    await expect(dialog.getByRole("button",{name:"重新读取作词记录"})).toBeVisible();
    await page.evaluate(()=>{window.failRead=false});
    await dialog.getByRole("button",{name:"重新读取作词记录"}).click();
    await dialog.getByText("从提示词库选择",{exact:true}).press("Enter");
    await dialog.getByLabel("已保存的引擎",{exact:true}).selectOption(engine);
    await dialog.getByLabel("提示词引擎").fill("直接输入的灵感描述引擎");
    await expect(dialog.getByLabel("已保存的引擎",{exact:true})).toHaveValue("");
    await page.evaluate(()=>{window.rejectBefore=true});
    await dialog.getByRole("button",{name:"开始作词"}).click();
    await expect(dialog.getByRole("alert")).toContainText("提示词引擎");
    await dialog.getByRole("button",{name:"开始作词"}).click();
    await dialog.getByRole("button",{name:"停止作词"}).click();
    await expect(dialog.getByText("已停止",{exact:true})).toBeVisible();
    const requests=await starts(); assert.equal(requests.at(-1).requestId,requests.at(-2).requestId);
    assert.equal(requests.at(-1).promptText,"直接输入的灵感描述引擎");
    await page.evaluate(()=>{window.noAccounts=true;window.noEngines=true;window.fixtureScreen("manage")});
    await open();
    await expect(dialog.getByRole("button",{name:"开始作词"})).toBeDisabled();
    await dialog.getByText("从提示词库选择",{exact:true}).press("Enter");
    await expect(dialog.getByRole("button",{name:"配置提示词引擎"})).toBeVisible();
    await dialog.getByRole("button",{name:"添加豆包账号"}).click();
    assert.deepEqual(await page.evaluate(()=>window.destination),["platform-accounts","doubao_web"]);
    await page.evaluate(()=>{window.noAccounts=false;window.noEngines=false});
  });

  await t.test("计划创建、重开和下游字段选择", async () => {
    await page.evaluate(()=>window.fixtureScreen("editor"));
    const editor=page.getByRole("dialog",{name:"新建计划"});
    await editor.getByLabel("名称",{exact:true}).fill("豆包到谱乐");
    await editor.getByRole("combobox",{name:"发布平台",exact:true}).selectOption("fanqie");
    await editor.getByLabel("发布账号",{exact:true}).selectOption(publication);
    await editor.getByLabel("风格模板",{exact:true}).selectOption({label:"江南词引擎"});
    const palette=editor.getByRole("group",{name:"流程模块"});
    await palette.getByRole("button",{name:"豆包网页版",exact:true}).click();
    const config=editor.getByRole("group",{name:"豆包网页版节点配置"});
    await expect(config.getByText("江南词引擎",{exact:true})).toBeVisible();
    await config.getByLabel("豆包账号").selectOption(second);
    await expect(config.getByLabel("循环次数",{exact:true})).toHaveValue("1");
    await config.getByLabel("模式",{exact:true}).selectOption("expert");
    await expect(config.getByLabel("自定义评分",{exact:true})).toHaveValue("90");
    await palette.getByRole("button",{name:"谱乐 AI",exact:true}).click();
    await editor.getByRole("button",{name:"豆包网页版输出"}).press("Enter");
    await editor.getByRole("button",{name:"谱乐 AI输入"}).press("Enter");
    await editor.getByRole("button",{name:"配置谱乐 AI"}).press("Enter");
    await editor.getByLabel("谱乐 AI 账号").selectOption(music);
    await expect(editor.getByLabel("歌名",{exact:true})).toHaveValue("title");
    await expect(editor.getByLabel("音乐风格",{exact:true})).toHaveValue("style");
    await expect(editor.getByLabel("歌词",{exact:true})).toHaveValue("lyrics");
    await editor.getByLabel("歌名",{exact:true}).selectOption("alternateTitle");
    await editor.getByLabel("B 版歌名（可选）",{exact:true}).selectOption("title");
    await editor.getByRole("button",{name:"保存计划"}).click();
    const saved=await page.evaluate(()=>window.savedPlan);
    assert.equal(saved.workflow.doubaoLyrics.accountId,second);
    assert.equal(saved.workflow.doubaoLyrics.mode,"expert");
    assert.equal(saved.workflow.doubaoLyrics.reviewPolicy,undefined);
    assert.deepEqual(saved.workflow.browserMusic.inputs,{title:"alternateTitle",alternateTitle:"title",style:"style",lyrics:"lyrics"});
    assert.deepEqual(saved.routing.text,{source:"default"});
    await page.evaluate(saved=>window.fixtureScreen("editor",saved),saved);
    const edit=page.getByRole("dialog",{name:"编辑计划"});
    await edit.getByRole("button",{name:"配置豆包网页版"}).press("Enter");
    await expect(edit.getByLabel("豆包账号")).toHaveValue(second);
    await expect(edit.getByLabel("模式",{exact:true})).toHaveValue("expert");
    await expect(edit.getByLabel("自定义评分",{exact:true})).toHaveValue("90");
    await edit.getByRole("button",{name:"配置谱乐 AI"}).press("Enter");
    await expect(edit.getByLabel("歌名",{exact:true})).toHaveValue("alternateTitle");
  });
  await t.test("平台自定义轮数和目标分，未达标继续评审，重开后保留记录", async () => {
    await page.evaluate(()=>window.fixtureScreen("manage"));
    await card.getByLabel("豆包账号").selectOption(second);
    await open();
    await expect(dialog.getByLabel("歌名一")).toHaveValue("石桥");
    const rounds=dialog.getByLabel("循环次数");
    const target=dialog.getByLabel("自定义评分",{exact:true});
    await expect(rounds).toHaveValue("1");
    await expect(target).toHaveValue("90");
    await dialog.getByLabel("模式",{exact:true}).selectOption("expert");
    await rounds.fill("4");
    await target.fill("94");
    await dialog.getByRole("button",{name:"开始作词"}).press("Enter");
    await expect(dialog.getByRole("button",{name:"停止作词"})).toBeEnabled();
    const input=await page.evaluate(()=>window.calls.filter(row=>row.method==="doubaoLyrics.startReviewed").at(-1)?.input);
    assert.deepEqual(input,{accountId:second,mode:"expert",promptTemplateId:engine,requestId:input.requestId,maxRounds:4,targetScore:94,
      reviewSettings:{maxRounds:4,targetScore:94}});
    await expect(dialog.getByText("原稿评分 · 目标 94 分")).toBeVisible();
    await page.evaluate(()=>window.configuredScore(80,"调整主歌和副歌的落点"));
    await expect(dialog.getByText("第 1 / 4 次优化后评分 · 目标 94 分 · 上轮 80 分")).toBeVisible();
    await dialog.getByRole("button",{name:"关闭"}).click();
    await open();
    await expect(rounds).toHaveValue("4");
    await expect(target).toHaveValue("94");
    await expect(rounds).toBeDisabled();
    await page.evaluate(()=>{window.configuredScore(95,"段落转换自然");window.finish()});
    await expect(dialog.getByText("已达到目标评分 · 目标 94 分")).toBeVisible();
    await dialog.getByText("歌词评分记录（2 轮）").press("Enter");
    await expect(dialog.getByText("第 1 轮 · 80 分")).toBeVisible();
    await expect(dialog.getByText("段落转换自然")).toBeVisible();
    await dialog.getByRole("button",{name:"关闭"}).click();
    await page.evaluate(()=>window.capped());
    await open();
    await expect(dialog.getByText("未达标，已采用第 3 轮最高分稿（88 分） · 目标 90 分")).toBeVisible();
    await expect(dialog.getByRole("textbox",{name:"歌词",exact:true})).toHaveValue("[Verse] 稿2");
    await dialog.getByText("歌词评分记录（4 轮）").press("Enter");
    await expect(dialog.getByText("第 4 轮 · 86 分")).toBeVisible();
    await dialog.getByRole("button",{name:"关闭"}).click();
  });
  await t.test("计划的自定义评审可保存、回显、修改及还原为一轮", async () => {
    await page.evaluate(()=>window.fixtureScreen("editor",window.savedPlan));
    const edit=page.getByRole("dialog",{name:"编辑计划"});
    const config=edit.getByRole("group",{name:"豆包网页版节点配置"});
    const rounds=config.getByLabel("循环次数");
    const target=config.getByLabel("自定义评分",{exact:true});
    const save=edit.getByRole("button",{name:"保存计划"});
    const configure=()=>edit.getByRole("button",{name:"配置豆包网页版"}).press("Enter");
    await configure();
    await expect(rounds).toHaveValue("1");
    await expect(config.getByRole("textbox",{name:"自定义评分",exact:true})).toBeVisible();
    await expect(config.getByRole("textbox",{name:"循环次数",exact:true})).toBeVisible();
    await rounds.fill("0"); await expect(save).toBeDisabled();
    await rounds.fill("10"); await target.fill("0"); await expect(save).toBeEnabled();
    await rounds.fill("11"); await expect(save).toBeDisabled();
    await rounds.fill("1"); await target.fill("100"); await expect(save).toBeEnabled();
    await target.fill("101"); await expect(save).toBeDisabled();
    await rounds.fill("5"); await target.fill("96");
    await save.click();
    const options=await page.evaluate(()=>window.savedPlan.workflow.doubaoLyrics);
    assert.deepEqual(options.reviewSettings,{maxRounds:5,targetScore:96});
    assert.equal(options.maxRounds,5); assert.equal(options.targetScore,96);
    await page.evaluate(()=>window.fixtureScreen("manage"));
    await expect(edit).toHaveCount(0);
    await page.evaluate(()=>window.fixtureScreen("editor",window.savedPlan));
    await configure();
    await expect(rounds).toHaveValue("5"); await expect(target).toHaveValue("96");
    await target.fill("93"); await save.click();
    assert.equal(await page.evaluate(()=>window.savedPlan.workflow.doubaoLyrics.reviewSettings.targetScore),93);
    await rounds.fill("1"); await save.click();
    const single=await page.evaluate(()=>window.savedPlan.workflow.doubaoLyrics);
    assert.deepEqual(single.reviewSettings,{maxRounds:1,targetScore:93}); assert.equal(single.maxRounds,1);
    await page.evaluate(()=>window.fixtureScreen("editor"));
    const fresh=page.getByRole("dialog",{name:"新建计划"});
    await fresh.getByLabel("名称",{exact:true}).fill("新建多轮作词");
    await fresh.getByRole("combobox",{name:"发布平台",exact:true}).selectOption("fanqie");
    await fresh.getByLabel("发布账号",{exact:true}).selectOption(publication);
    await fresh.getByLabel("风格模板",{exact:true}).selectOption({label:"江南词引擎"});
    const palette=fresh.getByRole("group",{name:"流程模块"});
    await palette.getByRole("button",{name:"豆包网页版",exact:true}).click();
    await fresh.getByLabel("豆包账号").selectOption(second);
    await fresh.getByLabel("循环次数",{exact:true}).fill("3");
    await palette.getByRole("button",{name:"谱乐 AI",exact:true}).click();
    await fresh.getByRole("button",{name:"豆包网页版输出"}).press("Enter");
    await fresh.getByRole("button",{name:"谱乐 AI输入"}).press("Enter");
    await fresh.getByRole("button",{name:"配置谱乐 AI"}).press("Enter");
    await fresh.getByLabel("谱乐 AI 账号").selectOption(music);
    await fresh.getByRole("button",{name:"保存计划"}).click();
    assert.deepEqual(await page.evaluate(()=>window.savedPlan.workflow.doubaoLyrics.reviewSettings),{maxRounds:3,targetScore:90});
  });
  await t.test("空引擎入口在实际应用导航打开提示词管理",async () => {
    const main = await build({absWorkingDir:project,entryPoints:["src/renderer/main.tsx"],bundle:true,write:false,outdir:"virtual"});
    await page.addInitScript(() => {
      const snapshot={mode:"production",artists:[],accountLocalArtists:[],accounts:[],works:[],series:[],exceptions:[],runs:[],
        revisions:[],assets:[],resources:{finished:0,cost:{available:0,reserved:0},candidate:{available:0,spent:0,reserved:0}}};
      window.rainfall={call:async method => {
        const values={snapshot, "snapshot.workspace":snapshot, runtime:{}, "snapshot.revision":"fixture", "works.summary":{total:0,audioA:0,recent:[]},
          "exceptions.summary":{total:0,recent:[]}, "generationConfig.read":{roles:{text:null,image:null,music:null}}};
        return {ok:true,value:values[method] ?? []};
      }};
    });
    await page.reload();
    for (const output of main.outputFiles) {
      if (output.path.endsWith(".css")) await page.addStyleTag({content:output.text});
      if (output.path.endsWith(".js")) await page.addScriptTag({content:output.text});
    }
    await page.getByRole("navigation").getByRole("button",{name:"平台管理",exact:true}).click();
    await open();
    await dialog.getByText("从提示词库选择",{exact:true}).press("Enter");
    await dialog.getByRole("button",{name:"配置提示词引擎"}).press("Enter");
    await expect(page.getByRole("tab",{name:"提示词管理",exact:true})).toHaveAttribute("aria-selected","true");
    await expect(page.getByRole("tabpanel",{name:"提示词管理",exact:true})).toBeVisible();
  });
  assert.deepEqual(pageErrors,[]);
});
