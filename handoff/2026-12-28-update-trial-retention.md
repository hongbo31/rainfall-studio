# 热更新验收副本清理

2026-12-28，北京时间。E 盘首轮清理前可用 26.45 GiB，最后一项清理后可用 114.10 GiB。Windows 卷可用空间净增 **87.65 GiB**。按三个清理时段各自的前后读数合计 94,114,320,384 字节，逐文件计量为 93,799,055,492 字节。NTFS 分配单元、目录开销和同期其他写入会影响两种读数。

## 现场核对

零点定时任务运行成功，原 QA 规则跳过 767 项。原生更新隔离安装使用 trial-qa.marker，通用 QA 清理要求 .rainfall-qa-artifact.json 或历史登记。构建根 30 个试验目录内有 53 份客户端和 45 份完整、差分、重建或下载中断的包。涉及 preview.45 到 preview.58。真实安装、作品库、回退版本和正式更新源均有独立路径。

持有构建锁，核对当前用户交付记录、前一版指针、浏览器工作库、快捷方式、运行进程、物理路径和链接。核对 preview.58 正式发布回执、独立压缩包、安装器、更新源及校验文件。三次清理均记录前后可用空间和文件身份。记录保存在同级构建根 records 下。

| 清理记录前缀 | 核验范围 | 项数 |
| --- | --- | ---: |
| update-trial-reviewed | 25 个目录中的清单匹配应用和可读更新包 | 82 |
| update-trial-legacy | 旧测试的更新器和客户端哈希、升级后改名的同清单副本、解包目录及三份已核对中断的下载 | 17 |
| update-trial-standalone | 单个根目录测试程序，与独立 preview.54 完整包中的可执行文件哈希一致 | 1 |

29 个目录有可回收文件。另一个只有测试环境。数据、账号环境、原始日志、证据及其他未确认内容保留。三轮均复核桌面入口、当前和上一版指针及客户端文件，六项哈希一致。再次实扫 30 个目录，删除 0、错误 0，app 目录与 nupkg 缓存均为 0。作品库未列入清理目标。

## 自动执行与核验

新增 scripts/Build-UpdateTrialRetention.ps1。scripts/Build-CacheRetention.ps1 在构建锁内单独统计热更新回收量。Build-Latest.ps1 在 -CleanupInstalled 已验证桌面安装记录后复用该入口。scripts/Build-QaArtifactRetention.ps1 将此类目录从整目录回收中排除。scripts/Build-ArtifactRetention.ps1 增加指针里的浏览器数据根保护。scripts/build-desktop.mjs、scripts/Start-Rainfall-Browser.ps1 和 scripts/Invoke-RainfallScheduledRetention.ps1 同步加载和校验清理脚本。

每日回收要求同一构建根内有可校验的构建记录、独立成品和验收汇总。汇总含版本、提交、安装器核验、资产数和 native-auto.json、native-disabled.json、public-delta/update-live-check.json、public-full/update-live-check.json 四项布尔通过结果。已安装收尾依据已验收桌面对应的构建记录。两条路径都复核压缩包、安装器和更新源。验收前、尚有活动进程、命中保护路径、检查出链接、数据或陌生文件时保留。只清理不高于已验收版本且至少一小时没有写入的可识别程序、更新包和指定解包副本。历史空标记、错位版本和损坏包仅按本次逐项审核处理。

PowerShell 7 隔离测试覆盖热更新专用清理、构建缓存、七天产物、历史 QA 和隔离打包。浏览器及 Windows 共用脚本，桌面打包清单与浏览器缓存必需文件同步检查。本次未执行正式安装、可见窗口、原生热更新或发布。已后台重载常驻清理并核对脚本哈希，下一次北京时间零点查看本机 build-retention-status.json 的 details.updateTrials。

回退时撤回本轮清理入口、脚本打包清单、保留规则及 tests/update-trial-retention.test.ps1，再让后台任务重新加载。已回收的测试客户端可从相应版本的交付归档重新展开。测试账号目录和既有验收材料原位保留。
