# 已验收打包 exe 定期清理

日期：2026-12-16

## 改动原因

用户希望安装 exe 与旧发布包一起定期清理。原构建保留流程只在后续构建或手动调用 `-CleanupInstalled` 时清理旧包，未纳入每小时文件保留扫描。

## 涉及文件

- `scripts/Build-ArtifactRetention.ps1`：旧登记包满七天后才可清理；验收后代、当前运行/安装/回退引用仍受保护。安装 exe 只有在构建回执名称匹配、SHA-256 sidecar 与回执一致且文件哈希校验通过时才删除。
- `scripts/Invoke-RainfallFileRetention.ps1`：后台 Apply 扫描在存在桌面交付指针时调用 `Build-Latest.ps1 -CleanupInstalled`，复用当前正式版本与回退引用校验。dry-run 不触发打包清理。
- `docs/project/file-retention-policy.md`：记录定期清理条件及保护规则。

## 影响

已验收桌面版本、回退包、活动进程引用的包及未满七天的包继续保留。找不到登记回执、哈希不符或归属不清的文件不会被这条路径删除。每小时后台轮次执行时，旧的登记安装 exe 可随对应的已验证旧包清理。

## 验证

未运行测试或真实清理。完成 PowerShell AST 语法解析与 `git diff --check`；未读取或删除 `out` 中的现有安装包。

## 后续与回退

后续应在隔离构建目录验证 dry-run 与 apply 的七天边界、已验收/回退引用、运行进程以及 exe 哈希不匹配保护。回退可移除 `Invoke-RainfallFileRetention.ps1` 中的打包清理调用，并恢复 `Remove-RainfallSupersededBuilds` 的原有触发策略；保留所有回执和交付指针。
