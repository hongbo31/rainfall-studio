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
    const crop = ui.dialog.filter({ has: ui.page.getByText(/裁剪封面|裁剪图片|调整封面|裁剪专辑封面/u) });
    let cropped = false, failed = false, confirmed = 0;
    await ui.wait(async () => {
      if (!cropped && await crop.count()) {
        await ui.click(visible(crop.getByText(/^(?:保存|确定|确认|完成)$/u)), "请核对专辑封面裁剪窗口。");
        cropped = true;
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

export async function selectedAlbum(ui: AlbumControls, expected: string) {
  const album = ui.main.locator("input.albuminfobar-input:visible");
  return await album.count() === 1 && normalize(await album.inputValue({ timeout: 1500 })) === normalize(expected);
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
    const trigger = await open.count() ? open : await picker.count() ? picker : selector.locator(".ant-select-selection, [role=combobox], input:enabled:visible:not([type=file])");
    await ui.click(trigger, "未找到专辑选择入口。");
  }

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
  if (await option.count()) {
    await ui.click(option, "同名专辑不唯一，请手动核对。");
  } else {
    await ui.click(add, "未找到添加专辑入口。");
    const editor = ui.dialog.or(main.locator('form[data-msform-id="albumform"]:visible')).filter({
      has: page.locator('input[placeholder*="专辑名"], [data-schemaform-field="name"] input[type=text]'),
    }).filter({ hasNot: page.locator('form[data-msform-id="albumform"]:visible') });
    await ui.ready(editor, "未能确认新建专辑表单。");
    await uploadCover(ui, editor, cover);
    await ui.idle(editor);
    const name = visible(editor.locator('input[placeholder*="专辑名"], [data-schemaform-field="name"] input[type=text]'));
    await ui.fill(name, template.album, "专辑名称未填写成功。");
    await ui.choose(field(editor, "albumType", "专辑类型"), template.albumType, "未能设置专辑类型。");
    await ui.choose(field(editor, "version", "专辑版本"), template.albumVersion + "版", "未能设置专辑版本。");
    if (await name.inputValue() !== template.album) throw Error("官网重绘后专辑名称已变化，请检查。");
    await ui.click(visible(editor.getByText(/^(?:保存|保存专辑|确定)$/u)), "未能确认专辑保存按钮。");
  }
  await ui.wait(selected, "尚未确认官网选中了同名专辑，请核对后继续。", 45_000);
  await ui.idle();
}
