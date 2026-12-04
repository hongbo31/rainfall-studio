# 腾讯最终投稿后台核验（2026-12-03）

## 原因与改动

最终投稿审核、授权、签约领取、提交领取和接受条款回执原先在 Core 写事务里核验材料。提交领取会重复读取完整 WAV。暂停审核中的录音读取可复现同期计划中心等待超过 3 秒。

- `src/core/tme-ai-submission.ts` 复用同一套审核、授权、操作和回执检查。提交领取从一次当前准备核验获取材料与原始回执范围。最终事务仍核对签约确认、条款摘要、窗口身份、修订、专辑授权、停止和已经提交的记录。
- `src/core/tme-ai-submission-integration.ts` 和 `src/core/index.ts` 把涉及文件的审核、授权、领取、接受条款回执及按任务读取历史交给有界后台队列。在短写事务前重核证据。官方和未知结果沿原路径直接记账，原文件后续损坏时仍能依据已领取的范围核对官方回执。
- `src/core/database.ts` 使用作品 ID、录音归属索引读取投稿记录及检查幂等。索引可从现有 SQLite 记录重建。
- `tests/performance/fanqie-download-worker.test.mjs` 覆盖真实 Core RPC 在核验暂停期间可查询计划及任务、条款变化拦截旧授权、并发只领取一次，以及录音损坏后可核对原回执。`tests/core-performance.test.mjs` 检查两个索引命中和历史隔离。

## 结果

Windows 无窗口 Electron utility process，44 MiB 合成 WAV 与衍生文件，基线及候选交替各五次。下表为中位数。

| 操作 | 本身耗时 | 同期计划中心查询 |
| --- | ---: | ---: |
| 审核 | 280.70→71.59ms | 259.64→1.17ms |
| 授权 | 275.35→64.96ms | 262.03→1.13ms |
| 签约领取 | 542.16→68.07ms | 531.50→0.95ms |
| 签约回执 | 62.62→59.67ms | 45.25→1.10ms |
| 提交领取 | 538.09→63.92ms | 526.36→1.01ms |

20,000 条无关投稿记录中，作品与录音归属两次读取合计平均 34.37→0.06ms。完整性能回归 153 项通过、1 项因 Windows 文件符号链接策略跳过。TypeScript、隔离 Desktop 构建、投稿 18 项、专辑集成 15 项、计划发布 19 项及专辑恢复与写入检查 7 项均通过。

串行任务回归覆盖完成、失败、停止与阻塞，下一计划最慢 2.03 秒派发。10 倍负载通过现有的无头 Chromium 与隐藏 Electron 绝对预算。Chromium 两页热态 P95 均为 99.5ms。隐藏 Electron 同时加载 30,000 条回执，双页 P95 为 382.9ms 和 364.2ms，Core 请求 P95 为 17.2ms。

另测实际浏览器预览 HTTP 链路。以 `--rainfall-browser --rainfall-browser-no-open` 启动隔离 Electron，使用无头 Chromium 经本地鉴权 HTTP 连接 Main 和 Core。各 10,000 条计划及任务、30,000 条合成发布回执下，实际计划中心和任务中心首访就绪 488.5ms、351.1ms，之后七次各为 33.2–43.8ms、30.6–39.5ms。验证了两条 HTTP 查询响应、合成表格内容和每页 50 条。此为隔离环境的实际传输补测，尚未加入自动门禁。首次探针行选择器错误，已按实际 DOM 修正并重新运行。

证据保存于 `../rainfall-studio-build/performance-governance-tme-submit`，含 `red.log`、`targeted-final.log`、`performance.log`、`electron-median.json`、`browser-10x.json`、`ipc-journey-10x.json` 和 `browser-http-10x.json`。实际 HTTP 验收脚本位于同目录 `targeted-checkout/scripts/performance/browser-http-probe.mjs`。

## 验证范围与回退

测试使用隔离合成数据库和 WAV。真实库、已安装客户端可视验收及 GitHub Actions 尚待运行，当前 Windows 用户正式桌面指针缺失。签约与提交仍由原确认流程控制。

后续瓶颈位于准备阶段的历史读取。Main 只需要当前作品或授权，部分入口仍调用全量 `listPublic`。真实 Core RPC 夹具中，10,001 个授权加 10,001 个准备任务返回 10,414,461 字节，中位耗时 484.81ms，见 `prepare-history-next.log`。

回退可将对应投稿 RPC 接回同步入口。原始授权、未知结果和正式回执格式兼容，可保留新增索引。
