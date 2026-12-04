# 发布元数据保存与任务索引（2026-12-03）

## 原因与改动

编辑发布元数据时，Core 会遍历全部发布任务，再在 SQLite 写事务内重新校验、复制关联的 WAV。历史记录增长会增加 SQLite 和 JSON 处理时间，大音频则会拖住同队列里的计划调度和页面请求。

- `src/core/database.ts`、`src/core/unified-publication.ts` 按作品、任务 ID、发布分组或准备中状态读取。发布分组保持原有的最早记录优先顺序，准备中断仍恢复为待核对。
- `src/core/simple-publication.ts`、`src/core/unified-publication-integration.ts` 复用发布准备的异步校验和归档。事务提交时重新核对作品修订版本、任务领取状态、材料和配置，再一起保存作品元数据与待发布任务。
- `src/core/index.ts` 在浏览器和 Windows 客户端共用的 Core RPC 中，为元数据保存设独立队列。文件读取与复制期间，计划、任务及其他串行请求可继续执行。保存仅修改本地内容。
- `tests/core-performance.test.mjs` 和 `tests/performance/fanqie-download-worker.test.mjs` 覆盖大历史检索、暂停 WAV 校验、任务在核验期间被领取及拒绝旧写入。

## 验证结果

20,000 条无关任务的合成测试中，入队和刷新元数据读取完整任务历史的次数从 4 次降至 0 次，单次对照耗时从 229.64ms 降至 17.11ms。SQLite 查询计划命中发布分组索引。

Windows Electron 后台测试每次保存一首双版本作品，并归档两份 44 MiB WAV。使用不同合成账号建立独立任务，剔除首轮后各取四次平均。

| 同时进行的 Core 请求 | 原实现 | 修改后 |
| --- | ---: | ---: |
| 串行队列探针 | 243.88ms | 2.94ms |
| 计划中心查询 | 243.40ms | 2.62ms |
| 任务中心查询 | 243.56ms | 2.80ms |
| 发布元数据保存 | 241.76ms | 164.00ms |

定向 2/2，完整性能回归 140 通过、1 项因 Windows 文件符号链接策略跳过，发布业务集成 25/25，TypeScript 与隔离 Desktop 构建通过。源材料与归档材料均使用合成数据，日志和测量在 `../rainfall-studio-build/performance-governance-publication-metadata`。性能原始记录见 `index-before.log`、`targeted.log`、`electron-baseline.json`、`electron-candidate.json` 与 `full-performance.log`。

## 剩余事项与回退

下一处待拆分的阻塞是计划发布事务中的同步材料核验。真实作品库、可视客户端、安装包及 GitHub Actions 尚待验收。当前用户目录未找到已验收桌面指针，验收使用隔离数据。

如需回退，恢复元数据保存的原 Core 路由与同步准备入口。新增 SQLite 索引可以保留，已有任务、作品与归档格式可继续读取。
