# 番茄发布准备的 WAV 归档 I/O（2026-12-03）

## 定位与实现

目录扫描迁出 Core 主线程后，番茄发布准备的 WAV 归档仍同步读取源音频哈希、复制文件、校验目标文件。实际 Electron 测到两页的只读请求与归档一起等待。此轮处理 Main 通过 `internal.downloadArchive.fanqie` 发起的归档入口。

- `src/core/download-archive.ts` 让原归档流程按统一顺序执行文件操作，并为该 RPC 异步读取源和目标哈希、复制文件及写入歌词。原有目录、作品命名、重名分配、排他写入、可重试日志和 SQLite 记录顺序仍使用同一实现。事务内的旧调用目前沿用同步文件操作。
- `src/core/assets.ts` 共用作品库路径和文件大小校验。此入口用流式 SHA-256 核对源内容，目标文件使用异步校验。写入与目标哈希前后检查下载根及实际父目录；目标文件身份在校验前后须一致。
- 归档 RPC 仍在 Core 串行写入通道，避免配置或作品变更与归档记录冲突。计划中心和任务中心已初始化的只读通道可在文件处理期间响应。首次初始化、任务调度和其他排队写入仍可能等归档结束。
- `tests/performance/fanqie-download-worker.test.mjs` 用真实 Core RPC 和合成文件分别暂停哈希、复制，验证两页仍能读。覆盖同尺寸源文件内容损坏、同路径根目录替换和失败后重试。已归档 WAV 字节保持一致，替换根保持空目录。

## 测量与验证

在 Windows 无窗口 Electron utility process 上测试。每批归档三首 A/B 双版本作品，共写入六份 44 MiB WAV，测试前初始化页面只读通道。每组排除首批，取后五批均值。

| 指标 | 原先 | 异步归档 |
| --- | ---: | ---: |
| 归档期间计划中心 Core RPC | 423.97ms | 8.19ms |
| 归档期间任务中心 Core RPC | 424.10ms | 8.33ms |
| 三首双版本作品归档 | 422.05ms | 370.33ms |

新增门禁在原实现稳定复现哈希期间 Core RPC 被挡住。定向回归 7/7，完整性能回归 137 项中 136 通过、1 项因 Windows 文件符号链接策略跳过。TypeScript 和隔离 Desktop 构建通过。归档扩展套件 15 项中 8 通过、7 失败，失败项与上轮隔离基线相同。

采样脚本、隔离构建及原始报告位于 `../rainfall-studio-build/performance-governance-wav-archive`。主要报告为 `electron-baseline.json`、`electron-candidate-final.json`、`targeted.log`、`full-performance.log` 和 `archive-contracts.log`。

## 交付与后续

浏览器预览和 Windows 客户端共用此 Core。真实作品库、正式安装包、可视窗口以及 GitHub Actions 仍待验收。此轮未访问正式作品目录或真实平台账号。回退可让番茄归档 RPC 改回同步执行同一归档步骤，库表、归档标记和现有文件均无需转换。

下一轮在实际计划材料阶段量化归档耗时，拆开文件操作与 SQLite 事务范围。验证不同任务可继续调度，以及停止、失败重试和重启时只有核对过的文件才能确认归档。
