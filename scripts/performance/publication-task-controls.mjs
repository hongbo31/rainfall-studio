import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const budgetsMs = { start: 1000, stop: 1500 };
const runningPlanStates = ["running", "waiting"];

export async function exercisePublicationTaskControls(page, tasks, observeMutation = () => null, whileRunning) {
  assert.equal(tasks.length, 2);
  const [first, second] = tasks;
  const blocked = await page.evaluate(({ id, requestId }) =>
    window.rainfall.call("publicationTasks.start", { id, requestId, expectedRevision: 1 }),
  { id: randomUUID(), requestId: randomUUID() });
  assert.equal(blocked.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", "synthetic permission accepted an unrelated task");

  function row(task) {
    return page.locator(".publication-task-row").filter({
      has: page.getByRole("button", { name: task.title, exact: true }),
    });
  }

  async function progress(task) {
    const result = await page.evaluate(id => window.rainfall.call("publicationTasks.progress", { id }), task.id);
    assert.equal(result.ok, true);
    assert.deepEqual(result.value.map(plan => plan.planId), task.plans.map(plan => plan.id));
    return result.value;
  }

  const samples = [];
  async function act(task, action) {
    const starting = action === "start";
    const before = row(task).getByRole("button", { name: starting ? "立即执行" : "停止", exact: true });
    const after = row(task).getByRole("button", { name: starting ? "停止" : "立即执行", exact: true });
    const method = "publicationTasks." + action;
    const mutation = observeMutation(method);
    const started = performance.now();
    const transition = before.evaluate(button => {
      if (button.disabled) throw Error("TASK_CONTROL_BUTTON_DISABLED");
      button.click();
    }).then(() => after.and(page.locator("button:enabled")).waitFor({ state: "visible" }))
      .then(() => Number((performance.now() - started).toFixed(1)));
    const [durationMs, result] = await Promise.all([transition, mutation]);
    if (result) assert.equal(result.ok, true);
    samples.push({ action, durationMs });
  }

  function checkRunning([current, queued]) {
    assert.ok(runningPlanStates.includes(current.state), `unexpected active plan state ${current.state}`);
    assert.ok(current.runId && current.owned);
    assert.equal(queued.runId, undefined);
    assert.equal(queued.state, "queued");
    return current.runId;
  }

  await act(first, "start");
  const firstRun = checkRunning(await progress(first));
  await act(second, "start");
  const secondRun = checkRunning(await progress(second));
  assert.notEqual(secondRun, firstRun);
  assert.equal(checkRunning(await progress(first)), firstRun);
  await whileRunning?.();

  await act(first, "stop");
  const [stopped, skipped] = await progress(first);
  assert.equal(stopped.runId, firstRun);
  assert.equal(stopped.state, "stopped");
  assert.equal(skipped.state, "skipped");
  assert.equal(skipped.runId, undefined);
  assert.equal(checkRunning(await progress(second)), secondRun);

  await act(second, "stop");
  const secondProgress = await progress(second);
  assert.deepEqual(secondProgress.map(plan => plan.state), ["stopped", "skipped"]);
  assert.equal(secondProgress[0].runId, secondRun);
  assert.equal(secondProgress[1].runId, undefined);
  return {
    budgetsMs,
    samples,
    failures: samples.flatMap(({ action, durationMs }) => durationMs > budgetsMs[action]
      ? [{ name: "taskControls." + action, measured: durationMs, budget: budgetsMs[action] }] : []),
  };
}
