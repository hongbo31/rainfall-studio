# 谱乐 AI 入口样式恢复（2026-12-08）

截图和用户粘贴的 HTML 对应官网导航未生效的显示。页面 HTML 已返回，声明了四个来自 `static.yourmusic.fun` 的 Next.js 样式表，首页 SVG 依靠 `w-4` 或 `w-5` 限定宽度。样式未生效时，未定宽的 SVG 可以撑大至截图中的比例。用户提供的 HTML 不包含资源请求结果，现场 CDN 请求的具体失败状态未取得。

旧恢复入口只处理 `/create`，登录入口和跳转后的 `/home` 不在范围内。旧逻辑核对创作表单是否存在，同一 CDN 上的资源失败时重载仍使用原地址。隔离 Chromium 复现另外发现，样式请求失败后 `link.sheet` 仍可能非空，因此增加了首页图标尺寸检查。

## 改动

- 账号专属窗口和制作任务页共用谱乐入口恢复，覆盖首页、登录入口跳转后的首页和创作页。打开文档后由恢复逻辑等待页面，避免卡在等待延迟脚本的浏览器导航阶段。
- 检查官网样式和导航布局。页面已就绪时直接继续。异常时在同一窗口绕过缓存与 Service Worker 重载一次，同时将谱乐 CDN 上带版本哈希的 CSS 和 JS 请求临时改到官网主域的同一路径。恢复结束后移除路由规则并还原网络选项。流程保留原账号会话和存储。
- 账号管理、独立制作窗口和计划/任务记录显示样式加载失败或页面未就绪的说明。

涉及 `src/main/pule-page-recovery.ts`、`src/main/browser-navigation.ts`、`src/main/browser-accounts.ts`、`src/main/pule-browser-page.ts`、`src/main/bootstrap.ts`、`src/shared/pule-browser.ts`、`src/renderer/plan-execution-labels.ts` 和 `src/renderer/components/PuleBrowserGeneration.tsx`。浏览器工作台入口和 Windows IPC 入口的错误转换共用同一文案，实际创作使用同一个 Main 恢复函数。

## 验证与回退

公开创作页返回 HTTP 200。官网主域和 CDN 对附件的四个 CSS 及 webpack 入口返回了匹配的 MIME 类型和 HTTP 200，最大样式表的实际响应 SHA-256 一致。请求过程中曾遇到一次 SSL 连接失败，后续可读取该文件。该观测不能还原用户截图时的网络状态。

`tsc --noEmit` 通过。新增 `tests/pule-page-recovery.test.mjs` 在无头 Chromium 模拟 CDN 失败，覆盖首页和创作页恢复、健康创作页零重载、两个来源都失败时返回具体提示，同时确认保留浏览器存储。四种场景均通过。正式账号和 Windows 桌面窗口待验收。当前桌面交付指针缺失，修复还未打包或切换桌面入口。

回退时撤销上述文件中的本次改动及新增用例，账号资料和作品库无需迁移。
