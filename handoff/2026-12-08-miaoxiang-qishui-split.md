# 妙响生成与汽水发行拆分

## 原因

平台管理原先把汽水创作台放在“汽水音乐 · 创作与发行”卡片中。`generateQishuiCandidate()` 返回官网候选后，自动化立即点击“发行全曲”；本地检查点只保存歌名，跨模块无法按稳定身份安全接续。

## 改动

- 账号管理增加“妙响”平台账号，沿用汽水创作设置模板；打开的官网为妙响创作页。
- 平台管理“歌曲生成”增加“妙响 · 生成歌曲”，复用汽水创作表单和官网自动化。
- 独立生成结束时不再点击“发行全曲”，持久化账号 ID、执行请求 ID、官网候选 ID、歌名和时间。
- 汽水音乐的发布面板提供待发行候选选择。继续前验证该候选 ID 与歌名，之后才点击官网“发行全曲”；授权核对与提交仍保留在汽水发行面板。
- 旧汽水账号可继续生成和续发；旧检查点及旧计划读取兼容。已有计划仍走旧的组合执行链，不会被此次改动自动迁移。

## 影响文件

- `src/shared/platform-accounts.ts`
- `src/shared/qishui.ts`
- `src/renderer/context.tsx`
- `src/renderer/pages/PlatformAccounts.tsx`
- `src/renderer/pages/PlatformManagement.tsx`
- `src/renderer/components/QishuiStudioAutomation.tsx`
- `src/renderer/components/PublicationAutomationDialog.tsx`
- `src/main/bootstrap.ts`
- `src/main/browser-accounts.ts`
- `src/main/qishui-studio.ts`
- `src/core/studio.ts`
- `src/core/qishui-studio.ts`
- `src/core/plan-qishui-studio.ts`

## 验证

- E 盘源码 `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- 未运行测试或构建；未打开浏览器或客户端，未在真实账号执行生成或发行。
- 本轮只修改 E 盘浏览器版源码。Windows EXE 与桌面版本未更新；计划中心仍保留旧的“汽水创作与发行”组合节点及旧计划语义。

## 回退

如需撤回，把平台管理妙响生成卡片和汽水发布面板的待发行候选 UI 恢复为原来的组合卡片；恢复 `QishuiStudio.run()` 在候选生成后直接进入发行的路径；撤回 `generated/releasing` 检查点阶段与候选查询 IPC；再从账号列表隐藏妙响账号。回退时保留已经写入的检查点记录，不要清理本地数据；旧代码会忽略这些新增记录，重新部署修复版后仍可恢复续发。
