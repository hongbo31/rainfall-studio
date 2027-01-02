import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const bundle = build({
  absWorkingDir: project, write: false, bundle: true, outdir: "build",
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { Context } from "./src/renderer/context";
    import LocalArtistCreator from "./src/renderer/components/LocalArtistCreator";
    import PublicationAutomationDialog from "./src/renderer/components/PublicationAutomationDialog";
    import "./src/renderer/ui-system.css";
    import "./src/renderer/themes.css";
    import "./src/renderer/account-style.css";
    import "./src/renderer/platform-management.css";
    const root = createRoot(document.getElementById("root"));
    const account = { id: crypto.randomUUID(), provider:"netease", name:"隔离账号" };
    const other = { id: crypto.randomUUID(), provider:"netease", name:"其他账号" };
    const legacy = { id: crypto.randomUUID(), accountId:account.id, name:"旧模板", revision:1,
      defaults:{ genre:"民谣", voice:"instrumental" },
      profile:{ singer:"甲", composer:"甲", lyricist:"乙", contractMode:"non_exclusive" } };
    const artists = [legacy];
    window.rainfall = { neteaseSession: async () => ({ok:true,value:{opened:false}}) };
    const idle = {state:"idle", message:"", batch:0, batches:0, total:0, completed:0};
    window.run = idle;
    window.calls = [];
    const call = async (method, input) => {
      window.calls.push([method, method.endsWith(".code") ? {accountId:input.accountId} : input]);
      if (method === "publicationCover.uploadChunk") return {assetId:crypto.randomUUID()};
      if (method === "promptLibrary.list") return [{id:account.id,name:"创作提示甲"}];
      if (method === "accountLocalArtist.save") {
        const row = {...input,id:input.id ?? crypto.randomUUID(),name:input.defaults.neteaseAlbum.name,revision:2};
        if (input.id) artists.splice(artists.findIndex(artist => artist.id === input.id), 1, row);
        else artists.push(row);
        return row;
      }
      if (method === "netease.album.choose") return {directory:"/fixture/" + "样本".repeat(50)};
      if (method === "netease.album.preview") {
        if (!window.retry) { window.retry = true; throw Error("目录缺少同名 TXT"); }
        const titles = Array.from({length:51},(_,i) => "样本".repeat(42) + i);
        return {titles, batches:Math.ceil(titles.length/input.batchLimit), hasCover:!!window.hasCover,
          reviewTitles: window.review ? ["待人工核对甲","待人工核对乙"] : undefined};
      }
      if (method === "netease.album.start") window.run = {state:"running", message:"上传中", batch:1,
        batches:2, total:51, completed:0, album:"专辑甲", verification:"是"};
      if (method === "netease.album.stop") window.run = {...window.run,state:"stopped", message:"已停止"};
      if (method === "netease.album.code") {
        if (input.code !== "123456") throw Error("验证码回填失败");
        window.run = {...window.run, message:"请本人在官网签约"};
      }
      if (method === "netease.album.check") window.run = {...window.run, state:"running", batch:2, completed:50};
      if (method.startsWith("netease.album.")) return window.run;
      throw Error("Unexpected call " + method);
    };
    window.show = publish => root.render(<Context.Provider value={{ data:{ mode:"production",accountLocalArtists:artists },
      runtime:{},call,notify:()=>{},go:(...args) => { window.navigation = args; } }}>
      {publish ? <PublicationAutomationDialog node={{label:"网易云音乐"}} platform="netease" accounts={[account,other]}
        defaultAccountId={account.id} onClose={() => {}} /> : <LocalArtistCreator account={account} artists={artists} unassigned={[]} />}
    </Context.Provider>);
    window.show(false);
  ` },
});

test("网易云普通专辑 · 编辑与新增、双目录、失败回填、限额预检和分批等待", async t => {
  const { outputFiles } = await bundle;
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking"] });
  const page = await browser.newPage({viewport:{ width:340, height:510 }});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(4500);
  await page.route("**/*", route => route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="zh-CN"><div id="root"></div></html>'}));
  await page.goto("http://127.0.0.1/");
  await page.addStyleTag({ content:outputFiles.find(f => f.path.endsWith(".css")).text });
  await page.addScriptTag({ content:outputFiles.find(f => f.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", {name,exact:true});
  await button("编辑 旧模板").click();
  const form = page.getByRole("form", {name:/风格模板/});
  await expect(form.getByLabel("模板名称")).toHaveValue("旧模板");
  await expect(form.getByLabel("语种")).toHaveValue("纯音乐");
  await expect(form.getByLabel("创作类型")).toHaveValue("instrumental");
  await expect(form.getByRole("group", {name:"静态封面"})).toBeVisible();
  await form.getByLabel("封面分辨率").fill("2048 × 2048");
  await form.getByRole("combobox", {name:"自定义提示词"}).selectOption({label:"创作提示甲"});
  await form.getByLabel("创作类型").selectOption("vocal");
  await expect(form.getByLabel("语种")).toHaveValue("国语");
  await form.getByLabel("语种").selectOption("纯音乐");
  await expect(form.getByLabel("创作类型")).toHaveValue("instrumental");
  for (const label of ["默认词作者","默认曲作者","默认歌手","默认编曲人"]) {
    const input = form.getByLabel(label, {exact:true});
    await expect(input).toHaveJSProperty("required",false);
    await input.fill("");
  }
  await form.getByLabel("模板名称").fill("模板甲");
  await form.getByLabel("A名称").fill("歌手A");
  await form.getByLabel("B名称").fill("歌手a");
  await form.getByLabel("专辑", {exact:true}).fill("专辑甲");
  await form.getByLabel("专辑类型").selectOption("EP");
  await form.getByLabel("歌曲版本").selectOption("Demo");
  await expect(form.getByLabel("专辑版本")).toHaveValue("Demo");
  await form.getByLabel("专辑版本").selectOption("混音");
  await form.getByLabel("是否输入验证码").selectOption("是");
  const tool = form.getByRole("combobox", {name:"AI 工具",exact:true});
  await form.getByLabel("是否为 AI 作品").selectOption("是");
  await tool.selectOption("其他");
  await form.getByLabel("其他 AI 工具名称").fill("临时名称");
  await form.getByLabel("是否为 AI 作品").selectOption("否");
  await expect(tool).toHaveCount(0);
  await form.getByLabel("是否为 AI 作品").selectOption("是");
  await expect(tool).toHaveValue("");
  await tool.selectOption("其他");
  await expect(form.getByLabel("其他 AI 工具名称")).toHaveValue("");
  await tool.selectOption("网易天音AI写歌");
  await expect(form.getByLabel("其他 AI 工具名称")).toHaveCount(0);
  await expect(form.getByLabel("签约模式")).toHaveCount(0);
  await form.getByLabel("版权授权类型").selectOption("独家授权3年");
  await form.getByLabel("风格描述").fill("测试站内笔记");
  const tag = name => form.getByRole("checkbox", {name,exact:true});
  await expect(tag("民谣")).toBeChecked();
  await tag("放克").press("Space");
  await expect(tag("摇滚")).toBeDisabled();
  for (const name of ["狂欢","欢快","活力","学习","驾车","清晨"]) await tag(name).check();
  await expect(tag("甜蜜")).toBeDisabled();
  await expect(tag("约会")).toBeDisabled();
  const fits = element => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight > element.clientHeight;
  assert.ok(await page.locator(".artist-editor-drawer").evaluate(fits));
  await button("保存风格模板").click();
  await expect(form.getByRole("alert")).toContainText("A名称和B名称须不同");
  await form.getByLabel("B名称").fill("CON.txt");
  await button("保存风格模板").click();
  await expect(form.getByRole("alert")).toContainText("B名称须为可用的目录名");
  await form.getByLabel("B名称").fill("歌手B");
  await button("保存风格模板").click();
  await expect(button("编辑 模板甲")).toBeVisible();
  const saved = await page.evaluate(() => window.calls.find(([name]) => name === "accountLocalArtist.save")[1]);
  assert.equal(saved.defaults.voice, "instrumental");
  assert.equal(saved.defaults.coverResolution, 2048);
  assert.ok(saved.promptTemplateId);
  assert.equal(saved.defaults.neteaseAlbum.aName, "歌手A");
  assert.equal(saved.defaults.neteaseAlbum.bName, "歌手B");
  assert.equal(saved.profile.contractMode, "exclusive");
  for (const key of ["singer","lyricist","composer","arranger"]) assert.equal(saved.profile[key] ?? "","");
  assert.equal(saved.defaults.neteaseAlbum.albumVersion, "混音");
  assert.equal(saved.defaults.neteaseAlbum.aiTool, "网易天音AI写歌");
  assert.deepEqual(saved.defaults.neteaseAlbum.genres, ["民谣","放克"]);
  await button("编辑 模板甲").click();
  await expect(form.getByLabel("A名称")).toHaveValue("歌手A");
  await expect(form.getByLabel("B名称")).toHaveValue("歌手B");
  await expect(form.getByLabel("语种")).toHaveValue("纯音乐");
  await button("取消").click();
  await button("＋ 新增风格模板").click();
  await button("复制上一个风格模板").click();
  await expect(form.getByLabel("模板名称")).toHaveValue("");
  await expect(form.getByLabel("B名称")).toHaveValue("歌手B");
  await form.getByLabel("模板名称").fill("模板乙");
  await form.getByLabel("默认编曲人").fill("  编曲甲  ");
  await form.getByLabel("语种").selectOption("英语");
  await form.getByLabel("是否为 AI 作品").selectOption("否");
  await button("保存风格模板").click();
  await expect(button("编辑 模板乙")).toBeVisible();
  const second = await page.evaluate(() => window.calls.filter(([name]) => name === "accountLocalArtist.save")[1][1]);
  assert.equal(second.profile.arranger,"编曲甲");
  assert.equal(second.profile.singer,"");
  assert.equal(second.defaults.neteaseAlbum.aiTool, undefined);
  assert.equal(second.defaults.neteaseAlbum.language, "英语");
  assert.notEqual(second.defaults.voice, "instrumental");
  await button("编辑 模板乙").click();
  await expect(form.getByLabel("默认编曲人")).toHaveValue("编曲甲");
  await expect(form.getByLabel("默认歌手")).toHaveValue("");
  const edge = form.getByLabel("封面分辨率");
  const cover = form.locator("input[type=file][aria-label=静态封面]");
  const pick = async (width,height) => {
    const base64 = await page.evaluate(([width,height])=>{
      const canvas = document.createElement("canvas");
      canvas.width=width;
      canvas.height=height;
      return canvas.toDataURL("image/png").split(",")[1];
    },[width,height]);
    await cover.setInputFiles({name:"fixture.png",mimeType:"image/png",buffer:Buffer.from(base64,"base64")});
    await expect(edge).toHaveValue(width + " × " + height);
  };
  await expect(edge).toHaveValue("2048 × 2048");
  await edge.fill("768 × 768");
  await button("保存风格模板").click();
  await expect(form.getByRole("alert")).toContainText("至少 1024 × 1024");
  for (const [width,height] of [[1023,1023],[2048,1536]]) {
    await pick(width,height);
    await button("保存风格模板").click();
    await expect(form.getByRole("alert")).toContainText("至少 1024 × 1024");
    assert.equal(await page.evaluate(()=>window.calls.some(([name])=>name==="publicationCover.uploadChunk")),false);
  }
  for (const edgeSize of [1024,1536]) {
    await pick(edgeSize,edgeSize);
    await button("保存风格模板").click();
    await expect(form).toHaveCount(0);
    await expect(button("编辑 模板乙")).toBeVisible();
    const revision=await page.evaluate(()=>window.calls.filter(([name])=>name==="accountLocalArtist.save").at(-1)[1]);
    assert.equal(revision.defaults.coverResolution,edgeSize);
    assert.ok(revision.defaults.coverAssetId);
    await button("编辑 模板乙").click();
    await expect(edge).toHaveValue(edgeSize + " × " + edgeSize);
  }
  await button("取消").click();
  await page.evaluate(() => window.show(true));
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option", {name:/模板甲/})).toHaveCount(1);
  await dialog.getByLabel("风格模板").selectOption(saved.id);
  await dialog.getByText("查看模板配置").press("Enter");
  await expect(dialog.getByText(/A名称 · 歌手A/)).toBeVisible();
  const limit = dialog.getByLabel("每批上传上限");
  const directory = dialog.getByLabel("歌曲上传地址");
  await expect(limit).toHaveValue("50");
  await directory.fill("../隔离目录");
  await expect(button("预检歌曲")).toBeDisabled();
  await directory.fill("E:/隔离素材");
  await limit.fill("51");
  await expect(button("预检歌曲")).toBeDisabled();
  await limit.fill("1.5");
  await expect(button("预检歌曲")).toBeDisabled();
  await limit.fill("50");
  await button("选择目录").click();
  await button("预检歌曲").click();
  await expect(dialog.getByRole("alert")).toContainText("目录缺少同名 TXT");
  await button("预检歌曲").click();
  await expect(dialog.getByText(/51 首，共 2 批/)).toBeVisible();
  await expect(dialog.getByText(/提交成功后删除本批音频/)).toBeVisible();
  await directory.fill('"E:/另一个上传路径"');
  await expect(button("开始上传")).toHaveCount(0);
  await button("预检歌曲").click();
  await limit.fill("20");
  await expect(button("开始上传")).toHaveCount(0);
  await button("预检歌曲").click();
  await expect(dialog.getByText(/51 首，共 3 批/)).toBeVisible();
  await expect(dialog.getByText(/预检范围含所选目录/)).toBeVisible();
  await limit.fill("50");
  await button("预检歌曲").click();
  await dialog.getByText(/歌曲清单 · 51 首/).press("Enter");
  await expect(dialog.getByRole("listitem")).toHaveCount(51);
  assert.ok(await dialog.locator("ol").evaluate(fits));
  assert.ok(await dialog.locator(".scroll-panel-body").evaluate(fits));
  await dialog.getByRole("checkbox", {name:/可能计费/}).check();
  await button("开始上传").dblclick();
  await expect(button("关闭")).toBeDisabled();
  const starts = await page.evaluate(() => window.calls.filter(([name]) => name === "netease.album.start"));
  assert.equal(starts.length,1);
  assert.equal(starts[0][1].allowGenerateCover,true);
  assert.equal(starts[0][1].artistId,saved.id);
  assert.equal(starts[0][1].directory,"E:/另一个上传路径");
  assert.equal(starts[0][1].batchLimit,50);
  await page.evaluate(() => { window.run={...window.run,state:"waiting",message:"请自行查看协议",deadline:"2027-01-01T10:00:00Z"}; });
  await expect(button("关闭")).toBeEnabled();
  await button("查看官网窗口").click();
  const code = dialog.getByLabel("短信验证码");
  await code.fill("123456");
  await button("回填验证码").click();
  await expect(code).toHaveValue("");
  await expect(dialog.getByText("请本人在官网签约")).toBeVisible();
  await button("核对提交结果").click();
  await expect(dialog.getByText(/已提交 50\/51 首/)).toBeVisible();
  await button("停止本次").click();
  await expect(button("关闭")).toBeEnabled();
  await expect(button("开始上传")).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.calls.filter(([method]) => method === "netease.album.start").length), 1);
  const account = dialog.getByLabel("发布账号");
  await account.selectOption({label:"其他账号"});
  await expect(dialog.getByRole("option", {name:/模板甲/})).toHaveCount(0);
  await button("前往账号管理补全风格模板").click();
  assert.deepEqual(await page.evaluate(() => window.navigation), ["platform-accounts","netease"]);
  await page.evaluate(id => {
    window.hasCover=true;
    window.run = {...window.run,state:"idle",lastFailure:{artistId:id,directory:"E:/上次目录",batchLimit:25,
      at:"2026-01-01T10:00:00Z",message:"等待官网回执失败"}};
  },saved.id);
  await account.selectOption({label:"隔离账号"});
  await expect(dialog.getByLabel("风格模板")).toHaveValue("");
  await button("回填上次失败配置").click();
  await expect(dialog.getByLabel("风格模板")).toHaveValue(saved.id);
  await expect(directory).toHaveValue("E:/上次目录");
  await expect(limit).toHaveValue("25");
  await expect(button("开始上传")).toHaveCount(0);
  await page.evaluate(() => {window.review=true;});
  await button("选择目录").click();
  await button("预检歌曲").click();
  await expect(dialog.getByText("待人工核对乙")).toBeVisible();
  await expect(button("开始上传")).toBeDisabled();
  await dialog.getByRole("checkbox",{name:/我已核对官网/}).check();
  await expect(button("开始上传")).toBeEnabled();
  await limit.fill("30");
  await button("预检歌曲").click();
  await expect(button("开始上传")).toBeDisabled();
  await expect(dialog.getByText("新建专辑使用模板封面")).toBeVisible();
  await expect(dialog.getByRole("checkbox", {name:/可能计费/})).toHaveCount(0);
  await dialog.getByRole("checkbox",{name:/我已核对官网/}).check();
  await button("开始上传").click();
  await expect(button("停止本次")).toBeVisible();
  const retry = await page.evaluate(() => window.calls.filter(([method]) => method === "netease.album.start")[1][1]);
  assert.equal(retry.reviewedUnsubmitted, true);
  assert.equal(retry.batchLimit, 30);
  assert.equal(retry.allowGenerateCover, false);
  await button("停止本次").click();
  await expect(account).toBeEnabled();
  await page.evaluate(() => { window.run = {...window.run, state:"waiting",verification:"否",message:"请在官网手动验证"}; });
  await account.selectOption({label:"其他账号"});
  await account.selectOption({label:"隔离账号"});
  await expect(dialog.getByText(/最长等待 24 小时/)).toBeVisible();
  await expect(dialog.getByLabel("短信验证码")).toHaveCount(0);
  await page.evaluate(() => { window.run = {...window.run, state:"failed",titles:["验收甲","验收乙"],
    message:"网易云：第2首歌词两次补填后仍不一致。"}; });
  await button("查看官网窗口").click();
  await expect(dialog.getByText(/请核对《验收乙》的同名 TXT/u)).toBeVisible();
  await page.evaluate(() => { window.run.message = "网易云：第1首歌曲上传失败，请核对官网，勿重复上传。"; });
  await button("查看官网窗口").click();
  await expect(dialog.getByText("请核对《验收甲》的官网上传状态。")).toBeVisible();
  await page.evaluate(() => { window.run.message = "网易云：第2首歌曲文件传输出错，已重试3次，已暂停本批，请核对官网。"; });
  await button("查看官网窗口").click();
  await expect(dialog.getByText("请核对《验收乙》的官网上传状态。")).toBeVisible();
  await expect(button("停止本次")).toHaveCount(0);
  await expect(button("核对提交结果")).toHaveCount(0);
  await page.evaluate(() => { window.run = {...window.run, state:"failed",message:"官网页面已关闭", cleanupSkipped:2}; });
  await button("查看官网窗口").click();
  await expect(dialog.getByRole("alert").filter({hasText:"官网页面已关闭"})).toBeVisible();
  await expect(dialog.getByText(/2 个文件已变更或正在占用/)).toBeVisible();
  await page.evaluate(() => {
    window.run.lastFailure = {artistId:crypto.randomUUID(),directory:"E:/新目录",batchLimit:20,
      at:"2026-01-01T12:00:00Z",message:"模板已删除"};
  });
  await account.selectOption({label:"其他账号"});
  await account.selectOption({label:"隔离账号"});
  await expect(dialog.getByText(/模板已失效/)).toBeVisible();
  await button("回填上次失败配置").click();
  await expect(dialog.getByLabel("风格模板")).toHaveValue("");
  await expect(button("预检歌曲")).toHaveCount(0);
});
