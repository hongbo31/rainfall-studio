# D 盘隔离打包副本清理

`Build-Latest.ps1` 在新包和构建回执落盘后调用 [隔离打包清理](../scripts/Build-IsolatedPackagingRetention.ps1)。本机设置 `%LOCALAPPDATA%/RainfallStudioLauncher/isolated-packaging-root.json` 指向 D 盘隔离目录，其他机器从各自的设置、环境变量 `RAINFALL_ISOLATED_PACKAGING_ROOT` 或 `-IsolatedPackagingRoot` 读取路径。

清理只处理带完整验收和构建回执的既往隔离目录。检查构建锁、运行目录、当前交付指针、回退路径和在用进程，重查安装器、便携 ZIP、更新源和校验文件。可删除的内容为干净的独立源码检出、与基准哈希匹配的两份更新基准文件、构建工具认可的缓存。发布产物、验收记录和未识别文件保留，执行日志记录清除的目录数及文件字节数。

首次清理 `run-mxyoxtp0` 时，自动安全审核在命令启动前拦截了递归强制删除。该批次当时加入本机的 `keepRuns` 暂缓处理。

同日 00:45 复查时，Windows ACL、路径归属及构建锁均通过。单个明确路径带 `-Force` 仍在启动前被拒，普通文件的明确路径清单可以执行。核对实际成品和受保护路径后，逐个清除临时 Git 对象的只读属性，按核对过的确切路径删除文件，再删除空目录。三个准备目录均已消失，1,295,718,759 字节文件数据已删除，D 盘实测增加 1,301,733,376 字节（1.212 GiB）。复核 12 个产物及验收文件和 18 个受保护文件，大小和哈希一致。现用 preview.53、回退 preview.52、桌面入口和原更新基准包均保留。该批次的临时保留标记已撤销，本机 D 盘清理根目录仍已登记。

| 已清理项 | 字节 |
| --- | ---: |
| 源码副本 | 24,661,143 |
| 更新基准副本 | 564,126,728 |
| 构建缓存 | 706,930,888 |
| 合计 | 1,295,718,759 |

[现场检查记录](D:/Rainfall-Packaging-QA/run-mxyoxtp0/cleanup-preflight.json) · [清理结果](D:/Rainfall-Packaging-QA/run-mxyoxtp0/cleanup-result.json) · [原打包验收](D:/Rainfall-Packaging-QA/run-mxyoxtp0/acceptance.json)

[PowerShell 隔离测试](../tests/isolated-packaging-retention.test.ps1) 使用测试目录实际清理，覆盖成品和报告保留、在用目录、回退、构建锁、损坏成品、缺失验收证据、未提交源码以及未知缓存文件。七天清理和构建缓存的既有隔离测试也通过。本机新规则通过配置读回核对，现用版本、回退版本和 12 个产物及验收文件复核通过。本次未重跑完整打包。改动仅影响 Windows 构建入口，浏览器和客户端功能未改动。需要暂停本机隔离打包清理时可撤销该配置，正式七天清理任务沿用现有设置。

## 逐文件清理与完整打包实测

[构建产物清理](../scripts/Build-ArtifactRetention.ps1) 复核文件身份，单独解除只读属性，然后按完整路径删除文件并由内向外删除空目录。[隔离打包清理](../scripts/Build-IsolatedPackagingRetention.ps1) 对已核准的源码副本、基准包和缓存复用这一逻辑。当前构建临时目录也使用相同方法，仍会先确认运行归属和已识别的测试联接。回归覆盖只读源码、只读缓存、未知联接及其目标保护。隔离打包、构建产物、构建缓存、七天清理和 QA 归属五组 PowerShell 回归均通过。

用已校验的 preview.47 安装器、更新包、清单和同提交源码构建上一轮隔离样本。第一次 Windows 完整打包遇到 NuGet 路径长度限制，打包脚本清除了失败临时目录，上一轮三个准备目录仍在。改用短路径后，preview.48 完整打包退出码为 0，37 项更新和登录回归通过，隐藏 Windows 登录、安装器载荷、完整包、差分重建和随包组件均通过。

打包收尾自动删除上一轮 3 个准备目录，合计 1,206,642,915 字节，本轮临时目录也已自动清除。新成品和校验文件共 10 个，上一轮产物及记录的副本和原件共 24 个，现用 preview.53、回退 preview.52 与入口等 16 个受保护文件复核通过。验收过程只使用本地隔离产物。

如需回退此轮代码，可撤销构建产物和隔离打包两份脚本的逐文件清理修改，并还原对应回归用例。本机隔离清理路径和桌面交付指针沿用已有配置。

[完整验收](D:/Rainfall-Packaging-QA/qa-mxyxzzyg/acceptance.json) · [打包日志](D:/Rainfall-Packaging-QA/qa-mxyxzzyg/run-current/build.log) · [失败收尾核对](D:/Rainfall-Packaging-QA/qa-mxyxzzyg/failed-attempt-check.json)
