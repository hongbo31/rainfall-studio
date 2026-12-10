# preview.27 Windows 发布记录（2026-12-10）

## 原因与范围

用户要求把最新源码构建为 Windows EXE，上传 GitHub Releases，写明本次优化，并供客户端“检查更新”使用。发布基线是已验证的 `v0.12.0-preview.26`。旧 C 检出基于 11 月 28 日且有大量未提交改动；E 浏览器开发检出与主线分叉，不能整体覆盖已发布源码。因此仅从 E 检出移植尚未发布的汽水妙响旧失败通知修复与两条定向回归测试。谱乐弹窗修复已在 preview.26，不重复计入本版。

## 本次优化

- `src/main/qishui-studio-page.ts`：复用创作页提交新歌曲前，仅关闭上一次残留的“歌曲生成失败”通知，避免旧提示被误判为本次提交失败。
- 本次提交后若官网实际返回同一失败提示，仍按现有流程记录失败并进入原有重试逻辑，不跳过平台检查。
- `tests/qishui-studio-page.test.mjs`：覆盖旧提示清除后成功生成、实际新失败仍可被识别两种情况。
- `package.json`、`package-lock.json`：版本升至 `0.12.0-preview.27`。`handoff/` 记录发布范围、验证和回退。

上述 Main 执行器是浏览器 BAT 与 Windows 客户端的共用源码。浏览器在升级到此提交后使用同一行为；客户端仅在新版包安装后使用。未改桌面入口、账号库、作品或正式数据根。

## 构建与验证

待完成：定向回归、TypeScript 检查、`Build-Latest.ps1 -Local -Installer -DeferCleanup` 正式构建，以及压缩包清单、文件哈希、随包组件隔离验证。

待完成：推送源码和新标签、GitHub Actions 发布 Release、核对六个资产及 `releases/latest/download/RELEASES` 索引与安装包下载可达性。只有全部完成，才能称客户端可检查更新。

未验证：可见 Windows 客户端实际点击“检查更新”、真实汽水官网生成。遵守后台开发偏好，本轮不启动可见客户端或重提歌曲。

回退：保留 preview.26 Release 和标签。如新构建或远端发布失败，不改变 Latest，也不清理当前可用包和用户数据。
