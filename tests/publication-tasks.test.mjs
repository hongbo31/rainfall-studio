import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../scripts/performance/fixture-location.mjs";

const code = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { PublicationTaskService, latestPublicationOccurrence } from './src/core/publication-tasks';
  export { callPublicationTasks, tickPublicationTasks } from './src/core/publication-task-integration';
  export { executePlanCenter } from './src/core/plan-center-integration';
  export { PlanCenterService } from './src/core/plan-center';
  export { saveApiProfile } from './src/core/api-profiles';
  export { saveGenerationConfig } from './src/core/generation-config';
  export { saveMiguTemplate } from './src/core/migu-templates';
  export { CenterStore } from './src/core/plan-center/storage';
  export { planFanqieAction } from './src/core/plan-fanqie';
  export { planFanqieDirectoryAction } from './src/core/plan-fanqie-directory';
  export { planMiguDirectoryAction } from './src/core/plan-migu-directory';
  export { planQishuiStudioAction } from './src/core/plan-qishui-studio';
  export { saveQishuiStudioSettings } from './src/core/qishui-studio';
  export { createPlanFanqieDirectoryPublisher } from './src/main/fanqie/plan-directory-publisher';
  export { queuePublications } from './src/core/publication-queue';
  export { UnifiedPublicationService } from './src/core/unified-publication';
  export { startPublishWorkbench } from './src/main/publish-workbench';
  export { membershipAccountAction } from './src/core/membership-accounts';
  export { Studio } from './src/core/studio';
  export { createProductionFlowService } from './src/core/production-integration';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
compileFunction(code.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, PublicationTaskService, latestPublicationOccurrence, saveApiProfile, saveGenerationConfig } = mod.exports;

function fixture(t, planCount = 2) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const plans = Array.from({ length: planCount }, (_, index) => ({ id: randomUUID(), revision: 1, title: "计划 " + (index + 1) }));
  const runs = [], stopped = [], uploads = [];
  let time = new Date("2026-11-19T03:00:00Z");
  const ports = {
    now: () => time, plans: () => plans, scheduledPlanConflicts: () => [],
    startPlan(plan, requestId, includePlanPublication) {
      const run = { id: randomUUID(), planId: plan.id, requestId, includePlanPublication, state: "running" };
      runs.push(run);
      return run.id;
    },
    observePlanState: id => runs.find(r => r.id === id)?.state,
    observePlan: id => runs.find(r => r.id === id),
    stopPlan: id => {
      const run = runs.find(row => row.id === id);
      assert.ok(run);
      run.state = "stopped";
      stopped.push(id);
    },
    enqueue(step, workIds, ownerId) {
      uploads.push({ step, workIds, ownerId });
      return { tmeIds: [randomUUID()], fanqieIds: [] };
    },
    observePublication: () => assert.fail("new tasks do not have a separate upload dispatch"),
  };
  const service = new PublicationTaskService(repo, ports);
  const task = { id: randomUUID(), title: "每天发布", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: plans.map(p => p.id) }],
  };
  return { repo, service, plans, runs, stopped, uploads, task, ports, restart: () => new PublicationTaskService(repo, ports),
    clock: next => { time = new Date(next); } };
}

test("publication tasks finish linked plans in order without a separate upload", t => {
  const f = fixture(t);
  const order = f.task.steps[0].planIds.reverse();
  const task = f.service.save({ task: f.task, expectedRevision: null });
  const request = { id: task.id, requestId: randomUUID(), expectedRevision: task.revision };
  const run = f.service.start(request);
  assert.deepEqual(run.linked.map(link => link.planId), order.slice(0, 1));
  assert.equal(f.service.start(request).id, run.id);
  assert.deepEqual(f.runs.map(row => row.planId), order.slice(0, 1));
  assert.equal(f.runs[0].includePlanPublication, true);
  const resumed = f.restart();
  resumed.tick();
  assert.equal(f.runs.length, 1);
  f.runs[0].state = "completed";
  resumed.tick();
  assert.deepEqual(f.runs.map(row => row.planId), order);
  assert.deepEqual(f.uploads, []);
  f.runs[1].state = "completed";
  f.service.tick();
  f.service.tick();
  assert.deepEqual(f.uploads, []);
  assert.equal(f.service.list()[0].run.dispatch, undefined);
  assert.equal(f.service.list()[0].run.state, "completed");
});

test("linked plan switches skip pending plans in order without stopping active plans or affecting another task", t => {
  const f = fixture(t, 3);
  const [first, middle, last] = f.plans.map(plan => plan.id);
  const toggle = (task, planId, enabled) => f.restart().togglePlan({ id: task.id, planId, enabled, expectedRevision: task.revision });
  let task = f.service.save({ task: f.task, expectedRevision: null });
  const other = f.service.save({ task: { ...f.task, id: randomUUID(), steps: [{ kind: "plans", planIds: [middle] }] }, expectedRevision: null });
  const start = task => f.service.start({ id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  const run = start(task);
  const old = task;
  task = toggle(task, middle, false);
  assert.throws(() => toggle(old, last, false), /REVISION_CONFLICT/);
  assert.throws(() => toggle(task, randomUUID(), false), /PUBLICATION_PLAN_UNAVAILABLE/);
  task = toggle(task, first, false);
  f.restart().tick();
  assert.deepEqual(f.runs.map(row => row.planId), [first]);
  assert.deepEqual(f.stopped, []);
  f.runs[0].state = "completed";
  f.restart().tick();
  assert.deepEqual(f.runs.map(row => row.planId), [first, last]);
  task = toggle(task, middle, true);
  f.runs[1].state = "completed";
  f.restart().tick();
  const saved = f.service.history(task.id).find(row => row.id === run.id);
  assert.equal(saved.state, "completed");
  assert.deepEqual(saved.disabledPlanIds, [middle]);
  assert.deepEqual(saved.linked.map(link => link.planId), [first, last]);
  assert.deepEqual(start(other).linked.map(link => link.planId), [middle]);
  task = f.service.save({ task: f.task, expectedRevision: task.revision });
  assert.deepEqual(task.disabledPlanIds, [first]);
  task = f.service.save({ task: { ...f.task, steps: [{ kind: "plans", planIds: [middle, last] }] }, expectedRevision: task.revision });
  assert.equal(task.disabledPlanIds, undefined);
});

test("linked plan switches consume all-off scheduled occurrences and reject all-off manual starts", t => {
  const f = fixture(t, 2);
  const [first, second] = f.plans.map(plan => plan.id);
  const executions = [];
  f.ports.scheduledPlanConflicts = planIds => { executions.push(planIds); return []; };
  let task = f.service.save({ task: { ...f.task, execution: { kind: "scheduled", unit: "hour", minute: 15 } }, expectedRevision: null });
  const toggle = (planId, enabled) => { task = f.service.togglePlan({ id: task.id, planId, enabled, expectedRevision: task.revision }); };
  toggle(first, false);
  toggle(second, false);
  assert.throws(() => f.service.start({ id: task.id, expectedRevision: task.revision, requestId: randomUUID() }), /PUBLICATION_TASK_NO_ENABLED_PLANS/);
  f.clock("2026-11-19T03:16:00Z");
  f.restart().tick();
  assert.deepEqual(f.service.history(task.id), []);
  assert.deepEqual(executions, []);
  f.clock("2026-11-19T04:16:00Z");
  toggle(second, true);
  f.restart().tick();
  assert.deepEqual(f.runs, []);
  f.clock("2026-11-19T05:15:00Z");
  f.restart().tick();
  assert.deepEqual(f.runs.map(run => run.planId), [second]);
  assert.deepEqual(executions, [[second], [second]]);
  assert.deepEqual(f.service.history(task.id)[0].disabledPlanIds, [first]);
});

test("publication task dashboard pages definitions in Core and searches linked plan titles", t => {
  const f = fixture(t, 2);
  f.repo.save("settings", { id: "plan-center:plan:" + f.plans[0].id, value: { id: f.plans[0].id, title: "午夜蓝调计划" } });
  for (let index = 0; index < 123; index++) {
    f.service.save({ task: { ...f.task, id: randomUUID(), title: `批量任务 ${String(index).padStart(3, "0")}`,
      steps: [{ kind: "plans", planIds: [index === 122 ? f.plans[0].id : f.plans[1].id] }] }, expectedRevision: null });
  }

  const third = f.service.listPage({ query: "", status: "", page: 3, pageSize: 50 });
  assert.equal(third.total, 123);
  assert.equal(third.page, 3);
  assert.equal(third.tasks.length, 23);
  const matching = f.service.listPage({ query: "午夜蓝调", status: "", page: 1, pageSize: 50 });
  assert.equal(matching.total, 1);
  assert.equal(matching.tasks[0].task.title, "批量任务 122");
});

test("publication task status filters preserve disabled state and clamp pages", t => {
  const f = fixture(t, 1);
  const enabled = f.service.save({ task: f.task, expectedRevision: null });
  const disabled = f.service.save({ task: { ...f.task, id: randomUUID(), title: "停用任务" }, expectedRevision: null });
  f.service.toggle({ id: disabled.id, expectedRevision: disabled.revision, enabled: false });

  const result = f.service.listPage({ query: "", status: "disabled", page: 99, pageSize: 50 });
  assert.equal(result.total, 1);
  assert.equal(result.page, 1);
  assert.equal(result.tasks[0].task.id, disabled.id);
  assert.notEqual(result.tasks[0].task.id, enabled.id);
});

test("task status pages respect live priority, identical run times, and literal title search", t => {
  const f = fixture(t, 2);
  const statuses = ["running", "waiting", "action_required", "completed", "partial", "failed", "stopped", "disabled", "pending"];
  for (const plan of f.plans) f.repo.save("settings", { id: "plan-center:plan:" + plan.id,
    value: { ...plan, title: "风格 %100_\\ 示例 " + plan.title } });
  const at = "2026-11-20T04:30:00.000Z", expectedByStatus = new Map();
  for (const status of statuses) {
    const id = randomUUID(), runId = randomUUID();
    const task = { ...f.task, id, enabled: !["running", "disabled"].includes(status), title: "计划状态 " + status };
    expectedByStatus.set(status, { taskId: id, runId: status === "pending" ? undefined : runId });
    f.repo.save("settings", { id: "publication-task:definition:" + id, value: task });
    if (status === "pending") continue;
    const saveRun = (run, state) => f.repo.save("settings", { id: "publication-task:run:" + run, value: {
      id: run, taskId: id, state, startedAt: at, updatedAt: at, linked: [], logs: [],
    } });
    if (status === "running") saveRun(randomUUID(), "waiting");
    saveRun(runId, status === "disabled" ? "completed" : status);
    if (status === "running") saveRun(randomUUID(), "stopped");
  }
  const deletedId = randomUUID(), nearId = randomUUID();
  f.repo.save("settings", { id: "publication-task:definition:" + deletedId, value: {
    ...f.task, id: deletedId, enabled: true, deleted: true,
  } });
  f.repo.save("settings", { id: "publication-task:definition:" + nearId, value: {
    ...f.task, id: nearId, title: "风格 x100-\\ 示例", enabled: true,
    steps: [{ kind: "plans", planIds: [randomUUID()] }],
  } });
  const query = "%100_\\";
  const all = f.service.listPage({ query, status: "", page: 1, pageSize: 50 });
  assert.equal(all.total, statuses.length, "matching two linked titles must count the task once");
  for (const status of statuses) {
    const { taskId, runId } = expectedByStatus.get(status);
    const filtered = f.service.listPage({ query, status, page: 100, pageSize: 1 });
    assert.equal(filtered.total, 1, status);
    assert.equal(filtered.page, 1);
    assert.equal(filtered.tasks[0].task.id, taskId);
    assert.equal(filtered.tasks[0].run?.id, runId);
    assert.deepEqual(filtered.tasks[0], all.tasks.find(entry => entry.task.id === taskId));
    assert.deepEqual(filtered.tasks[0], f.service.dashboardTask(taskId));
  }
  assert.deepEqual(f.service.listPage({ query: "x100-y", status: "completed", page: 7, pageSize: 1 }),
    { tasks: [], total: 0, page: 1, pageSize: 1 });
});

test("a failed or individually stopped plan leaves the later plans running in order", async t => {
  for (const state of ["failed", "stopped"]) {
    await t.test(state, t => {
      const f = fixture(t, 4);
      const task = f.service.save({ task: f.task, expectedRevision: null });
      f.service.start({ id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
      f.service.tick();
      f.runs[0].state = "completed";
      f.service.tick();
      assert.deepEqual(f.runs.map(run => run.planId), task.steps[0].planIds.slice(0, 2));
      f.runs[1].state = state;
      f.runs[1].detail = "FIXTURE_PLAN_ERROR";
      f.service.tick();
      const afterError = f.service.history(task.id)[0];
      assert.notEqual(afterError.state, "failed");
      assert.deepEqual(afterError.planFailures, [{ planId: f.plans[1].id, reason: "FIXTURE_PLAN_ERROR" }]);

      const resumed = f.restart();
      resumed.tick();
      resumed.tick();
      assert.deepEqual(f.runs.map(run => run.planId), task.steps[0].planIds.slice(0, 3));
      f.runs[2].state = "completed";
      resumed.tick();
      assert.deepEqual(f.runs.map(run => run.planId), task.steps[0].planIds);
      f.runs[3].state = "completed";
      resumed.tick();
      const finished = resumed.history(task.id)[0];
      assert.equal(finished.state, "partial");
      assert.match(finished.detail, /成功 3 个.*失败 1 个/);
      assert.equal(finished.logs.filter(log => log.detail.includes("FIXTURE_PLAN_ERROR")).length, 1);
      assert.ok(finished.logs.some(log => log.detail.includes("计划 2") && log.detail.includes("FIXTURE_PLAN_ERROR")));
      resumed.tick();
      assert.equal(f.runs.length, 4);
      assert.deepEqual(f.stopped, []);
      assert.deepEqual(f.uploads, []);
    });
  }
});

test("a scheduled task skips a plan it cannot start and commits each later run once", t => {
  const f = fixture(t, 3);
  const attempts = [];
  const originalStartPlan = f.ports.startPlan;
  f.ports.startPlan = (plan, requestId, includesPublication) => {
    attempts.push(plan.id);
    if (plan.id === f.plans[1].id) {
      f.repo.save("settings", { id: "fixture-partial-start", value: plan.id });
      throw Error("DOWNLOAD_ROOT_REQUIRED");
    }
    return originalStartPlan(plan, requestId, includesPublication);
  };
  const task = f.service.save({ task: { ...f.task, execution: { kind: "scheduled", unit: "hour", minute: 15 } },
    expectedRevision: null });
  f.clock("2026-11-19T03:15:01Z");
  f.service.tick();
  assert.equal(f.runs[0].planId, f.plans[0].id);
  f.runs[0].state = "completed";
  f.service.tick();
  assert.equal(f.repo.maybe("settings", "fixture-partial-start"), undefined);

  const resumed = f.restart();
  resumed.tick();
  resumed.tick();
  assert.deepEqual(attempts, task.steps[0].planIds);
  assert.deepEqual(f.runs.map(run => run.planId), [f.plans[0].id, f.plans[2].id]);
  f.runs[1].state = "completed";
  resumed.tick();
  const [finished, ...otherRuns] = resumed.history(task.id);
  assert.deepEqual(otherRuns, []);
  assert.equal(finished.source, "scheduled");
  assert.equal(finished.state, "partial");
  assert.deepEqual(finished.planFailures, [{ planId: f.plans[1].id, reason: "DOWNLOAD_ROOT_REQUIRED" }]);
});

test("all linked plans can fail with the same name and error without being retried or counted as completed", t => {
  const f = fixture(t);
  f.plans.forEach(plan => { plan.title = "同名计划"; });
  const attempts = [];
  f.ports.startPlan = plan => { attempts.push(plan.id); throw Error("ROUTE_PROFILE_CHANGED"); };
  const task = f.service.save({ task: f.task, expectedRevision: null });
  f.service.start({ id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  for (let index = 0; index < 4; index++) f.service.tick();
  assert.deepEqual(attempts, task.steps[0].planIds);
  const [finished] = f.service.history(task.id);
  assert.equal(finished.state, "failed");
  assert.match(finished.detail, /成功 0 个.*失败 2 个/);
  assert.equal(finished.logs.filter(log => log.detail.includes("ROUTE_PROFILE_CHANGED")).length, 2);
});

test("stored legacy tasks retain history and require renewed consent for plan publishers", t => {
  const f = fixture(t);
  const legacy = { ...f.task, revision: 1, enabled: true, cursor: "2026-11-19T03:00:00.000Z",
    steps: [...f.task.steps, { kind: "publish", targets: [{ platform: "qqmusic", accountId: randomUUID() }] }] };
  assert.throws(() => f.service.save({ task: { ...f.task, steps: legacy.steps }, expectedRevision: null }));
  f.repo.save("settings", { id: "publication-task:definition:" + legacy.id, value: legacy });
  const start = revision => f.service.start({ id: legacy.id, expectedRevision: revision, requestId: randomUUID() });
  const oldRun = start(1);
  for (let index = 0; index < f.plans.length; index++) {
    f.service.tick();
    assert.equal(f.runs[index].includePlanPublication, false);
    f.runs[index].state = "completed";
  }
  f.service.tick();
  assert.deepEqual(f.uploads, []);
  assert.equal(f.service.history(legacy.id).find(row => row.id === oldRun.id).state, "completed");
  f.plans[0].publishes = true;
  assert.equal(start(1).detail, "PUBLICATION_PLAN_CONFIRMATION_REQUIRED");
  f.service.tick();
  assert.equal(f.runs.length, 2);
  const updated = f.service.save({ task: f.task, expectedRevision: 1 });
  start(updated.revision);
  f.service.tick();
  assert.equal(f.runs[2].includePlanPublication, true);
  assert.equal(f.service.history(legacy.id).find(row => row.id === oldRun.id).snapshot.steps.length, 2);
});

test("stop halts only owned plans and disable and deletion retain execution records", t => {
  const f = fixture(t);
  const task = f.service.save({ task: f.task, expectedRevision: null });
  const run = f.service.start({ id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  f.service.tick();
  assert.throws(() => f.service.delete({ id: task.id, expectedRevision: task.revision }), /PUBLICATION_TASK_ACTIVE/);
  f.service.stop(run.id);
  assert.deepEqual(f.stopped, [f.runs[0].id]);
  f.service.tick();
  assert.deepEqual(f.uploads, []);
  const disabled = f.service.toggle({ id: task.id, expectedRevision: task.revision, enabled: false });
  assert.throws(() => f.service.start({ id: task.id, requestId: randomUUID(), expectedRevision: disabled.revision }), /PUBLICATION_TASK_DISABLED/);
  f.service.delete({ id: task.id, expectedRevision: disabled.revision });
  assert.deepEqual(f.service.list(), []);
  assert.equal(f.service.history(task.id)[0].state, "stopped");
});

test("task center selects each task's newest history from a large mixed history set", t => {
  const f = fixture(t, 1);
  const taskCount = 32;
  const runsPerTask = 200;
  const tasks = Array.from({ length: taskCount }, (_, index) => ({
    ...f.task,
    id: `perf-task-${index}`,
    title: `合成任务 ${index}`,
    revision: 1,
    enabled: true,
    deleted: false,
  }));
  for (const task of tasks) f.repo.save("settings", { id: "publication-task:definition:" + task.id, value: task });
  for (let ordinal = 0; ordinal < runsPerTask; ordinal++) {
    for (let taskIndex = 0; taskIndex < taskCount; taskIndex++) {
      const task = tasks[taskIndex];
      const id = `perf-run-${taskIndex}-${ordinal}`;
      const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, ordinal)).toISOString();
      f.repo.save("settings", { id: "publication-task:run:" + id, value: {
        id, taskId: task.id, startedAt, updatedAt: startedAt,
        state: taskIndex === 0 && ordinal === runsPerTask - 1 ? "running" : "completed",
        detail: "合成历史", linked: [], logs: [], snapshot: task,
      } });
    }
  }

  const listed = f.service.list().filter(row => row.task.id.startsWith("perf-task-"));
  assert.equal(listed.length, taskCount);
  for (const row of listed) {
    const taskIndex = Number(row.task.id.slice("perf-task-".length));
    assert.equal(row.run.id, `perf-run-${taskIndex}-${runsPerTask - 1}`);
    if (taskIndex === 0) assert.equal(row.run.state, "running", "active run takes priority over terminal history");
  }
});

test("hourly, daily, weekly, and month-end schedules calculate one latest Beijing occurrence", t => {
  const before = "2026-02-01T00:00:00Z", now = "2026-02-28T06:00:00Z";
  const scheduled = options => ({ kind: "scheduled", ...options });
  assert.equal(latestPublicationOccurrence(scheduled({ unit: "hour", minute: 30 }), before, now), "2026-02-28T05:30:00.000Z");
  assert.equal(latestPublicationOccurrence(scheduled({ unit: "day", localTime: "09:00" }), before, now), "2026-02-28T01:00:00.000Z");
  assert.equal(latestPublicationOccurrence(scheduled({ unit: "week", localTime: "09:00", weekday: 1 }), before, now), "2026-02-23T01:00:00.000Z");
  assert.equal(latestPublicationOccurrence(scheduled({ unit: "month", localTime: "09:00", day: 31 }), before, now), "2026-02-28T01:00:00.000Z");
  const f = fixture(t);
  const task = f.service.save({ task: { ...f.task, execution: scheduled({ unit: "hour", minute: 15 }) }, expectedRevision: null });
  f.clock("2026-11-19T03:15:01Z");
  f.service.tick();
  f.service.tick();
  assert.equal(f.service.history(task.id).length, 1);
  assert.equal(f.service.history(task.id)[0].source, "scheduled");
});

test("scheduled task ticks do not load execution logs to decide whether an occurrence is occupied", t => {
  const f = fixture(t, 1);
  const task = f.service.save({
    task: { ...f.task, execution: { kind: "scheduled", unit: "hour", minute: 15 } },
    expectedRevision: null,
  });
  f.clock("2026-11-19T03:15:01Z");
  const reads = [];
  const settingsByPrefix = f.repo.settingsByPrefix.bind(f.repo);
  f.repo.settingsByPrefix = (prefix, filter) => {
    reads.push({ prefix, filter });
    return settingsByPrefix(prefix, filter);
  };

  f.service.tick();
  const tickReadExecutionLogs = reads.some(row => row.prefix === "publication-task:execution-log:");
  const tickReadRunHistoryPrefix = reads.some(row => row.prefix === "publication-task:run:");

  assert.equal(f.service.history(task.id)[0].source, "scheduled");
  assert.equal(tickReadExecutionLogs, false);
  assert.equal(tickReadRunHistoryPrefix, false, "scheduled occurrence checks must use the task run index");
});

test("manual task start resolves request idempotency without scanning publication run history", t => {
  const f = fixture(t, 1);
  const task = f.service.save({ task: f.task, expectedRevision: null });
  const request = { id: task.id, requestId: randomUUID(), expectedRevision: task.revision };
  const runPrefixReads = [];
  const settingsByPrefix = f.repo.settingsByPrefix.bind(f.repo);
  f.repo.settingsByPrefix = (prefix, filter) => {
    if (prefix === "publication-task:run:") runPrefixReads.push(filter);
    return settingsByPrefix(prefix, filter);
  };

  const first = f.service.start(request);
  const retry = f.service.start(request);

  assert.equal(retry.id, first.id);
  assert.equal(runPrefixReads.length, 0, "manual start idempotency must use the request index");
});

test("task control requests deserialize no settled history with ten thousand executions of the same task", t => {
  const f = fixture(t, 1);
  let task = f.service.save({ task: f.task, expectedRevision: null });
  const insert = f.repo.db.prepare("INSERT INTO settings (id,data) VALUES (?,?)");
  const at = "2026-11-18T17:00:00.000Z";
  const log = { at, state: "completed", detail: "Stored historical execution detail ".repeat(64) };
  const historicalPlanRunId = randomUUID();
  const archivedLinks = [{ id: historicalPlanRunId, planId: f.plans[0].id, owned: true }];
  const planRunKey = "plan-center:run:" + historicalPlanRunId;
  f.repo.save("settings", { id: planRunKey, value: { id: historicalPlanRunId, state: "completed" } });
  f.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      const id = randomUUID(), key = "publication-task:run:" + id;
      insert.run(key, JSON.stringify({ id: key, value: {
        id, taskId: task.id, source: "manual", state: "completed", detail: "Historical execution", linked: archivedLinks, plans: f.plans,
        snapshot: task, startedAt: at, updatedAt: at, logs: [log],
      } }));
    }
  });
  const fullRead = f.repo.publicationTaskRunsByTaskId.bind(f.repo);
  let settledRowsRead = 0;
  t.mock.method(f.repo, "publicationTaskRunsByTaskId", id => {
    const rows = fullRead(id);
    settledRowsRead += rows.filter(row => row.value.startedAt === at).length;
    return rows;
  });
  const elapsed = {};
  const measure = (method, operation) => {
    const startedAt = performance.now();
    const result = operation();
    elapsed[method] = (performance.now() - startedAt).toFixed(2);
    return result;
  };
  task = measure("save", () => f.service.save({ task: f.task, expectedRevision: task.revision }));
  task = measure("toggle", () => f.service.toggle({ id: task.id, expectedRevision: task.revision, enabled: true }));
  const start = measure("start", () => f.service.start({ id: task.id, expectedRevision: task.revision, requestId: randomUUID() }));
  assert.equal(start.linked.length, 1);
  const stopped = measure("stop", () => f.service.stop(start.id));
  assert.equal(stopped.id, start.id);
  assert.equal(stopped.state, "stopped");
  measure("delete", () => f.service.delete({ id: task.id, expectedRevision: task.revision }));
  const unrelatedId = randomUUID();
  f.repo.save("settings", { id: "plan-center:run:" + unrelatedId, value: { id: unrelatedId, state: "running" } });
  const concurrentSamples = Array.from({ length: 7 }, () => {
    const startedAt = performance.now();
    assert.deepEqual(f.repo.publicationTaskControlRuns(task.id), []);
    return performance.now() - startedAt;
  });
  elapsed.controlCandidatesWithUnrelatedActivePlan = concurrentSamples.sort((a, b) => a - b)[3].toFixed(2);
  t.diagnostic(`Task control ms ${JSON.stringify(elapsed)}; decoded settled rows: ${settledRowsRead}`);
  assert.equal(settledRowsRead, 0);
});

test("task occurrence overlap preserves offsets, millisecond truncation, the right-open endpoint and request replay", async t => {
  const due = "2026-11-19T03:15:00.000Z";
  const cases = [
    { name: "offset with sub-millisecond start", startedAt: "2026-11-19T11:15:00.000999+08:00", updatedAt: "2026-11-19T11:15:00.001+08:00", occupied: true },
    { name: "endpoint truncated to the occurrence", startedAt: "2026-11-19T11:14:59.999+08:00", updatedAt: "2026-11-19T11:15:00.000999+08:00", occupied: false },
    { name: "compact legacy offset", startedAt: "2026-11-19T11:14:59.999+0800", updatedAt: "2026-11-19T11:15:00.001+0800", occupied: true },
    { name: "exact scheduled request outside its interval", startedAt: "2026-11-19T11:15:10.100+08:00", updatedAt: "2026-11-19T11:15:11.001+08:00", requestId: due, occupied: true },
  ];
  for (const { name, startedAt, updatedAt, requestId, occupied } of cases) await t.test(name, t => {
    const f = fixture(t, 1);
    const task = f.service.save({ task: { ...f.task, execution: { kind: "scheduled", unit: "hour", minute: 15 } }, expectedRevision: null });
    const id = randomUUID(), key = "publication-task:run:" + id;
    f.repo.save("settings", { id: key, value: {
      id, taskId: task.id, source: requestId ? "scheduled" : "manual", requestId, state: "completed", linked: [], plans: f.plans,
      snapshot: task, startedAt, updatedAt,
    } });
    const decoded = t.mock.method(f.repo, "publicationTaskRunsByTaskId", f.repo.publicationTaskRunsByTaskId.bind(f.repo));
    f.clock("2026-11-19T03:15:20.000Z");
    f.service.tick();
    assert.equal(f.runs.length, occupied ? 0 : 1);
    assert.equal(f.service.list()[0].task.cursor, due);
    assert.equal(decoded.mock.callCount(), 0);
  });
});

test("task occurrence indexes migrate in the background without changing old schedule eligibility", async () => {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const database = path.join(root, "library.sqlite");
  const indexNames = ["settings_publication_task_run_updated_epoch_idx", "settings_publication_task_scheduled_request_idx"];
  const taskId = randomUUID(), at = "2026-11-19T03:15:00.000Z";
  const startedAt = "2026-11-19T11:15:00.000+08:00", updatedAt = "2026-11-19T11:15:00.001+08:00";
  let repo = new Repository(database);
  try {
    const insert = repo.db.prepare("INSERT INTO settings (id,data) VALUES (?,?)");
    repo.transaction(() => {
      const id = "publication-task:run:" + randomUUID();
      insert.run(id, JSON.stringify({ id, value: { taskId, requestId: at, source: "scheduled", startedAt, updatedAt } }));
      for (let index = 0; index < 2_000; index++) {
        const key = "unrelated:" + String(index);
        insert.run(key, JSON.stringify({ id: key, value: index }));
      }
    });
    for (const index of indexNames) repo.db.exec("DROP INDEX " + index);
    repo.close();
    repo = new Repository(database);
    const indexes = () => repo.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN (?,?) ORDER BY name")
      .all(...indexNames).map(row => row.name);
    const read = () => ({
      sameRequest: repo.publicationTaskScheduledRequestExists(taskId, at),
      windows: [...repo.publicationTaskOccurrenceWindows(taskId, Date.parse(at))],
    });
    assert.deepEqual(indexes(), []);
    const before = read();
    assert.deepEqual(before, { sameRequest: true, windows: [{ startedAt, updatedAt }] });
    await repo.waitForDeferredIndexMigration();
    assert.deepEqual(indexes(), indexNames);
    assert.deepEqual(read(), before);
  } finally {
    await repo.waitForDeferredIndexMigration();
    repo.close();
    removePerformanceFixture(root, prefix);
  }
});

test("publication task ticks load only active runs from a large history", t => {
  const f = fixture(t, 1);
  const task = f.service.save({ task: f.task, expectedRevision: null });
  const insert = f.repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  let activeId;
  f.repo.transaction(() => {
    for (let index = 0; index < 3000; index++) {
      const id = `terminal-${index}`;
      const startedAt = new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString();
      insert.run("publication-task:run:" + id, JSON.stringify({ id: "publication-task:run:" + id, value: {
        id, taskId: task.id, startedAt, updatedAt: startedAt, state: "completed", linked: [], snapshot: task,
      } }));
    }
    activeId = "active-run";
    const at = new Date().toISOString();
    insert.run("publication-task:run:" + activeId, JSON.stringify({ id: "publication-task:run:" + activeId, value: {
      id: activeId, taskId: task.id, startedAt: at, updatedAt: at, state: "running", linked: [], snapshot: task,
    } }));
  });
  const activeIds = [];
  f.service.advance = run => activeIds.push(run.id);
  const prefixes = [];
  const settingsByPrefix = f.repo.settingsByPrefix.bind(f.repo);
  f.repo.settingsByPrefix = (prefix, filter) => { prefixes.push({ prefix, filter }); return settingsByPrefix(prefix, filter); };

  f.service.tick();

  assert.deepEqual(activeIds, [activeId]);
  assert.equal(prefixes.some(row => row.prefix === "publication-task:run:" && !row.filter), false,
    "tick must use the active-run index instead of scanning full task history");
});

test("a manual task consumes the overlapping scheduled occurrence without a catch-up run", async t => {
  for (const tickOnTime of [true, false]) await t.test(tickOnTime ? "scheduler ticks on time" : "scheduler wakes after stop", t => {
    const f = fixture(t, 1);
    const task = f.service.save({ task: { ...f.task, execution: { kind: "scheduled", unit: "hour", minute: 15 } },
      expectedRevision: null });
    f.clock("2026-11-19T03:12:00Z");
    const manual = f.service.start({ id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
    f.service.tick();
    f.clock("2026-11-19T03:15:01Z");
    if (tickOnTime) f.service.tick();

    f.clock("2026-11-19T03:16:00Z");
    if (tickOnTime) {
      f.runs[0].state = "completed";
      f.service.tick();
    } else {
      f.service.stop(manual.id);
    }
    const resumed = f.restart();
    resumed.tick();
    resumed.tick();
    assert.deepEqual(resumed.history(task.id).map(run => run.id), [manual.id]);
    assert.equal(resumed.list()[0].task.cursor, "2026-11-19T03:15:00.000Z");
    assert.equal(f.runs.length, 1);

    f.clock("2026-11-19T04:15:01Z");
    resumed.tick();
    assert.equal(resumed.history(task.id)[0].requestId, "2026-11-19T04:15:00.000Z");
    assert.equal(resumed.history(task.id)[0].source, "scheduled");
    assert.equal(f.runs.length, 2);
  });
});

function planLinkFixture(t, repo = new Repository(":memory:"), membershipPolicy) {
  const { callPublicationTasks, tickPublicationTasks, PlanCenterService, CenterStore } = mod.exports;
  t.after(() => repo.close());
  let time = new Date("2026-11-20T04:30:00Z");
  const now = () => time, center = new PlanCenterService(repo, { now, membershipPolicy });
  const store = new CenterStore(repo);
  const artistId = randomUUID(), accountId = randomUUID();
  repo.save("artists", { id: artistId, name: "Plan artist", defaults: {}, revision: 1 });
  repo.save("accounts", { id: accountId, provider: "tme", name: "Offline account" });
  const studio = { mode: "production", repo, now, planCenterService: () => center, membershipPolicy,
    snapshotRevision: scope => repo.centerChangeVersion(scope) };
  const send = (method, input = {}) => callPublicationTasks(studio, "publicationTasks." + method, input);
  const plan = (title, patch = {}) => center.save({ expectedRevision: null, plan: {
    id: randomUUID(), title, artistId, schedule: { kind: "once", date: "2026-11-21", localTime: "09:00" },
    material: { source: "manual" }, outputs: { lyrics: true, music: true, cover: false },
    music: { route: "manual" }, text: {}, ...patch,
  } });
  const task = planIds => ({ id: randomUUID(), title: "Offline publication", consent: true, execution: { kind: "manual" },
    steps: [{ kind: "plans", planIds }] });
  return { repo, center, store, send, plan, task, studio, tick: () => tickPublicationTasks(studio), clock: next => { time = new Date(next); } };
}

test("closing a platform rejects canvas additions and uses failed results for saved plans and tasks", t => {
  const policy = {
    protocolVersion: 1, policyRevision: 1,
    modules: { plans: { enabled: true, label: "计划中心" }, publish: { enabled: true, label: "任务中心" } },
    platforms: { fanqie: { enabled: true, label: "番茄音乐" } },
  };
  const f = planLinkFixture(t, new Repository(":memory:"), () => policy);
  const accountId = randomUUID();
  f.repo.save("accounts", { id: accountId, provider: "fanqie", name: "离线账号" });
  const directory = {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] }, publications: [{ platform: "fanqie", accountId }] },
  };
  const saved = f.plan("已有关闭平台节点的计划", directory);
  const first = f.plan("另一个可用计划");
  const task = f.send("save", { expectedRevision: null, task: f.task([first.id, saved.id]) });
  const scheduled = f.send("save", { expectedRevision: null, task: {
    ...f.task([saved.id]), execution: { kind: "scheduled", unit: "hour", minute: 31 },
  } });
  const request = (id, expectedRevision) => ({ id, expectedRevision, requestId: randomUUID() });
  const message = "番茄音乐模块暂时未开放";
  const updated = { ...saved, enabled: true, schedule: { kind: "daily", localTime: "12:31" } };
  f.store.put("plan", updated);
  policy.platforms.fanqie.enabled = false;
  policy.policyRevision++;

  assert.throws(() => f.plan("新增关闭节点", directory), { code: "MODULE_NOT_OPEN", message });
  assert.equal(f.center.read({ id: saved.id }).workflow.graph.nodes[0], "publish:fanqie");
  const { summaryHash } = f.center.preview({ id: saved.id });
  const denied = f.center.run({ ...request(saved.id, saved.revision), summaryHash, source: "manual", confirmPublication: true });
  assert.equal(denied.state, "failed");
  assert.equal(denied.reason, "MODULE_NOT_OPEN");
  assert.equal(denied.reasonDetail, message);
  assert.equal(f.send("start", request(task.id, task.revision)).detail, message);
  assert.equal(f.send("history", { id: task.id })[0].linked.length, 0, "preflight blocks the whole task");

  f.clock("2026-11-20T04:31:01Z");
  f.center.tick();
  f.tick();
  const scheduledPlan = f.center.list().runs.find(row => row.source === "scheduled");
  assert.equal(scheduledPlan?.state, "failed");
  assert.equal(scheduledPlan?.reasonDetail, message);
  assert.equal(f.send("history", { id: scheduled.id })[0].detail, message);
  assert.equal(f.center.list().items.length, 0, "no work or linked plan is dispatched");

  const running = f.store.put("run", { ...denied, id: randomUUID(), requestId: randomUUID(),
    state: "running", reason: undefined, reasonDetail: undefined });
  const parentOwnedFlow = { id: randomUUID(), revision: 1, state: "ready", stage: "music",
    managedProviderText: { parentRunId: running.id }, plan: { managedByPlanCenter: true } };
  f.repo.save("settings", { id: "production-flow:run:" + parentOwnedFlow.id, value: parentOwnedFlow });
  const flow = mod.exports.createProductionFlowService(f.studio);
  assert.equal(f.center.syncRunPolicy(running), false);
  assert.equal(f.store.get("run", running.id).reasonDetail, message);
  assert.equal(flow.next({ id: parentOwnedFlow.id }).task, null);
  assert.throws(() => flow.claim({ id: parentOwnedFlow.id, expectedRevision: 1 }), { code: "MODULE_NOT_OPEN", message });
  assert.equal(f.repo.operationsByKindStates("production_flow", ["dispatching"]).length, 0);
});

test("platform account slot metadata is membership-bound and released only from matching tombstones", t => {
  const { membershipAccountAction, Studio } = mod.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const policy = {
    protocolVersion: 1, policyRevision: 1,
    modules: { "platform-accounts": { enabled: true, label: "账号管理" } },
    platforms: { fanqie: { enabled: true, label: "番茄音乐" } },
    accounts: { fanqie: { enabled: true, label: "番茄音乐" } },
  };
  const studio = {
    repo, mode: "production", membershipPolicy: () => policy,
    get: (table, id) => repo.get(table, id), save: (table, row) => repo.save(table, row),
    savePlatformAccount: Studio.prototype.savePlatformAccount,
  };
  const call = (method, input = {}) => membershipAccountAction(studio, method, input);
  const id = randomUUID(), memberId = randomUUID(), slotId = randomUUID();
  const input = { id, provider: "fanqie", name: "离线账号", dailyLimit: 15 };
  assert.equal(call("library"), call("library"));
  assert.throws(() => studio.savePlatformAccount({ ...input, id: undefined }), /ACCOUNT_SLOT_REQUIRED/);
  assert.equal(call("create", input).id, id);
  assert.equal(call("create", input).id, id);
  assert.deepEqual(call("setSlot", { id, memberId, slotId }), { id, provider: "fanqie", memberId, slotId });
  assert.throws(() => call("setSlot", { id, memberId: randomUUID(), slotId }), /ACCOUNT_SLOT_OWNER_MISMATCH/);
  assert.equal(call("clearDeletedSlot", { id, memberId, slotId }), false);
  repo.save("accounts", { ...repo.get("accounts", id), deleted: true });
  assert.equal(call("get", { id }), null);
  assert.deepEqual(call("deletedSlots", { memberId }), [{ id, slotId }]);
  assert.equal(call("clearDeletedSlot", { id, memberId, slotId: randomUUID() }), false);
  assert.equal(call("clearDeletedSlot", { id, memberId, slotId }), true);
  assert.deepEqual(call("deletedSlots", { memberId }), []);
  assert.throws(() => call("create", input), /IDENTITY_IMMUTABLE/);
});

test("linked plan picker filters configured platforms before paging and combines the artist search", t => {
  const f = planLinkFixture(t);
  const sample = f.plan("离线样例");
  const add = (title, config) => {
    const id = randomUUID();
    f.repo.save("settings", { id: "plan-center:plan:" + id, value: { ...sample, id, title, ...config } });
    return id;
  };
  const legacy = platform => ({ platform, accountId: randomUUID(), album: { mode: "existing", albumId: "123" } });
  const qq = add("旧发布设置", { publishTargets: [legacy("qqmusic")] });
  const closed = add("关闭的发布设置", { publishTargets: [{ ...legacy("qqmusic"), enabled: false }] });
  const multi = add("多平台设置", { publishTargets: [legacy("qqmusic"), legacy("fanqie")] });
  const accountId = randomUUID();
  const directory = add("番茄目录计划", { artistId: "", material: { source: "workflow" },
    outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] }, publications: [{ platform: "fanqie", accountId }],
    } });
  const picker = (input = {}) => f.send("plansPage", input);
  const filtered = [1, 2].map(page => picker({ platform: "qqmusic", query: "Plan artist", page, pageSize: 1 }));
  assert.deepEqual(filtered.map(row => row.total), [2, 2]);
  assert.deepEqual(new Set(filtered.flatMap(row => row.plans.map(plan => plan.id))), new Set([qq, multi]));
  assert.deepEqual(new Set(picker({ platform: "fanqie" }).plans.map(plan => plan.id)), new Set([multi, directory]));
  assert.equal(picker({ platform: "qqmusic", query: "离线样例" }).total, 0);
  assert.ok(picker().plans.some(plan => plan.id === closed));
});

for (const source of ["manual", "scheduled"]) test(`a new ${source} task ignores an unsaved legacy override and waits for each plan's own Fanqie receipt`, async t => {
  const f = planLinkFixture(t);
  const fanqieId = randomUUID(), miguId = randomUUID(), promptTemplateId = randomUUID();
  f.repo.save("accounts", { id: fanqieId, provider: "fanqie", name: "离线番茄账号" });
  f.repo.save("accounts", { id: miguId, provider: "migu", name: "离线咪咕账号" });
  f.repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "离线提示词引擎" });
  const template = mod.exports.saveMiguTemplate(f.repo, { accountId: miguId, promptTemplateId, name: "离线模板",
    language: "中文", instrumental: false, genres: ["国风"], copyrightScope: "全球",
    creatorDeclaration: "AI工具原创生成", aName: "A", bName: "B" });
  const directory = (title, platform, accountId, settings) => f.plan(title, {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, music: false, cover: false },
    workflow: { accountId, platform, mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: [`publish:${platform}`], edges: [] }, publications: [{ platform, accountId, ...settings }] },
  });
  const generate = directory("合同生成后继续", "fanqie", fanqieId, { fanqieBatch: { limit: 1, signContract: false } });
  const sign = directory("签署后继续", "fanqie", fanqieId, { fanqieBatch: { limit: 2, signContract: true } });
  const migu = directory("咪咕目录发布", "migu", miguId, { miguTemplateId: template.id });
  const task = { ...f.task([generate.id, sign.id, migu.id]), prepareContract: false,
    revision: 1, enabled: true, cursor: f.studio.now().toISOString(),
    ...(source === "scheduled" && { execution: { kind: "scheduled", unit: "hour", minute: 31 } }),
  };
  f.repo.save("settings", { id: `publication-task:definition:${task.id}`, value: task });
  const request = { id: task.id, expectedRevision: task.revision, requestId: randomUUID() };
  if (source === "manual") f.send("start", request);
  else f.clock("2026-11-20T04:31:01Z");
  const history = () => f.send("history", { id: task.id });
  const current = () => history()[0];
  for (let pass = 0; pass < 3; pass++) f.tick();
  assert.equal(current().source, source);
  assert.equal(Object.hasOwn(current().snapshot, "prepareContract"), false);

  const fanqie = (action, input) => mod.exports.planFanqieDirectoryAction(f.studio, action, input);
  const miguAction = (action, input) => mod.exports.planMiguDirectoryAction(f.studio, action, input);
  const requests = [], responses = [];
  const publisher = mod.exports.createPlanFanqieDirectoryPublisher({
    available: () => true, generation: () => 1,
    forAccount: async accountId => {
      assert.equal(accountId, fanqieId);
      return { async publishPlanDirectory(input, action, check) {
        await check();
        requests.push({ input, action });
        return { preferences: input.preferences, ...responses.shift() };
      } };
    },
    async rpc(method, input) {
      try { return { ok: true, value: fanqie(method.split(".").at(-1), input) }; }
      catch (error) { return { ok: false, error: { code: error.message } }; }
    },
  });
  const pending = { state: "awaiting_signature", items: [] };
  const receipt = { state: "complete", items: [{ state: "uploaded" }] };
  const pump = async () => { await publisher.pump(); await nextTurn(); };
  const unknown = { state: "needs_review", issue: "FANQIE_AUDIO_JOB_PENDING",
    items: [{ title: "待核对歌曲", state: "needs_review", issue: "FANQIE_AUDIO_JOB_PENDING" }] };
  responses.push(pending, receipt, pending, source === "manual" ? receipt : unknown);
  const firstId = current().linked[0].id;
  await pump();
  assert.equal(f.store.get("run", firstId).reason, "FANQIE_DIRECTORY_CONTRACT_GENERATION_PENDING");
  f.tick();
  assert.deepEqual(current().linked.map(row => row.planId), [generate.id]);
  assert.deepEqual(miguAction("list", {}), []);
  if (source === "manual") assert.equal(f.send("start", request).id, current().id);
  await pump();
  f.tick();
  const secondId = current().linked[1].id;
  await pump();
  assert.equal(f.store.get("run", secondId).reason, "FANQIE_DIRECTORY_CONTRACT_PENDING");
  f.tick();
  assert.deepEqual(current().linked.map(row => row.planId), [generate.id, sign.id]);
  assert.deepEqual(miguAction("list", {}), []);
  await pump();
  f.tick();
  if (source === "manual") {
    assert.equal(current().planFailures, undefined);
    assert.equal(f.store.get("run", secondId).state, "completed");
  } else {
    assert.deepEqual(current().planFailures?.map(row => row.planId), [sign.id]);
    assert.equal(f.store.get("run", secondId).reason, "FANQIE_AUDIO_JOB_PENDING");
  }
  assert.deepEqual(current().linked.map(row => row.planId), [generate.id, sign.id, migu.id]);
  assert.deepEqual(miguAction("list", {}).map(row => row.id), [current().linked[2].id]);
  assert.deepEqual(requests.map(({ input, action }) => [input.id, input.preferences.signContract, input.prepareContract, action]), [
    [firstId, false, undefined, "start"], [firstId, false, undefined, "observe"],
    [secondId, true, undefined, "start"], [secondId, true, undefined, "observe"],
  ]);
  assert.equal(history().length, 1);
  assert.equal(f.repo.get("settings", `publication-task:definition:${task.id}`).value.prepareContract, false);
});

test("saving a legacy task drops its contract choice, including a legacy client payload", t => {
  const f = fixture(t);
  const old = { ...f.task, prepareContract: false, revision: 1, enabled: true, cursor: "2026-11-19T03:00:00Z" };
  const definition = `publication-task:definition:${old.id}`;
  f.repo.save("settings", { id: definition, value: old });
  const edited = f.service.save({ task: f.task, expectedRevision: 1 });
  assert.equal(Object.hasOwn(edited, "prepareContract"), false);
  f.service.save({ task: { ...f.task, prepareContract: true }, expectedRevision: 2 });
  assert.equal(Object.hasOwn(f.repo.get("settings", definition).value, "prepareContract"), false);
});

test("an in-flight task reuses a child after restart and passes its frozen legacy choice to later children", t => {
  const f = planLinkFixture(t);
  const plans = [f.plan("已启动计划"), f.plan("排队计划")];
  const task = f.send("save", { task: f.task(plans.map(plan => plan.id)), expectedRevision: null });
  const request = { id: task.id, expectedRevision: task.revision, requestId: randomUUID() };
  const id = randomUUID(), at = f.studio.now().toISOString();
  const parent = { id, taskId: task.id, requestId: request.requestId, source: "manual", state: "running", detail: "任务已启动",
    startedAt: at, updatedAt: at, logs: [], linked: [], plans, snapshot: { ...task, prepareContract: false } };
  f.repo.save("settings", { id: `publication-task:run:${id}`, value: parent });
  const firstRequest = { id: plans[0].id, expectedRevision: plans[0].revision,
    summaryHash: f.center.previewForPublication({ id: plans[0].id }).summaryHash, requestId: `publication:${id}:${plans[0].id}` };
  const first = f.center.runForPublication(firstRequest, true, false);
  assert.equal(f.send("start", request).linked[0].id, first.id);
  assert.deepEqual(f.store.get("run", first.id), first);
  f.store.put("run", { ...first, state: "completed" });
  f.tick();
  const replay = f.send("start", request);
  assert.equal(replay.id, id);
  assert.equal(replay.snapshot.prepareContract, false);
  assert.deepEqual(replay.linked.map(row => row.planId), plans.map(plan => plan.id));
  assert.equal(f.store.get("run", replay.linked[1].id).prepareContract, false);
  assert.equal(f.center.list().runs.length, 2);
});

test("task plan starts with the latest text profile revision after a config save", t => {
  const f = planLinkFixture(t);
  const profileId = randomUUID();
  const profileInput = { id: profileId, kind: "text", providerId: "deepseek", label: "文本配置",
    modelId: "deepseek-flash", executionEnabled: false };
  const first = saveApiProfile(f.repo, { profile: profileInput, expectedRevision: null });
  const musicProfileId = randomUUID();
  saveApiProfile(f.repo, { profile: { id: musicProfileId, kind: "music", providerId: "yourmusic",
    label: "音乐配置", modelId: "yourmusic", executionEnabled: false }, expectedRevision: null });
  const plan = f.plan("使用最新配置的歌曲", { material: { source: "provider" }, theme: "离线测试",
    outputs: { lyrics: true, cover: false, music: true },
    routing: { text: { source: "override", profileId }, image: { source: "default" },
      music: { source: "override", profileId: musicProfileId } },
    text: { consent: true, budgetMicros: 1_000_000 },
    authorization: { text: true, music: false, publish: false } });
  assert.equal(plan.routeSnapshot.text.profileRevision, first.revision);
  const updated = saveApiProfile(f.repo, { profile: { ...profileInput, label: "已更新文本配置" },
    expectedRevision: first.revision });
  assert.equal(f.center.preview({ id: plan.id }).summary.routeIssue, "ROUTE_PROFILE_CHANGED");
  const task = f.send("save", { task: f.task([plan.id]), expectedRevision: null });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  assert.deepEqual(run.planFailures ?? [], []);
  assert.equal(run.linked.length, 1);
  const child = f.store.get("run", run.linked[0].id);
  assert.equal(child.snapshot.routeSnapshot.text.profileRevision, updated.revision);
  assert.equal(child.snapshot.text.profileRevision, updated.revision);
  assert.equal(f.store.get("plan", plan.id).routeSnapshot.text.profileRevision, first.revision,
    "saved definition stays unchanged while the new execution freezes current config");
});

test("task plan follows the latest default profile without rewriting its saved route", t => {
  const f = planLinkFixture(t);
  const textIds = [randomUUID(), randomUUID()];
  for (const [index, id] of textIds.entries()) saveApiProfile(f.repo, { profile: {
    id, kind: "text", providerId: "deepseek", label: `文本 ${index + 1}`,
    modelId: "deepseek-flash", executionEnabled: false }, expectedRevision: null });
  const musicProfileId = randomUUID();
  saveApiProfile(f.repo, { profile: { id: musicProfileId, kind: "music", providerId: "yourmusic",
    label: "音乐配置", modelId: "yourmusic", executionEnabled: false }, expectedRevision: null });
  const originalDefault = saveGenerationConfig(f.repo, { role: "text", profileId: textIds[0], expectedRevision: 0 });
  const plan = f.plan("跟随默认文本配置", { material: { source: "provider" }, theme: "离线测试",
    routing: { text: { source: "default" }, image: { source: "default" },
      music: { source: "override", profileId: musicProfileId } } });
  assert.equal(plan.routeSnapshot.text.profileId, textIds[0]);
  saveGenerationConfig(f.repo, { role: "text", profileId: textIds[1], expectedRevision: originalDefault.revision });
  assert.equal(f.center.preview({ id: plan.id }).summary.routeIssue, "ROUTE_DEFAULT_CHANGED");
  const task = f.send("save", { task: f.task([plan.id]), expectedRevision: null });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  assert.deepEqual(run.planFailures ?? [], []);
  const child = f.store.get("run", run.linked[0].id);
  assert.equal(child.snapshot.routeSnapshot.text.profileId, textIds[1]);
  assert.equal(f.store.get("plan", plan.id).routeSnapshot.text.profileId, textIds[0]);
});

test("task controls keep a terminal execution with active linked plans and stop only its owned links", t => {
  const f = planLinkFixture(t);
  const [shared, owned, next] = ["已有手动计划", "任务自有计划", "新计划"].map(name => f.plan(name));
  const task = f.send("save", { task: f.task([next.id]), expectedRevision: null });
  const request = plan => ({
    id: plan.id, expectedRevision: plan.revision, summaryHash: f.center.preview({ id: plan.id }).summaryHash, requestId: randomUUID(),
  });
  const oldId = randomUUID();
  const sharedRun = f.center.run({ ...request(shared), source: "manual" });
  const ownedRun = f.center.runForPublication({
    ...request(owned), requestId: "publication:" + oldId + ":" + owned.id,
  }, false);
  const newestId = randomUUID();
  const at = "2026-11-20T04:30:00.000Z", earlier = "2026-11-19T23:30:00.000Z";
  const oldTask = { ...task, steps: [{ kind: "plans", planIds: [shared.id, owned.id] }] };
  const saveHistory = (id, fields) => f.repo.save("settings", { id: "publication-task:run:" + id, value: {
    id, taskId: task.id, source: "manual", state: "failed", snapshot: oldTask, plans: [shared, owned],
    linked: [], startedAt: at, updatedAt: at, ...fields,
  } });
  saveHistory(oldId, { startedAt: earlier, linked: [
    { id: sharedRun.id, planId: shared.id, owned: false },
    { id: ownedRun.id, planId: owned.id, owned: true },
  ] });
  saveHistory(newestId, { state: "completed" });
  const start = () => f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const page = (status = "") => f.send("page", { status, query: "", page: 1, pageSize: 1 });
  const verifyDisplayedWaiting = () => {
    assert.equal(page().tasks[0].run.id, oldId);
    assert.equal(page("waiting").tasks[0].run.id, oldId);
    assert.equal(page("completed").total, 0);
    assert.equal(f.send("list").tasks[0].run.id, oldId);
    assert.deepEqual(f.send("progress", { id: task.id }).map(plan => plan.planId), [shared.id, owned.id]);
  };
  assert.throws(start, /PUBLICATION_TASK_ACTIVE/u);
  verifyDisplayedWaiting();
  assert.throws(() => f.send("save", { expectedRevision: task.revision, task: { ...f.task([next.id]), id: task.id } }), /PUBLICATION_TASK_ACTIVE/u);
  assert.throws(() => f.send("toggle", { id: task.id, expectedRevision: task.revision, enabled: false }), /PUBLICATION_TASK_ACTIVE/u);
  assert.throws(() => f.send("delete", { id: task.id, expectedRevision: task.revision }), /PUBLICATION_TASK_ACTIVE/u);
  assert.equal(f.send("stop", { id: oldId }).id, newestId);
  assert.equal(f.store.get("run", ownedRun.id).state, "stopped");
  assert.equal(f.store.get("run", sharedRun.id).state, sharedRun.state);
  verifyDisplayedWaiting();
  assert.throws(start, /PUBLICATION_TASK_ACTIVE/u);
  f.store.put("run", { ...sharedRun, state: "stopping", stopRequested: true });
  assert.equal(page("waiting").total, 0);
  assert.equal(page("completed").tasks[0].run.id, newestId);
  assert.equal(start().linked[0].planId, next.id);
});

test("task controls respect the directory publisher's stopping and empty-directory outcomes", t => {
  const f = planLinkFixture(t), next = f.plan("Next task plan");
  const accountId = randomUUID();
  f.repo.save("accounts", { id: accountId, provider: "fanqie", name: "Offline Fanqie account" });
  const fanqie = f.plan("Offline directory publisher", {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] },
      publications: [{ platform: "fanqie", accountId, accountKey: "a".repeat(64), configurationHash: "b".repeat(64) }] },
  });
  const task = f.send("save", { task: f.task([next.id]), expectedRevision: null });
  const parentId = randomUUID();
  const child = f.center.runForPublication({ id: fanqie.id, expectedRevision: fanqie.revision,
    summaryHash: f.center.preview({ id: fanqie.id }).summaryHash, requestId: "publication:" + parentId + ":" + fanqie.id }, true, false);
  f.store.put("run", { ...child, state: "stopping", stopRequested: true });
  f.repo.save("settings", { id: "publication-task:run:" + parentId, value: {
    id: parentId, taskId: task.id, source: "manual", state: "failed", snapshot: task, plans: [],
    linked: [{ id: child.id, planId: fanqie.id, owned: true }], startedAt: child.createdAt, updatedAt: child.updatedAt,
  } });
  const start = () => f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  assert.throws(start, /PUBLICATION_TASK_ACTIVE/u);
  const waiting = () => f.send("page", { status: "waiting" });
  assert.equal(waiting().tasks[0].run.id, parentId);
  f.store.put("run", { ...child, state: "stopped", stopRequested: false, reason: "FANQIE_DOWNLOADS_EMPTY" });
  assert.equal(waiting().total, 0);
  assert.equal(f.send("page", { status: "failed" }).tasks[0].run.id, parentId);
  assert.equal(start().linked[0].planId, next.id);
});

test("task-linked plan start does not load completed runs of that plan", t => {
  const f = planLinkFixture(t);
  const plan = f.plan("Long active plan history");
  const task = f.send("save", { expectedRevision: null, task: f.task([plan.id]) });
  const at = "2026-11-19T04:30:00.000Z";
  const prototype = f.center.runForPublication({ id: plan.id, expectedRevision: plan.revision,
    summaryHash: f.center.preview({ id: plan.id }).summaryHash, requestId: "publication:prior:seed" });
  f.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      const id = index ? randomUUID() : prototype.id;
      f.store.put("run", { ...prototype, id, requestId: "publication:prior:" + id, state: "completed", createdAt: at, updatedAt: at });
    }
  });
  const reports = [];
  t.mock.method(f.repo, "reportQuery", report => reports.push(report));
  const startedAt = performance.now();
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const duration = performance.now() - startedAt;
  assert.equal(run.linked.length, 1);
  assert.equal(f.store.get("run", run.linked[0].id).planId, plan.id);
  const reads = reports.filter(report => report.operation === "read");
  const biggestRead = Math.max(...reads.map(report => report.rows));
  t.diagnostic("10k same-plan historical runs: start " + duration.toFixed(2) + "ms, largest read " + biggestRead + " rows");
  assert.ok(biggestRead < 20, "task plan start should avoid decoding finished executions");
});

test("scheduled plan conflicts fetch only active or overlapping task-owned candidates for selected plans", t => {
  const f = fixture(t);
  const [selected, other] = f.plans.map(plan => plan.id);
  const plain = { planId: selected, state: "completed", source: "publication_task",
    createdAt: "2026-11-18T04:00:00.000Z", updatedAt: "2026-11-18T04:15:00.000Z" };
  const insert = f.repo.db.prepare("INSERT INTO settings (id,data) VALUES (?,?)");
  const save = (id, fields = {}) => {
    const key = "plan-center:run:" + id;
    insert.run(key, JSON.stringify({ id: key, value: { id, ...plain, ...fields } }));
  };
  f.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) save("finished-" + index);
    save("active-before-the-window", { state: "blocked" });
    const window = { createdAt: "2026-11-19T12:15:00.000999+08:00", updatedAt: "2026-11-19T12:15:00.001+08:00" };
    save("active-overlap", { ...window, state: "waiting" });
    save("terminal-overlap", window);
    save("legacy-compact-offset", { createdAt: "2026-11-19T12:14:59.999+0800", updatedAt: "2026-11-19T12:15:00.001+0800" });
    save("excluded-manual", { ...window, state: "waiting", source: "manual" });
    save("excluded-plan", { ...window, state: "waiting", planId: other });
  });
  const reports = [];
  t.mock.method(f.repo, "reportQuery", report => reports.push(report));
  const startedAt = performance.now();
  const candidates = f.repo.publicationTaskPlanConflictCandidates([selected], Date.parse("2026-11-19T04:15:00.000Z"));
  assert.deepEqual(candidates.map(row => row.value.id),
    ["active-before-the-window", "active-overlap", "terminal-overlap", "legacy-compact-offset"]);
  assert.deepEqual(reports.map(report => report.rows), [4]);
  t.diagnostic("10k same-plan terminal runs: scheduled conflict candidates " + (performance.now() - startedAt).toFixed(2) + "ms, " + candidates.length + " decoded rows");
});

test("publication task page IPC returns only its linked plan options and searches linked plan titles", t => {
  const f = planLinkFixture(t);
  const plan = f.plan("Linked query target");
  const task = f.send("save", { expectedRevision: null, task: { ...f.task([plan.id]), title: "Paged task" } });

  const page = f.send("page", { query: "Linked query", status: "", page: 1, pageSize: 50 });
  assert.equal(page.total, 1);
  assert.equal(page.tasks[0].task.id, task.id);
  assert.deepEqual(page.plans.map(row => row.id), [plan.id]);
  assert.deepEqual(f.send("plans").map(row => row.id), [plan.id]);
});

test("task pages check linked plan state without regenerating timeline entries", t => {
  const f = planLinkFixture(t);
  const plan = f.plan("Plan with browser activity");
  const task = f.send("save", { expectedRevision: null, task: f.task([plan.id]) });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const child = f.store.get("run", run.linked[0].id);
  const prefixRead = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    assert.notEqual(args[0], "plan-center:activity:", "task listings should not load browser activity for the execution timeline");
    return prefixRead(...args);
  });
  const summary = () => f.send("page", { query: "", status: "", page: 1, pageSize: 50 }).tasks[0].run;
  assert.ok(["running", "waiting"].includes(summary().state));

  f.repo.save("settings", { id: "publication-task:run:" + run.id, value: { ...run, state: "completed" } });
  f.store.put("run", { ...child, state: "running", reason: "FIXTURE_PENDING_INFO" });
  assert.equal(summary().state, "waiting");
  assert.match(summary().detail, /FIXTURE_PENDING_INFO/u);
  f.store.put("run", { ...child, state: "completed" });
  assert.equal(summary().state, "completed");
});

test("publication ticks only rebuild changed linked timelines and record late activity without a newer timestamp", t => {
  const f = planLinkFixture(t);
  const first = f.plan("先完成的计划"), second = f.plan("仍在等待的计划");
  const task = f.send("save", { expectedRevision: null, task: f.task([first.id, second.id]) });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const finished = f.store.get("run", run.linked[0].id);
  const [item] = f.store.all("item", { field: "runId", values: [finished.id] });
  const at = f.studio.now().toISOString();
  const scope = { runId: finished.id, itemId: item.id, attemptId: "fixture", stage: "music_submit", at };
  const stage = { id: "fixture", runId: finished.id, itemId: item.id, stage: "music_submit", state: "waiting",
    idempotencyKey: "fixture", requestHash: "fixture", ordinal: 1, createdAt: at, updatedAt: at };
  f.store.put("stage", stage);
  f.store.put("run", { ...finished, state: "completed" });
  f.tick();
  f.tick();
  assert.equal(f.send("history", { id: task.id })[0].linked.length, 2);
  f.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      f.repo.save("settings", { id: "plan-center:activity:unrelated-" + index, value: {
        ...scope, step: "opening", runId: "unrelated",
      } });
    }
  });

  const reads = [];
  t.mock.method(f.repo, "reportQuery", query => reads.push(query));
  const timelineReads = () => reads.filter(query =>
    query.name === "prefix.settings" || /^plan-center\.(?:stage|publish|activity)\.by-runs$/u.test(query.name));
  const samples = [];
  for (let index = 0; index < 5; index++) {
    const startedAt = performance.now();
    f.tick();
    samples.push(performance.now() - startedAt);
  }
  t.diagnostic("Idle publication ticks with 10k unrelated browser events: median " +
    samples.sort((a, b) => a - b)[2].toFixed(2) + "ms, " + timelineReads().length + " timeline queries");
  assert.equal(timelineReads().length, 0, "unchanged linked plans must avoid rebuilding their timelines");

  reads.length = 0;
  f.repo.save("settings", { id: "plan-center:activity:late-browser", value: { ...scope, step: "receive" } });
  f.store.put("stage", { ...stage, state: "succeeded" });
  const publication = { id: "fixture-publication", runId: finished.id, itemId: item.id, platform: "fanqie",
    accountId: "account", bindingId: "binding", ordinal: 1, idempotencyKey: "publish-once", requestHash: "publish-once",
    state: "published", createdAt: at, updatedAt: at };
  f.store.put("publish", publication);
  f.tick();
  assert.ok(reads.some(query => query.name === "plan-center.activity.by-runs" && query.rows === 1));
  assert.equal(reads.filter(query => query.name === "plan-center.stage.by-runs").length, 1);
  const activityLogs = () => f.send("history", { id: task.id })[0].logs.filter(event => event.planRunId === finished.id);
  const refreshed = activityLogs();
  assert.ok(refreshed.some(event => event.detail.includes("接收歌曲文件")));
  assert.ok(refreshed.some(event => event.stage === "music_submit" && event.detail.includes("已完成")));
  assert.ok(refreshed.some(event => event.stage === "publish:fanqie" && event.detail.includes("fanqie发布")));
  assert.ok(!refreshed.some(event => event.detail.includes("打开创作页面")));
  f.tick();
  assert.deepEqual(activityLogs(), refreshed);
  f.send("stop", { id: task.id });
  assert.equal(f.repo.db.prepare("SELECT count(*) AS total FROM temp.plan_timeline_observed").get().total, 0);
});

test("publication timeline activity survives a rolled-back tick and commits by another connection", t => {
  const prefix = "rainfall-core-perf-fixture-";
  const fixtureRoot = createPerformanceFixture(prefix);
  const database = path.join(fixtureRoot, "timeline.sqlite");
  const outside = new Repository(database);
  const f = planLinkFixture(t, new Repository(database));
  t.after(() => {
    outside.close();
    removePerformanceFixture(fixtureRoot, prefix);
  });
  const plan = f.plan("需要跟踪迟到步骤的计划");
  const task = f.send("save", { expectedRevision: null, task: f.task([plan.id]) });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const planRunId = run.linked[0].id;
  const [item] = f.store.all("item", { field: "runId", values: [planRunId] });
  f.tick();
  const activity = { id: "plan-center:activity:external", value: {
    runId: planRunId, itemId: item.id, step: "form", stage: "music_submit", at: f.studio.now().toISOString(),
  } };
  outside.save("settings", activity);
  const observedSteps = () => f.send("history", { id: task.id })[0].logs.filter(event => event.kind === "step");
  assert.throws(() => f.repo.transaction(() => {
    f.tick();
    assert.equal(observedSteps().length, 1);
    throw Error("FIXTURE_ROLLBACK");
  }), /FIXTURE_ROLLBACK/u);
  assert.deepEqual(observedSteps(), []);
  f.tick();
  assert.equal(observedSteps().length, 1);
  assert.match(observedSteps()[0].detail, /填写歌曲信息/u);
  f.tick();
  assert.equal(observedSteps().length, 1);
  assert.equal(f.repo.db.prepare("SELECT count(*) AS total FROM temp.plan_timeline_observed").get().total, 1);
  const runKey = "publication-task:run:" + run.id;
  const stored = outside.get("settings", runKey).value;
  outside.save("settings", { id: runKey, value: { ...stored, state: "stopped" } });
  f.tick();
  assert.equal(f.repo.db.prepare("SELECT count(*) AS total FROM temp.plan_timeline_observed").get().total, 0);
});

test("publication timeline rebuild cannot reintroduce expired stage records", t => {
  const f = planLinkFixture(t);
  const plan = f.plan("持续等待的计划");
  const task = f.send("save", { expectedRevision: null, task: f.task([plan.id]) });
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const planRunId = run.linked[0].id;
  const [item] = f.store.all("item", { field: "runId", values: [planRunId] });
  const at = f.studio.now().toISOString();
  const stage = { id: "long-lived-stage", runId: planRunId, itemId: item.id, stage: "music_submit", state: "waiting",
    idempotencyKey: "long-running", requestHash: "long-running", ordinal: 1, createdAt: at, updatedAt: at };
  f.store.put("stage", stage);
  f.tick();
  const observedSteps = () => f.send("history", { id: task.id })[0].logs.filter(event => event.kind === "step");
  assert.equal(observedSteps().length, 1);
  f.clock("2026-11-28T04:30:00Z");
  f.store.put("stage", { ...stage, reason: "与歌词服务核对中" });
  f.tick();
  assert.deepEqual(observedSteps(), []);
  assert.ok(f.store.get("stage", stage.id));
});

test("publication task history pages keep archived executions and merge scoped legacy timeline entries", t => {
  const f = planLinkFixture(t);
  const linkedPlan = f.plan("历史关联计划");
  const task = f.send("save", { expectedRevision: null, task: f.task([linkedPlan.id]) });
  const unrelatedTask = f.send("save", { expectedRevision: null, task: f.task([linkedPlan.id]) });
  const at = "2026-11-20T04:30:00.000Z", earlier = "2026-11-19T23:30:00.000Z";
  const old = randomUUID(), runId = randomUUID(), unrelatedRun = randomUUID(), planRunId = randomUUID();
  const shared = { source: "manual", taskId: task.id, state: "completed", detail: "Synthetic history",
    snapshot: { ...task, prepareContract: false }, plans: [{ id: linkedPlan.id, revision: linkedPlan.revision, title: linkedPlan.title }],
    linked: [{ id: planRunId, planId: linkedPlan.id, owned: true }], startedAt: at, updatedAt: at };
  const saveRun = (id, fields) => f.repo.save("settings", { id: "publication-task:run:" + id, value: { id, ...shared, ...fields } });
  saveRun(old, { snapshot: task });
  saveRun(runId, { logs: [
    { at, detail: "legacy without id", state: "running" },
    { id: "legacy-explicit", at: earlier, detail: "legacy before", state: "running", kind: "plan" },
    { at, detail: "legacy tie", state: "running" },
  ] });
  saveRun(unrelatedRun, { taskId: unrelatedTask.id });
  const saveLog = (id, fields = {}) => f.repo.save("settings", { id: "publication-task:execution-log:" + runId + ":" + id,
    value: { id, at, runId, taskId: task.id, detail: id, state: "waiting", kind: "step", ...fields } });
  saveLog("native-B");
  saveLog("native-A");
  saveLog("wrong-run", { runId: old });
  saveLog("wrong-task", { taskId: unrelatedTask.id });
  f.send("delete", { id: task.id, expectedRevision: task.revision });

  const historyPage = f.send("historyPage", { id: task.id, page: 1, pageSize: 1 });
  assert.deepEqual(historyPage, { page: 1, pageSize: 1, total: 2, runs: [{
    id: runId, taskId: task.id, source: "manual", state: "completed", startedAt: at, updatedAt: at,
    prepareContract: false, plans: shared.plans, linked: shared.linked,
  }] });
  const last = f.send("historyPage", { id: task.id, page: 500, pageSize: 1 });
  assert.equal(last.page, 2);
  assert.equal(last.runs[0].id, old);
  assert.equal(Object.hasOwn(last.runs[0], "prepareContract"), false);
  assert.deepEqual(f.send("historyPage", { id: task.id, page: 1, pageSize: 1, anchorRunId: old }), last,
    "anchor must land on the page containing the older row even when start times tie");
  assert.deepEqual(f.send("historyPage", { id: task.id, page: 1, pageSize: 1, anchorRunId: unrelatedRun }), historyPage,
    "a run belonging to another task must not affect pagination");
  assert.deepEqual(f.send("historyPage", { id: task.id, page: 9, pageSize: 1, anchorRunId: randomUUID() }), last);
  assert.deepEqual(f.send("historyPage", { id: randomUUID(), page: 4 }), { runs: [], page: 1, pageSize: 20, total: 0 });

  const firstTimeline = f.send("timelinePage", { id: task.id, runId, page: 1, pageSize: 2 });
  const nextTimeline = f.send("timelinePage", { id: task.id, runId, page: 2, pageSize: 2 });
  const lastTimeline = f.send("timelinePage", { id: task.id, runId, page: 999, pageSize: 2 });
  assert.equal(firstTimeline.total, 5);
  assert.equal(lastTimeline.page, 3);
  assert.deepEqual([...firstTimeline.logs, ...nextTimeline.logs, ...lastTimeline.logs].map(log => [log.id, log.kind]), [
    ["legacy-explicit", "plan"], [runId + ":legacy:0", "task"], [runId + ":legacy:2", "task"], ["native-B", "step"], ["native-A", "step"],
  ]);
  assert.throws(() => f.send("timelinePage", { id: unrelatedTask.id, runId }), /NOT_FOUND/u);
  assert.throws(() => f.send("timelinePage", { id: task.id, runId: randomUUID() }), /NOT_FOUND/u);
  assert.deepEqual(f.send("timelinePage", { id: unrelatedTask.id, runId: unrelatedRun, page: 5 }),
    { logs: [], page: 1, pageSize: 100, total: 0 });
  // The old interface still sends complete snapshots and merges all logs.
  assert.deepEqual(f.send("history", { id: task.id })[0].logs.map(log => log.id),
    [...firstTimeline.logs, ...nextTimeline.logs, ...lastTimeline.logs].map(log => log.id));
});

test("publication task history pages and timelines deserialize only requested rows with 10k executions and logs", t => {
  const f = planLinkFixture(t);
  const id = randomUUID(), runId = randomUUID();
  const oldest = Date.parse("2026-11-20T04:30:00.000Z");
  const size = 10_000;
  f.repo.transaction(() => {
    for (let index = 0; index < size; index++) {
      const key = index === size - 1 ? runId : randomUUID();
      const at = new Date(oldest + index * 1000).toISOString();
      f.repo.save("settings", { id: "publication-task:run:" + key, value: {
        id: key, taskId: id, source: "manual", state: "completed", startedAt: at, updatedAt: at,
        snapshot: {}, plans: [], linked: [], logs: [{ at, detail: "Historical inline event ".repeat(10), state: "running" }],
      } });
      const logId = String(index);
      f.repo.save("settings", { id: "publication-task:execution-log:" + runId + ":" + logId, value: {
        id: logId, taskId: id, runId, at, detail: "Indexed event ".repeat(10), state: "running", kind: "step",
      } });
    }
  });
  const before = f.send("history", { id });
  const beforeBytes = Buffer.byteLength(JSON.stringify(before));
  assert.equal(before.length, size);
  assert.equal(before[0].logs.length, size + 1);
  const reports = [];
  t.mock.method(f.repo, "reportQuery", report => reports.push(report));
  const prefixRead = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    assert.ok(!args[0].startsWith("publication-task:"), "paging must not deserialize history through a prefix scan");
    return prefixRead(...args);
  });
  const history = f.send("historyPage", { id });
  const timeline = f.send("timelinePage", { id, runId, page: 100 });
  assert.equal(history.total, size);
  assert.equal(history.runs.length, 20);
  assert.equal(history.runs[0].id, runId);
  assert.equal(timeline.total, size + 1);
  assert.equal(timeline.logs.length, 100);
  assert.equal(timeline.logs[0].id, "9900");
  const bytes = Buffer.byteLength(JSON.stringify(history)) + Buffer.byteLength(JSON.stringify(timeline));
  assert.ok(beforeBytes > bytes * 100, "history and timeline response must stay page-sized");
  assert.deepEqual(reports.filter(report => report.operation === "read").map(report => report.rows), [20, 100]);
  const measure = operation => {
    const samples = [];
    for (let index = 0; index < 7; index++) {
      const startedAt = performance.now();
      operation();
      samples.push(performance.now() - startedAt);
    }
    return samples.sort((a, b) => a - b)[3].toFixed(2);
  };
  const historyMs = measure(() => f.send("historyPage", { id }));
  const timelineMs = measure(() => f.send("timelinePage", { id, runId, page: 100 }));
  t.diagnostic(`Task history ${beforeBytes} → ${bytes} bytes combined; history median ${historyMs}ms; deep timeline median ${timelineMs}ms`);
});

test("publication task timeline pages stay compatible during deferred indexing of an old library", async t => {
  const f = planLinkFixture(t);
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const database = path.join(root, "library.sqlite");
  const id = randomUUID(), runId = randomUUID(), indexName = "settings_publication_task_log_scope_time_idx";
  const activityIndex = "settings_plan_center_activity_run_idx";
  const at = "2026-11-20T04:30:00.000Z";
  const indexExists = name => !!repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name);
  let repo = new Repository(database);
  try {
    repo.transaction(() => {
      repo.save("settings", { id: "publication-task:run:" + runId, value: {
        id: runId, taskId: id, source: "manual", state: "completed", startedAt: at, updatedAt: at,
        snapshot: {}, plans: [], linked: [], logs: [{ at, detail: "Historical event", state: "running" }],
      } });
      for (let index = 0; index < 2_001; index++) {
        const logId = String(index);
        repo.save("settings", { id: "publication-task:execution-log:" + runId + ":" + logId, value: {
          id: logId, taskId: index === 0 ? id : "unrelated-task", runId, at, detail: logId, state: "running", kind: "step",
        } });
      }
      repo.save("settings", { id: "plan-center:activity:legacy", value: { runId, step: "receive", at } });
      repo.save("settings", { id: "plan-center:activity:unrelated", value: { runId: "other", step: "opening", at } });
    });
    repo.db.exec(`DROP INDEX ${indexName}; DROP INDEX ${activityIndex}`);
    repo.close();
    repo = new Repository(database);
    assert.equal(indexExists(indexName), false);
    assert.equal(indexExists(activityIndex), false);
    const read = () => mod.exports.callPublicationTasks({ ...f.studio, repo }, "publicationTasks.timelinePage", { id, runId });
    const readActivity = () => repo.planCenterRowsByRunIds("activity", [runId]).map(row => row.id);
    const before = read();
    assert.equal(before.total, 2);
    assert.deepEqual(before.logs.map(log => log.id), [runId + ":legacy:0", "0"]);
    assert.deepEqual(readActivity(), ["plan-center:activity:legacy"]);
    await repo.waitForDeferredIndexMigration();
    assert.equal(indexExists(indexName), true);
    assert.equal(indexExists(activityIndex), true);
    assert.deepEqual(read(), before);
    assert.deepEqual(readActivity(), ["plan-center:activity:legacy"]);
  } finally {
    await repo.waitForDeferredIndexMigration();
    repo.close();
    removePerformanceFixture(root, prefix);
  }
});

test("publication plan picker filters eligible records and keeps duplicate titles and selection order across pages", t => {
  const f = planLinkFixture(t);
  const first = f.plan("Étude %_"), second = f.plan("Étude %_");
  f.clock("2026-11-21T04:30:00Z");
  const renamedId = randomUUID();
  f.repo.save("accountLocalArtists", { id: renamedId, revision: 2, name: "歌手 Äda", defaults: {} });
  const renamed = f.plan("重命名艺人的计划");
  f.store.put("plan", {
    ...renamed, artistId: renamedId, artistSnapshot: { id: renamedId, revision: 1, name: "旧艺人", defaults: {} },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
  });
  const accountId = randomUUID();
  f.repo.save("accounts", { id: accountId, provider: "fanqie", name: "Offline Fanqie account" });
  const fanqie = f.plan("番茄目录上传", {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] },
      publications: [{ platform: "fanqie", accountId, accountKey: "a".repeat(64), configurationHash: "b".repeat(64) }] },
  });
  const legacyManual = f.plan("Source draft", { origin: "manual" });
  const creation = f.plan("Unlinked draft", {
    material: { source: "creation" }, songType: "vocal",
    creationDraft: { title: "Unlinked draft", lyrics: "fixture lyrics", style: "folk" },
  });
  const lyricsOnly = f.plan("Lyrics only", { outputs: { lyrics: true, cover: false, music: false } });

  const pages = [1, 2, 3, 4].map(page => f.send("plansPage", { page, pageSize: 1 }));
  assert.deepEqual(pages.map(page => page.plans[0].id), [renamed.id, fanqie.id, first.id, second.id]);
  assert.ok(pages.every(page => page.total === 4 && page.pageSize === 1));
  assert.equal(pages[2].plans[0].repeatedTitle, true);
  assert.equal(pages[3].plans[0].repeatedTitle, true);
  assert.equal(f.send("plansPage", { page: 9, pageSize: 1 }).page, 4);
  assert.deepEqual(f.send("plansPage", { query: "ÉTUDE %_" }).plans.map(plan => plan.id), [first.id, second.id]);
  assert.deepEqual(f.send("plansPage", { query: "ÉTUDE %_ PLAN ARTIST" }).plans.map(plan => plan.id), [first.id, second.id]);
  assert.deepEqual(f.send("plansPage", { query: "Plan ARTIST" }).plans.map(plan => plan.id), [first.id, second.id]);
  const renamedPage = f.send("plansPage", { query: "歌手 äDA" });
  assert.equal(renamedPage.plans[0].id, renamed.id);
  assert.equal(renamedPage.plans[0].artistName, "歌手 Äda");
  assert.equal(f.send("plansPage", { query: "旧艺人" }).total, 0);
  assert.deepEqual(f.send("plansPage", { query: fanqie.id.toUpperCase() }).plans.map(plan => plan.id), [fanqie.id]);
  assert.equal(f.send("plansPage", { query: "no results" }).page, 1);
  assert.deepEqual(f.send("plansByIds", {
    ids: [second.id, legacyManual.id, fanqie.id, first.id, second.id, creation.id, lyricsOnly.id, randomUUID()],
  }).map(plan => [plan.id, !!plan.repeatedTitle]), [[second.id, true], [fanqie.id, false], [first.id, true]]);
  assert.deepEqual(f.send("plansByIds", { ids: [] }), []);
  assert.throws(() => f.send("plansPage", { pageSize: 101 }));
  assert.throws(() => f.send("plansPage", { query: "a".repeat(501) }));
  assert.throws(() => f.send("plansByIds", { ids: Array.from({length: 21}, () => randomUUID()) }));
  assert.deepEqual(f.send("plans").map(plan => plan.repeatedTitle), [undefined, undefined, undefined, undefined]);
});

test("publication plan picker decodes one page in a 10k-plan library", t => {
  const f = planLinkFixture(t);
  const base = f.plan("Fixture plan");
  f.repo.transaction(() => {
    for (let index = 1; index < 10_000; index++) {
      const id = randomUUID();
      f.repo.save("settings", { id: "plan-center:plan:" + id, value: { ...base, id, title: `合成计划 ${index}` } });
    }
  });
  const prefixRead = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    assert.notEqual(args[0], "plan-center:plan:", "picker must not deserialize the full plan catalog");
    return prefixRead(...args);
  });
  const readPage = () => f.send("plansPage", { pageSize: 50 });
  const readSearch = () => f.send("plansPage", { query: "合成计划 9999", pageSize: 50 });
  const measure = read => {
    const samples = [];
    for (let index = 0; index < 10; index++) {
      const start = performance.now();
      read();
      samples.push(performance.now() - start);
    }
    return samples.sort((a, b) => a - b)[5].toFixed(2);
  };
  const first = readPage();
  assert.equal(first.total, 10_000);
  assert.equal(first.plans.length, 50);
  const bytes = Buffer.byteLength(JSON.stringify(first));
  assert.ok(bytes < 15_000, "only a single page of plan metadata may cross IPC");
  assert.deepEqual(readSearch().plans.map(plan => plan.title), ["合成计划 9999"]);
  assert.equal(f.send("plansPage", { page: 2000, pageSize: 50 }).page, 200);
  t.diagnostic(`Picker 10000 plans: sent ${first.plans.length} rows / ${bytes} bytes; page median ${measure(readPage)}ms; search median ${measure(readSearch)}ms`);
});

test("publication plan picker stays compatible while its new indexes are built for an old library", async t => {
  const f = planLinkFixture(t);
  const sample = f.plan("旧库计划");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-plan-picker-index-"));
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("rainfall-plan-picker-index-") && fs.realpathSync(root) === root);
  const database = path.join(root, "library.sqlite");
  let repo;
  try {
    repo = new Repository(database);
    const expected = [sample.id, randomUUID()];
    repo.transaction(() => {
      for (let index = 0; index < 2_001; index++) {
        const id = expected[index] ?? randomUUID();
        repo.save("settings", { id: "plan-center:plan:" + id, value: {
          ...sample, id, material: {}, title: index < 2 ? sample.title : `旧计划 ${index}`,
        } });
      }
    });
    const indexNames = ["settings_publication_picker_v2_created_idx", "settings_publication_picker_v2_title_idx"];
    repo.db.exec(`DROP INDEX ${indexNames[0]}; DROP INDEX ${indexNames[1]}`);
    repo.close();
    repo = new Repository(database);
    const pickerIndexes = () => repo.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN (?,?) ORDER BY name").all(...indexNames).map(row => row.name);
    assert.deepEqual(pickerIndexes(), []);
    const read = () => mod.exports.callPublicationTasks({ ...f.studio, repo }, "publicationTasks.plansPage", {
      query: "旧库计划", page: 2, pageSize: 1,
    });
    const before = read();
    assert.equal(before.total, 2);
    assert.deepEqual(before.plans.map(plan => [plan.id, plan.repeatedTitle]), [[expected[1], true]]);
    await repo.waitForDeferredIndexMigration();
    assert.deepEqual(pickerIndexes(), indexNames);
    assert.deepEqual(read(), before);
  } finally {
    if (repo) {
      await repo.waitForDeferredIndexMigration();
      repo.close();
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("publication plan picker finds standalone Migu plans with older partial indexes present", async t => {
  const f = planLinkFixture(t);
  const sample = f.plan("已有歌曲计划");
  const accountId = randomUUID(), promptTemplateId = randomUUID();
  f.repo.save("accounts", { id: accountId, provider: "migu", name: "离线咪咕账号" });
  f.repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "离线提示词引擎" });
  const template = mod.exports.saveMiguTemplate(f.repo, { accountId, promptTemplateId, name: "离线模板",
    language: "中文", instrumental: false, genres: ["国风"], copyrightScope: "全球",
    creatorDeclaration: "AI工具原创生成", aName: "A 版", bName: "B 版" });

  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const directory = path.join(root, "手填上传目录");
  const database = path.join(root, "library.sqlite");
  const title = "旧库咪咕定时发布";
  const plans = [undefined, directory].map(miguUploadDirectory => f.plan(title, {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "migu", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:migu"], edges: [] },
      publications: [{ platform: "migu", accountId, miguTemplateId: template.id, miguUploadDirectory }] },
  }));
  const oldIndexes = ["settings_publication_picker_created_idx", "settings_publication_picker_title_idx"];
  const newIndexes = ["settings_publication_picker_v2_created_idx", "settings_publication_picker_v2_title_idx"];
  let repo;
  try {
    repo = new Repository(database);
    repo.transaction(() => {
      for (const plan of plans) repo.save("settings", { id: "plan-center:plan:" + plan.id, value: plan });
      for (let index = 0; index < 2_000; index++) {
        const id = randomUUID();
        repo.save("settings", { id: "plan-center:plan:" + id, value: { ...sample, id, title: `普通旧计划 ${index}` } });
      }
    });
    const legacyPredicate = `id GLOB 'plan-center:plan:*' AND CASE WHEN json_valid(data) THEN (
      COALESCE(json_extract(data, '$.value.origin'), '')<>'manual'
      AND COALESCE(json_extract(data, '$.value.material.source'), '')<>'creation'
      AND (json_extract(data, '$.value.outputs.music')=1 OR (
        json_array_length(data, '$.value.workflow.graph.nodes')=1
        AND json_extract(data, '$.value.workflow.graph.nodes[0]')='publish:fanqie'
        AND json_array_length(data, '$.value.workflow.graph.edges')=0))
    ) END`;
    for (const [index, field] of ["createdAt", "title"].entries()) {
      repo.db.exec(`DROP INDEX IF EXISTS ${newIndexes[index]};
        CREATE INDEX IF NOT EXISTS ${oldIndexes[index]}
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.${field}') END)
        WHERE ${legacyPredicate}`);
    }
    repo.close();
    repo = undefined;
    repo = new Repository(database);
    const existingIndexes = names => repo.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN (?,?) ORDER BY name")
      .all(...names).map(row => row.name);
    assert.deepEqual(existingIndexes(oldIndexes), oldIndexes);
    assert.deepEqual(existingIndexes(newIndexes), []);
    const find = page => mod.exports.callPublicationTasks({ ...f.studio, repo }, "publicationTasks.plansPage", { query: title, page, pageSize: 1 });
    const check = () => {
      const pages = [find(1), find(2)];
      assert.deepEqual(pages.map(page => page.total), [2, 2]);
      assert.deepEqual(pages.map(page => page.plans.map(option => [option.id, option.miguDirectory, option.repeatedTitle])),
        plans.map(plan => [[plan.id, true, true]]));
      const store = new mod.exports.CenterStore(repo);
      assert.deepEqual(plans.map(plan => store.get("plan", plan.id).workflow.publications[0].miguUploadDirectory),
        [undefined, directory]);
    };
    check();
    await repo.waitForDeferredIndexMigration();
    assert.deepEqual(existingIndexes(newIndexes), newIndexes);
    repo.close();
    repo = undefined;
    repo = new Repository(database);
    check();
  } finally {
    if (repo) {
      await repo.waitForDeferredIndexMigration();
      repo.close();
    }
    removePerformanceFixture(root, prefix);
  }
});

test("expanded publication task progress reads only its linked plans on a large plan library", t => {
  const f = planLinkFixture(t);
  const targetPlan = f.plan("Target plan");
  for (let index = 0; index < 5_000; index++) {
    const id = randomUUID();
    f.repo.save("settings", { id: `plan-center:plan:${id}`, value: { ...targetPlan, id, title: `Unrelated plan ${index}` } });
  }
  const task = f.send("save", { task: f.task([targetPlan.id]), expectedRevision: null });

  let allPlanScans = 0;
  const settingsByPrefix = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-center:plan:") allPlanScans++;
    return settingsByPrefix(...args);
  });

  const samples = [];
  let value;
  for (let sample = 0; sample < 30; sample++) {
    const startedAt = performance.now();
    value = f.send("progress", { id: task.id });
    samples.push(performance.now() - startedAt);
  }
  const p95 = [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
  assert.equal(value.length, 1);
  assert.equal(value[0].planId, targetPlan.id);
  assert.equal(value[0].title, targetPlan.title);
  assert.equal(value[0].state, "pending");
  assert.equal(allPlanScans, 0, "expanded progress must not enumerate the full plan library");
  t.diagnostic(`synthetic 5k plans: scoped task expansion P95 ${p95.toFixed(2)}ms; full plan scans ${allPlanScans}`);
  assert.ok(p95 <= 100, `scoped task expansion P95 ${p95.toFixed(2)}ms exceeds 100ms`);
});

function fixturePlanStage(f, run, itemId, stage, state, reason) {
  const id = randomUUID();
  f.store.put("stage", { id, runId: run.id, itemId, stage, ordinal: 1, idempotencyKey: id, requestHash: id, state,
    reason, createdAt: run.createdAt, updatedAt: run.updatedAt });
  f.center.refreshPublication(run.id);
  return id;
}

test("saving and starting a task only resolve its linked plans in a 10k-plan library", t => {
  const f = planLinkFixture(t);
  const first = f.plan("First selected plan"), second = f.plan("Second selected plan");
  f.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      const id = randomUUID();
      f.repo.save("settings", { id: "plan-center:plan:" + id, value: { ...first, id, title: `Unrelated plan ${index}` } });
    }
  });
  let fullReads = 0;
  const prefixRead = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-center:plan:") fullReads++;
    return prefixRead(...args);
  });
  const planOptionsRead = f.repo.settingsByIds.bind(f.repo), planLookups = [];
  t.mock.method(f.repo, "settingsByIds", ids => {
    const planKeys = ids.filter(id => id.startsWith("plan-center:plan:"));
    if (planKeys.length) planLookups.push(planKeys);
    return planOptionsRead(ids);
  });
  const planIds = [second.id, first.id], startedAt = performance.now();
  const task = f.send("save", { task: f.task(planIds), expectedRevision: null });
  const saveMs = performance.now() - startedAt;
  const start = performance.now();
  const run = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const startMs = performance.now() - start;
  t.diagnostic(`Save ${saveMs.toFixed(2)}ms, start ${startMs.toFixed(2)}ms; full plan reads ${fullReads}`);
  assert.deepEqual(run.plans.map(plan => plan.id), planIds);
  assert.deepEqual(run.linked.map(link => link.planId), [second.id]);
  assert.equal(fullReads, 0);
  const expectedKeys = planIds.map(id => "plan-center:plan:" + id);
  assert.deepEqual(planLookups, [expectedKeys, expectedKeys]);
});

test("publication may link Plan Center definitions but rejects current and legacy song creation records", t => {
  const f = planLinkFixture(t);
  const proper = f.plan("Scheduled material plan", {origin: "plan"});
  const existing = f.plan("Existing plan with no origin field");
  const legacy = f.plan("Single song from the former template", {origin: "manual"});
  const song = f.plan("Song title from Creation Center", {
    material: {source: "creation"}, songType: "vocal",
    creationDraft: {title: "Song title from Creation Center", lyrics: "fixture lyrics", style: "folk"},
  });
  assert.deepEqual(f.send("list").plans.map(plan => plan.id).sort(), [proper.id, existing.id].sort());
  assert.ok(f.center.listCreationTasks().some(task => task.planId === song.id));
  for (const plan of [legacy, song]) {
    const {summaryHash} = f.center.preview({id: plan.id});
    assert.throws(() => f.center.runForPublication({id: plan.id, expectedRevision: plan.revision, summaryHash,
      requestId: randomUUID()}, true), /PUBLICATION_PLAN_UNAVAILABLE/);
    const task = f.task([plan.id]);
    assert.throws(() => f.send("save", {task, expectedRevision: null}), /PUBLICATION_PLAN_UNAVAILABLE/);
    f.repo.save("settings", {id: "publication-task:definition:" + task.id, value: {
      ...task, enabled: true, revision: 1, cursor: "2026-11-20T04:30:00.000Z",
    }});
    f.send("start", {id: task.id, expectedRevision: 1, requestId: randomUUID()});
    f.tick();
    f.tick();
    const [stale] = f.send("history", { id: task.id });
    assert.equal(stale.state, "failed");
    assert.deepEqual(stale.planFailures, [{ planId: plan.id, reason: "PUBLICATION_PLAN_UNAVAILABLE" }]);
  }
  f.tick();
  assert.equal(f.center.list().runs.length, 0);
});

test("two tasks sharing a plan have distinct executions and stop their own run", t => {
  const f = planLinkFixture(t), plan = f.plan("共用计划");
  const tasks = ["任务甲", "任务乙"].map(title => f.send("save", {
    task: { ...f.task([plan.id]), title }, expectedRevision: null,
  }));
  const start = task => f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const first = start(tasks[0]);
  f.tick();
  const firstChild = f.send("history", { id: tasks[0].id })[0].linked[0].id;
  const second = start(tasks[1]);
  f.tick();
  assert.deepEqual(f.send("history", { id: tasks[1].id })[0].linked, []);
  assert.throws(() => mod.exports.executePlanCenter(f.studio, "planCenter.stop", { runId: firstChild }), /PLAN_TASK_OWNED_RUN/);

  f.send("stop", { id: first.id });
  f.tick();
  const secondRun = f.send("history", { id: tasks[1].id })[0];
  assert.equal(secondRun.id, second.id);
  assert.equal(secondRun.linked.length, 1);
  assert.notEqual(secondRun.linked[0].id, firstChild);
  assert.equal(f.store.get("run", firstChild).state, "stopped");
  assert.equal(f.store.get("run", secondRun.linked[0].id).stopRequested, false);
});

for (const first of ["task", "plan"]) test(`cross-center start reuses or rejects the active plan run when the ${first} starts first`, t => {
  const f = planLinkFixture(t), plan = f.plan("两个中心共用的计划");
  const task = f.send("save", { task: f.task([plan.id]), expectedRevision: null });
  const planCommand = (method, input) => mod.exports.executePlanCenter(f.studio, "planCenter." + method, input);
  const request = { id: plan.id, expectedRevision: plan.revision, source: "manual", requestId: randomUUID(),
    summaryHash: f.center.preview({ id: plan.id }).summaryHash };
  const startTask = () => {
    const parent = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
    f.tick();
    const child = f.send("history", { id: task.id })[0].linked[0];
    assert.ok(child);
    return { parent, child: f.store.get("run", child.id) };
  };
  const earlierTask = first === "task" ? startTask() : undefined;
  const earlierPlan = first === "plan" ? planCommand("run", request) : undefined;
  const { parent, child } = earlierTask ?? startTask();
  const activeRun = earlierTask ? child : earlierPlan;
  assert.equal(child.id, activeRun.id);
  assert.equal(child.planId, plan.id);
  assert.equal(f.center.list().runs.filter(run => run.planId === plan.id && ["running", "waiting", "blocked", "stopping"].includes(run.state)).length, 1);
  assert.deepEqual(planCommand("history", { id: plan.id }).runs.map(run => run.id), [activeRun.id]);
  assert.equal(planCommand("dashboard", {})[0].active.id, activeRun.id);
  assert.equal(f.send("list", { expandedTaskId: task.id }).tasks[0].planProgress[0].runId, activeRun.id);
  if (first === "task") {
    let conflict;
    try { planCommand("run", { ...request, requestId: randomUUID() }); } catch (error) { conflict = error; }
    assert.equal(conflict?.message, "ACTIVE_RUN");
    assert.equal(conflict?.activeRunId, activeRun.id);
    assert.ok(f.send("history", { id: task.id })[0].linked[0].owned);
    assert.throws(() => planCommand("stop", { runId: activeRun.id }), /PLAN_TASK_OWNED_RUN/);
    f.send("stop", { id: parent.id });
    assert.equal(f.store.get("run", activeRun.id).state, "stopped");
  } else {
    assert.equal(f.send("history", { id: task.id })[0].linked[0].owned, false);
    f.send("stop", { id: parent.id });
    assert.deepEqual(f.store.get("run", activeRun.id), activeRun);
  }
});

test("starting a task leaves a blocked standalone plan run available for its own retry", t => {
  const f = planLinkFixture(t), plan = f.plan("单独执行的共用计划");
  const { summaryHash } = f.center.preview({ id: plan.id });
  const direct = f.center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash, source: "manual", requestId: randomUUID() });
  const { itemId, stage } = f.center.next({ runId: direct.id });
  fixturePlanStage(f, direct, itemId, stage, "failed", "LYRIC_REVIEW_INVALID");
  const snapshot = f.store.get("run", direct.id);
  const task = f.send("save", { task: f.task([plan.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  f.tick();
  assert.deepEqual(f.store.get("run", direct.id), snapshot);
  assert.equal(f.send("history", { id: task.id })[0].linked.length, 1);
});

test("a scheduled task skips a plan already running independently in Plan Center", t => {
  const f = planLinkFixture(t), plan = f.plan("独立执行与定时执行共用的计划");
  const { summaryHash } = f.center.preview({ id: plan.id });
  const direct = f.center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash, source: "manual", requestId: randomUUID() });
  const task = f.send("save", { task: { ...f.task([plan.id]),
    execution: { kind: "scheduled", unit: "hour", minute: 31 } }, expectedRevision: null });
  f.clock("2026-11-20T04:31:01Z");
  f.tick();
  f.tick();
  const [run] = f.send("history", { id: task.id });
  assert.equal(run.source, "scheduled");
  assert.deepEqual(run.linked, []);
  assert.deepEqual(run.skippedPlanIds, [plan.id]);
  assert.deepEqual(f.store.get("run", direct.id), direct);
});

test("a scheduled task skips a plan when the atomic start detects a late active-run conflict", t => {
  const f = planLinkFixture(t), plan = f.plan("事务竞争中的计划");
  const activeRunId = randomUUID();
  f.center.runForPublication = () => {
    const error = new Error("ACTIVE_RUN");
    error.activeRunId = activeRunId;
    throw error;
  };
  const task = f.send("save", { task: { ...f.task([plan.id]),
    execution: { kind: "scheduled", unit: "hour", minute: 31 } }, expectedRevision: null });
  f.clock("2026-11-20T04:31:01Z");
  f.tick();
  const [run] = f.send("history", { id: task.id });
  assert.deepEqual(run.linked, []);
  assert.deepEqual(run.skippedPlanIds, [plan.id]);
  assert.match(run.detail, /定时已跳过计划/);
});

test("a scheduled task skips a plan occupied by another task and runs its other plans in order", t => {
  const f = planLinkFixture(t);
  const first = f.plan("独立计划一"), shared = f.plan("任务中心正在执行的计划"), last = f.plan("独立计划三");
  const { summaryHash } = f.center.preview({ id: shared.id });
  const occupied = f.center.runForPublication({ id: shared.id, expectedRevision: shared.revision, summaryHash, requestId: randomUUID() }, true);
  const task = f.send("save", { task: { ...f.task([first.id, shared.id, last.id]),
    execution: { kind: "scheduled", unit: "hour", minute: 31 } }, expectedRevision: null });
  const history = () => f.send("history", { id: task.id });

  f.clock("2026-11-20T04:31:01Z");
  f.tick();
  assert.deepEqual(history()[0].linked.map(link => link.planId), [first.id]);
  const [{ planProgress }] = f.send("list", { expandedTaskId: task.id }).tasks;
  assert.deepEqual(planProgress.find(row => row.planId === shared.id), {
    planId: shared.id, title: shared.title, state: "skipped", reason: "PUBLICATION_PLAN_SCHEDULE_SKIPPED", items: [],
  });
  assert.deepEqual(f.store.get("run", occupied.id), occupied);

  f.clock("2026-11-20T04:33:00Z");
  f.center.stop({ runId: occupied.id });
  const firstRunId = history()[0].linked[0].id;
  f.store.put("run", { ...f.store.get("run", firstRunId), updatedAt: f.studio.now().toISOString(), state: "completed" });
  f.tick();
  f.tick();
  assert.deepEqual(history()[0].linked.map(link => link.planId), [first.id, last.id]);
  assert.deepEqual(f.store.all("run").filter(run => run.planId === shared.id).map(run => run.id), [occupied.id]);
  const lastRunId = history()[0].linked.at(-1).id;
  f.store.put("run", { ...f.store.get("run", lastRunId), updatedAt: f.studio.now().toISOString(), state: "completed" });
  f.tick();
  assert.equal(history()[0].state, "completed");
  assert.equal(history()[0].planFailures, undefined);
});

test("a timed occurrence with only busy plans stays out of the queue and an existing queued occurrence settles", t => {
  const f = planLinkFixture(t), plan = f.plan("已被任务中心占用的计划");
  const { summaryHash } = f.center.preview({ id: plan.id });
  const occupied = f.center.runForPublication({ id: plan.id, expectedRevision: plan.revision, summaryHash, requestId: randomUUID() }, true);
  const task = f.send("save", { task: { ...f.task([plan.id]),
    execution: { kind: "scheduled", unit: "hour", minute: 31 } }, expectedRevision: null });
  const due = "2026-11-20T04:31:00.000Z";
  f.clock("2026-11-20T04:31:01Z");
  f.tick();
  assert.deepEqual(f.send("history", { id: task.id }), []);
  assert.equal(f.send("list").tasks[0].task.cursor, due);

  const queued = { id: randomUUID(), taskId: task.id, requestId: due, source: "scheduled", snapshot: task,
    state: "waiting", plans: f.send("list").plans, linked: [], detail: "等待上一轮结束",
    startedAt: due, updatedAt: due, logs: [] };
  f.repo.save("settings", { id: "publication-task:run:" + queued.id, value: queued });
  f.tick();
  f.tick();
  const [resolved] = f.send("history", { id: task.id });
  assert.equal(resolved.id, queued.id);
  assert.equal(resolved.state, "stopped");
  assert.deepEqual(resolved.linked, []);
  assert.deepEqual(f.store.all("run"), [occupied]);
});

test("a linked one-time plan runs its first step anew instead of reusing a previously generated work", t => {
  const f = planLinkFixture(t);
  const plan = f.plan("A reusable plan definition", {origin: "plan"});
  const preview = f.center.preview({id: plan.id});
  const previous = f.center.run({id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash,
    source: "manual", requestId: randomUUID()});
  f.store.put("run", {...previous, state: "completed"});
  const item = f.center.list().items.find(item => item.runId === previous.id);
  f.store.put("item", {...item, state: "completed", workId: randomUUID()});
  const task = f.send("save", {task: f.task([plan.id]), expectedRevision: null});
  f.send("start", {id: task.id, expectedRevision: task.revision, requestId: randomUUID()});
  f.tick();
  const linked = f.send("list").tasks[0].run.linked[0];
  assert.notEqual(linked.id, previous.id);
  assert.equal(linked.owned, true);
  assert.equal(f.store.get("run", linked.id).source, "publication_task");
  assert.equal(f.center.next({runId: linked.id}).stage, "dot");
});

for (const source of ["manual", "scheduled"]) test(`a new ${source} execution starts all plans in order after a blocked failure`, t => {
  const f = planLinkFixture(t);
  const [first, second, third] = [f.plan("创作"), f.plan("封面"), f.plan("发布")];
  const planIds = [first.id, third.id, second.id];
  const definition = f.task(planIds);
  const task = f.send("save", { task: { ...definition,
    ...(source === "scheduled" ? { execution: { kind: "scheduled", unit: "hour", minute: 31 } } : {}),
  }, expectedRevision: null });
  const start = () => f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const originalRun = start();
  const history = () => f.send("history", { id: task.id });
  f.tick();
  const blocked = f.store.get("run", history()[0].linked[0].id);
  const next = f.center.next({ runId: blocked.id });
  const failedAttemptId = fixturePlanStage(f, blocked, next.itemId, next.stage, "failed", "LYRIC_REVIEW_INVALID");
  f.tick();
  assert.deepEqual(history()[0].planFailures, [{ planId: first.id, reason: "LYRIC_REVIEW_INVALID" }]);
  for (const id of planIds.slice(1)) {
    f.tick();
    const { id: linkedId, planId } = history()[0].linked.at(-1);
    assert.equal(planId, id);
    f.store.put("run", { ...f.store.get("run", linkedId), state: "completed" });
  }
  f.tick();
  const previous = history()[0];
  assert.equal(previous.state, "partial");
  assert.equal(f.store.get("run", blocked.id).state, "blocked");

  f.clock("2026-11-20T04:31:01Z");
  if (source === "manual") start();
  f.tick();
  const current = () => history()[0];
  assert.notEqual(current().id, originalRun.id);
  assert.equal(current().source, source);
  const oldLinks = new Set(previous.linked.map(link => link.id));
  for (const [index, planId] of planIds.entries()) {
    assert.deepEqual(current().linked.map(link => link.planId), planIds.slice(0, index + 1));
    const link = current().linked[index];
    assert.equal(link.owned, true);
    assert.equal(oldLinks.has(link.id), false);
    const newRun = f.store.get("run", link.id);
    assert.equal(newRun.planId, planId);
    assert.equal(newRun.source, "publication_task");
    assert.equal(newRun.requestId, `publication:${current().id}:${planId}`);
    assert.equal(f.center.next({ runId: newRun.id }).attemptId, undefined);
    f.tick();
    assert.equal(current().linked.length, index + 1);
    f.store.put("run", { ...newRun, state: "completed" });
    f.tick();
  }
  assert.equal(current().state, "completed");
  assert.deepEqual(history()[1], previous);
  assert.equal(f.store.get("run", blocked.id).state, "failed");
  assert.equal(f.store.get("run", blocked.id).updatedAt, blocked.updatedAt);
  assert.equal(f.store.get("item", next.itemId).reason, "LYRIC_REVIEW_INVALID");
  assert.equal(f.store.get("stage", failedAttemptId).state, "failed");
  assert.throws(() => f.center.retry({ attemptId: failedAttemptId }), /STOP_REQUESTED/);
});

test("a fresh task waits for the prior task's unresolved plan attempt", t => {
  const f = planLinkFixture(t);
  const first = f.plan("创作", { count: 2 }), second = f.plan("发布");
  const preview = f.center.preview({ id: first.id });
  const prior = f.center.runForPublication({ id: first.id, expectedRevision: first.revision, summaryHash: preview.summaryHash,
    requestId: randomUUID() }, true);
  const items = f.store.all("item").filter(item => item.runId === prior.id);
  fixturePlanStage(f, prior, items[0].id, "dot", "failed", "FIXTURE_SOURCE_FAILED");
  const pending = fixturePlanStage(f, prior, items[1].id, "dot", "unknown", "FIXTURE_RECEIPT_PENDING");
  t.mock.method(f.center, "list", () => assert.fail("old task recovery should read only the linked run"));

  const task = f.send("save", { task: f.task([first.id, second.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  for (let tick = 0; tick < 4; tick++) f.tick();
  assert.equal(current().state, "waiting");
  assert.deepEqual(current().linked, []);
  assert.equal(current().planFailures, undefined);
  assert.equal(f.store.get("run", prior.id).state, "blocked");
  assert.equal(f.store.get("run", prior.id).stopRequested, false);
  assert.equal(f.store.get("stage", pending).state, "unknown");
  assert.equal(f.store.all("run").length, 1);

  f.center.reconcile({ attemptId: pending, status: "failed", evidenceId: "fixture-receipt-checked" });
  f.tick();
  assert.deepEqual(current().linked.map(link => link.planId), [first.id]);
  assert.notEqual(current().linked[0].id, prior.id);
  assert.equal(f.store.get("stage", pending).evidenceId, "fixture-receipt-checked");
});

for (const source of ["manual", "scheduled"]) test(`a ${source} rerun starts both plans fresh after its Fanqie upload ended with receipts to review`, t => {
  const f = planLinkFixture(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-fanqie-task-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  f.studio.root = root;
  const accountId = randomUUID(), accountKey = "a".repeat(64), configurationHash = "b".repeat(64);
  f.repo.save("accounts", { id: accountId, provider: "fanqie", name: "Offline Fanqie account" });
  const first = f.plan("日常"), upload = f.plan("番茄目录上传", {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] },
      publications: [{ platform: "fanqie", accountId, accountKey, configurationHash, fanqieBatch: { limit: 10, signContract: false } }] },
  });
  const task = f.send("save", {
    task: { ...f.task([first.id, upload.id]),
      ...(source === "scheduled" ? { execution: { kind: "scheduled", unit: "hour", minute: 40 } } : {}),
    }, expectedRevision: null,
  });
  const history = () => f.send("history", { id: task.id });
  const start = () => f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const completeFirst = () => {
    f.tick();
    const current = f.store.get("run", history()[0].linked[0].id);
    return f.store.put("run", { ...current, state: "completed" });
  };

  const previousTask = start();
  completeFirst();
  f.tick();
  const previousUpload = f.store.get("run", history()[0].linked[1].id);
  const initialIssue = "FANQIE_RECONCILIATION_REQUIRED";
  const issue = "FANQIE_BROWSER_CONNECTION_REQUIRED";
  const blocked = f.store.put("run", { ...previousUpload, state: "blocked", reason: initialIssue });
  f.tick();
  f.tick();
  const finishedTask = history()[0];
  assert.equal(finishedTask.id, previousTask.id);
  assert.equal(finishedTask.state, "partial");

  f.clock("2026-11-20T04:40:01Z");
  const updatedAt = f.studio.now().toISOString();
  f.store.put("run", { ...blocked, reason: issue, updatedAt });
  if (source === "manual") start();
  const firstRun = completeFirst();
  const currentTask = history()[0];
  assert.notEqual(currentTask.id, finishedTask.id);
  assert.equal(currentTask.source, source);
  assert.notEqual(firstRun.id, finishedTask.linked[0].id);
  assert.deepEqual(history()[0].linked.map(row => row.planId), [first.id]);
  const folder = path.join(root, "production", "fanqie", "accounts", accountId, "download-runs", blocked.id);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "batch.json");
  const received = { id: "recording-1", state: "uploaded", workId: "70001" };
  const batch = { id: blocked.id, accountKey, configurationHash, state: "needs_review", issue,
    preferences: { limit: 10, signContract: false }, items: [received, { id: "recording-2", state: "needs_review", issue }] };
  fs.writeFileSync(file, JSON.stringify(batch));
  f.tick();
  const current = history()[0];
  assert.equal(current.id, currentTask.id);
  assert.deepEqual(current.linked.map(row => row.planId), [first.id, upload.id]);
  assert.equal(current.linked[0].id, firstRun.id);
  assert.notEqual(current.linked[1].id, blocked.id);
  const fresh = f.store.get("run", current.linked[1].id);
  assert.equal(fresh.prepareContract, undefined);
  assert.equal(fresh.snapshot.workflow.publications[0].fanqieBatch.signContract, false);
  assert.equal(fresh.state, "running");
  assert.equal(fresh.requestId, `publication:${currentTask.id}:${upload.id}`);
  assert.equal(fresh.snapshot.workflow.publications[0].accountId, accountId);
  assert.equal(current.planFailures, undefined);
  assert.equal(current.skippedPlanIds, undefined);
  assert.equal(f.store.get("run", blocked.id).state, "failed");
  assert.equal(f.store.get("run", blocked.id).stopRequested, true);
  assert.equal(f.store.get("run", blocked.id).reason, issue);
  assert.equal(f.store.get("run", blocked.id).updatedAt, updatedAt);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), batch);
  assert.deepEqual(history()[1], finishedTask);
});

test("the next task starts Fanqie after a previous download batch lost its browser before submission", t => {
  const f = planLinkFixture(t);
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "rainfall-fanqie-connection-"));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(root)), temp);
    fs.rmSync(root, { recursive: true, force: true });
  });
  f.studio.root = root;
  const accountId = randomUUID(), accountKey = "a".repeat(64), configurationHash = "b".repeat(64);
  f.repo.save("accounts", { id: accountId, name: "番茄账号", provider: "fanqie" });
  const create = f.plan("日常"), upload = f.plan("番茄音乐平台上传", {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { accountId, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:fanqie"], edges: [] },
      publications: [{ platform: "fanqie", accountId, accountKey, configurationHash }] },
  });
  const { summaryHash } = f.center.preview({ id: upload.id });
  const old = f.center.runForPublication({ id: upload.id, expectedRevision: upload.revision, summaryHash, requestId: randomUUID() }, true, false);
  const issue = "FANQIE_BROWSER_CONNECTION_REQUIRED";
  f.store.put("run", { ...old, state: "blocked", reason: issue });
  const folder = path.join(root, "production", "fanqie", "accounts", accountId);
  const runPath = path.join(folder, "download-runs", old.id);
  const jobId = "c".repeat(64), itemId = "d".repeat(64);
  fs.mkdirSync(runPath, { recursive: true });
  fs.mkdirSync(path.join(folder, "uploads"), { recursive: true });
  const batch = { id: old.id, state: "needs_review", issue, accountKey, configurationHash, round: 1,
    preferences: { limit: 10, signContract: false }, active: { number: 1, trackIds: [itemId], signContract: false },
    items: [{ id: itemId, title: "窗边的灯", round: 1, state: "needs_review", issue }] };
  const batchFile = path.join(runPath, "batch.json");
  fs.writeFileSync(batchFile, JSON.stringify(batch));
  const jobFile = path.join(folder, "uploads", jobId + ".json");
  const job = { id: jobId, title: "窗边的灯", accountKey, phase: "unknown", pending: "opening-form", reason: issue,
    baselineIds: [], download: { batchId: old.id, id: itemId, audioSha256: "e".repeat(64), sourceIdentity: "fixture-source" } };
  fs.writeFileSync(jobFile, JSON.stringify({ ...job, pending: "first-step:confirm-upload" }));
  const task = f.send("save", { task: f.task([create.id, upload.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  f.tick();
  const first = f.store.get("run", current().linked[0].id);
  const firstItem = f.center.next({ runId: first.id });
  fixturePlanStage(f, first, firstItem.itemId, firstItem.stage, "failed", "PULE_AUDIO_SIZE");
  f.tick();
  f.tick();
  assert.match(current().detail, /另一次执行尚未结束/u);
  assert.deepEqual(current().linked.map(link => link.id), [first.id]);

  fs.writeFileSync(jobFile, JSON.stringify(job));
  f.tick();
  assert.deepEqual(current().planFailures, [{ planId: first.planId, reason: "PULE_AUDIO_SIZE" }]);
  assert.deepEqual(current().linked.map(link => link.planId), [create.id, upload.id]);
  assert.notEqual(current().linked[1].id, old.id);
  assert.equal(f.store.get("run", old.id).state, "failed");
  assert.deepEqual(JSON.parse(fs.readFileSync(jobFile, "utf8")), job);
  assert.deepEqual(JSON.parse(fs.readFileSync(batchFile, "utf8")), batch);
});

for (const hasReceipt of [true, false]) test(`Suno CN ${hasReceipt ? "with missing WAVs" : "without an old receipt"} preserves evidence and advances the task`, t => {
  const f = planLinkFixture(t);
  const music = f.plan("苏诺之音素素任务"), next = f.plan("后续上传计划");
  const task = f.send("save", { task: f.task([music.id, next.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  f.tick();
  const run = f.store.get("run", current().linked[0].id);
  const item = f.store.all("item", { field: "runId", values: [run.id] })[0];
  const accountId = randomUUID(), requestId = randomUUID(), attemptId = randomUUID();
  const reason = "WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN";
  const workflow = { accountId, mode: "musician", inspiration: "", maxRewrites: 0,
    graph: { nodes: ["lyrics", "music:suno_cn"], edges: [{ from: "lyrics", to: "music:suno_cn" }] },
    browserMusic: { provider: "suno_cn", accountId, inputs: { title: "title", style: "style", lyrics: "lyrics" } } };
  f.store.put("run", { ...run, state: "blocked", snapshot: { ...run.snapshot, workflow,
    material: { ...run.snapshot.material, source: "workflow" }, outputs: { ...run.snapshot.outputs, cover: true },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
  } });
  f.store.put("item", { ...item, state: "unknown", reason });
  const receipt = { trackingId: "suno-cn:" + requestId, songIds: [requestId + ":A", requestId + ":B"] };
  const retained = f.store.put("stage", { id: attemptId, idempotencyKey: attemptId, requestHash: attemptId,
    runId: run.id, itemId: item.id, stage: "music_submit", ordinal: 1, state: "unknown", reason,
    ...(hasReceipt ? { result: receipt } : {}), createdAt: run.createdAt, updatedAt: run.updatedAt });
  f.tick();
  f.tick();
  assert.deepEqual(current().linked.map(link => link.planId), [music.id, next.id]);
  assert.equal(current().planFailures[0].reason, hasReceipt ? "WORKFLOW_SUNO_CN_WAV_RECOVERY_REQUIRED" : "WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN");
  assert.deepEqual(f.store.get("stage", attemptId), retained);
  assert.equal(f.store.all("stage", { field: "runId", values: [run.id] }).length, 1);
});

for (const [scenario, name] of [
  ["receipt", "Qishui Studio task waits for release consent and advances after an unknown receipt"],
  ["retry", "Qishui Studio task advances after an unknown export retry even with an old waiting summary"],
  ["export", "a failed AI export releases the next plan while retaining the original review checkpoint"],
  ["stale-export", "a failed AI export releases the next plan even with a stale waiting summary"],
  ["review", "an interrupted AI export awaiting a receipt without a failure still requires review"],
]) test(name, t => {
  const preserveWaitingSummary = scenario === "retry" || scenario === "stale-export";
  const f = planLinkFixture(t);
  const accountId = randomUUID();
  f.repo.save("accounts", { id: accountId, provider: "qishui", name: "汽水账号" });
  mod.exports.saveQishuiStudioSettings(f.repo, {
    accountId, promptTemplateId: null, songType: "instrumental", region: "global", artistLink: "none", voice: "female",
  });
  const music = f.plan("汽水创作与发行", {
    artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, music: true, cover: false },
    workflow: { accountId, platform: "qishui", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["music:qishui_studio"], edges: [] },
      qishuiStudio: { creationMode: "inspiration", inspiration: "雨夜", style: "", lyrics: "" } },
  });
  const next = f.plan("下个计划");
  const task = f.send("save", { task: f.task([music.id, next.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  f.tick();
  const action = (method, input = {}) => mod.exports.planQishuiStudioAction(f.studio, "qishuiStudio" + method, input);
  const [job] = action("Jobs");
  const status = { requestId: job.input.requestId, title: "雨夜", step: "reviewing-authorization", state: "authorization" };
  action("Record", { runId: job.runId, status });
  f.tick();
  const current = () => f.send("history", { id: task.id })[0];
  assert.equal(current().state, "action_required");
  assert.deepEqual(current().linked.map(link => link.planId), [music.id]);
  const review = scenario.endsWith("export") || scenario === "review";
  const reason = review ? "QISHUI_AI_EXPORT_REVIEW_REQUIRED" :
    preserveWaitingSummary ? "QISHUI_EXPORT_RETRY_UNCONFIRMED" : "QISHUI_RELEASE_RECEIPT_UNKNOWN";
  const issue = "QISHUI_EXPORT_RETRY_EXHAUSTED";
  const screenshotId = randomUUID();
  action("Record", { runId: job.runId, status: {
    ...status, step: review ? "ai-export-review" : preserveWaitingSummary ? "export-retrying-1" : "waiting-review",
    state: "unknown", reason, screenshotId,
    ...(review ? { exportProgress: ["downloaded", "missing"], exportCanResume: true } : {}),
    ...(scenario.endsWith("export") ? { exportIssue: issue } : {}),
  } });
  const attempt = f.store.get("stage", job.attemptId);
  if (preserveWaitingSummary) f.store.put("run", { ...f.store.get("run", job.runId), state: "waiting" });
  assert.deepEqual(action("Jobs"), []);
  f.tick();
  if (scenario === "review") {
    assert.equal(current().state, "action_required");
    assert.deepEqual(current().linked.map(link => link.planId), [music.id]);
    assert.equal(current().planFailures, undefined);
    return;
  }
  assert.deepEqual(current().linked.map(link => link.planId), [music.id, next.id]);
  assert.deepEqual(current().planFailures, [{ planId: music.id, reason: review ? issue : reason }]);
  assert.equal(f.store.get("run", job.runId).state, review ? "blocked" : "failed");
  if (review) {
    assert.equal(attempt.result.exportCanResume, true);
    assert.deepEqual(attempt.result.exportProgress, ["downloaded", "missing"]);
    const second = f.store.get("run", current().linked[1].id);
    f.store.put("run", { ...second, state: "completed" });
    f.tick();
    f.tick();
    assert.equal(current().state, "partial");
    assert.equal(current().planFailures.length, 1);
    assert.equal(current().linked.length, 2);
    assert.deepEqual(action("Jobs"), []);
  }
  assert.equal(attempt.externalTaskId, job.input.requestId);
  assert.equal(attempt.result.screenshotId, screenshotId);
  assert.deepEqual(f.store.get("stage", job.attemptId), attempt);
});

test("an exhausted Pule receipt check lets the next plan run while preserving the unknown paid attempt", t => {
  const f = planLinkFixture(t);
  const music = f.plan("谱乐创作"), upload = f.plan("番茄音乐上传");
  const task = f.send("save", { task: f.task([music.id, upload.id]), expectedRevision: null });
  f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  f.tick();
  const run = f.store.get("run", current().linked[0].id);
  const item = f.store.all("item", { field: "runId", values: [run.id] })[0];
  const accountId = randomUUID(), attemptId = randomUUID();
  const workflow = { accountId, mode: "musician", inspiration: "", maxRewrites: 0,
    graph: { nodes: ["lyrics", "music:yourmusic"], edges: [{ from: "lyrics", to: "music:yourmusic" }] },
    browserMusic: { provider: "yourmusic", accountId, inputs: { title: "title", style: "style", lyrics: "lyrics" } } };
  f.store.put("run", { ...run, state: "blocked", snapshot: { ...run.snapshot, workflow,
    material: { ...run.snapshot.material, source: "workflow" }, outputs: { ...run.snapshot.outputs, cover: true },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } } } });
  const reason = "PULE_BROWSER_HISTORY_NOT_FOUND";
  f.store.put("item", { ...item, state: "unknown", reason });
  const evidence = f.store.put("stage", { id: attemptId, idempotencyKey: attemptId, requestHash: attemptId,
    runId: run.id, itemId: item.id, stage: "music_submit", ordinal: 1, state: "unknown", reason,
    result: { beforeSongIds: ["old-a", "old-b"], browserRecoveryExhausted: true },
    createdAt: run.createdAt, updatedAt: run.updatedAt });
  f.tick();
  f.tick();
  assert.deepEqual(current().linked.map(link => link.planId), [music.id, upload.id]);
  assert.deepEqual(current().planFailures, [{ planId: music.id, reason }]);
  assert.deepEqual(f.store.get("stage", attemptId), evidence);
});

test("a start failure preserves the old failed execution for recovery and advances the new task", t => {
  const f = planLinkFixture(t);
  const first = f.plan("创作"), second = f.plan("发布");
  const preview = f.center.preview({ id: first.id });
  const original = f.center.runForPublication({ id: first.id, expectedRevision: first.revision, summaryHash: preview.summaryHash,
    requestId: randomUUID() }, true);
  const next = f.center.next({ runId: original.id });
  fixturePlanStage(f, original, next.itemId, next.stage, "failed", "FIXTURE_SOURCE_FAILED");
  const blocked = f.store.get("run", original.id);
  f.center.options.prepareDownloads = plan => {
    if (plan.id === first.id) throw Error("DOWNLOAD_ROOT_REQUIRED");
    return [];
  };
  const task = f.send("save", { task: f.task([first.id, second.id]), expectedRevision: null });
  const started = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  assert.deepEqual(started.planFailures, [{ planId: first.id, reason: "DOWNLOAD_ROOT_REQUIRED" }]);
  assert.deepEqual(started.linked, []);
  assert.deepEqual(f.store.get("run", original.id), blocked);
  assert.equal(f.store.all("run").length, 1);
  f.tick();
  assert.deepEqual(current().linked.map(link => link.planId), [second.id]);
  assert.deepEqual(f.store.get("run", original.id), blocked);
});

test("a plan missing at startup is recorded in order and the remaining plans run", t => {
  const f = planLinkFixture(t);
  const removed = f.plan("已删除的计划"), remaining = f.plan("仍可执行的计划");
  const task = f.send("save", { task: f.task([removed.id, remaining.id]), expectedRevision: null });
  f.store.remove("plan", removed.id);
  const started = f.send("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  const current = () => f.send("history", { id: task.id })[0];
  assert.deepEqual(started.planFailures, [{ planId: removed.id, reason: "PUBLICATION_PLAN_UNAVAILABLE" }]);
  assert.deepEqual(started.linked, []);
  f.tick();
  const next = f.store.get("run", current().linked[0].id);
  assert.equal(next.planId, remaining.id);
  f.store.put("run", { ...next, state: "completed" });
  f.tick();
  assert.equal(current().state, "partial");
  assert.match(current().detail, /成功 1 个.*失败 1 个/);
  const progress = f.send("list", { expandedTaskId: task.id }).tasks[0].planProgress;
  assert.deepEqual(progress.map(plan => [plan.planId, plan.state]), [[removed.id, "failed"], [remaining.id, "completed"]]);
});

test("publication keeps advancing after a failed Plan Center stage and a removed queued plan", t => {
  const f = planLinkFixture(t);
  const plans = [1, 2, 3, 4].map(number => f.plan("计划 " + number));
  const task = f.send("save", { task: f.task(plans.map(plan => plan.id)), expectedRevision: null });
  const progress = () => f.send("list", { expandedTaskId: task.id }).tasks[0].planProgress;
  f.send("start", { id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  const current = () => f.send("history", { id: task.id })[0];
  f.tick();
  const first = f.store.get("run", current().linked[0].id);
  f.store.put("run", { ...first, state: "completed" });
  f.tick();
  const second = f.store.get("run", current().linked[1].id);
  const next = f.center.next({ runId: second.id });
  assert.equal(f.send("list").tasks[0].planProgress, undefined);
  assert.deepEqual(progress().map(plan => plan.state), ["completed", "waiting", "queued", "queued"]);
  const attemptId = fixturePlanStage(f, second, next.itemId, next.stage, "failed", "FIXTURE_STAGE_FAILED");
  assert.equal(f.store.get("run", second.id).state, "blocked");
  f.store.remove("plan", plans[2].id);
  f.tick();
  assert.deepEqual(current().planFailures, [
    { planId: plans[1].id, reason: "FIXTURE_STAGE_FAILED" },
    { planId: plans[2].id, reason: "PUBLICATION_PLAN_UNAVAILABLE" },
  ]);
  f.tick();
  assert.deepEqual(current().linked.map(link => link.planId), [plans[0].id, plans[1].id, plans[3].id]);
  assert.equal(f.store.get("run", second.id).stopRequested, false);
  assert.equal(f.store.get("stage", attemptId).reason, "FIXTURE_STAGE_FAILED");
  const fourth = f.store.get("run", current().linked[2].id);
  f.store.put("run", { ...fourth, state: "completed" });
  f.tick();
  assert.equal(current().state, "partial");
  assert.deepEqual(current().planFailures, [
    { planId: plans[1].id, reason: "FIXTURE_STAGE_FAILED" },
    { planId: plans[2].id, reason: "PUBLICATION_PLAN_UNAVAILABLE" },
  ]);
  const view = progress();
  assert.deepEqual(view.map(plan => [plan.title, plan.state]), [
    ["计划 1", "completed"], ["计划 2", "failed"], ["计划 3", "failed"], ["计划 4", "completed"],
  ]);
  assert.equal(view[1].runId, second.id);
  assert.equal(view[1].reason, "FIXTURE_STAGE_FAILED");
  assert.deepEqual(view[1].items[0].stages.map(({ stage, state, reason }) => ({ stage, state, reason })),
    [{ stage: "dot", state: "failed", reason: "FIXTURE_STAGE_FAILED" }]);
  assert.equal(view[2].reason, "PUBLICATION_PLAN_UNAVAILABLE");

  const edited = f.send("save", { task: f.task([plans[3].id]), expectedRevision: null });
  assert.deepEqual(f.send("list", { expandedTaskId: edited.id }).tasks.find(row => row.task.id === edited.id).planProgress
    .map(({ title, state }) => [title, state]), [["计划 4", "pending"]]);
});

test("task plan progress keeps the execution snapshot and shows which plans were skipped after stop", t => {
  const f = planLinkFixture(t);
  const first = f.plan("原计划甲"), second = f.plan("原计划乙"), third = f.plan("后续计划");
  const task = f.send("save", { task: f.task([first.id, second.id]), expectedRevision: null });
  const run = f.send("start", { id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  f.tick();
  const linked = f.send("history", { id: task.id })[0].linked;
  f.send("stop", { id: run.id });
  f.tick();
  f.send("save", { task: { ...f.task([third.id]), id: task.id }, expectedRevision: task.revision });
  const result = f.send("list", { expandedTaskId: task.id }).tasks[0];
  assert.equal(result.run.state, "stopped");
  assert.equal(f.center.list().runs.length, 1);
  assert.deepEqual(result.planProgress.map(({ title, state, runId }) => [title, state, runId]), [
    ["原计划甲", "stopped", linked[0].id], ["原计划乙", "skipped", undefined],
  ]);
  assert.deepEqual(f.send("progress", { id: task.id }).map(({ title, state, runId }) => [title, state, runId]),
    result.planProgress.map(({ title, state, runId }) => [title, state, runId]),
    "the scoped read must keep showing the historical run snapshot after the task definition changes");
});

test("task pages read ten plan states without stage rows and details read only the chosen plan", t => {
  const f = planLinkFixture(t);
  const plans = Array.from({ length: 10 }, (_, index) => f.plan(`合成关联计划 ${String(index + 1).padStart(2, "0")}`));
  const task = f.send("save", { task: f.task(plans.map(plan => plan.id)), expectedRevision: null });
  const parent = f.send("start", { id: task.id, requestId: randomUUID(), expectedRevision: task.revision });
  for (const [planIndex, plan] of plans.entries()) {
    const current = f.send("history", { id: task.id })[0].linked.at(-1);
    assert.equal(current.planId, plan.id);
    const items = f.store.all("item", { field: "runId", values: [current.id] });
    assert.equal(items.length, 1);
    for (let stageIndex = 0; stageIndex < 4; stageIndex++) {
      const id = `synthetic-stage-${planIndex}-${stageIndex}`;
      f.store.put("stage", { id, runId: current.id, itemId: items[0].id, stage: "lyric_write", ordinal: stageIndex + 1,
        idempotencyKey: id, requestHash: id, state: "succeeded", createdAt: items[0].createdAt, updatedAt: items[0].updatedAt });
    }
    const failed = planIndex === 0;
    f.store.put("run", { ...f.store.get("run", current.id), state: failed ? "failed" : "completed",
      ...(failed && { reason: "FIXTURE_STAGE_FAILED" }) });
    f.tick();
  }

  let broadReads = 0;
  const settingsByPrefix = f.repo.settingsByPrefix.bind(f.repo);
  t.mock.method(f.repo, "settingsByPrefix", (...args) => {
    if (["plan-center:item:", "plan-center:stage:", "plan-center:publish:"].includes(args[0])) broadReads++;
    return settingsByPrefix(...args);
  });
  const scopedReads = [];
  const readByRunIds = f.repo.planCenterRowsByRunIds.bind(f.repo);
  t.mock.method(f.repo, "planCenterRowsByRunIds", (kind, ids) => {
    scopedReads.push({ kind, ids });
    return readByRunIds(kind, ids);
  });
  const page = f.send("page", { includePlanProgress: true });
  const preview = page.tasks.find(row => row.task.id === task.id);
  assert.equal(preview.run.state, "partial");
  assert.deepEqual(preview.planProgress.map(plan => plan.state), ["failed", ...Array(9).fill("completed")]);
  assert.equal(preview.planProgress[0].reason, "FIXTURE_STAGE_FAILED");
  assert.ok(preview.planProgress.every(plan => !plan.items.length));
  assert.deepEqual(scopedReads, [], "the task page must not fetch stage, item or publication rows");
  const [selected] = f.send("progress", { id: task.id, planId: plans[4].id });
  assert.equal(selected.planId, plans[4].id);
  assert.equal(selected.items[0].stages.length, 1);
  assert.deepEqual(scopedReads.map(({ ids }) => ids), Array(3).fill([selected.runId]));
  assert.deepEqual(f.send("progress", { id: task.id, planId: randomUUID() }), []);

  const result = f.send("list", { expandedTaskId: task.id }).tasks.find(row => row.task.id === task.id);
  assert.equal(result.run.id, parent.id);
  assert.equal(result.planProgress.length, plans.length);
  assert.deepEqual(result.planProgress.map(progress => progress.planId), plans.map(plan => plan.id));
  assert.ok(result.planProgress.every(progress => progress.items[0].stages.length === 1), "attempts for the same stage retain the latest result");
  const scoped = f.send("progress", { id: task.id });
  assert.deepEqual(scoped.map(progress => progress.planId), result.planProgress.map(progress => progress.planId));
  assert.ok(scoped.every(progress => progress.items[0].stages.length === 1));
  assert.equal(broadReads, 0, "expanded progress must use run-scoped indexed reads");
});

test("an already queued legacy Fanqie dispatch keeps tracking its original platform receipt", t => {
  const { callPublicationTasks, tickPublicationTasks, PlanCenterService, CenterStore, planFanqieAction, queuePublications } = mod.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = () => new Date("2026-11-19T03:00:00Z"), center = new PlanCenterService(repo, { now });
  const artistId = randomUUID(), accountId = randomUUID(), planId = randomUUID();
  repo.save("artists", { id: artistId, name: "作词人", defaults: {}, revision: 1 });
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "测试账号" });
  center.save({ expectedRevision: null, plan: {
    id: planId, title: "计划一", artistId, schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "manual" }, outputs: { lyrics: true, music: true, cover: true },
    music: { route: "manual" }, text: {}, authorization: { publish: true },
  } });
  const studio = { mode: "production", now, repo, planCenterService: () => center,
    get: repo.get.bind(repo), save: repo.save.bind(repo), locate: id => ({ file: "fixture/" + id }),
    lyricService: () => ({ forWork: work => ({ cleaned: work.lyrics }) }),
  };
  const send = (method, body = {}) => callPublicationTasks(studio, "publicationTasks." + method, body);
  const fanqie = (action, body = {}) => planFanqieAction(studio, action, body);
  const id = randomUUID(), accountKey = "a".repeat(64);
  const upload = { kind: "publish", targets: [{ platform: "fanqie", accountId, accountKey, configurationHash: "b".repeat(64) }] };
  repo.save("settings", { id: "publication-task:definition:" + id, value: { id, title: "发布任务", consent: true,
    execution: { kind: "manual" }, steps: [{ kind: "plans", planIds: [planId] }, upload],
    enabled: true, revision: 1, cursor: now().toISOString() } });
  const taskRun = send("start", { id, requestId: randomUUID(), expectedRevision: 1 });
  tickPublicationTasks(studio);
  const [planRun] = center.list().runs;
  assert.equal(planRun.source, "publication_task");
  assert.equal(planRun.snapshot.authorization.publish, false);
  assert.deepEqual(fanqie("list"), []);
  const audio = { id: randomUUID(), kind: "audio", bytes: 100, sha256: "c".repeat(64) };
  const cover = { id: randomUUID(), kind: "image", bytes: 100, sha256: "d".repeat(64) };
  const work = { id: randomUUID(), title: "测试歌曲", artistId, assets: { audio_A: audio.id, cover: cover.id }, ai: "generated", lyrics: "测试歌词" };
  repo.save("assets", audio); repo.save("assets", cover); repo.save("works", work);
  const store = new CenterStore(repo);
  store.put("run", { ...planRun, state: "completed" });
  store.put("item", { ...center.list().items[0], state: "completed", workId: work.id });
  const runKey = "publication-task:run:" + taskRun.id;
  const existing = repo.get("settings", runKey).value;
  const dispatch = queuePublications(studio, upload, [work.id], taskRun.id);
  repo.save("settings", { id: runKey, value: { ...existing, dispatch } });
  tickPublicationTasks(studio);
  const [job] = fanqie("list");
  assert.equal(job.workId, work.id);
  const scope = { runId: job.runId };
  assert.equal(fanqie("claimBatch", scope).accountId, accountId);
  assert.equal(fanqie("currentBatch", scope).items.length, 1);
  const record = { id: "987654", title: work.title, stage: "contract_pending", officialStatus: "待签约" };
  fanqie("recordBatch", { ...scope, receipts: [{ workId: work.id, record, authorization: "awaiting_signature" }] });
  tickPublicationTasks(studio);
  assert.equal(send("list").tasks[0].run.state, "action_required");
  fanqie("observeAuthorization", {
    accountId, accountKey, records: [{ ...record, stage: "reviewing", officialStatus: "审核中",
      createdAtText: "", publishedAtText: "" }],
  });
  tickPublicationTasks(studio);
  assert.equal(send("list").tasks[0].run.state, "completed");
});

test("the browser publishing workbench exposes task actions within its existing session boundary", async t => {
  const seen = [];
  const server = mod.exports.startPublishWorkbench(process.cwd(), async request => {
    seen.push(request.method);
    return { ok: true, value: { tasks: [], plans: [] } };
  });
  t.after(() => server.close());
  const url = new URL(await server.ready);
  const request = (method, token) => fetch(url.origin + "/rpc", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: url.origin, Authorization: "Bearer " + token },
    body: JSON.stringify({ channel: "call", method, input: {} }),
  });
  assert.equal((await request("publicationTasks.list", "")).status, 403);
  assert.equal((await request("publicationTasks.list", url.hash.slice(1))).status, 200);
  assert.equal((await request("internal.planFanqie.claimBatch", url.hash.slice(1))).status, 403);
  assert.deepEqual(seen, ["publicationTasks.list"]);
});

test("stopping a workflow prevents its queued Tencent job from claiming a write", t => {
  const { UnifiedPublicationService } = mod.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const service = new UnifiedPublicationService(repo, { verify: () => {} });
  const owner = randomUUID(), ownerKey = "publication-task:run:" + owner;
  repo.save("settings", { id: ownerKey, value: { state: "running" } });
  const request = { workId: randomUUID(), accountId: randomUUID(), title: "测试歌曲", target: "qqmusic",
    state: "unavailable", materialSnapshot: { ai: "generated" } };
  const [job] = service.enqueue([request], owner);
  assert.equal(job.state, "queued");
  assert.equal(service.assertWorkflowCurrent(job.id), true);
  repo.save("settings", { id: ownerKey, value: { state: "stopped" } });
  assert.equal(service.list()[0].reason, "PUBLICATION_TASK_STOPPED");
  assert.throws(() => service.claim({ id: job.id, expectedRevision: job.revision }), /STOP_REQUESTED/);
  const nextOwner = randomUUID();
  repo.save("settings", { id: "publication-task:run:" + nextOwner, value: { state: "running" } });
  assert.equal(service.enqueue([request], nextOwner)[0].id, job.id);
  assert.equal(service.list().length, 1);
  assert.equal(service.assertWorkflowCurrent(job.id), true);
});

test("publication history retention prunes bounded pages and preserves the seven-day cutoff", t => {
  const { repo, service } = fixture(t);
  const cutoff = Date.parse("2026-11-12T00:00:00.000Z");
  const old = "2026-11-11T23:59:59.999Z", boundary = new Date(cutoff).toISOString();
  const recent = "2026-11-12T00:00:00.001Z";
  const runIds = ["a", "b", "c"];
  for (const [index, suffix] of runIds.entries()) {
    const id = `publication-task:run:${suffix}`;
    repo.save("settings", { id, value: { id: suffix, taskId: "task", state: "completed", startedAt: recent,
      logs: index === 0 ? [{ at: old }, { at: boundary }, { at: recent }, { at: "invalid" }] : [] } });
  }
  repo.save("settings", { id: "publication-task:activity-cursor:a", value: { runId: "a", sources: {
    old: { fingerprint: "old", at: old }, boundary: { fingerprint: "boundary", at: boundary },
    invalid: { fingerprint: "invalid", at: "invalid" }, recent: { fingerprint: "recent", at: recent },
  } } });
  const logPrefix = "publication-task:execution-log:";
  for (const [index, at] of [old, boundary, recent, "invalid"].entries()) {
    repo.save("settings", { id: `${logPrefix}run:${index}`, value: { runId: "a", taskId: "task", at } });
  }
  const activityPrefix = "plan-center:activity:";
  for (const [index, at] of [old, boundary, recent, "invalid"].entries()) {
    repo.save("settings", { id: `${activityPrefix}${index}`, value: { at } });
  }

  let cursors = {};
  let done = { runs: false, logs: false, activities: false };
  let pages = 0;
  while (!Object.values(done).every(Boolean)) {
    const page = service.pruneLogsBefore(cutoff, cursors, 2);
    assert.ok(page.scannedRuns <= 2 && page.scannedLogs <= 2 && page.scannedActivities <= 2);
    cursors = page.cursors;
    done = { runs: done.runs || page.runsDone, logs: done.logs || page.logsDone,
      activities: done.activities || page.activitiesDone };
    pages++;
    assert.ok(pages < 10, "bounded sweep should advance its keyset cursors");
  }

  assert.deepEqual(repo.maybe("settings", "publication-task:run:a").value.logs.map(row => row.at), [boundary, recent]);
  assert.deepEqual(Object.keys(repo.maybe("settings", "publication-task:activity-cursor:a").value.sources).sort(), ["boundary", "recent"]);
  assert.equal(repo.maybe("settings", `${logPrefix}run:0`), undefined);
  assert.ok(repo.maybe("settings", `${logPrefix}run:1`));
  assert.ok(repo.maybe("settings", `${logPrefix}run:2`));
  assert.ok(repo.maybe("settings", `${logPrefix}run:3`), "invalid execution-log timestamps retain existing behavior");
  assert.equal(repo.maybe("settings", `${activityPrefix}0`), undefined);
  assert.ok(repo.maybe("settings", `${activityPrefix}1`));
  assert.ok(repo.maybe("settings", `${activityPrefix}2`));
  assert.equal(repo.maybe("settings", `${activityPrefix}3`), undefined);
  assert.ok(repo.maybe("settings", "publication-task:run:a"), "retention never deletes task runs");
});

test("publication task ticks continue retention with a bounded page until the sweep finishes", t => {
  const { tickPublicationTasks } = mod.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const baseNow = Date.parse("2026-12-02T00:00:00.000Z");
  let now = baseNow;
  const studio = { mode: "production", repo, root: "synthetic", now: () => new Date(now) };
  // The real Core calls this on every second tick; this fixture has no publication tasks.
  for (let index = 0; index < 125; index++) {
    const suffix = String(index).padStart(3, "0"), runId = `synthetic-${suffix}`;
    repo.save("settings", { id: `publication-task:run:${runId}`, value: { id: runId, taskId: "task", state: "completed",
      startedAt: "2026-11-20T00:00:00.000Z", logs: [{ at: "2026-11-20T00:00:00.000Z" }] } });
    repo.save("settings", { id: `publication-task:execution-log:${runId}`, value: { at: "2026-11-20T00:00:00.000Z" } });
    repo.save("settings", { id: `plan-center:activity:${suffix}`, value: { at: "2026-11-20T00:00:00.000Z" } });
  }
  const settingsByPrefix = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (prefix, ...args) => {
    if (["publication-task:run:", "publication-task:execution-log:", "plan-center:activity:"].includes(prefix)) {
      assert.fail(`Core retention tick must not scan all rows under ${prefix}`);
    }
    return settingsByPrefix(prefix, ...args);
  });

  for (let tick = 0; tick < 3; tick++) {
    tickPublicationTasks(studio);
    now += 1000;
  }

  const countPrefix = prefix => repo.db.prepare("SELECT count(*) AS total FROM settings WHERE id GLOB ?").get(prefix + "*").total;
  assert.equal(countPrefix("publication-task:execution-log:"), 0);
  assert.equal(countPrefix("plan-center:activity:"), 0);
  assert.equal(countPrefix("publication-task:run:"), 125, "runs remain available as user history");
});
