# 计划中心的材料确认后台校验

计划执行详情的「确认材料并继续」原先在 Core 写事务中同步读取原 WAV。发布材料预览读取一次，歌词对齐预览、保存前校验和保存回读各再读取一次。以本地 44 MiB 合成 WAV 复测，文件暂停时计划列表、停止和备份恢复请求无法响应。

`src/core/plan-center-assets.ts` 保留用户声明、素材哈希、作品修订和歌词版本校验。正常调用改为在后台流式校验 WAV 和封面，同一确认只核验各一份。Core 写队列负责短暂的材料范围读取和最终事务。事务重验所选版本、作品修订、原素材引用和文件身份，然后一起保存歌词对齐记录和授权声明。文件变化要求用户核对后重新确认。两份并发的纯音乐声明不能覆盖彼此，用户后续仍可在同一版本重新声明。此过程只记录本地确认，不触发平台投稿或签约。

`src/core/index.ts` 将该调用接入现有的有界发布核验队列，并在入队及检查点核对工作区。停止、材料锁定、文件替换和恢复备份时，后台旧请求不写入确认。由 `src/core/studio.ts` 调用的本地入口也使用同一后台校验。保留既有数据与授权记录格式，增加阶段指标 `planCenter.confirmMaterials.fileVerification`。

## 验证

同一 Windows 主机、同一 44 MiB 合成 WAV 和同一确认输入，使用前后源码构建的 Core 各测五次。计时包含实际调用计划列表的返回时间。

| 指标 | 修改前中位数 | 修改后中位数 |
| --- | ---: | ---: |
| 确认材料 | 111.12 ms | 30.91 ms |
| 同时发起的计划列表 | 111.86 ms | 2.04 ms |
| 原音频哈希读取 | 4 次同步 | 1 次流式 |

`tests/performance/fanqie-download-worker.test.mjs` 使用真实 Core Worker 暂停指定文件读取。确认期间仍可刷新计划和停止另一项计划。停止当前计划、同尺寸内容替换和恢复备份均不留错误授权或对齐记录。修复文件后重新确认，并验证并发重复提交。独立复核增加两项先失败后通过的用例。一项覆盖纯音乐声明覆盖，另一项覆盖同 SHA、同作品修订的新素材引用。确认和执行详情 11 项定向用例通过，旧材料绑定和阶段集成 8 项通过。原始结果位于同级构建目录 `performance-governance-plan-material-confirmation` 的 `paired-baseline.json`、`paired-final.json`、`worker-red.log`、`worker-reviewed.log`、`instrumental-red.log`、`asset-binding-red.log` 和 `plan-assets-final.log`。

[双端门禁交接](2026-12-03-plan-material-confirmation-dual-gate.md) 记录了实际按钮、保存回读、离线授权和基线夹具边界。完整性能套件在独立审查前通过 180 项，1 项因 Windows 文件符号链接策略跳过。最终实现重新运行整个 Core 文件工作回归及 Electron 比较器，共 52 项通过；旧材料集成 8 项通过。最终代码的 10 倍本地浏览器和隐藏 Electron 旅程通过，Windows 同口径比较 31/31。日志见同一目录的 `performance-suite.log`、`worker-full-reviewed.log`、`plan-assets-final.log`、`final-browser-http-10x.json`、`final-electron-10x.json` 和 `final-comparison-10x.json`。

## 范围和回退

本轮测试使用隔离合成库。可成组回退 Core 确认入口、后台校验、合成探针和相应用例，既有素材、授权与执行记录可保留。当前用户的 Windows 交付指针不存在，正式作品库、已安装客户端和 GitHub 托管门禁仍待验收。

另测量了歌词版本读取。`lyrics.preview` 仅返回目标作品的一个版本，其他作品的版本由 0 增至 30,000 后，该实际 Core 请求 P95 从 0.303 增至 31.481 ms。当前 SQLite 查询在歌词前缀范围内匹配 JSON 字段，结果行数少仍需检查无关版本。发布材料预览和确认也共用这段查询。可复用已有定向索引和旧库迁移机制进一步压低大库延迟，原始 30 次采样见 `lyric-version-scaling-baseline.json`。
