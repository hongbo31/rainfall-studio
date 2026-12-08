# 番茄上传调度忙碌检查限域（2026-12-08）

## 原因与改动

计划中心每轮调度会逐个上传单元检查番茄上传是否忙碌。原检查调用 `FanqieUploadBroker.status()`，该方法同步读取上传任务、归档任务和批次 JSON；当历史增长时，每次调度都重复执行与忙碌判断无关的磁盘扫描。授权预检也调用了完整状态。

`src/main/fanqie/upload-broker.ts` 新增只读取运行标志的 `isBusy()`，保持原有四个标志的判定语义；完整 `status()` 仍返回同样字段，但活动任务只读取一次并复用给默认作者推断。`src/main/fanqie/plan-publisher.ts` 的批次和单曲调度、`src/main/bootstrap.ts` 的授权预检使用 `isBusy()`；计划上传适配器缺少该方法时仍回退旧 `status().busy`。`tests/plan-fanqie.test.cjs` 增加调度不读取上传历史的用例；`tests/performance/fanqie-upload-busy-scope.test.mjs` 覆盖全部忙碌标志组合、完整状态只读取一次活动任务及单曲/批次两条调度路径，Windows 性能工作流现有通配规则自动包含该文件。

浏览器预览和 Windows 客户端共用 Main 上传代理与调度器，返回数据格式不变。未触碰正式作品库、配置或上传记录。

## 验证

- 忙碌状态、完整状态与单曲/批次调度专项 4/4 通过；原计划调度定向用例 1/1 通过；全仓 TypeScript 检查通过。
- 隔离 Desktop Main、preload、Core、renderer 构建通过，输出位于源码同级 `../rainfall-studio-build/performance-fanqie-busy-20261208/desktop`。
- 10 倍合成库的真实 Browser HTTP 计划/任务旅程通过：10,000 个计划、10,000 个任务，首次进入分别 400.7/355.8ms；报告 `../rainfall-studio-build/performance-fanqie-busy-20261208/browser-http-10x.json`。此旅程验证双端基础响应，上传忙碌热路径由上述专项测试验证。
- 10 倍合成库的隐藏 Electron Main/Core IPC 旅程通过：10,000 个计划、10,000 个任务，失败项 0；报告 `../rainfall-studio-build/performance-fanqie-busy-20261208/electron-10x.json`。
- 当前 Windows 用户的 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 不存在，未读取正式数据根；正式账号、可见客户端和托管 GitHub Actions 尚未验收。

## 后续与回退

继续观察托管性能门禁与真实数据规模；已验收桌面指针恢复后按只读工具核对正式库。回退时把两处计划调度和授权预检的检查改回 `status().busy`，移除 `isBusy()` 即可；未修改磁盘数据结构。
