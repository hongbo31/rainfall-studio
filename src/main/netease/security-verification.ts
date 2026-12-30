import type { Page } from "playwright-core";

// Only classify visible challenges. The original official page stays open for its owner.
export async function neteaseVerification(page: Page) {
  for (const frame of page.frames()) {
    if (frame !== page.mainFrame() && !await frame.frameElement().then(el => el.isVisible()).catch(() => false)) continue;
    const visible = (pattern: RegExp) => frame.getByText(pattern).filter({ visible: true }).first().isVisible();
    if (await visible(/原(?:登录|常用|绑定)?设备.{0,40}(?:扫|验证|确认)|(?:扫码|扫描).{0,35}原设备|常用设备扫码|(?:曾登录过|之前登录|原来登录)的设备.{0,30}扫|原手机.{0,30}扫码/u))
      return "TIANYIN_LOGIN_DEVICE";
    if (await visible(/拖动滑块|滑动滑块|滑块验证|拖动拼图|完成拼图/u) ||
        await frame.locator(".yidun_slider:visible, .yidun_control:visible").count())
      return "TIANYIN_LOGIN_SLIDER";
    if (await visible(/请完成安全验证|请进行身份验证|请完成身份验证|请使用.*扫码验证|请进行安全验证|请完成下方验证|请完成二次验证/u))
      return "TIANYIN_LOGIN_SECURITY";
  }
}
