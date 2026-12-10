# 谱乐下载阶段弹窗指针拦截（2026-12-10）

## 现象与证据

「智谱AI_国风技法版」在 14:28 的计划记录中，第 1 项已完成作词、生成、下载、封面和归档；第 2 项“红氍毹上”在下载阶段失败，错误为 `PULE_POPUP_POINTER_TARGET_BLOCKED`。对应诊断 `538fce1c-26b5-4f10-a726-cadf32ab6167.json` 只保存了阶段、错误码、run/attempt ID 和截图标志；同名截图显示歌曲列表，失败弹窗当时已不在画面。故具体遮挡 DOM 节点无法从留存证据确定。

## 根因

`src/main/pule-session.ts` 的弹窗流程已经识别唯一关闭按钮，但只允许真实鼠标点击。按钮中心点的 `elementFromPoint` 若命中透明遮罩、另一个弹窗，或页面堆叠短暂变化，就返回空并直接抛 `PULE_POPUP_POINTER_TARGET_BLOCKED`。失败被归到下载阶段，因为下载前的谱乐会话检查会先执行启动弹窗清理。原诊断没有记录 DOM click 后备结果。

## 修复

- C 工作区和 E 盘浏览器开发源码均更新 `src/main/pule-session.ts`。
- 继续优先使用真实鼠标点击；只有指针命中检查失败时，才对当前弹窗内唯一、文案严格匹配“关闭/稍后”等安全按钮执行 `HTMLElement.click()`。
- DOM 后备再次验证按钮类型、启用状态、标签、连接状态、可见性、非 inert 和视口相交；随后等待同一个按钮隐藏。登录、生成、付费、同意、发布、删除等按钮不会进入此路径。
- 页面遮罩、body `pointer-events` 和底层内容不做修改或点击。成功记录 `PULE_POPUP_DOM_CLICK_DISPATCHED` 与 `PULE_POPUP_DISMISSED`。

## 验证与影响

- C/E `node node_modules/typescript/bin/tsc --noEmit` 通过。
- C/E 目标文件 `git diff --check` 通过。
- 未添加或运行测试。E 盘 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 通过，构建指纹 `305f3dc0db49959ee7e2078a1cde445eb6458d8a35c639bbb659161ba3de8ba1`，候选源码快照 `source-fff21b50`；候选 `main.cjs`、`preload.cjs` 存在，`pule-session.ts` SHA-256 与 E 源文件一致（`376FEB50096F86D9DB56B6B9F236DF99D22C2C16EA2CC8BC9EDDD9F424C5CA64`）。
- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在，未更新桌面入口。未启动浏览器/客户端、未重提歌曲或重新下载；真实页面关闭弹窗与后续 WAV 下载仍待用户验收。此修复作用于共享 Main 浏览器会话逻辑，浏览器预览和 Windows 客户端均需随新版构建。

## 后续与回退

用户可从原 BAT 入口自行验收，不需要重新生成已完成歌曲。若后续诊断仍失败，阶段事件应保留 popup 类型、指针命中目标和交互方式。

回退时仅撤销 C/E `src/main/pule-session.ts` 中 `dispatchPopupCloseByDom`、DOM click 分支及对应 handoff 记录；保留既有真实指针关闭逻辑和其他工作区修改。
