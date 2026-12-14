# 谱乐弹窗阶段日志与 Radix 卡住复现

日期：2026-12-09

## 原因

用户最新的页面 HTML 同时含三个 Radix 对话框：隐藏的登录对话框、仍在视觉上显示但 `aria-hidden=true`/`pointer-events:none` 的积分提示，以及可以命中指针的公告对话框和遮罩；`body[data-scroll-locked="3"]` 也为 `pointer-events:none`。此前扫描/关闭记录只在有活动候选时输出汇总，候选被跳过时没有说明。

更直接的卡住缺陷在关闭前复核：代码把 `ElementHandle` 和 `allowAriaHidden` 当作两个独立参数传给 `page.evaluate`，但 Playwright 只接受一个 `arg`；随后 `.catch(() => true)` 又把复核异常当成“按钮已隐藏”，导致跳过点击并误报关闭。点击后的等待也使用了错误的 `page.waitForFunction` 参数形态，无法稳定确认同一个按钮是否消失。

## 改动

- `src/shared/pule-browser.ts`：为诊断事件增加仅含白名单状态的弹窗字段：类型、可见状态、`aria-hidden`、弹窗及 body 的 `pointer-events`、z-index、关闭按钮数、命中目标和尝试次数。不记录弹窗正文、歌名、歌词、完整页面或账号信息。
- `src/main/pule-session.ts`：为可见/隐藏、候选安全性、关闭按钮数量及命中遮挡分别记录阶段事件；记录 DOM click 是否派发、按钮是否实际隐藏、重试和失败原因。通过 `ElementHandle.evaluate` 正确读取关闭按钮状态，并用 `ElementHandle.waitForElementState("hidden")` 等待同一按钮隐藏；状态读取异常不再伪装成已关闭。
- `src/renderer/pages/PlanCenter.tsx`：在“阶段诊断”中显示上述安全状态和目标类型，便于区分“没识别到”“被遮挡”“按钮未派发”“已派发但仍可见”。
- `src/main/pule-browser-page.ts`：统一 DOM 点击辅助函数可接收 Locator 或 ElementHandle，修复封面候选句柄传入 Locator 参数造成的现有 TypeScript 错误，并继续通过 DOM click 操作。
- `tests/pule-browser.test.mjs`：添加与用户 HTML 对应的无付费弹窗堆叠复现，校验指针锁、aria-hidden、命中目标、关闭事件和诊断 schema。

## 验证与限制

- `node node_modules/typescript/bin/tsc --noEmit` 通过。
- `node --test --test-name-pattern='复现 body 指针锁' tests/pule-browser.test.mjs` 通过，1 项通过；测试 bundle 写入同级 `../rainfall-studio-build/pule-browser-test/automation.cjs`。第一次运行未设置外部模块搜索路径而失败，设置 `NODE_PATH` 指向当前仓库 `node_modules` 后通过。
- 该复现使用静态页面，不访问官网账号、不触发真实生成或费用。
- 真实任务中心端口 `58533`、`51252` 无响应；`%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失，无法从已安装客户端读取计划最新执行日志，也不能确认桌面版本已包含新日志。尚未重跑真实计划。

## 回退

回退 `src/shared/pule-browser.ts` 的新增弹窗诊断字段、`src/main/pule-session.ts` 的阶段链与按钮状态等待、`src/renderer/pages/PlanCenter.tsx` 的字段展示及本文件/`PROJECT-HANDOFF.md` 对应记录。若单独撤销 ElementHandle 点击兼容，恢复 `clickPuleByDom` 仅接收 Locator，并同步处理封面候选调用及类型检查。
