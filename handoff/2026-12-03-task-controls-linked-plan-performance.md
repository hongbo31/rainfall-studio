# 任务启动定向读取和双端按钮门禁

## 改动

- 保存任务、手动启动和定时启动都按任务保存的关联计划 ID 读取定义，复用已分页的任务列表所用的定向查询。任务内继续按关联顺序调度，完整计划选择器仍按需读取可选计划。
- 真实 Browser HTTP 与隐藏 Windows Electron 共用一组任务控制探针。在各含 10,000 个计划与任务、30,000 条发布回执的夹具中，两项任务各关联两份需手动提供材料的计划。依次点击两个任务的「立即执行」，核对各自已有一个运行及一个排队。停止其中一个任务时，核对其正在执行的计划已停止、未开始的计划被跳过、另一任务仍保留原运行。最后停止第二个任务。
- 启动和停止经实际 Renderer 按钮和 Main/Core 调用，前端按钮恢复可操作分别采用 1,000ms 和 1,500ms 的门禁。测试权限仅在已验证的离线临时根加清单时生效，且只允许清单列出的任务执行这两个方法。普通离线验收和外部平台动作继续使用现有权限。

Core 变更在 `src/core/publication-tasks.ts`、`src/core/publication-task-integration.ts`。离线入口变更在 `src/shared/offline-acceptance.ts` 和 `src/main/bootstrap.ts`。共用验证脚本为 `scripts/performance/publication-task-controls.mjs`，从两端旅程调用。`.github/workflows/performance-regression.yml` 同时执行任务集成、离线权限和 10 倍双端门禁。

## 证据

- 旧调用路径在 10,000 个无关计划下保存和启动分别约 199ms、187ms，完成两次全量读取。定向查询后的同一夹具两次全量读取降为零，完整集成中保存约 2.3ms，启动约 15.6ms。记录为单次测量，随主机负载浮动。按 ID 读取和原关联顺序均有断言。
- 任务集成 50 项通过，离线权限 4 项通过，TypeScript 和隔离 Desktop 构建通过。隔离回退对照确认首次启动、阻塞继续和停止回执的 7 个旧红项先前已存在。更新旧断言后原路径上的 49 项通过，仅新增的定向读取测试失败。
- 实际 Browser HTTP 10 倍旅程的两次启动分别为 68.4ms、60.5ms，两次停止为 63.6ms、68.8ms。隐藏 Electron 同规模两次启动为 53.2ms、74.3ms，停止为 55.3ms、54.2ms。两个绝对门禁都通过。按钮时间包含 Main/Core 写入及列表刷新，关联计划状态独立通过实际 RPC 核对。
- 性能套件 154 项通过，另 1 项受 Windows 文件符号链接策略限制跳过。在独立 Core 调度门禁中，四种结果后的最长派发间隔为 2,021.7ms。
- 桌面相对门禁先后捕获旧首屏计时 143.2ms 和 139.3ms，对照为 33.4ms。旧测量从首窗口建立后才开始。分段复测进一步确认，测试工具调用到操作系统创建 Electron 进程约 22.33 秒，此后到总览标题可见为 953.2ms。门禁采用操作系统报告的进程创建时刻，继续使用 10 秒的绝对预算，相同计时口径执行相对预算。按新口径，10 倍旧版为 962.5ms、候选 953.2ms，31 项对比全部通过。1 倍候选约 1,000.8ms。此前的测试工具等待保留在报告中。比较器回归 22 项通过。
- 后续待处理的任务编辑器选项仍读取全部计划。10,000 条合成计划只读复现返回 1,718,890 字节，五次 Core 中位数 183.02ms。前端选择器也在一次渲染中生成全部匹配行。复现保存在构建目录的 `plan-picker-next.log`，脚本位于同处的 `task-scope-baseline/tests/plan-picker-reproduction.test.mjs`。

报告在同级构建目录 `../rainfall-studio-build/performance-governance-task-controls/`，包括 `browser-10x.json`、`electron-creation-candidate-10x.json`、`electron-creation-comparison.json`、`task-integration-final.log`、`task-baseline-final.log` 和 `performance.log`。当前桌面交付指针仍缺失，实际作品库、已安装客户端的可视交互和托管 CI 待核验。

## 回退

定向查询可将任务服务的计划端口与调用方一并还原，无数据库迁移。双端按钮门禁与离线测试权限可单独还原，需同步移除脚本的 `--task-controls` 参数和共享按钮探针。
