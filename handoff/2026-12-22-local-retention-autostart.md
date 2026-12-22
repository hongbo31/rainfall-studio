# 七天清理的本机后台入口

2026-12-22 确认活跃的浏览器工作台仍加载旧清理脚本，本机原先没有 Rainfall 专用 Windows 任务。当前用户尝试注册任务计划时 Windows 返回拒绝访问。`scripts/Invoke-RainfallScheduledRetention.ps1` 已安装当前用户的 `Rainfall Studio Artifact Retention.vbs` 登录启动项，并后台启动 PowerShell 7。它在用户登录后补查，每天北京零点核对，休眠醒来跨日补查，受占用时五分钟后重查。独占锁保证单实例。最近一次结果写入 `%LOCALAPPDATA%/RainfallStudioLauncher/build-retention-status.json`。电脑需要开机且当前用户处于登录状态。

- `scripts/Build-CacheRetention.ps1` 共用已满七天的产物规则。确认路径范围的浏览器验收进程只保护该验收目录及相关运行时，其他到期目录可继续检查。构建锁或范围未知的验收进程会延期。本机后台入口处理有保留期的产物。原应用现有的可重建缓存流程另按原规则运行。
- 正式 `Build-Latest.ps1` 在创建工作目录时写构建归属记录，`package-windows-installer.mjs` 的只读解包、测试安装和验证数据都在该目录内。`scripts/Build-ArtifactRetention.ps1` 复核在用进程、源码工作树改动、桌面快捷方式和可读安装清单的提交。包含未提交改动的历史工作目录保留。
- 浏览器启动脚本创建带归属的源码快照，安装成功后记录锁文件 SHA-256。到期且闲置的旧依赖副本可单独回收，当前锁文件、进程、账号会话及同级验收证据保留。
- 使用 `scripts/lib/qa-artifact-directory.mjs` 的合成测试在创建时登记，包括独立设备、会员 UI、性能及浏览器夹具。`scripts/native-unified-acceptance.mjs` 的报告和 `scripts/verify-upgrade-compatibility.cjs` 的新合成升级库也接入。历史合成库仍可按原接口复核。临时手工目录以及复制真实账号数据的调试目录继续保留。

## 验证与回退

- 本机 11:46 首次成功运行。检查了 684 个 QA 候选，清理 3 份到期浏览器快照和 5 个临时目录，汇总错误为 0。当前工作台、桌面快捷方式和真实数据目录继续使用原入口。未执行 Windows 重启或注销验收。
- 通过清理隔离测试和共用桌面构建。覆盖范围包括已到期的测试安装、未登记目录、正在使用的验收目录、账号数据、脏工作树、浏览器当前依赖、午夜及休眠补查。Node 创建的本轮验收目录 `retention-validation-FFe0Sa` 已由 PowerShell 清理器读回其标记，随构建脚本复跑七天清理测试通过。
- 撤下当前用户 Startup 目录中的 `Rainfall Studio Artifact Retention.vbs` 后，后台进程在下一次循环退出。Windows 任务计划当前无对应任务。如需回退源码，恢复上述脚本的上一版并保留原数据与交付指针。
