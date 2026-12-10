# 性能工作流托管运行超时诊断（2026-12-08）

## 原因与改动

公开 GitHub Actions API 显示 `performance-regression.yml` 已有四次 `main` 托管运行。2026-12-04、05、06 三次在 job 启动约 40 分钟后取消，均停在 `Run focused performance and scheduler tests`；这与原 `timeout-minutes: 40` 一致。2026-12-02 的一次在 Browser renderer 合成旅程失败，该次首组测试已完成。公开 job 元数据不能给出测试卡住的具体文件；job 原始日志 API 对匿名读取返回 403，不能推断具体测试失败原因。四次都没有成功的托管性能门禁记录。

`.github/workflows/performance-regression.yml` 的 job 总预算改为 120 分钟，首组测试独立设 25 分钟，并按文件顺序运行，给每个文件输出 GitHub group 名称、耗时和退出码。下次若再次停滞，可从最后一个文件和步骤超时确定范围；其他门禁仍保留原有失败条件。首组从单次 Node 进程改为逐文件 Node 进程，各测试数据和用例不变。该工作流只使用合成夹具与同级构建目录，不访问正式数据根。

性能 JSON artifact 现显式设置 `retention-days: 7`，与项目诊断记录的七天保留要求一致。此字段只控制上传的 artifact 到期，不控制 GitHub Actions 原生运行日志；后者需在仓库 Actions 设置中单独配置。当前未更改仓库远端设置。

## 验证

- 本机按原工作流命令完整运行首组：332 项中 331 通过、0 失败、1 项因主机 symlink 策略跳过，耗时 448.95 秒。日志位于 `../rainfall-studio-build/performance-focused-suite-20261208.log`。
- 新的逐文件 PowerShell 循环完整跑完 68 个文件，均退出码 0，耗时 469.2 秒；最后四个文件包括 Core 性能、歌词 UI、查询调度器和快照刷新。与旧版单进程测试口径不同，按文件退出码逐一确认。
- GitHub 托管工作流尚未用当前工作区改动重新运行；旧版 Browser renderer 旅程失败的精确原因仍需其授权日志或新版托管结果。未修改生产库、桌面入口或可见应用。

## 后续与回退

发布当前候选后观察 Actions 中首组末尾文件、其余步骤和报告 artifact；若仍超时，按最后一个文件定向复现。可将 workflow 的总/步骤预算及逐文件循环恢复到改动前；无数据迁移。
