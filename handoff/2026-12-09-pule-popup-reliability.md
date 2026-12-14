# 谱乐弹窗处理与计划错误归因

日期：2026-12-09

## 原因

旧 `dismissPuleStartupPopups()` 只认识少数固定活动文案。谱乐新增或变更促销弹窗后，遮挡仍在但没有清理入口；导航到创作页后还会先执行创作页恢复，可能被弹窗挡住。计划提交层把不是大写错误码的 Playwright 异常统统压成 `PLAN_MUSIC_FAILED`，所以界面无法区分弹窗点击失败、网页超时或其他控制异常。

## 改动

- `src/main/pule-session.ts` 扫描可见的 `dialog`/`alertdialog`/`aria-modal`，结合页面遮挡层级先处理顶层弹窗，再重扫，最多 20 层；按钮动作性失败时最多重新点击 3 次。
- 对未列名弹窗，仅在它是被动内容、没有表单/输入框、没有协议/付费/生成/发布/删除等敏感语义，且恰有一个明确关闭按钮时才自动关闭。登录框仅在进入登录态判断前由原有开关决定关闭；检测到真实未登录后仍保留登录流程。
- 关闭按钮点击失败、点击后未关闭、关闭入口不唯一和超出循环上限分别记录具体原因码。
- `src/main/pule-browser-page.ts` 导航后先清理遮挡，再恢复创作页控件。
- `src/main/plan-pule.ts` 谱乐计划的未分类浏览器异常映射为超时或 `PULE_BROWSER_ACTION_FAILED`，保留明确错误码；界面文案在 `src/renderer/plan-execution-labels.ts`。

## 验证与影响

本地 TypeScript `tsc --noEmit` 通过，目标源码 `git diff --check` 通过。未运行测试、构建、桌面客户端或真实谱乐任务；未读取或修改生产账号库和正式作品。`verified-desktop.json` 缺失，无法确认已安装版本，桌面更新及真实页面验收未做。

## 后续与回退

谱乐如使用非语义对话框或无可访问名称的关闭图标，仍会安全保留并返回明确失败原因；届时根据新 DOM 加入有范围的关闭识别。回退时恢复上述三个源文件中 `dismissPuleStartupPopups()`、`openCreate()` 和错误映射的原实现，并移除此交接条目及 `PROJECT-HANDOFF.md` 顶部说明。
