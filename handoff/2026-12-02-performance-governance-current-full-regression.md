# 全平台性能治理当前工作区回归（2026-12-02）

## 范围与证据

本轮在当前工作区按 `.github/workflows/performance-regression.yml` 的定向性能测试命令运行完整集合，并基于当前源码构建隔离 Desktop Main/preload/Core/Renderer；随后用刚构建的同一 Renderer/Electron 产物跑 1x/10x 合成旅程。没有尝试从脏工作区造干净 baseline commit。10x Electron 配对比较使用 sibling build 下此前保存的同规模、同时间分布报告，因此比较证明本轮候选没有明显偏离前次候选测量，不等同于对某个干净 Git 提交的 before/after 证明。

## 结果

- 工作流同口径的 Node 性能/Core/Renderer 测试：114 项，113 通过、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过、0 失败；总计 88.9 秒。完整日志在 `../rainfall-studio-build/performance-governance-full-suite-20261202/workflow-equivalent-tests.log`。
- 当前工作区 `node scripts/build-desktop.mjs` 构建通过，产物为 `../rainfall-studio-build/performance-governance-full-suite-20261202/desktop-build/`；`node node_modules/typescript/bin/tsc --noEmit` 通过。PowerShell 7.6.9、Node 24.22.3。
- 新构建的 Chromium Browser journey：1x/10x 均通过。1x 首次进入计划/任务中心 410.9/353.2ms，热态 ready P95 101.9/105.3ms，搜索 P95 6.2/284.0ms；10x 为 407.1/355.0ms、104.2/104.0ms、5.7/342.9ms。任务搜索包含约 250ms debounce，独立 CPU 开销不能由总耗时直接推出。
- 新构建的 Electron hidden journey：1x 与 10x 的 repeated/unique 时间戳四份报告均通过绝对预算。10x repeated/unique Main/Core RPC P95 为 31.4/30.8ms、37.4/29.2ms；queue wait 均为 0ms，tick P95/P99 为 37.2/51.1ms、35.9/61.3ms。全平台发布历史 cold bridge 为 1,041.3/1,144.9ms，warm P95 为 1.4/1.4ms。
- 10x repeated 与 unique 报告分别对比此前保存的同 profile 10x 候选，21/21 项均通过；当前 1x 未找到同口径历史报告，只验证绝对预算。
- 报告、比较器结果和构建日志保存在 `../rainfall-studio-build/performance-governance-full-suite-20261202/`。

## 结论边界

这证明当前隔离合成负载下 Browser 首访/热态与 Main/Core/IPC 处于已设门槛内，并验证双端性能 workflow 的本机候选执行路径。Electron hidden-window 的交互/帧采样约 3 秒且 Renderer scheduler telemetry 为 0，属于隐藏窗口节流，不能用作可视响应结论。工作流中唯一跳过是文件 symlink 主机策略。GitHub Actions 未触发；没有运行可见 Browser/Electron、真实 dataRoot 或安装客户端验收。现有 synthetic gates 仍不能单独解释用户现场偶发数秒等待，后续需要在获授权的可视 Windows 环境采集与同一 run 对应的 Renderer/Main/Core 分段样本。

## 回退与清理

本轮没有变更应用运行时文件，主要增加验证证据与交接记录；若撤回这份记录，仅移除本文件及对应计划/台账条目。不要清理报告目录中非本任务生成的内容；本轮新建的 `performance-governance-full-suite-20261202` 位于源码同级 build 目录，且只含 synthetic 报告、临时 fixture 子目录、日志和隔离 Desktop build。fixture 已由测试清理，保留报告供复核。
