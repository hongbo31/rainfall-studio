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
- 本机 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 隔离构建通过：Setup 解包后的 3,564 个文件与清单一致，随包 SQLite、PowerShell、FFmpeg/FFprobe、Sharp、Chromium 和 APK 组件验证通过。可安装包位于 `E:\WYX\wyx\rainfall-studio-build\release-preview30-20261212\out-local-full-only`。本机没有下载 preview.29 的 564 MB 基础包生成差分，差分由云端 CI 生成。
- GitHub Actions [发布构建](https://github.com/hongbo31/rainfall-studio/actions/runs/48931049599)成功，验证了 preview.29 → preview.30 的 2,439,444 字节差分包，并生成完整包、RELEASES 与差分索引。GitHub Release 已发布并设为 Latest：[v0.12.0-preview.30](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.30)，10 个资产均上传完成。
- 源码已推到 `main`，发布标签 `v0.12.0-preview.30` 指向构建提交 `90441d809c0aad38a2e42d476a97b8f2f77a27a9`。GitHub 记录的安装程序 SHA-256：`2cb222ffbc200422c92a31f6026fb1295e5e02495cc59e2812da3009331cb784`；差分包 SHA-256：`6b25c26b827925645eb7937b93afcaa5a53640ea1b20a858fe435e407a2fe045`。

未验证：真实妙响网页流程、真实收费生成、可见 Windows 客户端点击检查更新和安装。未启动客户端/浏览器，未改桌面指针。

## 回退

将 GitHub Latest 恢复到 preview.29 并保留 preview.30 tag/资产作为审计记录。源码回退应恢复 preview.29 tag；已保存使用 `qishuiStudio.aiInputs` 新字段的计划回退前先在新版本恢复默认映射并保存。没有数据库结构迁移。