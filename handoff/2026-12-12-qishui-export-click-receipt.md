# 汽水经典模式导出点击无回执（2026-12-12）

## 运行证据

14:05 的预览运行使用 `source-12c3e954`，已包含前两轮弹窗定位修复。`rainfall-studio-browser-dev/data/diagnostics/automation/steps/qishui--6674e078-80fc-4437-a05d-f8d9be22aac6.jsonl` 显示歌名、模式、母带风格和最终设置复核均通过；14:05:27 点击最终“导出”按钮在 47 毫秒内返回成功，随后 `QISHUI_EXPORT_PREPARATION_NOT_STARTED` 等待 60,146 毫秒超时。失败截图和用户提供的 HTML 均显示窗口仍停在 `data-export-stage="settings"`，歌名及两项选中状态正确，按钮可用，页面没有导出准备进度、新回复、校验错误或失败提示。

Playwright 的 click 返回只证明页面点击动作已发送。现有日志没有官网请求/响应记录，不能断言请求是否发出、是否被前端忽略或服务端拒绝，也不能据此重跑歌曲生成。本轮修复针对点击没有被页面处理的可观测情况。

## 改动

- `src/main/qishui-studio-page.ts`：最终点击前监听汽水同站的 POST/PUT/PATCH 请求并记录是否见到写请求；点击后同时观察新回复、导出进度、弹窗关闭和按钮忙态。若 10 秒内没有任何上述变化或同站写请求，且原弹窗和按钮仍可用，仅补点一次。第二次仍无请求/页面变化时明确报 `QISHUI_EXPORT_CLICK_NOT_ACCEPTED`，避免继续停在空白等待。只要观察到请求、忙态或页面变化，就不补点，继续既有回执流程。弹窗已关闭而进度文字迟到时按已提交处理，等待后续回复。
- `src/shared/qishui.ts` 与 `src/renderer/components/QishuiStudioAutomation.tsx`：新增点击未接收提示，并修正原“自动重试 3 次”的不实文案。日志不写请求正文、歌词、令牌或个人资料。
- `tests/qishui-studio-page.test.mjs`：覆盖首点无变化后补点一次、已发请求绝不补点、两次无变化明确停止；保留导出表单原有场景。

浏览器预览与 Windows 客户端共用 Main 执行器；既有歌曲、配置和数据格式不变。已生成歌曲应按身份接续导出，不重新运行生成画布。

## 验证与限制

- 导出相关无头场景 9/9、TypeScript `--noEmit` 通过。
- `Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过；最终候选快照 `source-e1d2f7b5`。运行中的预览未热切换，正式桌面入口未更新。
- 用户给的静态 HTML 无 React 事件和网络响应，不能证明真实官网为何没有处理第一次点击。新分支将在相同现象再次出现时安全补点或给出明确错误；真实导出、下载和番茄上传仍需在新版对已有歌曲接续验收。
- 回退本轮点击回执观察、有限补点、提示和对应测试；保留前两轮弹窗识别修复及正式作品。
