# preview.30 发布与妙响上游结果映射（2026-12-12）

## 目标与原因

将上一轮“妙响生成节点可以选择上游所有返回结果”的实现交付到 Windows 客户端，并将它设为 GitHub Latest，使客户端检查更新可发现该版本。

## 改动与影响

- 基于已发布的 preview.29 源码集成动态上游字段目录、完整结果传递、妙响灵感多选/自定义和歌名一/二任意字段或手动输入；旧计划继续采用原默认映射，无数据库迁移。
- `package.json` 与锁文件版本提升至 `0.12.0-preview.30`。
- 新增 `.github/workflows/publish-preview30.yml`：固定构建 preview.30 tag，校验 preview.29 → preview.30 的完整/差分 Squirrel 更新包及索引，上传安装程序、更新 feed 和 SHA-256 文件，全部通过后发布为 Latest。
- 浏览器版与 Windows 客户端使用同一份 Core/共享 schema/renderer 逻辑。未改生产作品库、账号库或桌面入口。

## 文件

涉及：
- `src/core/plan-doubao-lyrics.ts`
- `src/core/plan-qishui-studio.ts`
- `src/core/plan-workflow.ts`
- `src/renderer/components/PlanWorkflowForm.tsx`
- `src/shared/plan-center.ts`
- `src/shared/plan-workflow-fields.ts`
- `src/shared/platform-directory.ts`
- `docs/superpowers/plans/2026-12-11-qishui-upstream-results.md`
- `package.json`、`package-lock.json`
- `.github/workflows/publish-preview30.yml`
- 本交接文件

## 验证

- 候选源码 TypeScript 检查通过；`git diff --check` 通过（仅保留 CRLF 格式提示）。行为回归测试未运行。
- Windows 隔离构建、压缩包清单/哈希/随包运行组件、Squirrel 更新资产及 GitHub 发布核验待完成。

未验证：真实妙响网页流程、真实收费生成、可见 Windows 客户端点击检查更新和安装。未启动客户端/浏览器，未改桌面指针。

## 回退

将 GitHub Latest 恢复到 preview.29 并保留 preview.30 tag/资产作为审计记录。源码回退应恢复 preview.29 tag；已保存使用 `qishuiStudio.aiInputs` 新字段的计划回退前先在新版本恢复默认映射并保存。没有数据库结构迁移。