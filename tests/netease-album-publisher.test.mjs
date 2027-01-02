import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { createQaArtifactDirectory } from "../scripts/lib/qa-artifact-directory.mjs";

const project = path.resolve(import.meta.dirname,"..");
const result = await build({
  platform:"node", format:"cjs", bundle: true, supported: { "dynamic-import": false }, write:false, packages:"external",
  stdin:{ resolveDir:project, contents:`
    export * from "./src/main/netease/album-publisher";
    export { listAutomationFailures } from "./src/main/automation-diagnostics";
    export * from "./src/shared/netease-album";
    export { baseArtistDefaults } from "./src/shared/local-artist";
    export { validate } from "./src/shared/schemas";
  ` },
  plugins:[{ name:"local-form", setup(api) {
    api.onResolve({filter:/^\.\/album-page$/}, () => ({ path:"form", namespace:"local" }));
    api.onLoad({filter:/.*/, namespace:"local"}, () => ({ contents:`
      export const prepareNeteaseAlbum = async (page,template,tracks,cover,progress,guard,beforeUpload,credits) => {
        if (page.failBefore) throw Error("NETEASE_ALBUM_COVER");
        page.credits=credits;
        await page.prepare(template,tracks,cover);
        await beforeUpload();
        if (page.lyricFailure) throw Error("网易云：第2首歌词两次补填后仍不一致，请核对当前页，勿重复上传。");
      };
      export const neteaseSubmitted = async page => page.submitted;
      export const neteaseCodeReady = async page => page.ready;
      export const fillNeteaseCode = async page => { page.entries++; };
    ` }));
  }}],
});
const mod = { exports:{} };
compileFunction(result.outputFiles[0].text, ["module","exports","require","__dirname"])(
  mod,mod.exports,createRequire(import.meta.url),import.meta.dirname);
const { listAutomationFailures, NeteaseAlbumPublisher, defaultNeteaseTemplate, neteaseTemplateSchema, validate } = mod.exports;

async function fixture(t, n = 1) {
  const root = createQaArtifactDirectory("netease-album-");
  const directory = path.join(root,"source"), protectedRoot = path.join(root,"workspace");
  const ledger = path.join(protectedRoot,"ledger");
  await fs.mkdir(directory);
  for (let i=1; i<=n; i++) await fs.writeFile(path.join(directory,i+".MP3"),"fixture only");
  const scope = { template:{ ...defaultNeteaseTemplate, aName:"一组",bName:"二组",ai:"否",name:"隔离",album:"批次",language:"纯音乐",
    genres:["流行"],description:"封面测试" }, revision:1, coverStyle:"" };
  const input = { accountId:randomUUID(),artistId:randomUUID(),directory };
  const pages = [];
  const ports = {
    protectedRoot, workspace:() => "isolated", history:() => ledger,
    scope:async () => structuredClone(scope), choose:async () => directory,
    generate:async () => { throw Error("unexpected image request"); },
    preparePage:async () => {
      const page = {
        isClosed:() => page.closed, url:() => "https://music.163.com/musician/artist/manage/album",
        bringToFront:async () => {}, submitted:false, entries:0, ready:false, closed:false,
        prepare:async (_template,tracks) => { page.tracks = tracks; },
      };
      pages.push(page);
      return page;
    },
  };
  const publisher = new NeteaseAlbumPublisher(ports);
  t.after(() => publisher.close());
  const run = (action, extra={}) => {
    const method = "netease.album." + action;
    const body = ["start","preview"].includes(action) ? input : {accountId:input.accountId};
    return publisher.run(method, validate(method, { ...body, ...extra }));
  };
  const wait = async state => {
    for (let i=0; i<200; i++) {
      const status = await run("status");
      if (status.state === state) return status;
      if (status.state === "failed") assert.fail(status.message);
      await delay(20);
    }
    assert.fail("timeout: " + state);
  };
  await run("choose");
  return { input, directory, ledger, scope, pages, ports, run, wait, publisher };
}

test("80 首按 50+30 上传，只有官网成功后才继续，重建调度器按账号和专辑排除已提交歌曲", async t => {
  const {run,wait,pages,publisher,ledger,scope,directory} = await fixture(t,80);
  assert.equal((await run("preview")).batches,2);
  await run("start",{allowGenerateCover:false});
  const first = await wait("waiting");
  assert.equal(first.titles.length,50);
  assert.ok(Date.parse(first.deadline)-Date.now()>86_390_000);
  await assert.rejects(run("code",{code:"1234"}),/NETEASE_ALBUM_WAIT/u);
  await run("check");
  assert.equal(pages.length,1);
  pages[0].submitted = true;
  await Promise.all([run("check"),run("check")]);
  const second = await wait("waiting");
  assert.equal(second.completed,50);
  assert.equal(second.titles.length,30);
  assert.equal(pages.length,2);
  assert.equal(new Set(pages.flatMap(page => page.tracks.map(x=>x.title))).size,80);
  pages[1].submitted = true;
  assert.equal((await run("check")).state,"done");
  assert.equal((await fs.readdir(ledger)).filter(name => name.startsWith("batch-")).length,2);
  assert.equal((await fs.readdir(path.dirname(pages[0].tracks[0].path))).length,0);
  publisher.close();
  await run("choose");
  await assert.rejects(run("preview"),/NETEASE_ALBUM_EMPTY/u);
  await fs.writeFile(pages[0].tracks[0].path,"same title after cleanup");
  await assert.rejects(run("preview"),/NETEASE_ALBUM_RECEIPT/u);
  scope.template.language = "国语";
  await fs.writeFile(path.join(directory,"81.mp3"),"fixture only");
  await fs.writeFile(path.join(directory,"81.txt"),"fixture only");
  assert.deepEqual((await run("preview")).titles,["81"]);
});

test("拒绝跨目录或未预检的上传，提取同名 TXT 歌词，变更后必须重新预检", async t => {
  const {run,wait,directory,scope,pages} = await fixture(t);
  scope.template.language = "国语";
  await assert.rejects(run("preview",{directory:path.join(directory,"missing")}),/NETEASE_ALBUM_DIRECTORY/u);
  await assert.rejects(run("preview"),/NETEASE_ALBUM_TXT/u);
  await fs.writeFile(path.join(directory,"1.txt"),"【歌词】\n[00:00.10]\n\u200b");
  await assert.rejects(run("preview"),/NETEASE_ALBUM_LYRICS/u);
  await fs.writeFile(path.join(directory,"1.txt"),"【歌词】\n" + "测".repeat(1001));
  await assert.rejects(run("preview"),/NETEASE_ALBUM_LYRICS_LIMIT/u);
  await fs.writeFile(path.join(directory,"1.txt"),"【歌词】\n" + "测".repeat(1000));
  await run("preview");
  assert.equal(pages.length,0);
  await fs.writeFile(path.join(directory,"1.txt"),"\uFEFF【歌词】\r\n测试行\r\n【风格描述】\n字段");
  await assert.rejects(run("start",{allowGenerateCover:false}),/NETEASE_ALBUM_CHANGED/u);
  await run("preview");
  scope.revision++;
  await assert.rejects(run("start",{allowGenerateCover:false}),/NETEASE_ALBUM_CHANGED/u);
  await run("preview");
  await run("start",{allowGenerateCover:false});
  await wait("waiting");
  assert.equal(pages[0].tracks[0].lyrics,"测试行");
  pages[0].closed = true;
  const failure = await wait("failed");
  assert.match(failure.message,/关闭/u);
  assert.equal(failure.completed,0);
});

test("停止后不推进，验证码仅在是模式且官网就绪时填写，不写入历史", async t => {
  const {run,wait,pages,ledger,scope} = await fixture(t);
  scope.template.verification = "是";
  await run("preview");
  await run("start",{allowGenerateCover:false});
  await wait("waiting");
  await assert.rejects(run("code",{code:"1234"}),/NETEASE_ALBUM_WAIT/u);
  pages[0].ready = true;
  assert.doesNotMatch(JSON.stringify(await run("code",{code:"1234"})),/1234/u);
  assert.equal(pages[0].entries,1);
  await run("stop");
  pages[0].submitted = true;
  assert.equal((await run("check")).state,"stopped");
  assert.deepEqual(await fs.readdir(ledger),["progress.json"]);
  assert.doesNotMatch(await fs.readFile(path.join(ledger,"progress.json"),"utf8"),/"code"|验证码[：:]1234/u);
});

test("新建专辑封面优先模板，模型授权仅在缺图时使用，三次上传共用一个结果", async t => {
  const {run,wait,ports,scope,pages} = await fixture(t);
  let calls = 0;
  ports.generate = async () => { calls++; return Buffer.from("fixture"); };
  const pageFactory = ports.preparePage;
  ports.preparePage = async () => {
    const page = await pageFactory();
    page.prepare = async (_, tracks, cover) => {
      page.covers = [await cover(),await cover(),await cover()];
    };
    return page;
  };
  scope.coverPath = "selected.jpg";
  await run("preview");
  await run("start",{allowGenerateCover:true});
  await wait("waiting");
  assert.deepEqual(pages[0].covers,Array(3).fill(scope.coverPath));
  assert.equal(calls,0);
  await run("stop");
  scope.coverPath = undefined;
  await run("preview");
  await run("start",{allowGenerateCover:false,reviewedUnsubmitted:true});
  assert.match((await wait("failed")).message,/封面/u);
  assert.equal(calls,0);
  await run("preview");
  await run("start",{allowGenerateCover:true,reviewedUnsubmitted:true});
  await wait("waiting");
  assert.equal(new Set(pages[2].covers).size,1);
  assert.equal(calls,1);
});

test("模板限额、去重及验证码输入约束在主进程再次校验", () => {
  const template = {...defaultNeteaseTemplate,aName:"甲组",bName:"乙组",name:"模板",album:"专辑",description:"测试",genres:["爵士"],aiTool:"Suno AI"};
  assert.ok(neteaseTemplateSchema.safeParse(template).success);
  const input = { accountId:randomUUID(),defaults:{...mod.exports.baseArtistDefaults,neteaseAlbum:template},
    profile:{ contractMode:"exclusive",composer:"  ",arranger:"  测试编曲  " },promptTemplateId:null };
  const saved = validate("accountLocalArtist.save",input);
  assert.deepEqual(saved.profile,{lyricist:"",composer:"",singer:"",arranger:"测试编曲",contractMode:"exclusive"});
  assert.throws(()=>validate("accountLocalArtist.save",{...input,defaults:mod.exports.baseArtistDefaults}));
  assert.throws(()=>validate("accountLocalArtist.save",{...input,profile:{ ...input.profile,arranger:"甲".repeat(501) }}));
  for (const changed of [{aiTool:undefined},{aiTool:"其他"},{aiTool:"其他",otherAiTool:" "},
    {aiTool:"虚构工具"},{ai:"否"},{otherAiTool:"隐藏名称"}])
    assert.equal(neteaseTemplateSchema.safeParse({...template,...changed}).success,false);
  assert.ok(neteaseTemplateSchema.safeParse({...template,aiTool:"其他",otherAiTool:"测试工具"}).success);
  assert.ok(neteaseTemplateSchema.safeParse({...template,ai:"否",aiTool:undefined}).success);
  for (const changed of [{genres:["爵士","爵士"]},{genres:["爵士","流行","古典"]},
    {moods:["治愈","活力","平静","甜蜜"]},{scenes:["运动","学习","清晨","驾车"]}])
    assert.equal(neteaseTemplateSchema.safeParse({...template,...changed}).success,false);
  assert.throws(() => validate("netease.album.code",{accountId:randomUUID(),code:"1234x"}));
});

test("手填目录包含 A/B 两组，逐批可设上限，成功后只清理已提交且身份一致的音频和 TXT", async t => {
  const {run, wait, directory, pages, scope} = await fixture(t,2);
  scope.template.language="国语";
  scope.credits={ singer:"歌手甲",secondSinger:"歌手乙",arranger:"编曲甲" };
  const a=path.join(directory,scope.template.aName), b=path.join(directory,scope.template.bName);
  await fs.mkdir(a);
  await fs.mkdir(b);
  for (const [i, folder] of [[1,a],[2,b]]) {
    await fs.rename(path.join(directory,i+".MP3"),path.join(folder,i+".MP3"));
    await fs.writeFile(path.join(folder,i+".TXT"),"【歌词】\n样本"+i);
    await fs.writeFile(path.join(folder,i+".jpg"),"preserve");
  }
  const options = {batchLimit:1};
  const check = await run("preview",options);
  assert.deepEqual(check.titles,["1","2"]);
  assert.equal(check.batches,2);
  await assert.rejects(run("start",{batchLimit:2,allowGenerateCover:false}),/NETEASE_ALBUM_CHANGED/u);
  await run("start",{...options,allowGenerateCover:false});
  await wait("waiting");
  assert.deepEqual(pages[0].credits,scope.credits);
  assert.equal(pages[0].tracks[0].version,undefined);
  assert.equal((await fs.readdir(a)).length,3);
  pages[0].submitted=true;
  await run("check");
  await wait("waiting");
  assert.equal(pages[1].tracks[0].version,"B");
  assert.deepEqual(await fs.readdir(a),["1.jpg"]);
  assert.equal((await fs.readdir(b)).length,3);
  await fs.writeFile(path.join(b,"2.TXT"),"manually edited text");
  pages[1].submitted=true;
  const result = await run("check");
  assert.equal(result.state,"done");
  assert.equal(result.removedFiles,2);
  assert.equal(result.cleanupSkipped,2);
  assert.equal((await fs.readdir(b)).length,3);
});

test("失败经历跨重启回填，待确认批次必须人工核对，计划拒绝重投", async t => {
  const {run,wait,directory,input,publisher,ports,pages} = await fixture(t,3);
  await run("preview",{batchLimit:2});
  await run("start",{batchLimit:2, allowGenerateCover:false});
  await wait("waiting");
  pages[0].closed=true;
  const failed=await wait("failed");
  assert.equal(failed.lastFailure.directory,directory);
  publisher.close();
  const fresh=new NeteaseAlbumPublisher(ports);
  t.after(()=>fresh.close());
  const reloaded=await fresh.run("netease.album.status",{accountId:input.accountId});
  assert.deepEqual(reloaded.lastFailure,failed.lastFailure);
  const review=await fresh.run("netease.album.preview",{...input,batchLimit:2});
  assert.deepEqual(review.reviewTitles,["1","2"]);
  await assert.rejects(fresh.run("netease.album.start",{...input,batchLimit:2,allowGenerateCover:false}),/NETEASE_ALBUM_REVIEW/u);
  await assert.rejects(fresh.startPlan({...input,runId:randomUUID(),batchLimit:50,revision:1,allowGenerateCover:false}, async()=>true),/NETEASE_ALBUM_REVIEW/u);
  assert.equal(pages.length,1);
  assert.equal((await fs.readdir(directory)).length,3);
  await fresh.run("netease.album.start",{...input,batchLimit:2,allowGenerateCover:false,reviewedUnsubmitted:true});
  assert.equal((await fresh.run("netease.album.status",{accountId:input.accountId})).state,"running");
});

test("计划只上传本轮文件，批次复查不重开，停止后保留待签约作品", async t => {
  const {publisher,wait,directory,input,pages}=await fixture(t,2);
  const file=path.join(directory,"2.MP3");
  const { createHash } = await import("node:crypto");
  const sha256=createHash("sha256").update(await fs.readFile(file)).digest("hex");
  const args={...input,runId:randomUUID(),batchLimit:50,revision:1,allowGenerateCover:false};
  for(const generatedFiles of [[],[{file,sha256:"0".repeat(64)}]]) {
    await assert.rejects(publisher.startPlan({...args,generatedFiles},async()=>true),/NETEASE_ALBUM_CHANGED/u);
  }
  const scope={...args,generatedFiles:[{file,sha256}]};
  await publisher.startPlan(scope,async()=>true);
  await wait("waiting");
  assert.deepEqual((await publisher.startPlan(scope,async()=>true)).titles,["2"]);
  assert.equal(pages.length,1);
  publisher.stopPlan(args.runId);
  assert.equal((await publisher.run("netease.album.status",{accountId:input.accountId})).state,"stopped");
  await assert.rejects(publisher.startPlan(scope,async()=>true),/NETEASE_ALBUM_REVIEW/u);
  assert.equal((await fs.readdir(directory)).length,2);
});

test("拒绝非法批量上限，双引号 Windows 路径自动规整",()=>{
  const input={accountId:randomUUID(),artistId:randomUUID(),directory:'"D:\\临时目录\\专辑"'};
  for(const batchLimit of [0,-1,51,1.5,"2"]) assert.throws(()=>validate("netease.album.preview",{...input,batchLimit}));
  assert.equal(validate("netease.album.preview",input).directory,"D:\\临时目录\\专辑");
});

test("网易云账号页提前失败和回执检查失败都在失败状态前留图，验证码不进入诊断", async t => {
  for (const phase of ["open", "receipt"]) {
    const {ports, run, wait} = await fixture(t);
    const open = ports.preparePage;
    ports.preparePage = async (_id, _guard, onPage) => {
      const page = await open();
      Object.assign(page, {
        evaluate:async (_fn, options) => options?.restricted ? "<!doctype html><html><body><input></body></html>" : ({ width: 320, height: 180,
          boxes:[{ x:4, y:8, width:120, height:25, alert:true, action:false }] }),
        screenshot:async () => assert.fail("never capture an album page without redaction"),
      });
      onPage(page);
      if (phase === "open") throw Error("NETEASE_ALBUM_COVER");
      Object.defineProperty(page, "submitted", { get() { throw Error("fixture text 582316"); } });
      return page;
    };
    await run("preview");
    await run("start",{allowGenerateCover:false});
    if (phase === "receipt") {
      await wait("waiting");
      assert.equal((await run("check")).state,"failed");
    }
    await wait("failed");
    const rows = await listAutomationFailures(ports.protectedRoot);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].platform, "netease");
    assert.equal(rows[0].step, phase === "open" ? "netease-album-batch" : "netease-album-receipt");
    assert.ok(rows[0].hasScreenshot, rows[0].screenshotReason);
    assert.ok(rows[0].hasHtml, rows[0].htmlReason);
    assert.doesNotMatch(JSON.stringify(rows), /582316/u);
  }
});

test("录制稿只提取正文，保留普通文本括号及带时间的歌词行", async t => {
  const {run,wait,directory,scope,pages}=await fixture(t);
  scope.template.language="国语";
  const companion=path.join(directory,"1.txt");
  const original="（最终录制版）\r\n[前奏]\r\n（示例指令）\r\n[主歌1]\r\n测试行（保留）\r\n[00:03.000]第二行";
  await fs.writeFile(companion,original);
  await run("preview");
  await run("start",{allowGenerateCover:false});
  await wait("waiting");
  assert.equal(pages[0].tracks[0].lyrics,"测试行（保留）\n[00:03.000]第二行");
  assert.equal(await fs.readFile(companion,"utf8"),original);
});

test("网易歌词回读失败保留本地文件、待核记录及原错误，禁止自动重投", async t => {
  const { run, wait, directory, ports, pages, ledger } = await fixture(t, 2);
  const init = ports.preparePage;
  ports.preparePage = async () => Object.assign(await init(), { lyricFailure:true });
  await run("preview");
  await run("start", { allowGenerateCover:false });
  const failure = await wait("failed");
  assert.match(failure.message, /第2首歌词/u);
  assert.equal(failure.completed, 0);
  assert.deepEqual(failure.titles, ["1", "2"]);
  assert.deepEqual((await run("preview")).reviewTitles, ["1","2"]);
  await assert.rejects(run("start", { allowGenerateCover:false }), /NETEASE_ALBUM_REVIEW/u);
  assert.equal(pages.length, 1);
  assert.equal((await fs.readdir(directory)).length, 2);
  assert.deepEqual(await fs.readdir(ledger), ["progress.json"]);
});
