import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { Repository } from './src/core/database';
    export { PlanCenterService } from './src/core/plan-center';
    export { resolveMiguPublishScope, saveMiguTemplate } from './src/core/migu-templates';
    export { setDownloadDirectory } from './src/core/download-archive';
    export { callPublicationTasks, tickPublicationTasks } from './src/core/publication-task-integration';
    export { planFanqieDirectoryAction } from './src/core/plan-fanqie-directory';
    export { planMiguDirectoryAction } from './src/core/plan-migu-directory';
    export { MiguPublication } from './src/main/migu/publication';
    export { createPlanMiguDirectoryPublisher } from './src/main/migu/plan-directory-publisher';
    export { workflowNodesCatalog } from './src/shared/platform-directory';
    export { canConnectPlanWorkflowNodes } from './src/shared/plan-workflow-graph';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), project,
);
const { Repository, PlanCenterService, resolveMiguPublishScope, saveMiguTemplate, setDownloadDirectory, callPublicationTasks, tickPublicationTasks,
  MiguPublication, createPlanMiguDirectoryPublisher,
  planFanqieDirectoryAction, planMiguDirectoryAction, workflowNodesCatalog, canConnectPlanWorkflowNodes } = mod.exports;

function fixture(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  let time = Date.parse("2026-12-03T10:00:00Z");
  const now = () => new Date(time);
  const center = new PlanCenterService(repo, { now });
  const studio = { repo, now, mode: "production", planCenterService: () => center };
  const miguId = randomUUID(), otherMiguId = randomUUID(), fanqieId = randomUUID(), promptTemplateId = randomUUID();
  for (const id of [miguId, otherMiguId]) repo.save("accounts", { id, name: id, provider: "migu" });
  repo.save("accounts", { id: fanqieId, name: "番茄账号", provider: "fanqie" });
  repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "测试引擎" });
  const template = saveMiguTemplate(repo, { accountId: miguId, name: "测试发布模板", promptTemplateId,
    language: "中文", instrumental: false, genres: ["国风"], copyrightScope: "全球",
    creatorDeclaration: "AI工具原创生成", aName: "首版", bName: "次版" });
  const draft = (platform = "migu", accountId = miguId, miguTemplateId = template.id) => ({
    id: randomUUID(), title: `独立发布 · ${platform}`, artistId: "", count: 1,
    material: { source: "workflow" }, schedule: { kind: "daily", localTime: "09:00" },
    outputs: { lyrics: false, music: false, cover: false }, text: {}, music: { route: "manual" },
    workflow: { accountId, platform, graph: { nodes: [`publish:${platform}`], edges: [] }, mode: "musician",
      inspiration: "", maxRewrites: 0, publications: [{ platform, accountId, ...(platform === "migu" && { miguTemplateId }) }] },
  });
  const save = (plan = draft()) => center.save({ plan, expectedRevision: null });
  const startInput = plan => ({ id: plan.id, expectedRevision: plan.revision,
    summaryHash: center.preview({ id: plan.id }).summaryHash, requestId: randomUUID(), source: "manual" });
  const tasks = (name, input) => callPublicationTasks(studio, `publicationTasks.${name}`, input);
  const migu = (action, input) => planMiguDirectoryAction(studio, action, input);
  const tick = (elapsed = 1000) => { time += elapsed; tickPublicationTasks(studio); };
  return { repo, studio, center, miguId, otherMiguId, fanqieId, template, draft, save, startInput, tasks, migu, tick };
}

test("a Migu directory plan saves without an artist, starts with publish confirmation, and stays out of the Fanqie queue", t => {
  const x = fixture(t);
  const plan = x.save();
  assert.equal(plan.artistId, "");
  assert.equal(plan.workflow.publications[0].miguTemplateId, x.template.id);
  assert.equal(workflowNodesCatalog.find(node => node.id === "publish:migu")?.available, true);
  assert.equal(canConnectPlanWorkflowNodes([], "creation", "publish:migu"), true);
  assert.equal(canConnectPlanWorkflowNodes([], "music:suno_cn", "publish:migu"), true);
  assert.equal(canConnectPlanWorkflowNodes([], "lyrics", "publish:migu"), false);
  assert.throws(() => x.center.run(x.startInput(plan)), /WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED/);
  const run = x.center.run({ ...x.startInput(plan), confirmPublication: true });
  assert.equal(run.snapshot.authorization.publish, true);
  assert.equal(run.snapshot.authorization.music, false);
  assert.deepEqual(x.center.list().items, []);
  assert.deepEqual(planFanqieDirectoryAction(x.studio, "list", {}), []);
  assert.deepEqual(x.migu("list", {}), [{ id: run.id, accountId: x.miguId, templateId: x.template.id }]);
  assert.ok(x.tasks("plans").some(row => row.id === plan.id && row.publishes && row.miguDirectory));
});

test("validates the plan batch limit and freezes it in the active Migu run", t => {
  const x = fixture(t);
  for (const invalid of [0, 11, 2.5, "2"]) {
    const draft = x.draft();
    draft.workflow.publications[0].miguBatchLimit = invalid;
    assert.throws(() => x.save(draft));
  }
  const fanqie = x.draft("fanqie", x.fanqieId);
  fanqie.workflow.publications[0].miguBatchLimit = 2;
  assert.throws(() => x.save(fanqie));

  const draft = x.draft();
  draft.workflow.publications[0].miguBatchLimit = 2;
  const plan = x.save(draft);
  assert.equal(x.center.read({ id: plan.id }).workflow.publications[0].miguBatchLimit, 2);
  const run = x.center.run({ ...x.startInput(plan), confirmPublication: true });
  assert.equal(run.snapshot.workflow.publications[0].miguBatchLimit, 2);
  assert.equal(x.migu("list", {})[0].batchLimit, 2);
  assert.throws(() => x.migu("record", {
    runId: run.id, state: "completed", publishedCount: 2, failedCount: 1,
  }), /MIGU_PLAN_BATCH_LIMIT_EXCEEDED/u);
  assert.equal(x.migu("active", { runId: run.id }), true);
});

test("previously stored Migu nodes remain readable and require a matching template before saving", t => {
  const x = fixture(t);
  const legacy = x.draft();
  legacy.artistId = randomUUID();
  legacy.outputs.music = true;
  legacy.outputs.cover = true;
  legacy.workflow.graph = { nodes: ["lyrics", "creation", "publish:migu"], edges: [
    { from: "lyrics", to: "creation" }, { from: "creation", to: "publish:migu" },
  ] };
  legacy.workflow.publications = [{ platform: "migu", accountId: x.miguId }];
  legacy.routing = { text: { source: "default" }, music: { source: "default" }, image: { source: "default" } };
  x.repo.save("settings", { id: `plan-center:plan:${legacy.id}`, value: legacy });
  assert.equal(x.center.list().plans[0].id, legacy.id);
  assert.ok(x.tasks("plans").some(plan => plan.id === legacy.id));
  assert.throws(() => x.center.save({ plan: legacy, expectedRevision: 1 }), /MIGU_TEMPLATE_REQUIRED/);
});

test("a Migu plan validates the account's template and ignores late results after stop", t => {
  const x = fixture(t);
  assert.throws(() => x.save(x.draft("migu", x.otherMiguId)), /MIGU_TEMPLATE_REQUIRED/);
  assert.throws(() => x.save(x.draft("migu", x.fanqieId)), /MIGU_ACCOUNT_REQUIRED/);
  const plan = x.save(), fanqie = x.save(x.draft("fanqie", x.fanqieId));
  const start = plan => x.center.run({ ...x.startInput(plan), confirmPublication: true });
  const miguRun = start(plan), fanqieRun = start(fanqie);
  assert.deepEqual(x.migu("list", {}).map(run => run.id), [miguRun.id]);
  assert.deepEqual(planFanqieDirectoryAction(x.studio, "list", {}).map(run => run.id), [fanqieRun.id]);
  assert.equal(x.migu("active", { runId: fanqieRun.id }), false);
  assert.throws(() => x.migu("record", { runId: fanqieRun.id, state: "completed" }), /MIGU_PLAN_SCOPE_CHANGED/);

  x.center.stop({ runId: miguRun.id });
  assert.equal(x.migu("active", { runId: miguRun.id }), false);
  assert.deepEqual(x.migu("list", {}), []);
  const late = x.migu("record", { runId: miguRun.id, state: "blocked", reason: "MIGU_OUTCOME_UNKNOWN",
    detail: "停止后请核对官网投稿", publishedCount: 1 });
  assert.equal(late.state, "stopped");
  assert.equal(late.reason, "MIGU_OUTCOME_UNKNOWN");
  assert.equal(late.miguPublication.publishedCount, 1);
  assert.equal(x.migu("active", { runId: miguRun.id }), false);
});

test("a timed task starts Migu plans in sequence and advances after an uncertain batch", t => {
  const x = fixture(t);
  const first = x.save(), second = x.save(), third = x.save(x.draft("fanqie", x.fanqieId));
  const task = x.tasks("save", { task: { id: randomUUID(), title: "定时发布", consent: true,
    execution: { kind: "scheduled", unit: "day", localTime: "18:01" },
    steps: [{ kind: "plans", planIds: [first.id, second.id, third.id] }] }, expectedRevision: null });
  const history = () => x.tasks("history", { id: task.id })[0];
  x.tick(60_000);
  assert.equal(history().source, "scheduled");
  for (let pass = 0; !history().linked.length && pass < 3; pass++) x.tick();
  const [firstRun] = x.migu("list", {});
  assert.equal(history().linked[0].planId, first.id);
  assert.equal(history().linked.length, 1);
  assert.equal(firstRun.id, history().linked[0].id);
  x.migu("record", { runId: firstRun.id, state: "waiting", reason: "MIGU_WAITING_ACCOUNT" });
  x.tick();
  assert.equal(history().linked.length, 1);
  const screenshot = { id: randomUUID(), step: "reconciling" };
  const blocked = x.migu("record", { runId: firstRun.id, state: "blocked", reason: "MIGU_OUTCOME_UNKNOWN",
    detail: "请核对本批投稿", publishedCount: 1, failedCount: 0, diagnosticsPath: path.resolve("fixture", "trace.jsonl"), screenshot });
  assert.equal(blocked.miguPublication.publishedCount, 1);
  assert.deepEqual(blocked.miguPublication.screenshot, screenshot);
  assert.equal(x.migu("active", { runId: firstRun.id }), false);
  x.tick();
  x.tick();
  assert.equal(history().planFailures[0].planId, first.id);
  assert.equal(history().planFailures[0].reason, "请核对本批投稿");
  const [secondRun] = x.migu("list", {});
  assert.equal(history().linked[1].planId, second.id);
  assert.equal(secondRun.id, history().linked[1].id);

  x.migu("record", { runId: secondRun.id, state: "completed", reason: "MIGU_DOWNLOADS_EMPTY",
    detail: "咪咕模板目录没有待发布的歌曲。", publishedCount: 0, failedCount: 0 });
  x.tick();
  const [fanqieRun] = planFanqieDirectoryAction(x.studio, "list", {});
  assert.equal(history().linked[2].planId, third.id);
  assert.equal(fanqieRun.id, history().linked[2].id);
  planFanqieDirectoryAction(x.studio, "record", { runId: fanqieRun.id, state: "completed" });
  x.tick();
  assert.equal(history().state, "partial");
  assert.ok(history().logs.some(log => log.kind === "plan" && log.detail.includes("咪咕发布") && log.detail.includes("本批投稿")));
});

test("stopping a task cancels its Migu plan without touching a different task", t => {
  const x = fixture(t);
  const createTask = () => {
    const first = x.save(), second = x.save();
    const task = x.tasks("save", { task: { id: randomUUID(), title: "咪咕任务", consent: true,
      execution: { kind: "manual" }, steps: [{ kind: "plans", planIds: [first.id, second.id] }] }, expectedRevision: null });
    const run = x.tasks("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
    return { task, child: run.linked[0] };
  };
  const first = createTask(), second = createTask();
  assert.deepEqual(new Set(x.migu("list", {}).map(run => run.id)), new Set([first.child.id, second.child.id]));
  const stopped = x.tasks("stop", { id: first.task.id });
  assert.equal(stopped.state, "stopped");
  x.tick();
  assert.deepEqual(x.migu("list", {}).map(run => run.id), [second.child.id]);
  assert.equal(x.tasks("history", { id: first.task.id })[0].linked.length, 1);
});

for (const manual of [false, true]) test(`a task's Migu plan publishes from ${manual ? "the saved upload directory" : "the template directory"}`, async t => {
  const x = fixture(t);
  const { id, revision, ...fields } = x.template;
  saveMiguTemplate(x.repo, { ...fields, templateId: id, expectedRevision: revision, batchLimit: 1 });
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "rainfall-migu-task-"));
  const downloadRoot = path.join(root, "downloads");
  fs.mkdirSync(downloadRoot);
  setDownloadDirectory(x.repo, { root: downloadRoot, expectedRevision: 0 });
  const album = path.join(downloadRoot, "咪咕音乐", x.miguId, x.template.name, x.template.aName);
  const directory = manual ? path.join(root, "手动 上传目录") : album;
  fs.mkdirSync(directory, { recursive: true });
  const remainingFiles = ["wav", "txt", "jpg"].map(extension => {
    fs.writeFileSync(path.join(directory, `灯下夜曲.${extension}`), "fixture " + extension);
    const remaining = (manual ? "灯下夜曲续篇结尾." : "灯下夜曲续篇.") + extension;
    fs.writeFileSync(path.join(directory, remaining), "second fixture " + extension);
    return remaining;
  });
  if (manual) {
    fs.mkdirSync(album, { recursive: true });
    for (const extension of ["wav", "txt", "jpg"]) fs.writeFileSync(path.join(album, `默认目录歌曲.${extension}`), "default " + extension);
  }
  const sibling = path.join(downloadRoot, "其他账号.wav");
  fs.writeFileSync(sibling, "fixture outside account");
  const batches = [];
  const publication = new MiguPublication({ stateDirectory: path.join(root, "migu-publication"),
    diagnosticsDirectory: path.join(root, "diagnostics"), resolveScope: async (selection, configured) =>
      resolveMiguPublishScope(x.repo, selection, configured),
    async openPortal({ songs, verifyLogin, onStep }) {
      batches.push(songs.map(({ title, audioPath }) => ({ title, audioPath })));
      verifyLogin("migu-task-fixture-account");
      await onStep("uploading-audio");
      await onStep("submitting");
      return { publishedTitles: songs.map(song => song.title), failedTitles: [] };
    },
  });
  t.after(async () => {
    await publication.close();
    const resolved = fs.realpathSync.native(root);
    if (path.dirname(resolved) === temp) fs.rmSync(resolved, { recursive: true, force: true });
  });
  const publisher = createPlanMiguDirectoryPublisher({ publication, available: () => true, generation: () => 1,
    async rpc(method, input) {
      assert.ok(method.startsWith("internal.planMiguDirectory."));
      return { ok: true, value: x.migu(method.slice("internal.planMiguDirectory.".length), input) };
    },
  });
  const draft = x.draft();
  if (manual) draft.workflow.publications[0].miguUploadDirectory = `  "${directory}"  `;
  if (manual) draft.workflow.publications[0].miguBatchLimit = 2;
  const plan = x.save(draft);
  assert.equal(x.center.read({ id: plan.id }).workflow.publications[0].miguUploadDirectory, manual ? directory : undefined);
  const task = x.tasks("save", { task: { id: randomUUID(), title: "发布夜曲", consent: true, execution: { kind: "manual" },
    steps: [{ kind: "plans", planIds: [plan.id] }] }, expectedRevision: null });
  x.tasks("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  if (manual) {
    const batch = x.migu("list", {})[0];
    assert.equal(batch.directory, directory);
    assert.equal(batch.batchLimit, 2);
    x.center.save({ expectedRevision: plan.revision, plan: { ...plan, workflow: { ...plan.workflow,
      publications: [{ ...plan.workflow.publications[0], miguUploadDirectory: undefined, miguBatchLimit: 1 }],
    } } });
  }
  // Add material after saving and starting the task. The runner must scan now.
  if (manual) {
    for (const extension of ["wav", "txt", "jpg"]) {
      fs.writeFileSync(path.join(directory, "灯下夜曲续篇." + extension), "new fixture " + extension);
    }
  }
  const history = () => x.tasks("history", { id: task.id })[0];
  for (let pass = 0; history().state !== "completed" && pass < 100; pass++) {
    await publisher.pump();
    await delay(10);
    x.tick();
  }
  const result = x.center.list().runs[0];
  assert.equal(result.state, "completed");
  assert.equal(history().state, "completed");
  assert.equal(result.miguPublication.publishedCount, manual ? 2 : 1);
  assert.equal(result.miguPublication.failedCount, 0);
  assert.ok(fs.existsSync(result.miguPublication.diagnosticsPath));
  const expected = manual ? ["灯下夜曲", "灯下夜曲续篇"] : ["灯下夜曲"];
  assert.deepEqual(batches, [expected.map(title => ({ title, audioPath: path.join(directory, title + ".wav") }))]);
  assert.deepEqual(fs.readdirSync(directory).sort(), remainingFiles.sort());
  if (manual) assert.ok(fs.existsSync(path.join(album, "默认目录歌曲.wav")));
  assert.ok(fs.existsSync(sibling));
});
