# 腾讯统一发布领取与条款关联的后台核验（2026-12-03）

## 原因与改动

腾讯统一发布在领取、读取准备上下文以及关联已审核条款时，会在 Core 写入队列同步校验原始录音、封面和衍生 WAV。领取路径在本地隔离用例中复现了文件暂停导致其他 Core 请求等待超过 3 秒。

- `src/core/publication-file-verification.ts` 在后台计算 SHA-256，按请求重用文件证据。最终写入前重新核对文件身份，重复执行原有范围检查。`src/core/simple-publication.ts` 共用此验证逻辑。
- `src/core/unified-publication.ts`、`src/core/unified-publication-integration.ts`、`src/core/index.ts` 将三个明确的 Main RPC 放入独立有界队列。领取和条款关联最终在短事务中复核任务修订、身份、准备任务和审核证据。条款关联仍进入待确认发布状态。
- `src/core/tme-ai-scope.ts`、`src/core/tme-ai-prepare-integration.ts`、`src/core/publication-foundation.ts` 让准备上下文复用异步取得的完整文件哈希。原录音、衍生 WAV、PCM 格式、授权和封面仍须验证。
- `src/core/database.ts` 和 `src/core/plan-identity.ts` 按当前作品、授权和发布任务索引读取。旧版 SQLite 使用现有的索引迁移机制。30,000 条无关记录下，四次相关查找平均从 20.03ms 降至 0.23ms。
- `tests/performance/fanqie-download-worker.test.mjs` 和 `tests/core-performance.test.mjs` 验证并发只领取一次、旧任务修订被拒绝、衍生 WAV 被替换时旧上下文失效、条款关联只进入待确认状态，以及四个查询命中索引。

## 对照测量

Windows 无窗口 Electron utility process 在独立数据库中使用一份 44 MiB 合成 PCM WAV 及其副本，三条路径分别对照五次。下表是操作与同期计划中心 Core 请求的中位数。

| 操作 | 本身耗时 | 同期计划中心查询 |
| --- | ---: | ---: |
| 领取 | 112.22→38.12ms | 98.09→0.94ms |
| 准备上下文 | 160.75→54.37ms | 146.83→1.22ms |
| 关联已审核条款 | 109.47→33.67ms | 91.56→1.10ms |

完整性能回归 145 项通过、1 项因 Windows 文件符号链接策略跳过。TypeScript、隔离 Desktop 构建及定向回归通过。统一发布 Core 14 项、Main 17 项、腾讯范围 11 项、本地计划发布 19 项、专辑集成 14 项、直接发布 25 项通过。测试与测量保存在 `../rainfall-studio-build/performance-governance-tme-claim`，包括 `performance.log`、`targeted-final.log` 和 `electron-*.json`。

## 剩余范围与回退

浏览器预览与 Windows 客户端共用 Core。验收使用合成文件和独立数据库，真实作品、已安装客户端和 GitHub Actions 待验收。仍可复现手动解析准备范围的 `internal.tmeAiPrepare.resolveScope` 在衍生 WAV 验证期间阻塞 Core，见 `tme-scope-next.log`。手动和其他准备步骤的同步检查继续治理。

回退时把对应 Main RPC 接回同步入口，恢复事务内原校验。任务、授权、条款证据和回执格式兼容，新增选择索引可保留。
