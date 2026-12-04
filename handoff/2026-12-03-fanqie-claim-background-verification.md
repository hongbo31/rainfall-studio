# 番茄任务领取与提交前后台校验（2026-12-03）

## 原因与改动

番茄正式领取和提交前复核会在 Core 写入队列里读取完整 WAV 与封面。同一批次的多个作品引用相同资产时，会重复计算 SHA-256。合成慢文件回归在旧实现上复现了计划页请求等待超过 3 秒。

- `src/core/index.ts` 将单首、批量的领取和复核，以及可信 Main 调用的浏览器取材放到独立的有界核验队列，初次与最终范围检查仍经 Core 写入队列执行。
- `src/core/fanqie-work.ts` 按请求重新读取原文件，同一请求内复用相同资产的哈希结果。提交前重新读取作品、资产记录和文件身份。大小一致的损坏、替换或核验间的作品变更仍会拒绝领取或复核。
- `src/core/plan-fanqie.ts` 初次扫描不领取任务。最后一次核对任务状态、计划、前序批次、绑定文件及指纹，随后在同一事务领取本批。并发请求至多有一次成功。停止后继续保留已领取任务，供原回执核对。接口响应继续包含作品指纹、资料范围及签约设置。
- `src/core/plan-center-assets.ts` 校验旧版纯音乐或独立作词的封面证据时只读取当前计划与歌曲的阶段记录。
- `tests/performance/fanqie-download-worker.test.mjs` 复用真实 Core RPC，验证暂停哈希期间仍能查询页面、停止及处理并发领取，同时覆盖浏览器取材、指纹一致、同尺寸损坏及停止后保留已领取记录。

## 测量

Windows 无窗口 Electron utility process 每组执行五次。每批三首合成作品共用同一份 44 MiB WAV，测量值为中位数，页面数据来自本地 Core RPC。

| 指标 | 原实现 | 本轮实现 |
| --- | ---: | ---: |
| 批次领取 | 165.51ms | 29.62ms |
| 同期串行 Core 请求 | 146.50ms | 0.88ms |
| 同期计划中心查询 | 147.08ms | 1.40ms |
| 同期任务中心查询 | 147.24ms | 1.60ms |

证据位于 `../rainfall-studio-build/performance-governance-fanqie-claim`，包含 `baseline.log`、`focused.log`、`performance.log` 和 `electron-*.json`。完整性能回归 143 通过、1 项因 Windows 文件符号链接策略跳过。定向合成 Core RPC、TypeScript 和隔离 Desktop 构建通过。扩展番茄、任务中心和工作流套件中的失败用例集合分别为 11、7 和 22 项，在同一批测试的上轮实现中均可复现。

## 范围与回退

浏览器预览和 Windows 客户端共用已验证的 Core。当前 Windows 用户目录未找到已验收桌面指针，验证使用隔离数据库和合成文件。已安装客户端、正式发布、真实作品库和 GitHub Actions 待验收。腾讯统一发布的领取、关联已审核条款和准备上下文仍有同步文件核验。已在隔离副本的 `tests/performance/tme-claim-writer-reproduction.test.mjs` 复现腾讯领取期间阻塞 Core 的问题，见 `tme-claim-before.log`。

回退时可将对应 Core RPC 接回原同步入口并移除独立核验队列。任务记录、发布证据和回执格式继续兼容。
