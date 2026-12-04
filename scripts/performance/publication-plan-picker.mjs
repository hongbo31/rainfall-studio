import assert from "node:assert/strict";

const pageSize = 50;
const budgetsMs = { editorReady: 1000, firstPageReady: 1000, nextPageReady: 1000, searchReady: 1500 };
const pageBytesBudget = 32 * 1024;
const lastPlanTitle = rows => `合成计划 ${String(rows - 1).padStart(4, "0")}`;

export async function exercisePublicationPlanPicker(page, rows, observeRead = () => null) {
  const task = page.locator(".publication-task-row").filter({
    has: page.getByRole("button", { name: "合成任务 0000", exact: true }),
  });
  const editor = page.getByRole("dialog", { name: "编辑任务", exact: true });
  const picker = page.getByRole("dialog", { name: "选择关联计划", exact: true });
  const ordered = editor.getByRole("list", { name: "计划执行顺序", exact: true });
  const choices = picker.locator(".publication-plan-choices > li");
  const checkedOption = title => picker.getByRole("checkbox", { name: new RegExp(title, "u") });
  const visible = locator => () => locator.waitFor({ state: "visible" });
  const waitForChoice = title => () => page.waitForFunction(expected =>
    Array.from(document.querySelectorAll(".publication-plan-picker[open] .publication-plan-choices li label > span"))
      .some(option => option.firstChild?.textContent === expected &&
        option.getBoundingClientRect().width > 0 && getComputedStyle(option).visibility === "visible"),
  title, { polling: 20 });
  const choiceTitles = () => choices.locator("label > span").evaluateAll(spans =>
    spans.map(span => span.firstChild?.textContent));
  const samples = [];
  const observedReads = [];
  const failures = [];

  async function sample(action, method, trigger, ready, { expectRows, expectPage, expectTotal } = {}) {
    const response = observeRead(method);
    const startedAt = performance.now();
    const [durationMs, result] = await Promise.all([
      trigger().then(ready)
        .then(() => Number((performance.now() - startedAt).toFixed(1))),
      response,
    ]);
    samples.push({ action, durationMs });
    if (durationMs > budgetsMs[action]) failures.push({ name: `planPicker.${action}`, measured: durationMs, budget: budgetsMs[action] });
    if (!result) return;
    let count;
    if (method === "publicationTasks.plansPage") {
      count = result.plans.length;
      assert.equal(count, expectRows);
      assert.equal(result.page, expectPage);
      assert.equal(result.pageSize, pageSize);
      assert.equal(result.total, expectTotal);
    } else {
      count = result.length;
      assert.ok(count >= 1 && count <= 2, "editor returned metadata outside its bounded synthetic task selection");
    }
    const bytes = Buffer.byteLength(JSON.stringify(result));
    observedReads.push({ action, count, bytes });
    if (bytes > pageBytesBudget) failures.push({ name: `planPicker.${action}Bytes`, measured: bytes, budget: pageBytesBudget });
  }

  // Use the same in-renderer activation for visible and hidden windows.
  const click = locator => () => locator.evaluate(button => {
    if (button.disabled) throw Error("PLAN_PICKER_BUTTON_DISABLED");
    button.click();
  });
  await sample("editorReady", "publicationTasks.plansByIds", click(task.getByRole("button", { name: "编辑", exact: true })),
    visible(ordered.getByText("合成计划 0000", { exact: true })));
  const original = await ordered.getByRole("listitem").allTextContents();
  const open = editor.getByRole("button", { name: "选择关联计划", exact: true });
  await sample("firstPageReady", "publicationTasks.plansPage", click(open), waitForChoice("合成计划 0049"),
    { expectRows: pageSize, expectPage: 1, expectTotal: rows });
  assert.equal((await choiceTitles()).length, pageSize);
  assert.equal((await choiceTitles())[0], "合成计划 0000");

  await sample("nextPageReady", "publicationTasks.plansPage", click(picker.getByRole("button", { name: "下一页", exact: true })),
    waitForChoice("合成计划 0050"), { expectRows: pageSize, expectPage: 2, expectTotal: rows });
  assert.equal((await choiceTitles()).length, pageSize);
  assert.equal((await choiceTitles())[0], "合成计划 0050");
  await click(checkedOption("合成计划 0050"))();
  const last = lastPlanTitle(rows);
  await sample("searchReady", "publicationTasks.plansPage",
    () => picker.getByRole("searchbox", { name: "搜索计划", exact: true }).fill(last), waitForChoice(last),
    { expectRows: 1, expectPage: 1, expectTotal: 1 });
  assert.deepEqual(await choiceTitles(), [last]);
  await click(checkedOption(last))();
  await click(picker.getByRole("button", { name: `上移 ${last}`, exact: true }))();
  await click(picker.getByRole("button", { name: "确认关联", exact: true }))();
  await ordered.getByText(last, { exact: true }).waitFor();
  assert.deepEqual(await ordered.getByRole("listitem").allTextContents(), [...original, last, "合成计划 0050"]);
  await click(editor.getByRole("button", { name: "关闭", exact: true }))();
  await editor.waitFor({ state: "hidden" });

  return { pageSize, optionReadyProbe: "dom-poll-20ms", selectedCount: original.length + 2,
    samples, observedReads, budgetsMs, pageBytesBudget, failures };
}
