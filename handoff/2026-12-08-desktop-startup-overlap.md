# 桌面启动时重叠加载 Core 与页面（2026-12-08）

## 原因与改动

`src/main/bootstrap.ts` 原先在 Core utility process 完成整个作品库初始化后，才注册本地页面协议、IPC 并创建 Electron 窗口。即使页面资源与 Core 初始化彼此独立，两段仍串行发生。本轮在获得工作区锁并启动 Core 后，先注册协议和处理器；Windows 客户端并行等待 Core 就绪与隐藏窗口 `loadURL` 完成，然后才按原有后台运行设置显示窗口。浏览器入口仍在 Core 就绪后打开；番茄准备资料保留任务仍在 Core 就绪后启动。作品库路径、数据格式、账号和自动化动作均未改动。

## 验证结果

- 全仓 `node node_modules/typescript/bin/tsc --noEmit` 通过；`node scripts/build-desktop.mjs` 隔离构建通过，产物在 `../rainfall-studio-build/performance-startup-overlap-20261208/desktop-build`。
- 同机、相同 1,000 计划/任务及唯一时间戳的隐藏 Electron 样本，旧构建与新构建的进程创建到“总览”标题分别为 1016.5ms 和 890.0ms；31/31 项配对门禁通过。报告为同级 `baseline-electron-1x.json`、`candidate-electron-1x.json` 和 `comparison-electron-1x.json`。基线取自上一轮隔离构建；共享工作区同期还有其他修改，因此单次差值不能全部归因于本轮启动顺序，也不能作为稳定 P95。
- 新构建的 10 倍隔离库隐藏 Electron 旅程通过：启动到“总览”896.7ms，Main/Core RPC P95 18.2/17.4ms，Core tick P95 3.8ms；报告为 `candidate-electron-10x.json`。
- 共用构建的 10 倍无头 Browser HTTP 旅程通过：计划/任务首访 408.5/345.9ms，发布历史冷读 652.9ms；报告为 `candidate-browser-10x.json`。

## 未验证与回退

当前桌面交付指针缺失；没有读取正式作品库、打开可见客户端、重启用户进程或切换桌面入口。GitHub 托管 CI、真实库启动及可见窗口首帧仍待验。隐藏 Electron 标题指标从进程创建起算，包含启动与 Core 数据就绪，不能当作页面首帧指标。

如出现启动兼容问题，只回退 `bootstrap.ts` 本轮等待顺序：在 `startCore()` 后先 `await ready`，再注册协议和处理器，最后创建窗口。无需迁移或删除用户数据。
