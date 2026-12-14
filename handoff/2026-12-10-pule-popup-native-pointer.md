# 谱乐计划弹窗需要真实指针激活（2026-12-10）

## 原因

用户提供的现场显示计划任务卡在“你真的要离开吗？”积分提示与 Nano Banana 公告叠层。源码核对发现计划中心走 `openIsolatedPuleTaskWindow`：隔离 Chromium 页打开后没有 `bringToFront()`，而普通谱乐任务路径会按可见模式置前；弹窗关闭器则先调用 `HTMLElement.click()`，没有产生鼠标移动、按下和抬起事件。该组合与“必须先用鼠标点页面，之后流程才响应”的表现一致。此前的静态 Radix fixture 只验证 DOM click 事件，未覆盖真实页面的焦点和指针事件，因此不能证明官网弹窗已解决。

## 改动

- `src/main/task-music-windows.ts`：可见模式下，计划专用隔离页在导航前置前，让初始弹层出现在当前自动化页而非等用户手动激活。
- `src/main/pule-session.ts`：关闭已识别的被动弹窗前置前页面；优先临时将唯一安全关闭按钮的 `pointer-events` 设为 `auto`，并用 Playwright 鼠标输入点击。鼠标命中测试仍被透明层拦截时，改为对弹窗内经校验的唯一“关闭/稍后”按钮执行 DOM click；点击后等待同一按钮隐藏，并恢复按钮原指针样式。不解锁 body/遮罩，也不向底层内容派发点击。
- 阶段日志记录页面置前、指针目标拦截、真实点击派发及失败原因，便于区分未激活、命中被挡和点击后弹层未关闭。

## 影响与验证

- TypeScript 检查：`node node_modules/typescript/bin/tsc --noEmit` 通过；`git diff --check` 通过。
- 未运行测试、未启动官网浏览器、未重跑计划，也未触发收费生成。当前改动解决的是源码路径的焦点和指针输入缺口，官网实页行为仍待验收。
- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失，且工作树已有大量未提交变更；因此没有构建、覆盖安装版或更新桌面入口。源码修复未到用户正在运行的版本前，不能称为已部署解决。
- 不影响 Web 与 Windows 业务格式兼容；此更改位于共享 Main 浏览器执行逻辑，浏览器预览和 Windows 客户端均需随新版重新构建后再做隔离验收。

## 后续与回退

- 按当前 Windows 交付指针恢复后，在可见浏览器模式重现叠层：阶段日志应出现 `PULE_POPUP_PAGE_ACTIVATION_STARTED`、`PULE_POPUP_POINTER_CLICK_DISPATCHED` 或 `PULE_POPUP_DOM_CLICK_DISPATCHED`，随后为 `PULE_POPUP_DISMISSED`；仅当安全按钮本身不可用时才保留 `PULE_POPUP_POINTER_TARGET_BLOCKED`。
- 用户确认版本和计划配置后再进行桌面验收；生成提交仍必须通过原有授权及费用闸门，不能为排查而自动重提歌曲。
- 回退时撤销本次对 `src/main/pule-session.ts` 的指针关闭逻辑及 `src/main/task-music-windows.ts` 的页面置前，并移除本文件和 `PROJECT-HANDOFF.md` 对应条目。
