# 番茄上传授权入口调整（2026-12-11）

账号管理中的「番茄上传授权」与番茄发布操作分离，目录上传和部分旧计划仍依赖这份发布设置。移除账号页入口后，从「平台管理 → 番茄音乐 → 执行」可补齐同一账号的发布设置。缺少配置时执行面板显示表单。已配置且无待处理批次时，可按需点「发布设置」修改签约模式、发布范围和备用署名。账号管理保留登录、同步官网资料、默认账号和艺人信息。

- `src/renderer/pages/PlatformAccounts.tsx` 移除重复面板。执行面板 `FanqieDownloadUpload.tsx` 复用 `FanqieUploadAuthorization.tsx`，保存后重扫目录，上传仍从独立的本次确认步骤发起。只关联一位艺人时沿用其署名作为初值。
- `PlanFanqieFields.tsx`、`plan-execution-labels.ts`、`src/shared/fanqie-downloads.ts` 和 `src/main/fanqie/catalog-session.ts` 统一缺配置指引。磁盘配置、账号作用域、配置哈希和人工签约检查沿用现有实现。

## 验证与回退

- 6 项定向回归通过，覆盖两个番茄账号都不显示面板且不读取授权、艺人和账号管理、首次设置与后续打开、保存后重新预检、签约窗口恢复。设置保存与打开签约窗口均不会提交新上传。
- TypeScript 与后台构建通过，构建快照 `source-37c99a7f`，指纹 `65a13630`。浏览器和 Windows 使用同一界面逻辑。真实账号上传、Windows 原生窗口及桌面入口切换均未执行。
- 单独运行的两个既有目录测试仍分别报 `running` 与 `stopped`、`needs_review` 与 `awaiting_signature` 不一致。隔离复跑中对相关 Core/Main 依赖替换为改动前的消息代码，两项失败原样复现。
- 回退对应组件挂载、指引和回归断言即可，无需迁移数据。
