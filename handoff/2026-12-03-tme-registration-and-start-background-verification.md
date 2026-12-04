# 腾讯授权登记和开始准备的后台核验（2026-12-03）

## 原因与改动

腾讯授权登记和开始准备原先在 Core 写队列里同步核验原录音、封面和衍生 WAV。登记还会归档材料、绑定账号及刷新本地发布请求。隔离测试暂停文件读取时，同期计划中心和 Core 请求等待超过 3 秒。

- `src/core/index.ts` 为授权登记安排独立队列，使番茄、汽水和其他发布归档可以继续执行。开始准备使用统一发布的有界文件队列。两个入口均由浏览器预览与 Windows 客户端共用。
- `src/core/tme-ai-prepare-integration.ts` 在后台核验材料和归档，随后复核作品、发布任务、归属执行、账号和文件。短事务保存授权及账号身份，再按绑定后的账号指纹更新本地发布请求。下载目录中已写入的归档材料仍可供后续重试复用。
- `src/core/tme-ai-prepare.ts` 在开始前复核授权与身份，重试复用同一授权或准备任务。登记、开始和去重按授权、作品与录音归属读取。`src/core/database.ts` 添加可重建的授权及任务归属索引，兼容原有记录。
- `src/core/tme-ai-scope.ts`、`src/core/publication-file-verification.ts` 和 `src/shared/pcm-wav.ts` 复用按请求取得的文件证据。PCM 格式核验支持原授权的历史兼容模式。`src/core/simple-publication.ts` 复用同一套发布请求计算。
- `tests/performance/fanqie-download-worker.test.mjs` 覆盖文件哈希与归档复制暂停期间的 Core 响应、授权登记期间任务变化、衍生文件损坏、原授权和准备任务的并发复用，以及旧 PCM 文件兼容。`tests/core-performance.test.mjs` 验证 30,000 条无关数据下六次查询各自命中限域索引。

## 对照测量

Windows 无窗口 Electron utility process，44 MiB 合成录音及其衍生文件，启用隔离下载目录。前一轮构建与本轮候选各五次，下表为中位数。

| 操作 | 本身耗时 | 同期计划中心查询 | 同期发布任务查询 |
| --- | ---: | ---: | ---: |
| 授权登记与归档 | 297.67→173.05ms | 282.86→1.14ms | 283.01→1.38ms |
| 开始准备 | 112.44→62.27ms | 98.46→1.09ms | 98.62→1.28ms |

完整性能回归 148 项通过、1 项受 Windows 文件符号链接策略限制跳过。该轮索引测试的六次合成查询平均 29.53→0.38ms。串行任务用例覆盖完成、失败、停止和阻塞，下一计划最慢 2.015 秒派发。TypeScript 和隔离 Desktop 构建通过。腾讯准备范围 11 项、计划发布 19 项、专辑集成 14 项、准备执行器 22 项通过。

无头 Chromium 和隐藏窗口 Electron 的合成 10 倍负载均通过绝对预算。各 10,000 个计划和任务下，Chromium 双页就绪 P95 为 129.6ms 和 127.2ms。Electron 加载 30,000 条合成发布回执，双页 P95 为 383.3ms 和 353.4ms，Core 请求 P95 为 18.1ms，Core 排队 P95 为 0ms。

失败复现、性能回归和 Electron 对照位于 `../rainfall-studio-build/performance-governance-tme-register`，包含 `red.log`、`start-red.log`、`performance-final.log`、`browser-10x.json`、`ipc-journey-10x.json` 和 `electron-median.json`。

## 验证范围与回退

使用合成作品和隔离账号。真实库、已安装客户端的可视验收和 GitHub Actions 仍待验证，当前 Windows 用户的正式桌面指针缺失。准备步骤领取继续走同步文件校验。在同一隔离用例中暂停该步骤的哈希，Core 同期请求超过 3 秒。证据见 `claim-next.log` 和 `targeted-checkout/tests/performance/tme-claim-reproduction.test.mjs`。专辑准备还会通过预览读取整个计划中心，相关读范围和校验需要一起复核。

回退可将两条 RPC 接回原同步入口。授权、准备任务及发布请求记录保持既有格式，SQLite 新索引可以保留。
