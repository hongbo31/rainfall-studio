# 双端启动阶段观测（2026-12-08）

## 原因与修改

隐藏 Electron 基准过去只记录进程创建到“总览”标题的总耗时，无法判断后续启动回退发生在锁、Core、页面加载还是数据库恢复。现于 `src/main/bootstrap.ts`、`src/core/studio.ts` 和 `src/core/index.ts` 记录固定名称的 Main/Core 阶段耗时；`src/main/performance-telemetry.ts` 只接收这些固定名称，不保存工作区路径、账号或作品内容。记录进入现有 7 天诊断保留机制，不创建新的持久配置或数据迁移。

`scripts/performance/benchmark-electron-journey.mjs` 在报告中输出 `mainStartupPhasesMs` 和 `coreStartupPhasesMs`。`--require-startup-phases` 使候选构建缺少任一阶段时直接失败；基线旧构建不加此参数，保持旧版本可比较。`.github/workflows/performance-regression.yml` 已在候选 Electron 旅程启用该参数，基线仍按原方式运行。浏览器入口记录 `browser-ready`，Windows 客户端记录页面加载及双路径完成时间。`scripts/performance/README.md` 说明口径。

## 验证与发现

- 全仓 TypeScript 通过。性能遥测测试 11 通过、0 失败、1 项因当前主机文件 symlink 策略跳过；Electron 比较器测试 33/33、Core 性能与浏览器工作台专项 40/40 通过；隔离 Desktop 构建通过。
- 用新脚本运行未带阶段日志的上一轮隔离构建作为基线，再对新构建启用 `--require-startup-phases`，两份 1 倍旅程通过，31/31 项配对比较通过。报告在 `../rainfall-studio-build/performance-startup-core-trace-20261208/` 的 `baseline-compat-1x.json`、`candidate-required-1x.json`、`comparison-1x.json`。
- 新构建的 10 倍隔离库隐藏 Electron 与无头 Browser HTTP 旅程均通过，报告为同级 `electron-10x.json` 和 `browser-10x.json`。候选 1 倍样本中，Main 工作区锁 4.28ms、窗口加载 120.69ms、Core 就绪 283.13ms、双路径完成 287.71ms；Core 内部打开数据库 14.96ms、恢复 0.22ms、Studio 初始化合计 16.45ms、后续运行时设置 0.44ms。Core 就绪的其余时间包含 utility process 创建、模块加载及消息往返，当前探针不能进一步单独归因。Core bundle 约 2.14MB；下一轮应测模块加载与进程创建，不据此直接改动业务模块。

## 范围、风险与回退

当前交付指针仍不存在；未读取正式作品库、打开可见客户端、更新桌面入口或运行托管 CI。隐藏 Electron 的标题指标不等于可见窗口首帧；单机单次时长不代表稳定 P95。性能事件只包含固定阶段名和毫秒数，按既有策略自动过期。

回退时移除本轮 Main/Core 阶段记录、遥测白名单与基准字段，去掉候选命令的 `--require-startup-phases`；无需调整数据库或用户资料。若只回退生产记录，须同步撤下候选门禁参数，避免旧构建被新门禁误判。
