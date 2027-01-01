import { setTimeout as delay } from "node:timers/promises";
import type { Locator } from "playwright-core";
import type { NeteaseTemplate } from "../../shared/netease-album";
import { AlbumControls, exact, field, normalize, visible } from "./album-controls";

async function uploadCover(ui: AlbumControls, editor: Locator, cover: () => Promise<string>) {
  ui.guard();
  const file = await cover();
  const section = field(editor, "coverInfo", "专辑封面");
  const area = await section.count() ? section : editor;
  const uploader = area.locator('input[type=file][accept*="image"], input[type=file][accept*="jpg"], input[type=file][accept*="png"]');
  const preview = area.locator('img[src]:visible:not([src=""]):not([alt="upload"]), .ant-upload-list-item-done:visible');
  const uploadError = visible(area.getByText(/上传失败|封面有误|图片不符合|重试上传|重新上传封面/u));
  const state = () => preview.evaluateAll(nodes => nodes.map(node => node.getAttribute("src") ?? "done").join(" "));
  const reason = "专辑封面上传未成功，请检查文件或官网提示。";
  for (let retry = 0; retry <= 3; retry++) {
    const prior = await state();
    ui.guard();
    await ui.upload(uploader, file, "未找到专辑封面上传控件。");
    const crop = ui.dialog.filter({ has: visible(ui.page.getByText(/裁剪封面|裁剪图片|调整封面|裁剪专辑封面|编辑封面/u)) });
    const save = crop.getByRole("button", { name: /^(?:保\s*存|确\s*定|确\s*认|完成)$/u });
    let cropped = false, failed = false, confirmed = 0;
    await ui.wait(async () => {
      if (await crop.count()) {
        // The visible Ant label is a pointer-events:none span. Click its owning button once.
        if (!cropped) {
          await ui.click(save, "请核对专辑封面裁剪窗口。");
          cropped = true;
        }
        confirmed = 0;
        return false;
      }
      if (await area.locator(".ant-spin-spinning:visible, .ant-upload-list-item-uploading:visible").count()) return false;
      if (await uploadError.count()) { failed = true; return true; }
      const current = await state();
      confirmed = current && current !== prior && !current.includes("blob:") ? confirmed + 1 : 0;
      return confirmed >= 2;
    }, reason, 60_000);
    if (!failed) return;
    if (retry < 3) await delay(750);
  }
  throw Error(reason);
}

async function fillAlbumDescription(ui: AlbumControls, editor: Locator, description: string) {
  const input = editor.locator('[data-schemaform-field="briefDesc"] textarea:visible, textarea[placeholder*="专辑描述"]:visible');
  if (!await input.count()) return;
  const content = description.trim();
  if (content.length < 10 || content.length > 2000) throw Error("新建专辑需要 10–2000 字的风格描述，请在模板中补充。");
  if (await input.count() !== 1) throw Error("请核对新建专辑的描述输入框。");
  if (await input.inputValue() !== content) await ui.fill(input, content, "未确认新建专辑的描述，请核对风格模板。");
}

export async function selectedAlbum(ui: AlbumControls, expected: string) {
  const album = ui.main.locator("input.albuminfobar-input:visible");
  if (await album.count() !== 1) return false;
  const name = normalize(expected);
  const current = normalize(await album.inputValue({ timeout: 1500 }));
  if (current) return current === name;
  // Inline creation writes the title to the disabled picker placeholder, not its value.
  const form = ui.main.locator('form[data-msform-id="albumform"]:visible');
  if (await album.isEnabled() || await form.count() !== 1 ||
      normalize(await album.getAttribute("placeholder") ?? "") !== name) return false;
  const input = form.locator('input[placeholder*="专辑名"]:visible');
  const preview = field(form, "coverInfo", "专辑封面").locator('img[src]:visible:not([src=""]):not([alt=upload])');
  return await input.count() === 1 && normalize(await input.inputValue()) === name &&
    await preview.count() === 1 && await preview.evaluate(node => node instanceof HTMLImageElement &&
      node.complete && node.naturalWidth > 0 && !node.src.startsWith("blob:"));
}

export async function selectNeteaseAlbum(ui: AlbumControls, template: NeteaseTemplate, cover: () => Promise<string>) {
  const { page, main } = ui;
  const selector = main.locator('#common-album-selector, [class*="albumselector--"]').first();
  const selected = () => selectedAlbum(ui, template.album);
  const add = visible(page.getByText(/^(?:添加专辑|新增专辑|新建专辑|创建新专辑)$/u));
  const open = visible(main.getByText(/^(?:重新选择|选择专辑|请选择专辑)$/u));
  const picker = selector.locator('input.albuminfobar-input[placeholder="选择专辑"]:enabled:visible');
  const popup = page.locator(".albuminfobar-selector-result-wrapper:visible, .ant-select-dropdown:visible, .ant-modal:visible, [role=listbox]:visible, [role=dialog]:visible");
  const option = visible(popup.getByText(template.album, { exact: true }));
  if (await selected()) return;
  if (!await add.count() && !await option.count()) {
    const trigger = await picker.count() ? picker : await open.count() ? open : selector.locator(".ant-select-selection, [role=combobox], input:enabled:visible:not([type=file])");
    await ui.click(trigger, "未找到专辑选择入口。");
  }

  const chooseExisting = async () => {
    const search = visible(page.locator('#common-album-selector input[placeholder*="搜索"]:enabled, .ant-select-dropdown input[type=text], .ant-modal input[placeholder*="搜索专辑"]'));
    if (await search.count() === 1) {
      await ui.ready(search, "专辑搜索框加载失败。");
      ui.guard();
      await search.fill(template.album, { timeout: 5000 });
      await delay(700);
    }
    const loaded = async () => !await popup.locator(".ant-spin-spinning:visible,[aria-busy=true]:visible").count() &&
      (!!await option.count() || !!await popup.locator(".albumselector-option-item:visible,.ant-select-dropdown-menu-item:visible,[role=option]:visible").count() ||
        !!await visible(page.getByText(/暂无数据|暂无专辑|无匹配结果|无匹配专辑|未找到专辑|没有找到专辑|暂无可选专辑/u)).count());
    await ui.wait(loaded, "未能确认官网专辑列表是否加载完成，请在官网核对专辑。");
    await delay(350);
    await ui.wait(loaded, "专辑列表仍在更新。");
    if (!await option.count()) return false;
    await ui.click(option, "同名专辑不唯一，请手动核对。");
    await ui.wait(selected, "尚未确认官网选中了同名专辑，请核对后继续。", 45_000);
    await ui.idle();
    return true;
  };
  if (await chooseExisting()) return;

  const inline = main.locator('form[data-msform-id="albumform"]:visible');
  const dialog = ui.dialog.filter({ hasNot:page.locator('form[data-msform-id="albumform"]:visible') });
  const editor = inline.or(dialog).filter({
    has: page.locator('input[placeholder*="专辑名"]:visible, [data-schemaform-field="name"] input[type=text]:visible'),
  });
  const openEditor = async () => {
    await ui.ready(add, "未找到添加专辑入口。");
    ui.guard();
    await add.click({ timeout: 5000 });
  };
  await openEditor();
  // A blur can dismiss the list without opening the form. Recheck matches once before editing.
  if (!await ui.until(async () => !!await editor.count(), 5000) &&
      await picker.count() === 1 && !await inline.count() && !await ui.dialog.count() &&
      !await popup.count() && !await add.count() && !await selected()) {
    ui.guard();
    await picker.click({ timeout: 5000 });
    if (await chooseExisting()) return;
    if (!await editor.count() && !await inline.count()) await openEditor();
  }
  await ui.ready(editor, "未能确认新建专辑表单。");
  await fillAlbumDescription(ui, editor, template.description);
  await uploadCover(ui, editor, cover);
  await ui.idle(editor);
  const name = visible(editor.locator('input[placeholder*="专辑名"], [data-schemaform-field="name"] input[type=text]'));
  await ui.fill(name, template.album, "专辑名称未填写成功。");
  await ui.choose(field(editor, "albumType", "专辑类型"), template.albumType, "未能设置专辑类型。");
  await ui.choose(field(editor, "version", "专辑版本"), template.albumVersion + "版", "未能设置专辑版本。");
  await fillAlbumDescription(ui, editor, template.description);
  if (await name.inputValue() !== template.album) throw Error("官网重绘后专辑名称已变化，请检查。");
  const save = visible(editor.getByText(/^(?:保\s*存|保存专辑|确\s*定)$/u));
  if (await inline.count() !== 1 || await save.count())
    await ui.click(save, "未能确认专辑保存按钮。");
  await ui.wait(selected, "尚未确认官网选中了同名专辑，请核对后继续。", 45_000);
  await ui.idle();
}
