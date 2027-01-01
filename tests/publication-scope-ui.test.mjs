import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {scrollWithPinnedClose} from './fixtures/pinned-close.mjs';
const {outputFiles}=await build({entryPoints:['tests/fixtures/publication-scope-ui.tsx'],outdir:'build',platform:'browser',bundle:true,write:false});
let browser;
test.before(async()=>{browser=await launchHeadlessChromium(chromium, {args:['--disable-background-networking','--no-first-run','--no-sandbox']});});
test.after(async()=>browser?.close());
async function fixture(t){
 const page=await browser.newPage();t.after(()=>page.close());const network=[];
 await page.route('**/*',route=>{network.push(route.request().url());return route.abort();});
 await page.setContent('<meta charset="utf-8"><div id="root"></div>');
 await page.addStyleTag({content:outputFiles.find(file=>file.path.endsWith('.css')).text});
 await page.addScriptTag({content:outputFiles.find(file=>file.path.endsWith('.js')).text});
 await page.waitForFunction(()=>!!window.ui?.setTask);return {page,network};
}
const button=(page,index)=>page.locator('.simple-request').locator('button').nth(index);
test('scoped preparation inspect/register sends exact task+account, lists stay legacy and switching task clears consent',async t=>{
 const {page,network}=await fixture(t);await page.getByTestId('tme-ai-prepare-compact').locator('button').first().click();
 const ids=await page.evaluate(()=>window.ui);const inspect=ids.calls.find(c=>c.action==='inspect');assert.deepEqual(inspect.input,{workId:ids.workId,publicationTaskId:ids.taskA,accountId:ids.accountA});assert.deepEqual(ids.calls.find(c=>c.action==='list').input,{});
 const checks=page.locator('.simple-request input[type=checkbox]');await checks.first().check();const authorize=page.locator('.simple-request button.primary');assert.equal(await authorize.isEnabled(),true);await authorize.click();
 const registered=await page.evaluate(()=>window.ui.calls.find(c=>c.action==='register').input);assert.equal(registered.publicationTaskId,ids.taskA);assert.equal(registered.accountId,ids.accountA);assert.equal(registered.authorizationNonce,'00000000-0000-4000-8000-000000000090');
 await page.evaluate(()=>window.ui.setTask(window.ui.taskB));await page.waitForFunction(()=>document.querySelector('[data-pipeline-id]')?.getAttribute('data-pipeline-id')===window.ui.taskB);assert.equal(await checks.first().isChecked(),false);assert.equal(await checks.first().isDisabled(),true);assert.deepEqual(network,[]);
});
test('submission preflight/status/submit stay scoped and switching task clears reviewed terms and rights',async t=>{
 const {page,network}=await fixture(t);await page.evaluate(()=>window.ui.setKind('submission'));await page.locator('.simple-request select').waitFor();await page.locator('.simple-request .button-row').first().locator('button').first().click();
 const ids=await page.evaluate(()=>window.ui);assert.deepEqual(ids.calls.find(c=>c.action==='preflight').input,{workId:ids.workId,publicationTaskId:ids.taskA,accountId:ids.accountA});assert.ok(!(await page.locator('.simple-request').innerText()).includes('Foreign terms'));
 await page.locator('.simple-request input[type=checkbox]').nth(0).check();await page.locator('.simple-request input[type=checkbox]').nth(1).check();assert.equal(await page.locator('.simple-request .button-row').last().locator('button').first().isEnabled(),true);
 await page.evaluate(()=>window.ui.setTask(window.ui.taskB));await page.waitForFunction(()=>document.querySelector('[data-pipeline-id]')?.getAttribute('data-pipeline-id')===window.ui.taskB);assert.equal(await page.locator('.simple-request input[type=checkbox]').count(),0);assert.ok(!(await page.locator('.simple-request').innerText()).includes('Terms for task A'));
 await page.locator('.simple-request .button-row').first().locator('button').nth(1).click();const status=await page.evaluate(()=>window.ui.calls.find(c=>c.action==='status').input);assert.equal(status.publicationTaskId,ids.taskB);assert.equal(status.accountId,ids.accountB);
 await page.locator('.simple-request input[type=checkbox]').nth(0).check();await page.locator('.simple-request input[type=checkbox]').nth(1).check();await page.locator('.simple-request .button-row').last().locator('button').first().click();const sent=await page.evaluate(()=>window.ui.calls.find(c=>c.action==='authorizeAndSubmit').input);assert.equal(sent.id,'submission-b');assert.equal(sent.publicationTaskId,ids.taskB);assert.equal(sent.accountId,ids.accountB);assert.equal(sent.workId,ids.workId);assert.deepEqual(network,[]);
});
test('late inspection from an unmounted task cannot authorize another account',async t=>{
 const {page,network}=await fixture(t);await page.evaluate(()=>window.ui.deferInspect=true);await page.getByTestId('tme-ai-prepare-compact').locator('button').first().click();await page.waitForFunction(()=>!!window.ui.resolveInspect);
 await page.evaluate(()=>window.ui.setTask(window.ui.taskB));await page.waitForFunction(()=>document.querySelector('[data-pipeline-id]')?.getAttribute('data-pipeline-id')===window.ui.taskB);await page.evaluate(()=>window.ui.resolveInspect());
 assert.equal(await page.getByTestId('tme-ai-prepare-compact').locator('input[type=checkbox]').first().isChecked(),false);assert.equal(await page.getByTestId('tme-ai-prepare-compact').locator('input[type=checkbox]').first().isDisabled(),true);assert.deepEqual(network,[]);
});
test('desktop and browser publish centers show the task list and history without the platform records panel',async t=>{
 const {page,network}=await fixture(t);
 for(const kind of ['center','center-browser']){
  await page.evaluate(value=>window.ui.setKind(value),kind);
  const center=page.getByTestId(`publish-${kind}`);
  const tasks=center.getByRole('region',{name:'任务列表',exact:true});
  const row=tasks.getByRole('row',{name:/已保存的发布任务/});
  await row.waitFor();
  assert.equal(await center.getByText('平台处理与投稿记录',{exact:true}).count(),0);
  assert.equal(await center.getByText('番茄音乐 · 测试番茄账号',{exact:true}).count(),0);
  await center.getByRole('button',{name:'＋ 新建任务',exact:true}).click();
  const editor=center.getByRole('dialog',{name:'新建任务',exact:true});
  await editor.getByRole('textbox',{name:'任务名称',exact:true}).waitFor();
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await row.getByRole('button',{name:'记录',exact:true}).click();
  const history=center.getByRole('dialog',{name:'执行记录',exact:true});
  await history.getByText('测试投稿已记录',{exact:true}).waitFor();
  assert.equal(await history.getByRole('button',{name:'查看平台处理',exact:true}).count(),0);
  await history.getByRole('button',{name:'关闭',exact:true}).click();
 }
 assert.deepEqual(network,[]);
});
test('task status filtering uses exact server totals and ignores a delayed previous filter',async t=>{
 const {page,network}=await fixture(t);
 page.setDefaultTimeout(3500);
 const calls=()=>page.evaluate(()=>window.ui.calls.filter(call=>call.kind==='task-status').map(call=>call.input));
 for(const kind of ['center','center-browser']){
  await page.evaluate(value=>{window.ui.calls=[];window.ui.statusFixture=true;window.ui.setKind(value);},kind);
  const tasks=page.getByRole('region',{name:'任务列表',exact:true});
  const filter=tasks.getByRole('combobox');
  const pagination=tasks.getByRole('navigation',{name:'任务列表分页'});
  await tasks.getByText('55 项任务',{exact:true}).waitFor();
  await filter.selectOption({label:'已完成'});
  await pagination.getByText('第 1/2 页 · 共 53 条',{exact:true}).waitFor();
  assert.equal(await tasks.locator('tbody > tr.publication-task-row').count(),50);
  await pagination.getByRole('button',{name:'下一页',exact:true}).click();
  await pagination.getByText('第 2/2 页 · 共 53 条',{exact:true}).waitFor();
  assert.equal(await tasks.locator('tbody > tr.publication-task-row').count(),3);
  assert.equal(await pagination.getByRole('button',{name:'下一页',exact:true}).isDisabled(),true);
  assert.ok((await calls()).some(input=>input.status==='completed'&&input.page===2&&input.pageSize===50));

  await page.evaluate(()=>{delete window.ui.resolveStatus;window.ui.deferStatus='failed';});
  await filter.selectOption({label:'失败'});
  await page.waitForFunction(()=>typeof window.ui.resolveStatus==='function',null,{timeout:1500});
  await filter.selectOption({label:'等待计划'});
  const active=tasks.getByRole('row',{name:/已保存的发布任务/});
  await active.getByText('等待计划',{exact:true}).waitFor();
  const waiting=(await calls()).filter(input=>input.status==='waiting');
  assert.deepEqual(waiting[0],{query:'',status:'waiting',page:1,pageSize:50,includePlanProgress:true});
  assert.deepEqual((await calls()).find(input=>input.status==='failed'),{query:'',status:'failed',page:1,pageSize:50,includePlanProgress:true});
  await page.evaluate(async()=>{
   window.ui.resolveStatus();
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await tasks.getByText('1 项任务',{exact:true}).count(),1);
  assert.equal(await active.count(),1);
  assert.equal(await tasks.getByText('失败筛选专用任务',{exact:true}).count(),0);
  assert.equal(await pagination.count(),0);
  await tasks.getByRole('searchbox').fill('不存在的测试名称');
  await tasks.getByText('没有符合条件的任务',{exact:true}).waitFor();
  assert.deepEqual((await calls()).at(-1),{query:'不存在的测试名称',status:'waiting',page:1,pageSize:50,includePlanProgress:true});
 }
 assert.deepEqual(network,[]);
});
test('task status history opens the active older execution selected by the task list',async t=>{
 const {page,network}=await fixture(t);
 page.setDefaultTimeout(3500);
 await page.clock.install();
 for(const kind of ['center','center-browser']){
  await page.evaluate(value=>{window.ui.calls=[];window.ui.statusFixture=true;window.ui.setKind(value);},kind);
  const tasks=page.getByRole('region',{name:'任务列表',exact:true});
  const filter=tasks.getByRole('combobox');
  await filter.selectOption({label:'等待计划'});
  const active=tasks.getByRole('row',{name:/已保存的发布任务/});
  await active.getByText('等待计划',{exact:true}).waitFor();
  assert.equal(await active.getByRole('button',{name:'停止',exact:true}).isEnabled(),true);
  await active.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const progress=tasks.getByRole('region',{name:'已保存的发布任务的关联计划',exact:true});
  await progress.getByText('沿用已有执行',{exact:true}).waitFor();
  const expected=await page.evaluate(()=>({runId:window.ui.activeStatusTaskRunId,startedAt:window.ui.activeStatusStartedAt,planRunId:window.ui.activeStatusPlanRunId}));
  assert.equal(await progress.locator('time').first().getAttribute('datetime'),expected.startedAt);
  if(kind==='center'){
   await progress.getByRole('button',{name:'查看执行',exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>window.ui.navigation),['plans',expected.planRunId]);
  }
  await active.getByRole('button',{name:'记录',exact:true}).click();
  const history=page.getByRole('dialog',{name:'执行记录',exact:true});
  await page.waitForFunction(()=>window.ui.calls.some(call=>call.method==='publicationTasks.timelinePage'),null,{timeout:1500});
  const first=await page.evaluate(()=>window.ui.calls.find(call=>call.method==='publicationTasks.timelinePage').input);
  assert.equal(first.runId,expected.runId,'execution history should start with the list-selected run');
  await history.getByText(expected.runId+' 日志 001',{exact:true}).waitFor();
  const historyPages=history.getByRole('navigation',{name:'执行记录分页'});
  assert.equal(await historyPages.getByText('第 2/2 页 · 共 24 条',{exact:true}).count(),1);
  assert.equal(await history.locator('details[open]').count(),1);
  assert.match(await history.locator('details[open] summary').innerText(),/等待计划/);
  await page.clock.fastForward(4200);
  await page.waitForFunction(id=>window.ui.calls.filter(call=>call.method==='publicationTasks.timelinePage'&&call.input.runId===id).length>=2,
   expected.runId,{timeout:1500});
  await historyPages.getByRole('button',{name:'上一页',exact:true}).click();
  await historyPages.getByText('第 1/2 页 · 共 24 条',{exact:true}).waitFor();
  assert.equal((await page.evaluate(()=>window.ui.calls.filter(call=>call.method==='publicationTasks.historyPage').at(-1).input)).anchorRunId,undefined);
  await history.getByRole('button',{name:'关闭',exact:true}).click();
 }
 assert.deepEqual(network,[]);
});
test('expanding a task shows ten real states and fetches stages only for the opened plan',async t=>{
 const {page,network}=await fixture(t);
 for(const kind of ['center','center-browser']){
  await page.evaluate(value=>{
   window.ui.calls=[];window.ui.summaryFixture=true;delete window.ui.resolveSummaryStages;
   window.ui.setKind(value);
  },kind);
  const task=page.getByRole('button',{name:'已保存的发布任务',exact:true});
  await task.click();
  const cards=page.getByRole('region',{name:'已保存的发布任务的关联计划',exact:true});
  assert.equal(await cards.locator('article[data-state=completed]').count(),9);
  assert.equal(await cards.locator('article[data-state=failed]').count(),1);
  assert.equal(await cards.getByText('未执行',{exact:true}).count(),0);
  const calls=()=>page.evaluate(()=>window.ui.calls);
  assert.equal((await calls()).filter(row=>row.method==='publicationTasks.progress').length,0);
  assert.equal((await calls()).find(row=>row.method==='publicationTasks.page')?.input.includePlanProgress,true);
  await cards.locator('article[data-state=failed]').getByText('阶段明细',{exact:true}).click();
  await page.waitForFunction(()=>typeof window.ui.resolveSummaryStages==='function');
  const detailRequests=(await calls()).filter(row=>row.method==='publicationTasks.progress');
  assert.equal(detailRequests.length,1);
  assert.equal(detailRequests[0].input.planId,await page.evaluate(()=>window.ui.planOptions[0].id));
  await page.evaluate(()=>window.ui.resolveSummaryStages());
  await cards.getByText('单计划阶段记录',{exact:true}).waitFor();
 }
 assert.deepEqual(network,[]);
});
test('task center identifies the Qishui publication receipt timeout on desktop and browser',async t=>{
 for(const kind of ['center','center-browser']){
  const {page,network}=await fixture(t);
  await page.evaluate(value=>{window.ui.summaryFixture=true;window.ui.reviewTimeout=true;window.ui.setKind(value);},kind);
  await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const card=page.locator('.publication-plan-card[data-state=failed]');
  await card.getByText(/审核回执待核对/).waitFor({timeout:5000});
  await card.getByText('阶段明细',{exact:true}).click();
  await card.getByText('汽水音乐发布',{exact:true}).waitFor({timeout:5000});
  assert.doesNotMatch(await card.innerText(),/提交音乐生成|核对原供应商任务/u);
  assert.equal((await page.evaluate(()=>window.ui.calls)).some(row=>row.method==='planCenter.retry'),false);
  assert.deepEqual(network,[]);
 }
});
test('task center exposes the original Qishui conversation without retrying generation',async t=>{
 for(const kind of ['center','center-browser']){
  const {page,network}=await fixture(t);
  await page.evaluate(value=>{window.ui.summaryFixture=true;window.ui.replyActionFailure=true;window.ui.setKind(value);},kind);
  await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const card=page.locator('.publication-plan-card[data-state=failed]');
  await card.getByText(/文案已送达 · 生成确认待处理/).waitFor();
  await card.getByText('阶段明细',{exact:true}).click();
  const address=card.getByRole('textbox',{name:'妙响原对话地址'});
  await address.waitFor();
  assert.equal(await address.inputValue(),'https://music.douyin.com/studio/agent?session_id=fixture-session');
  assert.equal(await address.getAttribute('readonly'),'');
  assert.equal((await page.evaluate(()=>window.ui.calls)).some(row=>row.method==='planCenter.retry'),false);
  assert.deepEqual(network,[]);
 }
});
test('task center only resumes the verified classic candidates on both desktop and browser',async t=>{
 for(const kind of ['center','center-browser']){
  const {page,network}=await fixture(t);
  await page.setViewportSize({width:kind==='center'?1280:420,height:725});
  await page.evaluate(value=>{window.ui.summaryFixture=true;window.ui.renameReview=true;window.ui.setKind(value);},kind);
  await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const card=page.locator('.publication-plan-card').first();
  await card.getByText('阶段明细',{exact:true}).click();
  const resume=card.getByRole('button',{name:'从原候选继续导出',exact:true});
  await resume.waitFor({timeout:5000});
  assert.equal(await resume.count(),1);
  assert.doesNotMatch(await card.innerText(),/结果未知|QISHUI_EXPORT|按服务计费/u);
  await resume.scrollIntoViewIfNeeded();
  const box=await resume.boundingBox();
  assert.ok(box && box.x>=0 && box.x+box.width<=page.viewportSize().width);
  await resume.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>!!window.ui.releaseResume);
  assert.equal(await card.getByRole('button',{name:/正在接续原任务/u}).isDisabled(),true);
  await page.evaluate(()=>window.ui.releaseResume());
  await card.getByText(/正在核对原候选并继续导出/u).first().waitFor({timeout:5000});
  assert.equal(await resume.count(),0);
  assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(row=>row.method==='planCenter.retry')),
   [{method:'planCenter.retry',input:{attemptId:'original-rename-attempt'}}]);
  assert.deepEqual(network,[]);
 }
});
test('task center keeps the original attempt and shows a readable rejection on pair mismatch',async t=>{
 const {page,network}=await fixture(t);
 await page.evaluate(()=>{window.ui.summaryFixture=true;window.ui.renameReview=true;window.ui.resumeRejected=true;window.ui.setKind('center');});
 await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
 const card=page.locator('.publication-plan-card').first();
 await card.getByText('阶段明细',{exact:true}).click();
 const resume=card.getByRole('button',{name:'从原候选继续导出',exact:true});
 await resume.click({timeout:5000});
 await page.evaluate(()=>window.ui.releaseResume());
 await card.getByRole('alert').filter({hasText:'原批次'}).waitFor({timeout:5000});
 assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(row=>row.method==='planCenter.retry')),
  [{method:'planCenter.retry',input:{attemptId:'original-rename-attempt'}}]);
 assert.deepEqual(network,[]);
});
test('task center shows the two export states and resumes the original export attempt in both views',async t=>{
 for(const kind of ['center','center-browser']){
  const {page,network}=await fixture(t);
  await page.evaluate(value=>{window.ui.summaryFixture=true;window.ui.exportReview=true;window.ui.setKind(value);},kind);
  await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const card=page.locator('.publication-plan-card[data-state=blocked]');
  await card.getByText(/已生成，导出待核对/).waitFor();
  await card.getByText('阶段明细',{exact:true}).click();
  await card.getByText('A 版 已下载 · B 版 待导出',{exact:true}).waitFor();
  await card.getByRole('button',{name:'从原任务补导',exact:true}).click();
  await card.getByText('A 版 已下载 · B 版 导出回执待核对',{exact:true}).waitFor();
  assert.equal(await card.getByRole('button',{name:'从原任务补导',exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(row=>row.method==='planCenter.retry')),
   [{method:'planCenter.retry',input:{attemptId:'original-export-attempt'}}]);
  assert.deepEqual(network,[]);
 }
});
test('task center offers archive-only recovery when the source was rejected before any write',async t=>{
 for(const kind of ['center','center-browser']){
  const {page,network}=await fixture(t);
  await page.evaluate(value=>{window.ui.summaryFixture=true;window.ui.exportReview=true;window.ui.archiveSourceFailure=true;window.ui.setKind(value);},kind);
  await page.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const card=page.locator('.publication-plan-card[data-state=blocked]');
  await card.getByText('阶段明细',{exact:true}).click();
  await card.getByText('A 版 归档失败，可继续 · B 版 已下载',{exact:true}).waitFor();
  await card.getByRole('button',{name:'继续归档',exact:true}).click();
  await card.getByText('A 版 已下载 · B 版 导出回执待核对',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(row=>row.method==='planCenter.retry')),
   [{method:'planCenter.retry',input:{attemptId:'original-export-attempt'}}]);
  assert.deepEqual(network,[]);
 }
});
test('task status expansion refetches progress when the selected execution changes and ignores its old response',async t=>{
 const {page,network}=await fixture(t);
 page.setDefaultTimeout(3500);
 for(const kind of ['center','center-browser']){
  await page.evaluate(value=>{
   window.ui.calls=[];window.ui.statusFixture=true;window.ui.nextStatusRun=false;
   window.ui.deferStatusProgress=true;delete window.ui.resolveStatusProgress;
   window.ui.setKind(value);
  },kind);
  const tasks=page.getByRole('region',{name:'任务列表',exact:true});
  const active=tasks.getByRole('row',{name:/已保存的发布任务/});
  const progress=tasks.getByRole('region',{name:'已保存的发布任务的关联计划',exact:true});
  await active.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  await page.waitForFunction(()=>typeof window.ui.resolveStatusProgress==='function',null,{timeout:1500});
  await page.evaluate(()=>window.ui.nextStatusRun=true);
  await tasks.getByRole('combobox').selectOption('waiting');
  await active.getByText('新的活动执行',{exact:true}).waitFor();
  const expected=await page.evaluate(()=>({startedAt:window.ui.successorStatusStartedAt,runId:window.ui.successorStatusTaskRunId}));
  assert.equal(await progress.locator('time').first().getAttribute('datetime'),expected.startedAt);
  await page.waitForFunction(id=>window.ui.calls.some(call=>call.method==='publicationTasks.progress'&&call.selectedFixtureRun===id),
   expected.runId,{timeout:1500});
  await progress.getByText('新活动执行的计划',{exact:true}).waitFor();
  await page.evaluate(async()=>{
   window.ui.resolveStatusProgress();
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await progress.getByText('借用的活动计划',{exact:true}).count(),0);
  assert.equal(await progress.getByText('新活动执行的计划',{exact:true}).count(),1);
 }
 assert.deepEqual(network,[]);
});
test('Task Center pages execution history and loads only the expanded run',async t=>{
 const {page,network}=await fixture(t);
 await page.evaluate(()=>{window.ui.historyFixture=true;window.ui.setKind('center');});
 const row=page.getByRole('row',{name:/已保存的发布任务/});
 const historyButton=row.getByRole('button',{name:'记录',exact:true});
 const history=page.getByRole('dialog',{name:'执行记录',exact:true});
 const calls=()=>page.evaluate(()=>window.ui.calls.filter(call=>call.kind==='task-history'));
 await row.waitFor();
 assert.deepEqual(await calls(),[]);
 await historyButton.click();
 await page.waitForFunction(()=>window.ui.calls.some(call=>call.method==='publicationTasks.historyPage'),null,{timeout:1500});
 const timeline=history.locator('.publication-task-log > li');
 await history.getByText('run-a-001 日志 001',{exact:true}).waitFor();
 assert.equal(await timeline.count(),100);
 assert.equal(await timeline.last().locator('span').textContent(),'run-a-001 日志 100');
 assert.equal(await history.locator('summary').count(),20);
 assert.deepEqual((await calls()).map(({method,input})=>[method,input]),[
  ['publicationTasks.historyPage',{id:await page.evaluate(()=>window.ui.taskA),page:1,pageSize:20,anchorRunId:'run-a-001'}],
  ['publicationTasks.timelinePage',{id:await page.evaluate(()=>window.ui.taskA),runId:'run-a-001',page:1,pageSize:100}],
 ]);
 const viewport=page.viewportSize();
 await page.setViewportSize({width:360,height:400});
 await scrollWithPinnedClose(history.locator('summary').first(),history.getByRole('button',{name:'关闭',exact:true}));
 await page.setViewportSize(viewport);
 await history.getByRole('navigation',{name:'执行日志分页'}).getByRole('button',{name:'下一页'}).click();
 await history.getByText('run-a-001 日志 101',{exact:true}).waitFor();
 assert.equal(await timeline.count(),100);
 await history.getByRole('navigation',{name:'执行日志分页'}).getByRole('button',{name:'最新一页'}).click();
 await history.getByText('run-a-001 日志 201',{exact:true}).waitFor();
 assert.equal(await timeline.count(),5);
 await history.locator('summary').nth(1).click();
 await history.getByText('run-a-002 日志 001',{exact:true}).waitFor();
 assert.equal(await timeline.count(),1);
 await history.locator('summary').nth(1).press('Enter');
 assert.equal(await history.locator('details[open]').count(),0);
 assert.equal(await timeline.count(),0);
 await history.getByRole('navigation',{name:'执行记录分页'}).getByRole('button',{name:'下一页'}).click();
 await history.getByText('run-a-021 日志 001',{exact:true}).waitFor();
 assert.equal(await history.locator('summary').count(),4);
 assert.equal(await timeline.count(),1);
 assert.equal((await calls()).some(call=>call.method==='publicationTasks.history'),false);
 await page.keyboard.press('Escape');
 await history.waitFor({state:'hidden'});
 assert.equal(await historyButton.evaluate(button=>button===document.activeElement),true);
 assert.deepEqual(network,[]);
});
test('Task Center ignores closed history responses and retries only the failed timeline page',async t=>{
 const {page,network}=await fixture(t);
 await page.evaluate(()=>{window.ui.historyFixture=true;window.ui.deferTimelineRunId='run-a-001';window.ui.setKind('center-browser');});
 const history=page.getByRole('dialog',{name:'执行记录',exact:true});
 const openHistory=name=>page.getByRole('row',{name}).getByRole('button',{name:'记录',exact:true}).click();
 const reads=()=>page.evaluate(()=>window.ui.calls.filter(call=>call.kind==='task-history'));
 await openHistory(/已保存的发布任务/);
 await page.waitForFunction(()=>!!window.ui.resolveHistoryTimeline);
 await history.getByRole('button',{name:'关闭',exact:true}).click();
 await page.evaluate(()=>window.ui.failNextTimeline=true);
 await openHistory(/另一条发布任务/);
 await history.getByRole('button',{name:'重试',exact:true}).click();
 await history.getByText('run-b-001 日志 001',{exact:true}).waitFor();
 await page.evaluate(()=>window.ui.resolveHistoryTimeline());
 const count=await reads();
 assert.equal(count.filter(call=>call.method==='publicationTasks.historyPage').length,2);
 assert.equal(count.filter(call=>call.input.runId==='run-b-001').length,2);
 // A completed execution should remain readable through a full polling interval.
 await new Promise(resolve=>setTimeout(resolve,4200));
 assert.deepEqual(await reads(),count);
 assert.equal(await history.getByText('run-a-001 日志 001',{exact:true}).count(),0);
 assert.equal(await history.getByText('run-b-001 日志 001',{exact:true}).count(),1);
 assert.deepEqual(network,[]);
});
test('Task Center switches a linked plan and keeps selection when filtering by platform on both surfaces', async t => {
 const {page,network}=await fixture(t);
 for(const kind of ['center','center-browser']){
  await page.evaluate(kind=>{window.ui.updatedTask=undefined;window.ui.calls=[];window.ui.setKind(kind);},kind);
  const center=page.getByTestId(`publish-${kind}`);
  const row=center.getByRole('row',{name:/已保存的发布任务/});
  await row.getByRole('button',{name:'已保存的发布任务',exact:true}).click();
  const control=center.getByRole('switch',{name:'在本任务中运行 关联测试计划'});
  await control.waitFor();
  assert.equal(await control.getAttribute('aria-checked'),'true');
  await control.press('Space');
  await center.getByRole('switch',{name:'在本任务中运行 关联测试计划',checked:false}).waitFor();
  assert.equal(await row.getByRole('button',{name:'立即执行',exact:true}).isDisabled(),true);
  await control.click();
  await center.getByRole('switch',{name:'在本任务中运行 关联测试计划',checked:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(call=>call.method==='publicationTasks.togglePlan')
   .map(call=>[call.input.enabled,call.input.expectedRevision])),[[false,1],[true,2]]);
  await row.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByRole('button',{name:'选择关联计划',exact:true}).click();
  const picker=page.getByRole('dialog',{name:'选择关联计划',exact:true});
  const platform=picker.getByRole('combobox',{name:'发布平台',exact:true});
  await platform.selectOption('fanqie');
  await picker.getByRole('checkbox',{name:/合成选择 119/u}).check();
  assert.equal(await picker.getByRole('checkbox').count(),1);
  await platform.selectOption('qqmusic');
  await picker.getByRole('checkbox',{name:/合成选择 000/u}).waitFor();
  assert.deepEqual(await picker.locator('.publication-plan-order-row > span').evaluateAll(
   rows=>rows.map(row=>row.firstChild.textContent)),['关联测试计划','合成选择 119']);
  assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(call=>call.method==='publicationTasks.plansPage'&&call.input.platform)
   .map(call=>[call.input.platform,call.input.page])),[['fanqie',1],['qqmusic',1]]);
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('dialog',{name:'编辑任务',exact:true}).getByRole('button',{name:'取消',exact:true}).click();
 }
 assert.deepEqual(network,[]);
});
test('Task Center pages plan choices and preserves the confirmed cross-page execution order', async t => {
 const {page,network}=await fixture(t);
 const calls=()=>page.evaluate(()=>window.ui.calls.filter(call=>call.kind==='task-editor'));
 for(const kind of ['center','center-browser']){
  await page.evaluate(kind=>{window.ui.calls=[];window.ui.setKind(kind);},kind);
  const row=page.getByRole('row',{name:/已保存的发布任务/});
  await row.getByRole('button',{name:'编辑',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑任务',exact:true});
  const summary=editor.getByRole('list',{name:'计划执行顺序',exact:true});
  await summary.getByText('关联测试计划',{exact:true}).waitFor();
  const existingId=await page.evaluate(()=>window.ui.planOptions.at(-1).id);
  await page.waitForFunction(()=>window.ui.calls.some(call=>call.method==='publicationTasks.plansByIds'),null,{timeout:1500});
  assert.deepEqual((await calls()).map(({method,input})=>[method,input]),[['publicationTasks.plansByIds',{ids:[existingId]}]]);

  const pick=editor.getByRole('button',{name:'选择关联计划',exact:true});
  const picker=page.getByRole('dialog',{name:'选择关联计划',exact:true});
  const choices=picker.locator('.publication-plan-choices > li');
  const order=picker.locator('.publication-plan-order > li');
  const search=picker.getByRole('searchbox',{name:'搜索计划',exact:true});
  const choice=title=>picker.getByRole('checkbox',{name:new RegExp(title,'u')});
  const orderTitles=()=>order.locator('.publication-plan-order-row > span').evaluateAll(spans=>spans.map(span=>span.firstChild?.textContent));

  await page.evaluate(()=>window.ui.failNextPlanPage=true);
  await pick.click();
  await picker.getByRole('button',{name:'重试',exact:true}).click();
  await choice('合成选择 000').waitFor();
  assert.equal(await choices.count(),50);
  await choice('合成选择 000').check();
  await picker.getByRole('button',{name:'下一页',exact:true}).click();
  await choice('合成选择 050').check();
  assert.equal(await choices.count(),50);
  await search.fill('末页艺人');
  await choice('合成选择 119').check();
  assert.equal(await choices.count(),1);
  await picker.getByRole('button',{name:'上移 合成选择 119',exact:true}).click();
  assert.deepEqual(await orderTitles(),['关联测试计划','合成选择 000','合成选择 119','合成选择 050']);
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  assert.deepEqual(await summary.getByRole('listitem').allTextContents(),['关联测试计划']);
  assert.equal((await calls()).some(call=>call.method==='publicationTasks.save'),false);

  await pick.click();
  await choice('合成选择 000').check();
  await picker.getByRole('button',{name:'下一页',exact:true}).click();
  await choice('合成选择 050').check();
  await search.fill('末页艺人');
  await choice('合成选择 119').check();
  await picker.getByRole('button',{name:'上移 合成选择 119',exact:true}).click();
  await picker.getByRole('button',{name:'确认关联',exact:true}).click();
  assert.deepEqual(await summary.getByRole('listitem').allTextContents(),['关联测试计划','合成选择 000','合成选择 119','合成选择 050']);
  await editor.getByRole('checkbox',{name:/执行关联计划及其发布步骤/}).check();
  await editor.getByRole('button',{name:'保存任务',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  const selected=await page.evaluate(()=>[120,0,119,50].map(index=>window.ui.planOptions[index].id));
  const editorCalls=await calls();
  assert.deepEqual(editorCalls.find(call=>call.method==='publicationTasks.save').input.task.steps,[{kind:'plans',planIds:selected}]);
  assert.equal(editorCalls.some(call=>call.method==='publicationTasks.plans'),false);
  const requests=editorCalls.filter(call=>call.method==='publicationTasks.plansPage').map(call=>call.input);
  assert.ok(requests.every(input=>input.pageSize===50));
  assert.ok(requests.some(input=>input.page===2&&!input.query)&&requests.some(input=>input.page===1&&input.query==='末页艺人'));
 }
 assert.deepEqual(network,[]);
});
test('Task Center leaves an empty draft unloaded and can replace a deleted linked plan', async t => {
 const {page,network}=await fixture(t);
 await page.evaluate(()=>{window.ui.dropLinkedPlan=true;window.ui.setKind('center');});
 await page.getByRole('button',{name:'＋ 新建任务',exact:true}).click();
 const draft=page.getByRole('dialog',{name:'新建任务',exact:true});
 await draft.getByText('尚未选择计划',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.ui.calls.filter(call=>call.kind==='task-editor')),[]);
 await draft.getByRole('button',{name:'关闭',exact:true}).click();

 await page.getByRole('row',{name:/已保存的发布任务/}).getByRole('button',{name:'编辑',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'编辑任务',exact:true});
 await editor.getByText('不可用计划',{exact:true}).waitFor();
 await editor.getByRole('checkbox',{name:/执行关联计划及其发布步骤/}).check();
 assert.equal(await editor.getByRole('button',{name:'保存任务',exact:true}).isEnabled(),false);
 await editor.getByRole('button',{name:'选择关联计划',exact:true}).click();
 const picker=page.getByRole('dialog',{name:'选择关联计划',exact:true});
 await picker.getByRole('button',{name:'移除 不可用计划',exact:true}).click();
 await picker.getByRole('checkbox',{name:/合成选择 001/u}).check();
 await picker.getByRole('button',{name:'确认关联',exact:true}).click();
 await editor.getByText('合成选择 001',{exact:true}).waitFor();
 assert.equal(await editor.getByRole('checkbox',{name:/执行关联计划及其发布步骤/}).isChecked(),false);
 await editor.getByRole('checkbox',{name:/执行关联计划及其发布步骤/}).check();
 await editor.getByRole('button',{name:'保存任务',exact:true}).click();
 await editor.waitFor({state:'hidden'});
 const saved=await page.evaluate(()=>({steps:window.ui.calls.find(call=>call.method==='publicationTasks.save').input.task.steps,
  expectedId:window.ui.planOptions[1].id}));
 assert.deepEqual(saved.steps,[{kind:'plans',planIds:[saved.expectedId]}]);
 assert.deepEqual(network,[]);
});
test('the standalone preparation panel retains the legacy request format',async t=>{
 const {page,network}=await fixture(t);
 await page.evaluate(()=>window.ui.setLegacy(true));
 await page.waitForFunction(()=>document.querySelector('[data-pipeline-id="legacy-task"]'));
 await page.getByTestId('tme-ai-prepare-compact').locator('button').first().click();
 const {calls,workId}=await page.evaluate(()=>window.ui);
 assert.deepEqual(calls.filter(c=>c.action==='inspect').at(-1).input,{workId});
 assert.deepEqual(network,[]);
});
