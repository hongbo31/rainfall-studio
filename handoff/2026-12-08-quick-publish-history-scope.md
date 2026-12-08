# 快速发布历史查询范围（2026-12-08）

## 原因与修改

`publish.quick` 以前为判断批次是否为首次创建而解析全部 `batches`，随后解析全部 `units`；`publish.plan` 再次解析全部 `batches`，并对每个目标解析全部 `claims`。随着发布历史增长，单次点击需要重复处理无关记录。

`src/core/publishing.ts` 现使用本次 `plan` 的创建信号保留“重复点击不能重新启动旧批次”的语义；单元按 batchId、投稿占用按 claimKey 定向读取，TME 草稿远端身份占用也复用 claimKey 唯一查询。`src/core/database.ts` 新增批次快照哈希表达式索引、运行中批次部分索引和定向查询。模拟 tick 只刷新运行中及本轮触及的批次，已结束批次不再每秒重写；人工回执与取消即时刷新对应批次。大旧库的索引仍走现有后台迁移；迁移未完成时去除索引提示并保证结果正确。`tests/core-performance.test.mjs` 增加真实模拟发布调用、10000 条无关批次、重复点击、SQLite 查询计划及 2500 条旧批次迁移期间的查询回归。浏览器与 Windows 客户端共用 Core 发布路径，IPC 返回结构未变。

GitHub Actions 性能报告 artifact 在 `.github/workflows/performance-regression.yml` 显式保留 7 天；GitHub 原生工作流日志保留期属于仓库设置，本轮没有远端权限修改。既有 CI 首组逐文件诊断背景见 [CI 超时诊断](2026-12-08-performance-ci-timeout-diagnostics.md)。

## 验证与边界

- 定向模拟发布及旧库后台索引迁移测试 2/2 通过，覆盖旧批次不可重启、索引命中、迁移前后两种索引查询正确，模拟 tick 完成后运行中集合归零。1 万条批次的 30 次查询 P95：全表读取 4.87ms，快照定向读取 0.15ms，运行中批次读取 0.04ms。
- 全仓 `tsc --noEmit` 通过。隔离当前 Core bundle 的快速发布集成 8/8、TME 草稿集成 14/14、人工回执与取消回归 8/8、资源账本 5/5 通过；完整 Core 性能套件 41/41 通过。
- 本机在最后一次 tick 收窄前按 CI 首组逐文件运行 68/68 文件退出码为 0，总耗时 469.2 秒；最后一次变更已单独重跑相关 Core 与集成测试，并重建隔离 Desktop。隔离十倍合成库 Browser HTTP 和隐藏 Electron 任务历史旅程均通过，最终构建首历史页分别 49.9/50.3ms、首时间线 50.1/50.7ms。最终报告为 `browser-history-final2-10x.json` 与 `electron-history-final2-10x.json`，位于源码同级 `../rainfall-studio-build/performance-quick-publish-20261208/`；这两条旅程验证两端整体响应，快速发布热路径由专测验证。托管 GitHub Actions 尚无当前候选结果。
- 未读取或修改正式作品库。当前 Windows 用户的 `verified-desktop.json` 不存在，因此没有正式数据根验收；没有打开可见客户端或浏览器。

## 后续与回退

继续观察十倍合成基线及托管门禁，待正式桌面指针恢复后做只读真实库剖析。回退可移除本轮索引与定向查询、恢复 `publish.quick`/`publish.plan` 的旧读取方式；新增索引可保留，不影响数据格式。
