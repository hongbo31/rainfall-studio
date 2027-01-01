import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { neteaseExportKey, preparePlanDownloads, setDownloadDirectory } from './src/core/download-archive';
    export { CenterStore } from './src/core/plan-center/storage';
    export { syncWorkflowPublications } from './src/core/plan-workflow-publication';
    export { Repository } from './src/core/database';
    export { PlanCenterService } from './src/core/plan-center';
    export { planNeteaseDirectoryAction } from './src/core/plan-netease-directory';
    export { createPlanNeteaseDirectoryPublisher } from './src/main/netease/plan-directory-publisher';
    export { defaultNeteaseTemplate } from './src/shared/netease-album';
    export { workflowNodesCatalog } from './src/shared/platform-directory';
    export { canConnectPlanWorkflowNodes } from './src/shared/plan-workflow-graph';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), project,
);
const { neteaseExportKey, preparePlanDownloads, setDownloadDirectory, syncWorkflowPublications, CenterStore, Repository, PlanCenterService, planNeteaseDirectoryAction, createPlanNeteaseDirectoryPublisher,
  workflowNodesCatalog, canConnectPlanWorkflowNodes, defaultNeteaseTemplate } = mod.exports;

function fixture(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = () => new Date("2026-12-28T10:00:00Z");
  const center = new PlanCenterService(repo, { now });
  const studio = { repo, now, mode: "production", planCenterService: () => center };
  const accountId = randomUUID(), artistId = randomUUID();
  repo.save("accounts", { id: accountId, name:"测试", provider:"netease" });
  const style = { id:artistId, accountId, revision:1, name:"测试模板",
    defaults:{ neteaseAlbum:{...defaultNeteaseTemplate, name:"测试模板", aName:"甲", bName:"乙", album:"测试",
      genres:["民谣"], ai:"否", description:"测试描述" } } };
  repo.save("accountLocalArtists", style);
  const draft = () => ({
    id: randomUUID(), title: "网易云目录", artistId:"", count:1, material:{source:"workflow"},
    schedule:{kind:"daily",localTime:"09:00"}, outputs:{lyrics:false,music:false,cover:false},
    text:{},music:{route:"manual"},
    workflow:{ accountId, platform:"netease", graph:{nodes:["publish:netease"],edges:[]},
      mode:"musician",inspiration:"",maxRewrites:0,
      publications:[{ platform:"netease",accountId,neteaseTemplateId:artistId,neteaseUploadDirectory:project }] },
  });
  const save = (plan = draft()) => center.save({ plan, expectedRevision:null });
  const run = (plan = save(), confirmPublication = undefined) => center.run({ id:plan.id, expectedRevision:plan.revision,
    summaryHash:center.preview({ id:plan.id }).summaryHash, requestId:randomUUID(), source:"manual", confirmPublication });
  const action = (op, input = {}) => planNeteaseDirectoryAction(studio,op,input);
  const publisher = (startPlan,stopPlan=()=>{}) => createPlanNeteaseDirectoryPublisher({
    available:()=>true, generation:()=>1, publisher:{ startPlan,stopPlan },
    rpc:async (method,input)=>({ ok:true, value:action(method.split(".").at(-1),input) }),
  });
  return {studio,repo,center,accountId,artistId,style,draft,save,run,action,publisher};
}

test("网易云独立发布保存重读、发布授权、路径与模板快照", t=>{
  const x = fixture(t);
  assert.equal(workflowNodesCatalog.find(row=>row.id==="publish:netease")?.available,true);
  assert.equal(canConnectPlanWorkflowNodes([], "music:suno_cn","publish:netease"),true);
  const invalid = x.draft();
  delete invalid.workflow.publications[0].neteaseUploadDirectory;
  assert.throws(()=>x.save(invalid));
  for (const coverResolution of [1024, 1536, 2048]) {
    x.repo.save("accountLocalArtists",{...x.style,defaults:{...x.style.defaults,coverResolution}});
    assert.doesNotThrow(()=>x.save());
  }
  x.repo.save("accountLocalArtists",{...x.style,defaults:{...x.style.defaults,coverResolution:1023}});
  assert.throws(()=>x.save(),/NETEASE_ALBUM_COVER_RESOLUTION/u);
  x.repo.save("accountLocalArtists",x.style);
  const plan = x.save();
  assert.throws(()=>x.run(plan),/WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED/);
  const {id} = x.run(plan,true);
  assert.deepEqual(x.action("list"),[{runId:id,accountId:x.accountId,artistId:x.artistId,revision:1,directory:project,
    batchLimit:50,allowGenerateCover:false,interrupted:false}]);
  x.repo.save("accountLocalArtists",{...x.style,revision:2});
  assert.equal(x.action("list")[0].issue,"NETEASE_ALBUM_CHANGED");
});

test("账号忙时等待，签约待确认，官网回执齐全后才完成",async t=>{
  const x=fixture(t);
  const {id:runId}=x.run(x.save(),true);
  let calls=0;
  const worker=x.publisher(async (selection,guard)=>{
    assert.equal(selection.runId,runId);
    assert.equal(await guard(),true);
    if (++calls===1) throw Error("NETEASE_ALBUM_BUSY");
    const done=calls>2;
    return {state:done?"done":"waiting",message:done?"已提交":"本人确认",batch:1,batches:1,total:2,completed:done?2:0};
  });
  await worker.pump();
  assert.equal(x.action("list")[0].interrupted,false);
  await worker.pump();
  assert.equal(x.action("active",{runId}),true);
  await worker.pump();
  await worker.pump();
  assert.equal(calls,3);
  assert.deepEqual(x.action("list"),[]);
  const result = x.center.list().runs.find(r=>r.id===runId);
  assert.equal(result.state,"completed");
  assert.equal(result.neteasePublication.completed,2);
});

test("工作区中断后要求核对，禁止重投",async t=>{
  const x = fixture(t);
  const {id:runId} = x.run(x.save(),true);
  assert.equal(x.action("claim",{runId}),true);
  let calls=0;
  await x.publisher(async ()=>{ calls++; }).pump();
  assert.equal(calls,0);
  assert.equal(x.center.list().runs.find(r=>r.id===runId).state,"blocked");
});

test("妙响联动只处理同轮 A/B，跳过单曲图片，并等待发布回执", async t=>{
  const x = fixture(t);
  const generator = randomUUID(), promptTemplateId = randomUUID();
  x.repo.save("accounts", { id:generator,name:"生成账号",provider:"qishui" });
  x.repo.save("promptTemplates",{id:promptTemplateId,name:"测试创作",revision:1,content:"测试"});
  x.repo.save("accountLocalArtists",{...x.style,promptTemplateId,defaults:{...x.style.defaults,voice:"instrumental"}});
  const input = x.draft(), node="music:qishui_studio";
  input.outputs.music=true;
  const target = {platform:"netease",accountId:x.accountId,artistId:x.artistId};
  delete input.workflow.publications[0].neteaseUploadDirectory;
  Object.assign(input.workflow,{accountId:generator,platform:"qishui",
    graph:{nodes:[node,"publish:netease"],edges:[{from:node,to:"publish:netease"}]},
    qishuiStudio:{creationMode:"inspiration",inspiration:"测试",lyrics:"",style:"",titleA:"甲",titleB:"乙",publication:target}});
  const plan=x.save(input);
  assert.equal(plan.outputs.cover,false);
  assert.equal(plan.workflow.qishuiStudio.coverImage,undefined);
  const run=x.center.run({id:plan.id,expectedRevision:plan.revision,summaryHash:x.center.preview({id:plan.id}).summaryHash,
    requestId:randomUUID(),source:"manual",confirmGeneration:true,confirmPublication:true});
  assert.deepEqual(x.action("list"),[]);
  const store = new CenterStore(x.repo), filter={field:"runId",values:[run.id]};
  const item=store.all("item",filter)[0];
  const jobId=randomUUID();
  const trackFiles = ["A","B"].map(variant=>({file:path.join(project,variant,variant+".wav"),sha256:"0".repeat(64)}));
  for (const [i,variant] of ["A","B"].entries()) {
    x.repo.save("settings",{id:neteaseExportKey(generator,jobId,variant),value:{target,files:[trackFiles[i]]}});
  }
  const now=x.studio.now().toISOString();
  store.put("stage",{id:randomUUID(),runId:run.id,itemId:item.id,stage:"music_submit",ordinal:1,
    externalTaskId:jobId,state:"succeeded",requestHash:"test",idempotencyKey:randomUUID(),createdAt:now,updatedAt:now});
  x.center.refreshPublication(run.id);
  assert.equal(store.get("run",run.id).state,"waiting");
  assert.deepEqual(x.action("list")[0]?.generatedFiles,trackFiles);
  const worker=x.publisher(async ()=>({state:"done",message:"提交成功",batch:1,batches:1,total:2,completed:2}));
  await worker.pump();
  syncWorkflowPublications(x.studio);
  assert.equal(store.get("run",run.id).state,"completed");
});

test("停止计划即撤销后续操作，迟到回执不会覆盖停止状态",async t=>{
  const x=fixture(t);
  const {id:runId} = x.run(x.save(),true);
  const stopped=[];
  const worker=x.publisher(async ()=>({state:"running",message:"准备中",batch:1,batches:1,total:1,completed:0}),
    id=>stopped.push(id));
  await worker.pump();
  x.center.stop({runId});
  assert.equal(x.action("active",{runId}),false);
  await worker.pump();
  assert.deepEqual(stopped,[runId]);
  x.action("record",{runId,state:"completed",total:1,completed:1,batches:1,batch:1,detail:"迟到回执"});
  assert.equal(x.center.list().runs.find(r=>r.id===runId).stopRequested,true);
});

test("本轮目录与模板中的 A、B 名称一致",t=>{
  const x=fixture(t);
  const build=path.resolve(project,"..",path.basename(project)+"-build");
  fs.mkdirSync(build,{recursive:true});
  const root=fs.mkdtempSync(path.join(build,"netease-archive-"));
  t.after(()=>{ if(path.dirname(fs.realpathSync(root))===fs.realpathSync(build)) fs.rmSync(root,{recursive:true}); });
  setDownloadDirectory(x.repo,{expectedRevision:0,root});
  const folders=preparePlanDownloads(x.repo,x.save());
  assert.deepEqual(folders.map(row=>[row.audioVersion,...row.parents,row.name]),[
    ["A","网易云音乐","测试","测试模板","甲"],["B","网易云音乐","测试","测试模板","乙"]]);
});

test("缺少回执或无效完成数均不可完成，失败后允许新请求", async t=>{
  const x=fixture(t);
  const plan=x.save();
  const run=x.run(plan,true);
  const forged={runId:run.id,state:"completed",completed:1,total:1,batch:1,batches:1,detail:"模拟"};
  assert.throws(()=>x.action("record",forged),/NETEASE_ALBUM_WAIT/);
  const partial=x.publisher(async ()=>({state:"done",message:"缺回执",total:2,completed:1,batch:1,batches:1}));
  await partial.pump();
  const current = x.center.list().runs.find(r=>r.id===run.id);
  assert.equal(current.state,"failed");
  const next = x.run(plan,true);
  assert.notEqual(next.id,run.id);
  assert.equal(x.action("list")[0].interrupted,false);
});
