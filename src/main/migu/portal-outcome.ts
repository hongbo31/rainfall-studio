import type { ElementHandle, Locator } from "playwright-core";
import { clickMigu, miguDialogTimeout, miguDraftRow, miguName, miguPageLoading, miguText, readMiguDrafts,
  type MiguPortalPage, waitMigu, pollMigu, waitMiguDialogClosed, waitMiguDialogReady } from "./portal-page";
import { miguAgreementRequired } from "./portal-template";
import { traceBrowserOperation } from "../browser-step-log";

export type MiguPortalResult = { publishedTitles: string[]; failedTitles: string[]; warning?: string };
export type MiguDraftHandle = ElementHandle<HTMLElement | SVGElement>;
type MiguReceiptTarget = { title: string; fileName: string };
type MiguNotice = { type: "success" | "batch-result" | "warning"; text: string };
type MiguOutcome = "published" | "failed";

const resultDialogName = /^(?:批量)?(?:音频)?发布结果$/u;

function resultDialog(portal: MiguPortalPage) {
  const { page } = portal;
  return page.getByRole("dialog", { name: resultDialogName }).or(
    page.locator(".el-dialog:visible").filter({
      has: page.locator(".el-dialog__title").filter({ hasText: resultDialogName }),
    }),
  );
}

async function readReceipts(portal: MiguPortalPage) {
  return resultDialog(portal).evaluateAll(dialogs => {
    if (dialogs.length !== 1) return [];
    const dialog = dialogs[0];
    const head = Array.from(dialog.querySelectorAll<HTMLTableRowElement>("table thead tr"));
    if (head.length !== 1) return [];
    const headings = Array.from(head[0].cells, cell => cell.textContent?.trim() ?? "");
    const name = headings.findIndex(value => /^(?:作品名称|歌曲名称|音频名称|文件名)$/u.test(value));
    const status = headings.findIndex(value => /^(?:发布结果|发布状态|提交结果)$/u.test(value));
    if (name < 0 || status < 0) return [];
    return Array.from(dialog.querySelectorAll<HTMLTableRowElement>("table tbody tr"))
      .map(row => [row.cells[name]?.textContent ?? "", row.cells[status]?.textContent ?? ""]);
  });
}

export async function observeMiguConfirmation(button: Locator) {
  return button.evaluateHandle(element => {
    const selectors = ".el-message--success, .audio-publish-result-message, .el-message--warning";
    const messages: MiguNotice[] = [];
    let started = false;
    let old = new WeakSet<Element>();
    const collect = () => {
      if (!started || messages.length >= 16) return;
      for (const toast of Array.from(document.querySelectorAll<HTMLElement>(selectors))) {
        if (old.has(toast) || !toast.getClientRects().length) continue;
        const text = toast.querySelector(".el-message__content")?.textContent?.trim();
        if (!text) continue;
        old.add(toast);
        const type = toast.classList.contains("audio-publish-result-message") ? "batch-result"
          : toast.classList.contains("el-message--success") ? "success" : "warning";
        messages.push({ type, text });
      }
    };
    const start = (event: Event) => {
      if (!event.isTrusted || started) return;
      old = new WeakSet(Array.from(document.querySelectorAll(selectors)));
      started = true;
    };
    element.addEventListener("click", start, { capture: true });
    const changes = new MutationObserver(collect);
    changes.observe(document.documentElement, { childList: true, characterData: true, subtree: true });
    return {
      read() {
        collect();
        return { started, messages: messages.slice() };
      },
      stop() {
        changes.disconnect();
        element.removeEventListener("click", start, true);
      },
    };
  });
}

type MiguConfirmationObservation = Awaited<ReturnType<typeof observeMiguConfirmation>>;

export async function stopMiguConfirmation(observation: MiguConfirmationObservation) {
  await observation.evaluate(state => state.stop()).catch(() => undefined);
  await observation.dispose().catch(() => undefined);
}

function readOfficialNotice(notice: MiguNotice, targets: readonly MiguReceiptTarget[]) {
  const outcomes = new Map<string, MiguOutcome>();
  if (notice.type === "success") {
    const success = /^发布成功\s*[，,]\s*共\s*(\d+)\s*条$/u.exec(notice.text);
    if (!success) return;
    if (Number(success[1]) === targets.length) {
      for (const { title } of targets) outcomes.set(miguName(title), "published");
    }
    return { outcomes };
  }

  if (notice.type === "warning") {
    if (/^选中的音频存在缺少歌词的记录，请补充歌词(?:或选择长音频模版)?$/u.test(notice.text)) {
      return { outcomes, warning: "咪咕官网要求为选中的音频补充歌词文件" };
    }
    if (notice.text === "发布模版不存在，请刷新后重试" || notice.text === "请选择发布模版") {
      return { outcomes, warning: "咪咕官网未接受所选的发布模版，请在官网核对" };
    }
    return;
  }

  const [summary, label, ...reasons] = notice.text.split(/\r?\n/u).map(line => line.trim());
  if (summary === "音频发布失败") {
    for (const reason of reasons) {
      const quota = /剩余(?:可)?发布(?:次数|额度)\s*(?:为|[：:])?\s*(\d+)\s*(?:首|条|次)?[^\r\n]*超(?:过|出)(?:发布)?上限/u.exec(reason);
      const count = quota && Number(quota[1]);
      if (count !== null && Number.isSafeInteger(count) && count < targets.length) {
        return { outcomes, warning: `咪咕官网剩余发布额度为 ${count} 首，本批 ${targets.length} 首超出上限。请在官网核对本批草稿。` };
      }
    }
    return { outcomes, warning: "咪咕官网返回发布失败，请在官网核对逐曲结果" };
  }
  const partial = /^发布完成\s*[，,]\s*成功\s*(\d+)\s*条\s*[，,]\s*失败\s*(\d+)\s*条$/u.exec(summary);
  if (!partial) return;
  const accepted = Number(partial[1]);
  const rejected = Number(partial[2]);
  if (accepted + rejected !== targets.length || rejected <= 0 || label !== "失败原因：") return { outcomes };

  const failed = new Set<string>();
  let unidentifiedReason = false;
  for (const reason of reasons.map(miguName)) {
    const candidates = targets.filter(target => [target.title, target.fileName].some(value => {
      const alias = miguName(value);
      return ["：", ":"].some(separator => reason.startsWith(alias + separator) && !!reason.slice(alias.length + 1).trim());
    }));
    if (candidates.length === 1) failed.add(miguName(candidates[0].title));
    else if (/[：:]/u.test(reason)) unidentifiedReason = true;
  }
  if (failed.size > rejected) return { outcomes };
  for (const { title } of targets) {
    const name = miguName(title);
    if (failed.has(name)) outcomes.set(name, "failed");
    else if (failed.size === rejected && !unidentifiedReason) outcomes.set(name, "published");
  }
  return { outcomes };
}

export async function waitMiguOutcomes(
  portal: MiguPortalPage,
  targets: readonly MiguReceiptTarget[],
  observation: MiguConfirmationObservation,
  confirmationDialog: Locator,
): Promise<MiguPortalResult> {
  const titles = targets.map(target => target.title);
  const known = new Map<string, MiguOutcome>();
  const conflicting = new Set<string>();
  const expected = new Set(titles.map(miguName));
  let warning: string | undefined;
  let genericToastAt: number | undefined;
  try {
    await pollMigu(portal.signal, 90_000, async () => {
      portal.guard();
      if (await miguAgreementRequired(portal)) {
        warning = "咪咕要求确认发布协议，请在官网处理发布结果";
        return true;
      }
      const observed = await observation.evaluate(state => state.read());
      if (!observed.started) return true;
      if (await miguPageLoading(portal)) {
        genericToastAt = undefined;
        return;
      }
      for (const notice of observed.messages) {
        const official = readOfficialNotice(notice, targets);
        if (!official) continue;
        for (const [name, outcome] of official.outcomes) {
          if (known.has(name) && known.get(name) !== outcome) conflicting.add(name);
          known.set(name, outcome);
        }
        if (official.warning) {
          warning = official.warning;
          return true;
        }
      }
      const receipts = (await readReceipts(portal)).map(([name, status]) => {
        const key = miguName(name);
        const title = expected.has(key) ? key : key.replace(/\.(?:mp3|wav|ape|flac)$/u, "");
        return [title, miguText(status)] as const;
      });
      if (receipts.every(([name]) => expected.has(name))) {
        const seen = new Set<string>();
        for (const [name, status] of receipts) {
          if (seen.has(name)) conflicting.add(name);
          seen.add(name);
          const result = /^(?:发布成功|提交成功|提交审核成功|已提交审核|审核中)$/u.test(status)
            ? "published"
            : /^(?:发布失败|提交失败)(?:[，,:：].+)?$/u.test(status)
              ? "failed"
              : undefined;
          if (result && known.has(name) && known.get(name) !== result) conflicting.add(name);
          if (result) known.set(name, result);
        }
      }
      if (await confirmationDialog.count()) return;
      if (known.size === expected.size) return true;
      if (await portal.page.locator(".el-message:visible").filter({ hasText: /^(?:操作成功|发布成功|提交成功|发布失败|提交失败)$/u }).count())
        genericToastAt ??= performance.now();
      if (genericToastAt !== undefined && performance.now() - genericToastAt >= 1_500) return true;
    });
  } catch {
    // Keep any title-specific evidence already observed when navigation or cancellation interrupts monitoring.
    warning = "咪咕发布状态检查中断，请在官网核对";
  }

  const accepted = (title: string, status: MiguOutcome) => {
    const key = miguName(title);
    return !conflicting.has(key) && known.get(key) === status;
  };
  const publishedTitles = titles.filter(title => accepted(title, "published"));
  const failedTitles = titles.filter(title => accepted(title, "failed"));
  if (publishedTitles.length + failedTitles.length !== titles.length)
    warning ??= "咪咕未显示完整的逐曲发布结果，请在官网核对";
  return { publishedTitles, failedTitles, ...(warning ? { warning } : {}) };
}

export async function deleteMiguFailure(portal: MiguPortalPage, name: string, anchor: MiguDraftHandle) {
  const stillSameRow = () => anchor.evaluate((el, expected) =>
    el.isConnected && !!el.closest("section.audio-batch-manage") && el.querySelector(".audio-name span")?.textContent?.trim() === expected, name);
  const matchingDraft = miguDraftRow(portal.page, name);
  const dialog = portal.page.getByRole("dialog", { name: "提示", exact: true }).and(portal.page.locator(".el-message-box__wrapper"));
  await waitMigu(portal, "咪咕失败音频列表尚未稳定", () => readMiguDrafts(portal));
  if (!await stillSameRow() || await matchingDraft.count() !== 1 || await dialog.count()) return false;
  await portal.verifyAccount();
  const button = await anchor.$('button.delete-icon[title="删除"]');
  if (!button) return false;
  try {
    if (!await stillSameRow()) return false;
    await traceBrowserOperation("click", "migu-delete-failed-audio", "failed-audio-delete-button", 5_000,
      () => button.click({ timeout: 5_000 }));
  } finally {
    await button.dispose();
  }
  const requiresConfirm = await waitMigu(portal, "咪咕未确认删除本批失败音频", async () => {
    if (await miguPageLoading(portal)) return;
    if (await dialog.count() === 1) return true;
    if (!await stillSameRow() && await matchingDraft.count() === 0) return false;
  }, miguDialogTimeout);
  if (requiresConfirm) {
    const prompt = miguText(await dialog.locator(".el-message-box__message").textContent({ timeout: 2_000 }));
    const titled = ["确定删除音频", "确认删除音频", "确定删除作品", "确认删除作品"].some(prefix =>
      [name, "「" + name + "」", "“" + name + "”", '"' + name + '"'].some(value =>
        [prefix + value + "？", prefix + value + "?", prefix + " " + value + "？"].includes(prompt)));
    const single = /^(?:确认|确定)删除(?:该(?:音频|作品)|选中的\s*1\s*条音频吗)[？?]$/u.test(prompt);
    if (!titled && !single) return false;
    if (!await stillSameRow() || await matchingDraft.count() !== 1 || await miguAgreementRequired(portal)) return false;
    await portal.verifyAccount();
    await clickMigu(portal, dialog.getByRole("button", { name: "确定", exact: true }), "咪咕未确认删除本批失败音频", miguDialogTimeout);
  }
  await waitMiguDialogReady(portal, "咪咕未确认删除本批失败音频", async () =>
    await dialog.count() === 0 && !await stillSameRow() && await matchingDraft.count() === 0);
  return true;
}

export async function closeMiguResult(portal: MiguPortalPage) {
  const dialog = resultDialog(portal);
  if (!await dialog.count()) return;
  await clickMigu(portal, dialog.getByRole("button", { name: "Close", exact: true }).or(dialog.getByRole("button", { name: "关闭", exact: true })), "咪咕发布结果窗口无法关闭", miguDialogTimeout);
  await waitMiguDialogClosed(portal, dialog, "咪咕发布结果窗口尚未关闭");
}
