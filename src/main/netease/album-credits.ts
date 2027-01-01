import type { Locator } from "playwright-core";
import type { NeteaseCredits } from "../../shared/netease-album";
import { AlbumControls, exact, normalize, visible } from "./album-controls";

const roles = [
  ["singer", "歌手名", /^(?:歌手名?|演唱者?|艺人名?)$/u, "artist|artists|artistName|artistList|singer|singers|singerName"],
  ["lyricist", "作词", /^(?:作词人?|词作者|填词人?)$/u, "lyricist|lyricists|lyricistList|lyricistName"],
  ["composer", "作曲", /^(?:作曲人?|曲作者)$/u, "composer|composers|composerList|composerName"],
  ["arranger", "编曲", /^编曲人?$/u, "arranger|arrangers|arrangerList|arrangerName"],
] as const;

function creditField(form: Locator, label: RegExp, keys: string) {
  const names = keys.split("|").map(key => `[data-schemaform-field="${key}"],[data-ne2e-name="${key}"]`);
  const named = visible(form.locator(names.join(",")));
  const rows = form.page().locator(".ant-row, .ant-form-item").filter({ has: form.page().getByText(label) });
  // Prefer the schema field. For unkeyed forms, avoid the outer Ant layout rows.
  const byLabel = visible(form.locator(".ant-row, .ant-form-item")
    .filter({ has: form.page().getByText(label), hasNot: rows }));
  return { named, byLabel };
}

async function selectCredit(ui: AlbumControls, field: ReturnType<typeof creditField>, role: string, name: string) {
  const reason = `未能核对${role}署名，请在官网核对本首歌曲。`;
  await ui.ready(field.named.or(field.byLabel).first(), reason, 6000);
  const row = await field.named.count() ? field.named : field.byLabel;
  await ui.ready(row, reason, 3000);
  const self = visible(row.locator("label, [role=checkbox], .ant-checkbox-wrapper")
    .filter({ hasText: /^\s*我是/u }));
  const selfCount = await self.count();
  if (selfCount > 1) throw Error(reason);
  const checkbox = self.locator('input[type=checkbox]').or(self.and(row.locator('[role=checkbox]')));
  if (selfCount) {
    if (await checkbox.count() !== 1) throw Error(reason);
    if (await checkbox.isChecked()) {
      await ui.click(self, reason);
      await ui.wait(async () => !await checkbox.count() || !await checkbox.isChecked(), reason, 4000);
    }
  }

  const selected = row.locator('.ant-select-selection__choice__content:visible, .ant-select-selection-item:visible, ' +
    '.ant-select-selection-selected-value:visible, .ant-tag:visible, [data-selected-name]:visible');
  const read = async () => (await selected.allTextContents()).map(normalize);
  const matches = async () => {
    const values = await read();
    return values.length === 1 && values[0] === name;
  };
  if (!await matches()) {
    // Remove only existing selections in the explicitly configured credit.
    for (const previous of await read()) {
      if (previous === name) continue;
      const token = selected.filter({ hasText: exact(previous) });
      const remove = token.locator(".ant-select-selection-item-remove, .ant-tag-close-icon, [aria-label=删除]")
        .or(token.locator("..").locator(":scope > .ant-select-selection__choice__remove"));
      await ui.click(remove, reason, 3000);
      await ui.wait(async () => !(await read()).includes(previous), reason, 3000);
    }
    if (!await matches()) {
      const input = row.locator('input:visible:not([type=checkbox],[type=radio],[type=file]), [contenteditable=true]:visible');
      await ui.ready(input, reason, 5000);
      await ui.click(input, reason);
      ui.guard();
      await input.fill(name, { timeout: 4000 }).catch(() => { throw Error(reason); });
      const list = visible(ui.page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden), [role=listbox]:not(.ant-select-dropdown *)'));
      const options = list.or(row).locator('[role=option], .ant-select-dropdown-menu-item, .ant-select-item-option, [data-credit-option]');
      const candidate = visible(options).filter({ hasText: exact(name) })
        .or(visible(options).filter({ has: ui.page.getByText(name, { exact: true }) }));
      await ui.click(candidate, `${role}未匹配到唯一同名候选，请在官网核对。`, 8000);
      await ui.wait(matches, reason, 5000);
      if (await list.count()) await input.press("Escape", { timeout: 2000 });
    }
  }
  return async () => {
    ui.guard();
    if (!await matches() || await checkbox.count() && await checkbox.isChecked()) throw Error(reason);
  };
}

export async function fillNeteaseCredits(ui: AlbumControls, form: Locator, credits: NeteaseCredits, version?: "B") {
  const checks: Array<() => Promise<void>> = [];
  for (const [key, label, pattern, keys] of roles) {
    const useSecondSinger = key === "singer" && version === "B" && credits.secondSinger?.trim();
    const name = useSecondSinger || credits[key]?.trim();
    if (!name) continue;
    checks.push(await selectCredit(ui, creditField(form, pattern, keys), label, normalize(name)));
  }
  for (const check of checks) await check();
}
