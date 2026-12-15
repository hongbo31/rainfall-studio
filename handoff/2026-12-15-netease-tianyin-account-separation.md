# 网易云音乐与网易天音账号拆分（2026-12-15）

账号管理将合并入口拆成「网易云音乐」和「网易天音」。分别维护账号记录和浏览器登录会话。网易云音乐继续使用原账号、风格模板和默认发布账号。网易天音可新增、改备注、删除和打开专属页面，平台管理的网易天音作词入口和计划中心的新绑定只列出专用账号。

为保护旧计划和已排队任务，原来已经绑定网易云音乐的天音计划保留已保存的账号 ID。编辑旧计划时显示这一个旧版关联，并可切换到专用账号。运行检查点保留各版本原来的账号引用。没有复制、改名或迁移账号记录及浏览器登录数据。

- 账号类型与入口由 `src/shared/platform-accounts.ts`、`platform-directory.ts` 和 `src/renderer/context.tsx` 提供。账号与作词界面修改 `PlatformAccounts.tsx`、`PlatformManagement.tsx`、`PlanWorkflowForm.tsx`、`TianyinLyricAutomation.tsx` 和 `TianyinLyricFields.tsx`。
- `src/main/bootstrap.ts`、`browser-accounts.ts`、`netease/tianyin.ts` 接入独立账号会话。网易云音乐上传入口仍核验原发布平台账号。`src/core/plan-center/index.ts`、`plan-tianyin-lyrics.ts`、`tianyin-lyrics.ts` 区分新绑定和已存执行。
- 14 项定向用例通过，覆盖账号增删改、同域 cookie 与本地存储隔离、旧计划兼容及作词文案来源。TypeScript 与差异检查通过。浏览器预览入口后台构建 `source-1a892989`，Windows Main、preload、Core 和 renderer 已编译；真实账号和原生窗口待验收，桌面入口未切换。
- 回退本轮代码时保留旧发布账号和天音记录。旧构建只识别发布账号用于天音的旧配置，已绑定独立天音账号的计划应使用支持该账号类型的版本运行。

