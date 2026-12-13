import type { Locator } from "playwright-core";
import { miguCopyrightProofMode } from "../../shared/migu";
import { traceBrowserOperation } from "../browser-step-log";
import { clickMigu, exactText, miguControl, miguDialogTimeout, MiguPortalError, type MiguPortalPage,
  waitMigu, waitMiguDialogClosed, waitMiguDialogReady } from "./portal-page";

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

function templateField(portal: MiguPortalPage, form: Locator, name: string) {
  return form.locator(".el-form-item:visible").filter({
    has: portal.page.locator("label.el-form-item__label").filter({ hasText: exactText(name) }),
  });
}

async function formField(portal: MiguPortalPage, form: Locator, name: string) {
  return miguControl(portal, templateField(portal, form, name), "找不到咪咕发布模版的" + name);
}

async function selectCopyrightScope(portal: MiguPortalPage, form: Locator, scope: string) {
  const field = templateField(portal, form, "版权授权范围");
  if (await field.count() === 0) {
    // The current unified agreement form saves the fixed worldwide scope (authScope "0").
    if (scope !== "全球") throw new MiguPortalError("咪咕当前模板编辑页未提供「" + scope + "」授权范围，请在官网核对后处理");
    const proof = await formField(portal, form, "版权证明材料");
    const unified = proof.locator("label.el-radio:visible.is-disabled").filter({ hasText: exactText(miguCopyrightProofMode) });
    await miguControl(portal, unified.locator("input[type=radio]:checked:disabled"), "咪咕未能确认当前模板的统一发布协议选项");
    return;
  }

  const option = field.locator("label.el-radio:visible:not(.is-disabled)").filter({ hasText: exactText(scope) });
  await clickMigu(portal, option, "咪咕发布模版的「" + scope + "」授权范围不可用");
  if (!await option.locator("input[type=radio]").isChecked({ timeout: 2_000 })) throw new MiguPortalError("咪咕版权授权范围未生效");
}

async function selectOptions(portal: MiguPortalPage, form: Locator, name: string, values: readonly string[], multiple = false) {
  const field = await formField(portal, form, name);
  const unavailable = "咪咕发布模版「" + name + "」文本框不可用";
  const box = await miguControl(portal, field.locator(".el-select:visible"), unavailable);
  const input = await miguControl(portal, box.locator(".el-input input.el-input__inner:visible"), unavailable);
  const dropdown = portal.page.locator(".el-select-dropdown:visible").filter({ has: portal.page.locator("li.el-select-dropdown__item") });
  const tags = box.locator(".el-select__tags-text");

  for (const value of new Set(values)) {
    if (!await box.locator(".el-select__caret.is-reverse").count()) {
      // The multi-select's tag layer covers its read-only display input.
      await clickMigu(portal, multiple ? box : input, unavailable, miguDialogTimeout);
    }
    // Element UI can append the open list to the page instead of to the form field.
    await waitMiguDialogReady(portal, "咪咕发布模版「" + name + "」下拉列表未正常展开", async () => await dropdown.count() === 1);
    const option = dropdown.locator("li.el-select-dropdown__item:visible:not(.is-disabled):not([aria-disabled=true])")
      .filter({ hasText: exactText(value) });
    await clickMigu(portal, option, "咪咕发布模版「" + name + "」下拉列表未提供「" + value + "」", miguDialogTimeout);
    await waitMigu(portal, "咪咕发布模版「" + name + "」未选中「" + value + "」", async () => {
      if (multiple) return await tags.filter({ hasText: exactText(value) }).count() === 1 ? true : undefined;
      if ((await input.inputValue({ timeout: 2_000 })).trim() === value && await dropdown.count() === 0) return true;
    }, miguDialogTimeout);
  }
  if (multiple) {
    const names = await tags.allTextContents();
    if (names.length !== values.length || !values.every(value => names.some(name => name.trim() === value))) throw new MiguPortalError("咪咕曲风流派未按模板保存");
    if (await dropdown.count()) {
      const closeError = "咪咕发布模版「" + name + "」下拉列表未关闭";
      await clickMigu(portal, field.locator(".el-form-item__label:visible"), closeError);
      await waitMiguDialogClosed(portal, dropdown, closeError);
    }
  }
}

async function createMiguTemplate(portal: MiguPortalPage, template: MiguPortalTemplate) {
  const title = templateDialog(portal);
  if (template.name.length > 30) throw new MiguPortalError("咪咕发布模版名称最多 30 个字符");
  await clickMigu(portal, title.locator(".audio-template-add:visible").filter({ hasText: exactText("一键发布模板") }), "找不到新增咪咕发布模版", miguDialogTimeout);
  const form = portal.page.getByRole("dialog", { name: "新增发布模版", exact: true });
  await waitMiguDialogReady(portal, "咪咕新增发布模版窗口尚未加载完成", async () =>
    await form.count() === 1 && await templateField(portal, form, "模版名称").count() === 1);
  if (await miguAgreementRequired(portal)) throw requireAgreementError();

  const name = await formField(portal, form, "模版名称");
  const nameInput = await miguControl(portal, name.locator("input.el-input__inner:visible"), "找不到咪咕发布模版名称输入框");
  await traceBrowserOperation("fill", "migu-template-name", "template-name-input", 5_000,
    () => nameInput.fill(template.name, { timeout: 5_000 }));
  if (await nameInput.inputValue({ timeout: 2_000 }) !== template.name) throw new MiguPortalError("咪咕发布模版名称未准确填写");
  await selectOptions(portal, form, "语种", [template.language]);
  await selectOptions(portal, form, "曲风流派", template.genres, true);

  await selectCopyrightScope(portal, form, template.copyrightScope);
  await selectOptions(portal, form, "创作者声明", [template.creatorDeclaration]);

  await portal.verifyAccount();
  if (await miguAgreementRequired(portal)) throw requireAgreementError();
  await clickMigu(portal, form.getByRole("button", { name: "保存", exact: true }), "无法保存咪咕发布模版", miguDialogTimeout);
  await waitMiguDialogClosed(portal, form, "咪咕未确认新发布模版保存");
}

export async function selectMiguTemplate(portal: MiguPortalPage, template: MiguPortalTemplate) {
  const dialog = templateDialog(portal);
  const content = dialog.locator(".audio-template-content:visible");
  await waitMiguDialogReady(portal, "咪咕发布模版列表尚未加载完成", async () =>
    await content.count() === 1 && await content.locator(".audio-template-card:visible, .audio-template-add:visible").count() > 0);
  const card = content.locator(".audio-template-card:visible").filter({
    has: portal.page.locator(".template-card-name").filter({ hasText: exactText(template.name) }),
  });
  if (await card.count() === 0) await createMiguTemplate(portal, template);
  const radio = card.locator("label.el-radio:visible:not(.is-disabled)");
  await clickMigu(portal, radio, "咪咕未找到唯一的同名发布模版", miguDialogTimeout);
  const submit = dialog.getByRole("button", { name: "确定", exact: true });
  return {
    dialog,
    submit,
    async verify() {
      await waitMiguDialogReady(portal, "咪咕未确认模版选中状态或「确定」按钮尚未就绪", async () => {
        if (await miguAgreementRequired(portal)) throw requireAgreementError();
        if (await radio.count() !== 1 || await submit.count() !== 1) return false;
        const checked = await radio.getAttribute("aria-checked", { timeout: 2_000 });
        const selected = checked === null ? await radio.locator("input[type=radio]").isChecked({ timeout: 2_000 }) : checked === "true";
        return selected && await submit.isEnabled({ timeout: 2_000 });
      });
    },
  };
}
