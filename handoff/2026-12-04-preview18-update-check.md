# preview.18 客户端检查更新提示排查

2026-12-04，北京时间。

## 现场与归因

用户确认出错电脑运行 preview.18，点击「检查更新」后等了一会儿出现「检查更新失败，请稍后重试」。该版本 Main 将检查、下载或应用阶段的原生报错收敛成同一状态，检查 60 秒无结果也会显示同样文案。Renderer 调用失败使用相同文案。现场首个失败阶段待对应时间的原生日志确认。

- GitHub Latest 当前为公开的 preview.19。Squirrel 包 ID 为 `RainfallStudioClient`。带旧版本参数的公开更新清单返回 200，完整包首尾各 64 KiB 返回 206，字节与构建一致。[公开发布](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.19)
- 用随 preview.18 安装包分发的 `Update.exe` 在隔离安装目录执行 `--checkForUpdate`，实际识别 preview.19。模拟已安装 preview.19 时同一公开源返回无新版。从此构建的隔离本地源执行 `--download`，完整取回 564,500,656 字节的更新包并通过 SHA-256 校验。发布验收中旧版 Squirrel 已从公开源完整取回同一文件。
- 隔离复现了本地 `packages/RELEASES` 缺失。此时原生更新器能读到公开源，随后因本地无版本记录失败。现场只有出现相同的本地文件缺失组合才能归因于此。
- preview.19 已独立显示检查、下载及各自的超时。观察超时期间继续等待原生终态并锁住重复检查。更新器单测与无头配置中心回归共 5/5 通过。

## 现场附件核对

用户提供的检查与更新日志分别记录 33 次 Postman 调用。快捷方式日志记录 12 月 4 日 18:27 为 Rainfall Studio 的 preview.19 创建快捷方式，能确认新版目录被用于创建入口。故障电脑上的 Rainfall Studio 更新检查或下载仍需从该电脑实际安装目录取证。

## 用户恢复

有紧急更新需求时，可运行同一包 ID 的 preview.19 Windows x64 安装器覆盖安装，沿用原有配置和数据根。升级发布验收使用隔离测试库核对了旧作品和配置的读取。出错电脑的安装应用阶段留待现场确认。[下载 Setup.exe](https://github.com/hongbo31/rainfall-studio/releases/download/v0.12.0-preview.19/RainfallStudio-0.12.0-preview.19-a3d4ef58f53e-win-x64-Setup.exe)

## 现场日志与后续

从实际 `Update.exe` 同一目录取点击时间附近的 `Squirrel-CheckForUpdate.log`、`Squirrel-Update.log`，也检查带数字序号的轮换日志。默认安装目录可从 `%LOCALAPPDATA%\RainfallStudioClient` 查找。保留时间、命令、首个异常类别、HTTP 状态和对应前后进度，省略查询签名和用户 GUID。检查日志末尾可区分请求失败与本地版本记录缺失，更新日志可区分下载与应用。两份都没有新记录时，检查按钮到更新进程的调用和日志写入。

核对位置为 `src/main/app-updater.ts`、`src/main/bootstrap.ts`、`src/renderer/components/SoftwareUpdateSettings.tsx`。证据归档在源码同级构建目录的 `github-update-check-20261204`。本轮变更限于交接和台账，回退时可移除本篇与索引中的两条记录。

## 差分更新实测

从已发布的 preview.18 和 preview.19 完整包生成了标准 Squirrel 差分。在隔离目录中，随 preview.18 分发的原生更新器从同时提供差分和完整包的本地源选中了差分，实际读取 2,677,493 字节。完整包为 564,500,656 字节，本轮下载量少约 99.53%。差分在本机重建耗时约 71 秒，重建的 3,569 个安装文件均与官方载荷逐文件通过 SHA-256 校验。验证覆盖选包、下载和重建，实际客户端安装窗口待验收。

当前正式 `scripts/package-windows-installer.mjs` 使用 `noDelta: true`，GitHub Latest 仍提供完整包。正式实施需要按官方已安装版本安排连续差分，并为首次安装和差分失败提供完整包。共享清单只列 preview.18 到 preview.19 的差分时，preview.17 也会选中它，故需验证 preview.17 的完整差分链或由更新源发给该版本对应的完整包。差分优化下载量，卡在读取更新清单的连通性需另查。公开 Release 及程序行为本轮沿用当前交付。实验凭据为源码同级构建目录 `update-speed-20261204` 中的 `payload-comparison.json` 和 `native-delta-download.json`。 [Squirrel 更新过程](https://github.com/Squirrel/Squirrel.Windows/blob/develop/docs/using/update-process.md)
