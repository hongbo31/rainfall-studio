import type { Locator } from "playwright-core";
import { clickMigu, exactText, miguControl, MiguPortalError, type MiguPortalPage, waitMigu } from "./portal-page";

export type MiguPortalTemplate = {
  name: string;
  language: string;
  genres: readonly string[];
  copyrightScope: string;
  creatorDeclaration: string;
};

const agreementAction = /^(?:我已)?(?:阅读并)?同意(?:并发布|并签署|协议)?$|^(?:去|立即|确认)?签署(?:协议|合同)?$|^去签约$/u;

export async function miguAgreementRequired(portal: MiguPortalPage) {
  const { page } = portal;
  const dialogs = page.getByRole("dialog");
  if (await page.getByRole("dialog", { name: /^(?:统一发布协议|发行协议|版权授权协议|签署授权协议|签署协议|签署合同)$/u }).count()) return true;
  if (await dialogs.getByRole("button", { name: agreementAction }).count()) return true;
  return !!await dialogs.getByRole("checkbox", { name: /(?:已阅读|同意).*(?:协议|授权|合同)/u }).count();
}

const requireAgreementError = () => new MiguPortalError("咪咕要求确认发布协议，请在官网处理");

function templateDialog(portal: MiguPortalPage) {
  return portal.page.getByRole("dialog", { name: "一键发布模版", exact: true });
}

async function formField(portal: MiguPortalPage, form: Locator, name: string) {
  return miguControl(portal, form.locator(".el-form-item:visible").filter({
    has: portal.page.locator("label.el-form-item__label").filter({ hasText: exactText(name) }),
  }), "找不到咪咕发布模版的" + name);
}

async function selectOptions(portal: MiguPortalPage, field: Locator, values: readonly string[], multiple = false) {
  const input = field.locator(".el-select .el-input input.el-input__inner:visible");
  const dropdown = portal.page.locator(".el-select-dropdown:visible").filter({ has: portal.page.locator("li.el-select-dropdown__item") });
  const menu = multiple ? dropdown.and(portal.page.locator(".is-multiple")) : dropdown;
  const unavailable = "咪咕发布模版下拉选项不可用";
  await clickMigu(portal, input, unavailable);
  for (const value of new Set(values)) {
    await clickMigu(portal, menu.locator("li.el-select-dropdown__item:visible:not(.is-disabled)").filter({ hasText: exactText(value) }), "咪咕下拉列表未提供「" + value + "」");
  }
  if (multiple) {
    const names = await field.locator(".el-select__tags-text").allTextContents();
    if (names.length !== values.length || !values.every(value => names.some(name => name.trim() === value))) throw new MiguPortalError("咪咕曲风流派未按模板保存");
    if (await menu.count()) await clickMigu(portal, input, unavailable);
  } else if (await input.inputValue({ timeout: 2_000 }) !== values[0]) {
    throw new MiguPortalError("咪咕发布模版未选择「" + values[0] + "」");
  }
}

async function createMiguTemplate(portal: MiguPortalPage, template: MiguPortalTemplate) {
  const title = templateDialog(portal);
  if (template.name.length > 30) throw new MiguPortalError("咪咕发布模版名称最多 30 个字符");
  await clickMigu(portal, title.locator(".audio-template-add:visible").filter({ hasText: exactText("一键发布模板") }), "找不到新增咪咕发布模版");
  const form = portal.page.getByRole("dialog", { name: "新增发布模版", exact: true });
  await miguControl(portal, form, "咪咕未打开新增发布模版");
  if (await miguAgreementRequired(portal)) throw requireAgreementError();

  const name = await formField(portal, form, "模版名称");
  const nameInput = await miguControl(portal, name.locator("input.el-input__inner:visible"), "找不到咪咕发布模版名称输入框");
  await nameInput.fill(template.name, { timeout: 5_000 });
  if (await nameInput.inputValue({ timeout: 2_000 }) !== template.name) throw new MiguPortalError("咪咕发布模版名称未准确填写");
  await selectOptions(portal, await formField(portal, form, "语种"), [template.language]);
  await selectOptions(portal, await formField(portal, form, "曲风流派"), template.genres, true);

  const scope = await formField(portal, form, "版权授权范围");
  const option = await miguControl(portal, scope.locator("label.el-radio:visible:not(.is-disabled)").filter({ hasText: exactText(template.copyrightScope) }), "咪咕版权授权范围不可用");
  await clickMigu(portal, option, "咪咕未选择版权授权范围");
  if (!await option.locator("input[type=radio]").isChecked({ timeout: 2_000 })) throw new MiguPortalError("咪咕版权授权范围未生效");
  await selectOptions(portal, await formField(portal, form, "创作者声明"), [template.creatorDeclaration]);

  await portal.verifyAccount();
  if (await miguAgreementRequired(portal)) throw requireAgreementError();
  await clickMigu(portal, form.getByRole("button", { name: "保存", exact: true }), "无法保存咪咕发布模版");
  await waitMigu(portal, "咪咕未确认新发布模版保存", async () => await form.count() === 0 ? true : undefined);
}

export async function selectMiguTemplate(portal: MiguPortalPage, template: MiguPortalTemplate) {
  const dialog = templateDialog(portal);
  const content = dialog.locator(".audio-template-content:visible");
  await miguControl(portal, content, "咪咕未显示一键发布模版");
  await waitMigu(portal, "咪咕发布模版列表尚未加载", async () => {
    if (!await dialog.locator(".el-loading-mask:visible").count()
      && await content.locator(".audio-template-card:visible, .audio-template-add:visible").count() > 0) return true;
  });
  const card = content.locator(".audio-template-card:visible").filter({
    has: portal.page.locator(".template-card-name").filter({ hasText: exactText(template.name) }),
  });
  if (await card.count() === 0) await createMiguTemplate(portal, template);
  const radio = card.locator("label.el-radio:visible:not(.is-disabled)");
  await clickMigu(portal, radio, "咪咕未找到唯一的同名发布模版");
  const submit = dialog.getByRole("button", { name: "确定", exact: true });
  return {
    submit,
    async verify() {
      if (await miguAgreementRequired(portal)) throw requireAgreementError();
      if (await radio.count() !== 1 || !await radio.locator("input[type=radio]").isChecked({ timeout: 2_000 }))
        throw new MiguPortalError("咪咕选中的发布模版已变化");
      if (await submit.count() !== 1 || !await submit.isEnabled({ timeout: 2_000 })) throw new MiguPortalError("咪咕发布模版确认按钮不可用");
    },
  };
}
