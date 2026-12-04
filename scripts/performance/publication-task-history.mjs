import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const historyPageSize = 20;
const timelinePageSize = 100;
export const publicationTaskHistoryMethods = ["publicationTasks.historyPage", "publicationTasks.timelinePage"];
const pageBytesBudget = 64 * 1024;
const budgetsMs = { firstHistory: 1_000, firstTimeline: 1_500, nextTimeline: 1_000,
  latestTimeline: 1_000, switchRun: 1_000, nextHistory: 1_000, nextPageTimeline: 1_500 };
const detail = (run, event) => `合成执行 ${String(run).padStart(3, "0")} 日志 ${String(event).padStart(5, "0")}`;

export function seedPublicationTaskHistory(records, task, plan, syntheticRows) {
  const large = syntheticRows >= 10_000;
  const runIds = Array.from({ length: large ? 365 : 25 }, () => randomUUID());
  const latestLogCount = large ? 10_001 : 205;
  const start = Date.now() - runIds.length * 60_000;
  const runDates = runIds.map((_, index) => new Date(start + (runIds.length - index) * 60_000).toISOString());
  for (const [index, runId] of runIds.entries()) {
    const startedAt = Date.parse(runDates[index]);
    const logs = [];
    const events = index === 0 ? latestLogCount : 1;
    for (let event = 1; event <= events; event++) {
      const log = { at: new Date(startedAt + event).toISOString(), state: "completed", kind: "task", detail: detail(index + 1, event) };
      if (event === 1 || event === 101) {
        logs.push(log);
      } else {
        const id = randomUUID();
        records.push({ id: `publication-task:execution-log:${runId}:${id}`, value: { ...log, id, runId, taskId: task.id } });
      }
    }
    records.push({ id: `publication-task:run:${runId}`, value: {
      id: runId, taskId: task.id, requestId: randomUUID(), source: "manual", snapshot: { ...task, prepareContract: true },
      plans: [{ id: plan.id, title: plan.title, revision: plan.revision }], linked: [], state: "completed", detail: "执行完毕",
      startedAt: runDates[index], updatedAt: new Date(startedAt + events).toISOString(), logs,
    } });
  }
  return { taskId: task.id, title: task.title, runIds, runDates, latestLogCount };
}

function verifyRead(action, result, expected, failures) {
  const { values, page, pageSize, total, first } = expected;
  const rows = result[values];
  assert.equal(result.page, page);
  assert.equal(result.pageSize, pageSize);
  assert.equal(result.total, total);
  assert.equal(rows.length, Math.min(pageSize, total - (page - 1) * pageSize));
  if (values === "runs") {
    assert.equal(rows[0]?.id, first);
    assert.ok(rows.every(row => !Object.hasOwn(row, "logs") && !Object.hasOwn(row, "snapshot")), "history pages should only carry summaries");
  } else {
    assert.equal(rows[0]?.detail, first);
  }
  const bytes = Buffer.byteLength(JSON.stringify(result));
  if (bytes > pageBytesBudget) failures.push({ name: `taskHistory.${action}Bytes`, measured: bytes, budget: pageBytesBudget });
  return { action, page, count: rows.length, total, bytes };
}

export async function exercisePublicationTaskHistory(page, fixture, observeRead) {
  const dialog = page.getByRole("dialog", { name: "执行记录", exact: true });
  const task = page.locator(".publication-task-row").filter({ has: page.getByRole("button", { name: fixture.title, exact: true }) });
  const samples = [], observedReads = [], failures = [];
  const click = locator => () => locator.evaluate(button => {
    if (button.disabled) throw Error("TASK_HISTORY_CONTROL_DISABLED");
    button.click();
  });
  const waitForRows = expected => page.waitForFunction(({ values, count, first, last, firstDate }) => {
    const dialog = document.querySelector('dialog[open][aria-label="执行记录"]');
    const runs = dialog?.querySelectorAll(".publication-task-history-run");
    if (values === "runs") return runs?.length === count && runs[0]?.querySelector("summary time")?.dateTime === firstDate;
    const opened = dialog?.querySelectorAll(".publication-task-history-run[open]");
    const logs = opened?.[0]?.querySelectorAll(".publication-task-log > li > span");
    return opened?.length === 1 && logs?.length === count && logs[0]?.textContent === first &&
      logs[count - 1]?.textContent === last;
  }, expected, { polling: 20 });
  const history = page => ({ values: "runs", page, pageSize: historyPageSize, total: fixture.runIds.length,
    first: fixture.runIds[(page - 1) * historyPageSize], firstDate: fixture.runDates[(page - 1) * historyPageSize] });
  const timeline = (run, page, total = 1) => {
    const offset = (page - 1) * timelinePageSize;
    return { values: "logs", page, pageSize: timelinePageSize, total, first: detail(run, offset + 1),
      last: detail(run, Math.min(total, offset + timelinePageSize)) };
  };
  const operation = (action, expected) => ({ action, expected, response: observeRead?.(publicationTaskHistoryMethods[expected.values === "runs" ? 0 : 1]) });
  async function sample(trigger, operations) {
    const started = performance.now();
    const triggered = trigger();
    await Promise.all(operations.map(async ({ action, expected, response }) => {
      const count = Math.min(expected.pageSize, expected.total - (expected.page - 1) * expected.pageSize);
      const [durationMs, result] = await Promise.all([
        triggered.then(() => waitForRows({ ...expected, count })).then(() => Number((performance.now() - started).toFixed(1))),
        response,
      ]);
      samples.push({ action, durationMs });
      if (durationMs > budgetsMs[action]) failures.push({ name: `taskHistory.${action}`, measured: durationMs, budget: budgetsMs[action] });
      if (result) observedReads.push(verifyRead(action, result, expected, failures));
    }));
  }
  await sample(click(task.getByRole("button", { name: "记录", exact: true })), [
    operation("firstHistory", history(1)), operation("firstTimeline", timeline(1, 1, fixture.latestLogCount)),
  ]);
  const historyPager = dialog.getByRole("navigation", { name: "执行记录分页" });
  const timelinePager = dialog.getByRole("navigation", { name: "执行日志分页" });
  await sample(click(timelinePager.getByRole("button", { name: "下一页", exact: true })), [
    operation("nextTimeline", timeline(1, 2, fixture.latestLogCount)),
  ]);
  await sample(click(timelinePager.getByRole("button", { name: "最新一页", exact: true })), [
    operation("latestTimeline", timeline(1, Math.ceil(fixture.latestLogCount / timelinePageSize), fixture.latestLogCount)),
  ]);
  await sample(click(dialog.locator(".publication-task-history-run > summary").nth(1)), [operation("switchRun", timeline(2, 1))]);
  await sample(click(historyPager.getByRole("button", { name: "下一页", exact: true })), [
    operation("nextHistory", history(2)), operation("nextPageTimeline", timeline(historyPageSize + 1, 1)),
  ]);
  await click(dialog.getByRole("button", { name: "关闭", exact: true }))();
  await dialog.waitFor({ state: "hidden" });

  if (!observeRead) {
    const [summaries, logs] = await page.evaluate(async ({ taskId, runId }) => {
      const outputs = await Promise.all([
        window.rainfall.call("publicationTasks.historyPage", { id: taskId, page: 1, pageSize: 20 }),
        window.rainfall.call("publicationTasks.timelinePage", { id: taskId, runId, page: 1, pageSize: 100 }),
      ]);
      if (outputs.some(output => !output.ok)) throw Error("TASK_HISTORY_IPC_PROBE_FAILED");
      return outputs.map(output => output.value);
    }, { taskId: fixture.taskId, runId: fixture.runIds[0] });
    observedReads.push(verifyRead("historyIpc", summaries, history(1), failures),
      verifyRead("timelineIpc", logs, timeline(1, 1, fixture.latestLogCount), failures));
  }
  return { runTotal: fixture.runIds.length, latestRunLogTotal: fixture.latestLogCount, historyPageSize, timelinePageSize,
    readyProbe: "dom-poll-20ms", samples, observedReads, budgetsMs, pageBytesBudget, failures };
}
