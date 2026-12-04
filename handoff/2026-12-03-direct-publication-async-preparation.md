# 直接发布准备的异步材料核验（2026-12-03）

## 改动

直接发布在写入发布请求前同步校验音频与封面的 SHA-256，归档时再次读取并复制文件。Core 串行队列在这段时间里无法处理其他请求。

- `src/core/simple-publication.ts` 拆分发布预检与提交，沿用同一套材料、条款和平台校验。当前请求内复用已核验资产，按原校验实际访问的资产逐批异步读哈希。备选 WAV 和依赖 WAV 的视频仍经原规则选用。
- `src/core/assets.ts` 提供本次校验使用的文件身份。校验结果限于当前请求。保存前重新核对文件身份、作品材料、账号配置、条款及归档范围。预检期间作品发生编辑会中止旧准备，既有符合条件的归档材料可复用。
- `src/core/download-archive.ts` 复用现有后台归档、排他写入和作品互斥，支持一个批次分配多个账号。发布提交在同一个 Core 队列操作里完成最终核对和 SQLite 事务。
- `src/core/index.ts` 让 `publish.simple` 和 `internal.qishui.prepare` 使用独立的发布准备队列。汽水准备仍返回空任务流水线。已有内部同步调用保留原入口。

## 证据

`tests/performance/fanqie-download-worker.test.mjs` 在合成作品库暂停 SHA-256 和复制。原实现复现页面及串行 RPC 无法返回。新实现允许并行查询，校验中编辑作品时拒绝旧发布准备。覆盖汽水准备、同一作品多账号的发布准备及归档数据完整性。

无窗口 Windows Electron utility process 每批三首 A/B 双版本歌曲，共归档六份 44 MiB WAV。夹具复用同一个源 WAV，发布目标为离线模拟配置。每组排除首批，取后四批均值。

| 直接发布准备期间指标 | 原先 | 改后 |
| --- | ---: | ---: |
| 串行 Core 请求 | 748.16ms | 2.26ms |
| 计划中心 Core 请求 | 747.80ms | 1.90ms |
| 任务中心 Core 请求 | 747.97ms | 2.08ms |
| 整批发布准备 | 745.89ms | 433.55ms |

定向 Core 门禁 4 项通过，完整性能回归 138 项通过、1 项因 Windows 文件符号链接策略跳过，发布业务集成 25 项通过。TypeScript 和隔离 Desktop 构建通过。报告在 `../rainfall-studio-build/performance-governance-simple-publication`，包括 `before.log`、`targeted-final.log`、`full-performance.log`、`integration-candidate.log`、`electron-baseline.json` 和 `electron-candidate.json`。

## 范围与回退

浏览器预览和 Windows 客户端共用同一个 Core 路由。真实账号、真实作品库、正式安装包、可视窗口及 GitHub Actions 待验收。计划发布事务和编辑发布元数据仍有同步调用，后续继续拆分并核验条款确认及实际提交条件。

回退可把两个 RPC 接回旧同步准备函数，恢复原归档驱动。SQLite 表结构、已有任务及归档格式无需迁移。
