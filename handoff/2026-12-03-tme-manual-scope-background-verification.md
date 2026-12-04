# 腾讯手动准备材料后台核验（2026-12-03）

## 原因与改动

腾讯准备范围 RPC 同步读取 PCM 头、计算 WAV 哈希并复制原录音。隔离测试暂停一次复制后，同期 Core 写队列请求超过 3 秒，计划中心也无法返回。

- `src/core/index.ts` 把 `internal.tmeAiPrepare.resolveScope` 和 `internal.tmeAiPrepare.context` 交给统一发布的有界文件队列。浏览器预览和 Windows 客户端共用该 Core 入口。
- `src/core/publication-file-verification.ts` 后台校验工作范围内的资产文件和衍生文件，并在最终检查时复核文件身份。`src/shared/pcm-wav.ts` 共用同一套 PCM 格式规则，支持异步读取文件头。
- `src/core/tme-ai-scope.ts` 继续使用原衍生文件名。需要创建时先把原录音异步复制到同目录暂存文件，核验完整 SHA-256。短队列步骤重新核对作品、任务、账号、专辑和文件身份，然后落盘。两个请求同时生成时，后到请求复用并重新验证先完成的文件。范围变化或校验失败时清理同一目录中的暂存文件。
- `src/core/tme-ai-prepare-integration.ts` 读取手动准备上下文时在后台验证原录音和封面，继续返回当前歌词、操作记录和素材路径。
- `tests/performance/fanqie-download-worker.test.mjs` 暂停 PCM 读取、原录音和衍生 WAV 校验及复制，并且在暂停期间查询计划中心和发布任务。覆盖只查看时无需落盘、任务修订变化拒绝落盘、并发生成、同尺寸损坏和损坏文件继续保留供诊断。

## 对照结果

同一 Windows NTFS 磁盘上的无窗口 Electron utility process，以前一轮构建为基线。使用隔离数据库和一份 44 MiB 的合成 WAV，候选与基线交替执行，各五次。下表为请求中位数。

| 操作 | 材料准备 RPC | 同期计划中心 Core 查询 | 同期发布任务 Core 查询 |
| --- | ---: | ---: | ---: |
| 首次复制 | 68.87→69.18ms | 52.71→1.21ms | 52.87→1.39ms |
| 核验已有文件 | 53.68→53.31ms | 42.65→1.02ms | 43.02→1.27ms |

TypeScript、隔离 Desktop 构建、腾讯准备范围 11 项、计划发布 19 项、专辑集成 14 项通过。完整性能回归 146 项通过、1 项因 Windows 主机文件符号链接策略跳过。合成串行任务覆盖上一计划完成、失败、停止和阻塞，下一计划最慢约 2.02 秒派发。

无头 Chromium 与隐藏窗口 Electron 的合成 10 倍负载均通过绝对预算。Chromium 各 10,000 个计划和任务，页面就绪 P95 为 92.2ms 和 102.9ms。Electron 同时加载 30,000 条发布回执，双页 P95 为 401.3ms 和 359.6ms，Core RPC P95 为 17.8ms，Core 排队 P95 为 0ms。

复现、性能回归和五组对照保存在 `../rainfall-studio-build/performance-governance-tme-scope`，包括 `red.log`、`context-red.log`、`performance-final.log`、`browser-10x.json`、`ipc-journey-10x.json` 和 `electron-*.json`。

## 验证边界与回退

复制落盘使用同卷硬链接以排他方式发布完整文件。本轮验证覆盖 NTFS，其他文件系统待验收。无窗口 Electron 和 Core 隔离回归使用合成资料，浏览器和 Windows 端的实际界面、真实库、安装包及 GitHub Actions 待验收。当前 Windows 用户的正式桌面指针缺失。

手动授权登记仍在单一事务内同步核验。隔离复现暂停录音哈希时，请求超出 3 秒，见 `register-next.log` 和同目录下 `targeted-checkout/tests/performance/tme-scope-register-reproduction.test.mjs`。准备步骤领取也待检查。恢复时将两个准备 RPC 接回原同步入口。此次改动兼容现有库和衍生文件路径，回退无需迁移数据库。
