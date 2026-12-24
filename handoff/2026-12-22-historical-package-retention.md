# 历史打包副本补登记（2026-12-22）

## 清理日志区分空间统计

`scripts/Build-ArtifactRetention.ps1` 在文件删除前读取 Windows 卷序列号和 128 位文件 ID。正式构建产物与 QA 清理分别记录 `space`，共用清理日志通过 `packageAndQaSpace` 跨两类去重。字段 `logicalBytesRemoved` 逐路径累加，`uniqueFileBytesRemoved` 按文件 ID 计量，原字节字段继续表示逻辑大小。无法读取任何被删除文件的 ID 时，去重值为空，`filesWithoutIdentity` 给出计数。

`diskFreeBeforeBytes`、`diskFreeAfterBytes` 和 `diskFreeDeltaBytes` 记录卷的实际可用空间变化。文件 ID 去重后的大小也可能和可用空间变化不同，例如另一条硬链接仍存在，或同卷同时有其他读写活动。浏览器缓存沿用原有报告字段。

仅在 C 盘隔离夹具验收。两个待清理目录指向同一 NTFS 文件，逻辑大小计两次、去重大小计一次，保留在清理范围外的第三个硬链接。七天共用清理及构建缓存回归通过。回退可恢复 `Build-ArtifactRetention.ps1`、`Build-QaArtifactRetention.ps1`、`Build-OutputRetention.ps1`、`Build-CacheRetention.ps1` 和对应测试的本轮变更。

12 月 23 日 00:59（北京时间）仅替换常驻清理进程，通过 `-Watch -DeferUntilNextDay` 延至下一北京自然日。就绪回执确认新进程已取得独占锁，并核对了四个统计脚本的 SHA-256。上次清理报告哈希保持一致，未触发 E 盘清理，现用客户端未重启。下一次常规检查为 12 月 24 日北京时间零点，实际运行后可查 `details.packageAndQaSpace`。登录启动入口保留原行为。[后台就绪回执](C:/Users/Administrator/AppData/Local/RainfallStudioLauncher/build-retention-reload-20261223-005927.json)

## 12 月 23 日按确认范围回收

使用现有 QA 清理入口的 `ReviewedHistoricalPaths` 参数，在构建锁内仅处理已复核的 24 个历史测试包目录。该参数按目录原创建时间和实际内容最后写入时间判断七天到期，保留归属、证据、链接、账号数据与活动路径校验。日常自动清理继续沿用原参数和保留规则。

24 个目录全部清除，错误为 0，57 个原文件全部确认已移除。文件逻辑大小为 13,568,356,730 字节。E 盘实际可用空间从 86,111,154,176 增至 87,829,426,176 字节，净增 1,718,272,000 字节（1.60 GiB）。独立复验覆盖活动路径、近期写入和证据变动。本机交付指针哈希不变，清理范围与正式包记录无路径交叉。 [清理结果](E:/WYX/wyx/rainfall-studio-build/records/historical-package-cleanup-result.json)

回退本次参数可恢复 `scripts/Build-QaArtifactRetention.ps1` 和对应测试中的本轮差异。已删除的测试副本可按原验收记录用保留的发布成品重建。

北京时间 20:37 核对同级构建目录。按文件最后写入时间，发现 40 个超过七天的 Setup、发行 ZIP 或完整／差分更新包，约 15.01 GiB。登录启动的后台清理进程仍在运行，19:43 一轮报告无错误。最大一批是 12 月 4 日原生更新验收留下的独立测试安装缓存与模拟更新源，原先缺少历史登记。

持有构建锁，依据当时原生更新与连续升级的 TAP 回执，逐一确认 `verified-client-delta-20261204/qa` 中 24 个仅含测试包及清单的子目录，共 13,568,356,730 字节（12.64 GiB）。检查路径、链接、最近写入时间、账号数据、在用进程和当前交付指针后，以原有工具补齐归属标记和证据哈希。目录外的测试报告保留。登记文件见[历史验收索引](E:/WYX/wyx/rainfall-studio-build/records/qa-history-retention.json)。

复跑生产清理入口，扫描 741 个 QA 候选，错误为 0，回收 3 个到期浏览器快照。打包产物本次回收为 0。按既有历史登记规则，这批测试包从本次登记后保留七天，预计 12 月 30 日北京时间零点再次检查，届时仍需保持闲置且证据可验证。preview.34 完整更新包仍是保留中 preview.35 差分的基线。另一个旧构建目录仍有近期文件写入。正式成品、preview.53 本机交付指针、回退包及作品库保留。

历史 QA 清理隔离测试通过，覆盖目录到期、证据篡改、活动路径及账号数据保护。此轮沿用现有七天规则。若需撤销这 24 项登记，先取得同一构建锁，再仅撤销该历史前缀的新增索引条目及其对应归属标记。
