# 专辑追加和投稿检查后台核验（2026-12-03）

## 原因与改动

专辑追加准备、预览、授权、领取和激活同步读取 WAV，并在写队列里重复核验材料。真实 Core RPC 隔离测试暂停哈希时，计划中心查询等待超过 3 秒。随后也用相同方式定位了腾讯最终投稿前检查的阻塞。

- `src/core/index.ts` 与 `src/core/plan-albums-integration.ts` 将五条专辑追加 RPC 放到有界文件队列。预览、授权确认和领取复用原有检查，事务前复核证据，保留同一个授权摘要与手动确认要求。
- `src/core/plan-albums.ts` 统一授权和领取对当前执行、目录、绑定和材料指纹的检查，移除单次事务内重复计算的授权摘要。
- `src/core/plan-center-publication.ts` 在写入前完成当前作品的材料校验、发布请求预计算和必要归档。最终只同步当前账号的目标，QQ 音乐与酷狗同账号仍共享发布任务。停止、计划和文件发生变化时，旧请求不会继续激活。
- `src/core/tme-ai-submission-integration.ts` 将最终投稿前的只读检查移至后台，按作品索引读取准备记录。选定账号和当前材料仍须核对。
- `tests/performance/fanqie-download-worker.test.mjs` 用真实 Core 端口暂停读取或复制，验证五个专辑入口和投稿前检查的同期响应。覆盖同尺寸文件损坏拒绝授权、一个操作只领取一次、校验期间停止和同账号 QQ 音乐/酷狗任务合并。旧专辑绑定与回执保持原有记录格式。

## 对照

无窗口 Electron utility process 使用隔离数据库和 44 MiB 合成 WAV，前一轮构建与本轮各五次。下表是中位数。

| 操作 | 本身耗时 | 同期计划中心查询 |
| --- | ---: | ---: |
| 追加准备与归档 | 307.16→136.78ms | 294.67→1.56ms |
| 预览 | 29.07→27.87ms | 11.40→1.55ms |
| 授权确认 | 59.58→38.85ms | 42.88→1.38ms |
| 操作领取 | 59.90→31.94ms | 45.69→1.43ms |
| 追加激活 | 166.82→37.91ms | 152.48→1.37ms |

完整性能回归 151 项通过、1 项因 Windows 文件符号链接策略跳过。串行任务中，上一计划结束后下一计划最慢 2.03 秒派发。TypeScript、隔离 Desktop 构建、专辑集成 15 项、计划发布 19 项、专辑恢复与写入检查 7 项、专辑代理 9 项、专辑服务 18 项、腾讯范围 11 项、腾讯投稿 18 项通过。

最终候选通过浏览器与 Windows Electron 的 10 倍合成负载绝对门禁。10,000 条计划和任务下，浏览器双页就绪 P95 为 100.2ms 和 102.3ms。隐藏窗口 Electron 同时加载 30,000 条回执，双页 P95 为 382.6ms 和 356.0ms，Core 请求 P95 为 17.8ms。

证据位于 `../rainfall-studio-build/performance-governance-album-actions`，包括旧版阻塞 `red.log`、`submission-next.log`，以及候选的 `targeted-final.log`、`performance-final.log`、`electron-median.json`、`browser-10x-final.json` 和 `ipc-journey-10x-final.json`。

## 边界与回退

浏览器预览和 Windows 客户端使用同一 Core 入口，验收使用隔离合成数据。当前 Windows 用户的正式桌面指针缺失。真实作品库、已安装客户端的可视验收和 GitHub Actions 尚待运行。最终投稿的审核、授权和提交领取仍有事务内同步校验。暂停审核材料校验可复现同期 Core 请求等待超过 3 秒，见 `submission-review-next.log`。用户确认仍是签约和发布的前置条件。

回退时可将五个专辑入口及投稿检查 RPC 接回同步路由。旧准备、授权和发布记录格式兼容，无需数据库迁移。
