import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const firstStatusTaskIndex = 3;
const pageSize = 50;
const readyBudgetMs = 500;
const pageBytesBudget = 128 * 1024;

export function seedPublicationTaskStatus(records, index, task, plan, at) {
  const id = randomUUID();
  records.push({ id: `publication-task:run:${id}`, value: {
    id, taskId: task.id, requestId: randomUUID(), source: "manual", snapshot: task,
    plans: [{ id: plan.id, title: plan.title, revision: plan.revision }], linked: [],
    state: index % 2 ? "failed" : "completed", detail: "Synthetic task status",
    startedAt: at, updatedAt: at, logs: [],
  } });
}

function expectedPage(rows, status, page) {
  const initial = status === "completed" ? firstStatusTaskIndex + 1 : firstStatusTaskIndex;
  const total = Math.ceil((rows - initial) / 2);
  const length = Math.min(pageSize, total - (page - 1) * pageSize);
  const titles = Array.from({ length }, (_, offset) => {
    const index = initial + ((page - 1) * pageSize + offset) * 2;
    return `合成任务 ${String(index).padStart(4, "0")}`;
  });
  return { status, total, page, titles };
}

export async function exercisePublicationTaskStatus(page, rows, observeRead) {
  const selector = page.locator(".publication-task-filters select");
  const next = page.getByRole("navigation", { name: "任务列表分页" }).getByRole("button", { name: "下一页", exact: true });
  const samples = [], failures = [];
  async function sample(action, status, pageNumber, interact) {
    const expected = expectedPage(rows, status, pageNumber);
    const response = observeRead ? observeRead({ status, page: pageNumber, pageSize }) : null;
    const started = performance.now();
    await interact();
    await page.waitForFunction(({ total, status, titles }) => {
      const taskRows = Array.from(document.querySelectorAll(".publication-task-row"));
      const count = document.querySelector(".publication-task-count")?.textContent;
      return count === `${total} 项任务` && taskRows.length === titles.length &&
        taskRows.every((row, index) => row.querySelector(".publication-task-state")?.getAttribute("data-state") === status &&
          row.querySelector(".publication-task-name")?.textContent === titles[index]);
    }, expected, { polling: 20 });
    const durationMs = Number((performance.now() - started).toFixed(1));
    if (durationMs > readyBudgetMs) failures.push({ name: `taskStatus.${action}ReadyMs`, measured: durationMs, budget: readyBudgetMs });
    const result = response ? await response : await page.evaluate(async input => {
      const reply = await window.rainfall.call("publicationTasks.page", input);
      if (!reply?.ok) throw Error("TASK_STATUS_FILTER_IPC_FAILED");
      return reply.value;
    }, { status, page: pageNumber, pageSize });
    assert.equal(result.total, expected.total);
    assert.equal(result.page, pageNumber);
    assert.equal(result.pageSize, pageSize);
    assert.deepEqual(result.tasks.map(row => row.task.title), expected.titles);
    assert.ok(result.tasks.every(row => row.run?.state === status && !("logs" in row.run)));
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > pageBytesBudget) failures.push({ name: `taskStatus.${action}Bytes`, measured: bytes, budget: pageBytesBudget });
    samples.push({ action, status, durationMs, total: expected.total, page: pageNumber, count: result.tasks.length, bytes });
  }
  await sample("completed", "completed", 1, () => selector.selectOption("completed"));
  await sample("next", "completed", 2, () => next.evaluate(button => {
    if (button.disabled) throw Error("TASK_STATUS_NEXT_PAGE_DISABLED");
    button.click();
  }));
  await sample("switch", "failed", 1, () => selector.selectOption("failed"));
  await selector.selectOption("");
  await page.waitForFunction(rows => document.querySelector(".publication-task-count")?.textContent === `${rows} 项任务` &&
    document.querySelector(".publication-task-name")?.textContent === "合成任务 0000", rows, { polling: 20 });
  return { executions: rows - firstStatusTaskIndex, pageSize, readyBudgetMs, pageBytesBudget,
    observedRead: observeRead ? "http" : "preload", samples, failures };
}
