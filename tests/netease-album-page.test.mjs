import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";
import { createQaArtifactDirectory } from "../scripts/lib/qa-artifact-directory.mjs";
import { renderAlbumFixture } from "./fixtures/netease-album-pages.mjs";

const official = "https://music.163.com/musician/artist/manage/album/nalbum/songupload";
const style = `
  .ant-spin-spinning { height: 28px; }
  .ant-row { display: flex; margin: 6px; }
  .ant-col-3 { width: 170px; }
  .ant-col-15 { width: 520px; }
  label,.ant-select-selection,.ant-tag { display:inline-block; padding:4px; cursor:pointer; }
  .ant-select-selection { border:1px solid #aaa; width:440px; }
  .ant-select-selection li { display:inline-block; margin: 0 4px; }
  .ant-select-selection__choice__content { display:inline-block; }
  .ant-select-dropdown,.ant-modal { background:white; position:fixed; z-index:10;
    top:12px; left:520px; padding:10px; border:1px solid black; width:450px; }
  .ant-select-dropdown p { display:inline; }
  .panel-item { margin:5px; }
  .ql-editor { min-height:52px; border:1px solid black; }
  .tagItemWrapper--32Liv { display:inline-block; }
  textarea { width:480px; height:60px; }
  input[type=file] { display:none; }
  .aiActionWrap--1yWBZ { display:block; width:64px; min-height:30px; }
  img { display:inline-block; }
`;
const template = {
  aName: "验收甲", bName: "验收乙",
  name: "模板 A", album: "验收专辑", songType: "翻唱", songVersion: "混音", language: "英语",
  genres: ["流行", "电子"], moods: ["狂欢", "自信", "思念"], scenes: ["学习", "运动", "清晨"],
  albumType: "EP", albumVersion: "现场", ai: "是", aiTool: "其他", otherAiTool: "本机测试工具", authorization: "非独家歌曲授权", verification: "否",
  description: "隔离测试的站内笔记描述",
};
const tracks = ["测试甲","测试乙"].map((title,i) => ({
  title, lyrics: "仅供表单测试 " + i, extension: i ? ".wav" : ".mp3",
}));
let api, browser, files, cover;
before(async () => {
  const project = path.resolve(import.meta.dirname, "..");
  const { outputFiles } = await build({
    absWorkingDir:project, stdin:{ resolveDir:project, contents:`
      export * from "./src/main/netease/album-page.ts";
      export { captureAutomationFailure, listAutomationFailures } from "./src/main/automation-diagnostics";
      export { neteaseTemplateSchema } from "./src/shared/netease-album.ts";` },
    platform:"node", format:"cjs", bundle:true, write:false, packages:"external", supported:{"dynamic-import":false},
  });
  const module = { exports:{} };
  compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
    module, module.exports, createRequire(import.meta.url), import.meta.dirname);
  api = module.exports;
  api.neteaseTemplateSchema.parse(template);
  const root = createQaArtifactDirectory("netease-album-page-");
  files = tracks.map(({ title, lyrics, extension }) => ({ title, lyrics, path:path.join(root,title + extension) }));
  cover = path.join(root,"fixture-cover.png");
  // Browser upload controls pass only file metadata to the local simulator.
  for (const asset of [...files.map(item=>item.path), cover]) await writeFile(asset,"local synthetic placeholder", {flag:"wx"});
  browser = await launchHeadlessChromium(chromium);
});
after(async () => browser?.close());

test("逐首署名只操作有值的角色，A/B 歌手按目录匹配，候选要精确选中", {timeout:80000}, async t => {
  const {run,audit}=await setup(t,{creditMode:"normal"});
  await run([files[0],{...files[1],version:"B"}],{},()=>{},undefined,
    {singer:"歌手甲",secondSinger:"歌手乙",composer:"作曲甲",arranger:"编曲甲",lyricist:"  "});
  const {credits,forbidden}=await audit();
  for(const [i,track] of files.entries()){
    const expected=[];
    for(const [role,name] of [["artist",i?"歌手乙":"歌手甲"],["composer","作曲甲"],["arranger","编曲甲"]])
      expected.push([role,false],[role,"search",name],[role,"select",name]);
    assert.deepEqual(credits[track.title],expected);
  }
  assert.deepEqual(forbidden,[]);
});

test("网易云四项署名全空时保留官网的本人勾选", {timeout:60000}, async t => {
  const {run,audit}=await setup(t,{creditMode:"normal"});
  await run(files.slice(0,1),{},()=>{},undefined,{singer:"",composer:"",lyricist:"",arranger:""});
  assert.deepEqual((await audit()).credits[files[0].title],[]);
});

test("本人已经取消勾选时直接搜索词作者，其他署名保持原值", {timeout:60000}, async t => {
  const {run,audit}=await setup(t,{creditMode:"manual"});
  await run(files.slice(0,1),{},()=>{},undefined,{lyricist:"词甲"});
  assert.deepEqual((await audit()).credits[files[0].title],[["lyricist","search","词甲"],["lyricist","select","词甲"]]);
});

test("网易云编曲选中后官网回显不一致时阻止下一步", {timeout:50000}, async t => {
  const {run,audit}=await setup(t,{creditMode:"mismatch"});
  await assert.rejects(run(files.slice(0,1),{},()=>{},undefined,{arranger:"编曲甲"}),/未能核对编曲署名/u);
  const record=await audit();
  assert.deepEqual(record.credits[files[0].title],[["arranger",false],["arranger","search","编曲甲"],["arranger","select","编曲甲"]]);
  assert.deepEqual(record.next,[]);
});

test("网易云词作者同名候选不猜选，不切换到下一步", {timeout:50000}, async t => {
  const {run,audit,page}=await setup(t,{creditMode:"duplicate"});
  await assert.rejects(run(files.slice(0,1),{},()=>{},undefined,{lyricist:"词甲"}),/作词未匹配到唯一同名候选/u);
  const record=await audit();
  const directory=createQaArtifactDirectory("netease-credit-evidence-");
  await api.captureAutomationFailure(directory,"netease","netease-album-batch",page,"NETEASE_ALBUM_FAILED");
  const [failure]=await api.listAutomationFailures(directory);
  assert.ok(failure.hasScreenshot && failure.hasHtml);
  assert.doesNotMatch(JSON.stringify(failure),/词甲/u);
  assert.deepEqual(record.credits[files[0].title],[["lyricist",false],["lyricist","search","词甲"]]);
  assert.deepEqual(record.next,[]);
});


async function setup(t, options = {}) {
  const ctx = await browser.newContext({ serviceWorkers:"block", viewport:{width:1440,height:900} });
  const requests = [], errors = [];
  t.after(async () => {
    await ctx.close();
    assert.deepEqual(errors, []);
    assert.ok(requests.every(req=>req === "GET " + official), "只有隔离的普通专辑入口允许加载");
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror", error=>errors.push(error.message));
  const settings = {albums:[template.album + "（现场）", template.album], coverFailures:0, polishFailures:0,
    wrongReceipt:false, activityCount:8, ...options};
  await ctx.route("**/*", route => {
    const req = route.request();
    requests.push(req.method() + " " + req.url());
    if (req.url() !== official || req.method() !== "GET") return route.abort();
    return route.fulfill({ contentType:"text/html; charset=utf-8", body:
      `<!doctype html><html lang="zh"><style>${style}</style><div class="musician-topbar-profile"><span class="username">验收者</span></div>
      <div class="mcc-page-layout-content"></div>
      <script>(${renderAlbumFixture.toString()})(${JSON.stringify(settings)})</script></html>` });
  });
  const progress = [];
  let coverReads = 0;
  const run = (items = files, overrides = {}, guard = () => {}, beforeUpload, credits) => api.prepareNeteaseAlbum(
    page, { ...template, ...overrides }, items, async () => { coverReads++; return cover; }, step => {
      progress.push(step);
      t.diagnostic(step);
    }, guard, beforeUpload, credits);
  return { page, run, progress, requests, coverReads: () => coverReads, audit: () => page.evaluate(() => window.audit) };
}

test("官网普通专辑回放：精确复用专辑、倒序作品按名称匹配歌词、笔记失败改用歌词、等待本人签署", { timeout: 90_000 }, async t => {
  const { page, run, audit, coverReads, requests, progress } = await setup(t, { polishFailures:1, earningsSize:1 });
  const description = "同名作品的风格描述";
  let markers = 0;
  await run([{ ...files[0], description }, files[1]], {}, () => {}, async () => {
    assert.deepEqual((await audit()).uploadSets, []);
    markers++;
  });
  assert.equal(markers, 1);
  assert.match(progress.at(-1), /2 项协议/u);
  const receipt = await audit();
  assert.deepEqual(requests, ["GET " + official]);
  assert.equal(receipt.selectedAlbum,template.album);
  assert.equal(coverReads(),0);
  assert.deepEqual(receipt.albums,[]);
  assert.deepEqual(receipt.covers,[]);
  assert.deepEqual(receipt.uploadSets,[files.map(item=>path.basename(item.path))]);
  assert.deepEqual(receipt.fields.map(item=>item.title),files.map(item=>item.title).reverse());
  assert.deepEqual(receipt.recognized,files.map(({ title, lyrics })=>({ title,lyrics })));
  assert.deepEqual(receipt.saved,files.map(item=>item.title));
  for (const entry of receipt.fields) {
    const track = files.find(item=>item.title===entry.title);
    assert.ok(entry.rolling.endsWith(track.lyrics));
    assert.equal(entry.songType,template.songType);
    assert.equal(entry.songVersion,template.songVersion);
    assert.equal(entry.ai,template.ai);
    assert.equal(entry.aiTool,template.aiTool);
    assert.equal(entry.otherAiTool,template.otherAiTool);
    assert.deepEqual(entry.language,[template.language]);
    assert.deepEqual(entry.genres.sort(),["流行 Pop","电子 Electronic"].sort());
    assert.deepEqual(entry.moods.sort(),[...template.moods].sort());
    assert.deepEqual(entry.scenes.sort(),[...template.scenes].sort());
    assert.ok(entry.activities.length >= 1 && entry.activities.length <= 6);
    assert.equal(entry.activities.length,new Set(entry.activities).size);
  }
  assert.deepEqual(receipt.polish,[description, files[1].lyrics]);
  assert.equal(receipt.note,"润色完成：" + receipt.polish[1]);
  assert.equal(receipt.fanMessage,"");
  assert.deepEqual(receipt.next,["上传作品","收益设置"]);
  assert.equal(await page.locator('[class*="cardWrapper--"][class*="checked--"] h6').innerText(),template.authorization);
  assert.deepEqual(receipt.forbidden,[]);
  assert.equal(await api.neteaseSubmitted(page),false);
  await assert.rejects(api.fillNeteaseCode(page,"123456",template.authorization),/协议/u);
  await page.evaluate(()=>{ document.querySelector("input[type=checkbox]").checked=true; });
  await assert.rejects(api.fillNeteaseCode(page,"123456",template.authorization),/协议/u);
  await page.evaluate(()=>{ for(const box of document.querySelectorAll("input[type=checkbox]")) box.checked=true; });
  await assert.rejects(api.fillNeteaseCode(page,"123456","独家音乐人"),/协议/u);
  await api.fillNeteaseCode(page,"123456",template.authorization);
  assert.equal(await page.getByPlaceholder("请输入验证码").inputValue(),"123456");
  await assert.rejects(api.fillNeteaseCode(page,"876543",template.authorization));
  assert.deepEqual((await audit()).forbidden,[]);
  await page.evaluate(()=>document.querySelector(".mcc-page-layout-content").insertAdjacentHTML("beforeend","<p>作品提交成功</p>"));
  assert.equal(await api.neteaseSubmitted(page),false,"授权表单仍然存在，不能把提示当作成功");
  await page.evaluate(()=>{ document.querySelector(".mcc-page-layout-content").innerHTML="<table><tr><td>作品提交成功</td></tr></table>"; });
  assert.equal(await api.neteaseSubmitted(page),false,"作品名称不能作为回执");
  await page.evaluate(()=>{ document.querySelector(".mcc-page-layout-content").innerHTML="<h2>作品提交成功</h2>"; });
  await page.evaluate(()=>{ document.querySelector(".username").textContent="另一位验收者"; });
  assert.equal(await api.neteaseSubmitted(page),false,"音乐人身份改变后不认领当前回执");
  await page.evaluate(()=>{ document.querySelector(".username").textContent="验收者"; });
  await page.evaluate(()=>{ history.replaceState(null,"","/musician/artist/home"); });
  assert.equal(await api.neteaseSubmitted(page),false,"其他页面上的提示不能作为本批官网回执");
  await page.evaluate(url=>{ history.replaceState(null,"",url+"?rejectSongId=42"); },official);
  assert.equal(await api.neteaseSubmitted(page),false,"退回修改页的提示不能作为本批官网回执");
  await page.evaluate(url=>{ history.replaceState(null,"",url); },official);
  assert.equal(await api.neteaseSubmitted(page),true);
});

const instrumental = {language:"纯音乐", moods:[], scenes:[], genres:["古典"], ai:"否", songType:"原创", songVersion:"录音室"};
test("官网普通专辑回放：本地标记未落盘或停止请求到达时禁止上传歌曲", async t => {
  const { run, audit } = await setup(t);
  let stopped = false;
  await assert.rejects(run([files[0]],instrumental, () => {}, async () => {
    throw Error("上传记录保存失败。");
  }), /记录保存失败/u);
  assert.deepEqual((await audit()).uploadSets,[]);
  await assert.rejects(run([files[0]],instrumental, () => {
    if (stopped) throw Error("STOP_REQUESTED");
  }, async () => { stopped = true; }), /STOP_REQUESTED/u);
  assert.deepEqual((await audit()).uploadSets,[]);
});

test("相同后台的旧成功页没有本批签约上下文，拒绝计入成功", async t => {
  const { page } = await setup(t);
  await page.goto(official);
  await page.evaluate(()=>{ document.querySelector(".mcc-page-layout-content").innerHTML="<h2>作品提交成功</h2>"; });
  assert.equal(await api.neteaseSubmitted(page),false);
});

test("官网在落盘后切换登录身份时停止，拒绝上传到另一位音乐人", async t => {
  const { page, run, audit } = await setup(t);
  await assert.rejects(run([files[0]],instrumental, () => {}, async () => {
    await page.evaluate(()=>{ document.querySelector(".username").textContent="另一位验收者"; });
  }), /音乐人身份/u);
  assert.deepEqual((await audit()).uploadSets,[]);
});
test("网易新专辑回放：延迟封面只取一次，前两次上传失败后第三次成功，纯音乐跳过歌词", {timeout:65_000}, async t=>{
  const { run, audit, coverReads } = await setup(t,{ albums:[template.album + "（现场）"], coverFailures:2, activityCount:0 });
  await run([{...files[0],lyrics:""}],instrumental);
  const result = await audit();
  assert.equal(coverReads(),1);
  assert.deepEqual(result.covers,Array(3).fill(path.basename(cover)));
  assert.deepEqual(result.albums,[{ album:template.album, albumType:template.albumType, albumVersion:template.albumVersion+"版" }]);
  assert.equal(result.selectedAlbum,template.album);
  assert.equal(result.uploadSets.length,1);
  assert.deepEqual(result.recognized,[]);
  assert.deepEqual(result.saved,[]);
  assert.deepEqual(result.fields[0].language,["纯音乐"]);
  assert.deepEqual(result.fields[0].moods,[]);
  assert.deepEqual(result.fields[0].scenes,[]);
  assert.deepEqual(result.fields[0].activities,[]);
  assert.equal(result.fields[0].ai,"否");
  assert.equal(result.fields[0].aiTool,undefined);
  assert.deepEqual(result.forbidden,[]);
});

test("内置 AI 工具等待下拉框挂载并回读，纯音乐仍可声明 AI", {timeout:60_000}, async t => {
  const { run, audit } = await setup(t, { toolSelect:true, activityCount:0 });
  await run([{...files[0], lyrics:""}], {...instrumental, ai:"是", aiTool:"Suno AI", otherAiTool:undefined});
  const result = await audit();
  assert.equal(result.fields[0].aiTool, "Suno AI");
  assert.equal(result.fields[0].otherAiTool, undefined);
  assert.deepEqual(result.recognized, []);
  assert.deepEqual(result.forbidden, []);
});

test("网易新专辑封面首次失败并重试三次后停在新建窗口，未保存、未上传歌曲", {timeout:35_000}, async t => {
  const { run, audit } = await setup(t,{albums:[],coverFailures:4});
  await assert.rejects(run(),/封面上传未成功/u);
  const result = await audit();
  assert.equal(result.covers.length,4);
  assert.deepEqual(result.albums,[]);
  assert.deepEqual(result.uploadSets,[]);
  assert.deepEqual(result.forbidden,[]);
});

test("网易普通专辑表单拒绝 51 首、重名与非纯音乐缺词，避免打开官网", async t=>{
  const { run, requests } = await setup(t);
  await assert.rejects(run(Array.from({length:51},(_,n)=>({...files[0],title:String(n)}))), /50/u);
  await assert.rejects(run([files[0],files[0]]), /唯一/u);
  await assert.rejects(run(files,{aiTool:undefined}), /AI 工具/u);
  await assert.rejects(run([{...files[0],lyrics:""}]),/同名/u);
  assert.deepEqual(requests,[]);
});

test("网易填表停止后仍保持停止原因，已进入普通专辑页面时不继续上传", async t=>{
  const { run, progress, audit } = await setup(t);
  await assert.rejects(run(files, {}, () => {
    if (progress.some(line=>line.includes("上传歌曲并等待"))) throw Error("STOP_REQUESTED");
  }),/STOP_REQUESTED/);
  const result = await audit();
  assert.deepEqual(result.uploadSets,[]);
  assert.deepEqual(result.forbidden,[]);
});

test("网易笔记润色连续失败只尝试十次，未进入收益页", {timeout:70_000}, async t=>{
  const { page, run, audit } = await setup(t,{polishFailures:10,activityCount:0});
  await assert.rejects(run([files[0]],instrumental),/10.*恢复风格描述/u);
  assert.equal(await page.locator('textarea[placeholder*="用笔记"]').inputValue(),template.description);
  const result = await audit();
  assert.equal(result.polish.length,10);
  assert.equal(result.polish[0],template.description);
  assert.deepEqual(result.next,[]);
  assert.deepEqual(result.forbidden,[]);
});

test("网易收益设置出现错误歌曲时不推进签约", {timeout:65_000}, async t=>{
  const { run, audit } = await setup(t,{wrongReceipt:true,activityCount:0});
  await assert.rejects(run([files[0]],instrumental), /歌曲与当前批次不一致/u);
  const result = await audit();
  assert.deepEqual(result.next,["上传作品"]);
  assert.deepEqual(result.forbidden,[]);
});

test("网易有多个完全同名的专辑时停止，避免上传至错误专辑或再次创建", async t=>{
  const { run, audit, coverReads } = await setup(t,{albums:[template.album,template.album]});
  await assert.rejects(run(),/同名专辑不唯一/u);
  const result = await audit();
  assert.equal(coverReads(),0);
  assert.deepEqual(result.albums,[]);
  assert.deepEqual(result.uploadSets,[]);
});

test("新建入口收起后重新加载出同名专辑，复用已有记录且不取封面", { timeout: 30_000 }, async t => {
  const { run, audit, coverReads } = await setup(t, {
    albums: [], inlineControls: true, inlineAlbum: true, dismissFirstAdd: template.album,
  });
  const stop = Error("同名专辑已核对，停在音频上传前");
  await assert.rejects(run([files[0]], {}, () => {}, async () => { throw stop; }), /同名专辑已核对/u);
  const result = await audit();
  assert.equal(result.dismissed, true);
  assert.equal(result.selectedAlbum, template.album);
  assert.equal(coverReads(), 0);
  assert.deepEqual(result.uploadSets, []);
});

test("网易离开音乐人后台后忽略相同的成功提示，拒绝回填验证码", async t=>{
  const { page, requests } = await setup(t);
  await page.setContent(`<main>
    <div class="cardWrapper--1AB5f checked--1BYY3"><h6>${template.authorization}</h6></div>
    <h2>授权协议</h2><div class="ant-checkbox-group"><input type="checkbox" checked></div>
    <input placeholder="请输入验证码">
  </main>`);
  await assert.rejects(api.fillNeteaseCode(page,"123456",template.authorization),/协议/u);
  assert.equal(await page.getByPlaceholder("请输入验证码").inputValue(),"");
  await page.setContent("<main><h2>作品提交成功</h2></main>");
  assert.equal(await api.neteaseSubmitted(page),false);
  assert.deepEqual(requests,[]);
});

test("官网内嵌专辑列表、AI 行内工具、双歌词入口与已加入赞赏计划的无表格收益页", {timeout:60_000}, async t => {
  const { run, audit } = await setup(t,{inlineControls:true,activityCount:0});
  await run([files[0]], {aiTool:"Suno AI",otherAiTool:undefined});
  const result = await audit();
  assert.equal(result.selectedAlbum,template.album);
  assert.deepEqual(result.covers,[]);
  assert.equal(result.fields[0].aiTool,"Suno AI");
  assert.deepEqual(result.saved,[files[0].title]);
  assert.deepEqual(result.next,["上传作品","收益设置"]);
  assert.deepEqual(result.forbidden,[]);
});

test("官网行内新建专辑：封面裁剪完成后只回读占位名称，AI 工具名位于下拉框旁", {timeout:65_000}, async t => {
  const {run, audit, coverReads} = await setup(t, {albums:[template.album + "（现场）"], inlineControls:true,
    inlineAlbum:true, dismissFirstAdd:true, siblingTool:true, activityCount:0});
  await run([files[0]]);
  const result = await audit();
  assert.equal(result.dismissed,true);
  assert.equal(result.cropSaves,1);
  assert.equal(coverReads(),1);
  assert.equal(result.description,template.description);
  assert.equal(result.droppedMood,true);
  assert.deepEqual(result.fields[0].moods.sort(),[...template.moods].sort());
  assert.deepEqual(result.albums,[]);
  assert.deepEqual(result.covers,[path.basename(cover)]);
  assert.equal(result.fields[0].otherAiTool, template.otherAiTool);
  assert.deepEqual(result.uploadSets,[[path.basename(files[0].path)]]);
  assert.deepEqual(result.forbidden,[]);
});
