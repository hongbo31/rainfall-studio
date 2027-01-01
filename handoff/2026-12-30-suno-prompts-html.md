# 苏诺之音提示遮挡和失败 HTML · 2026-12-30

用户提供的会员到期提醒挡住工作区，既有按活动名称识别的处理没有覆盖。现在在苏诺之音官网任务访问创作页时检查标题为「提示」的对话框和常见自定义弹层。检查初始页面及执行中的异步变化，包括叠层和下载续取页。仅点击可见且能唯一确认的 X，离开本次自动化即移除监听。业务输入框、下载、校验和已识别的站点错误保留专门处理。此改动不触发新一轮生成、付费确认或提交重试。

## 现场文件

在「配置中心 → 浏览器自动化 → 最近执行失败」按北京时间选择日期，在苏诺记录中点击「定位 HTML」。Windows 会在文件管理器选中该文件。可将同名 .html、.png 和 .json 对照排查。它们保存在当前数据根 diagnostics/automation，按原失败记录保留七个北京时间自然日。历史截图照常可查，旧记录无法补采。

独立执行与计划执行共用失败取证，使用当时可读取的苏诺页面，包括已切换的下载标签。HTML 与截图共用采集时限，截图异常仍尝试记录 HTML。仅重建静态 DOM、常用标识、角色、可用状态及允许的控件和错误文案。排除脚本、链接、外部资源、表单内容、歌词和自由文本。限制 12000 个元素、深度 70、文件 2 MiB。登录验证、外站、页面关闭或 DOM 失联时可能只有原诊断。证据获取不改变原失败结果。

## 改动与验证

- src/main/suno-cn-browser-page.ts 负责提示检查。src/main/automation-diagnostics.ts 负责采集、同 ID 写入、文件校验和到期处理。
- src/shared/automation-browser.ts、src/shared/schemas.ts、src/main/bootstrap.ts、src/renderer/components/AutomationBrowserSettings.tsx 增加可选 hasHtml 和固定类型的文件定位，调用者只提供记录 ID 及文件类型。
- tests/suno-cn-browser.test.mjs、tests/automation-browser-settings.test.mjs、tests/automation-browser-global-ui.test.mjs 补充连发、异步、无角色提示、业务对话框、监听释放、下载报错、脱敏、截图异常、过期与定位验证。
- 同级构建目录 suno-prompt 隔离副本，无头 Chromium 替身页面。苏诺套件首轮 93/93，调整提示识别后复跑 10/10，覆盖四个不同提示和独立下载对话框。配置、诊断和历史 13/13。TypeScript、桌面 Main、preload、Core 和共用渲染构建通过。浏览器与 Windows 共用执行器及配置页面。资源管理器选中文件的实际效果、原生窗口和官网真实浮层待现场验收。未接入真实付费、发布、正式账户或切换桌面入口。

如官网结构变化，优先用同一记录的 HTML、截图及错误码补充隔离样本。回退只撤销本次涉及的上述代码和测试差异，保留历史证据和其他工作区改动。
