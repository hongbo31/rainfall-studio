# 任务中心展开计划状态提速

2026-12-22。用户截图中的任务列表已经显示，展开的一行停在「正在读取计划状态」。旧版展开时重新验证会话，再取所选任务所有子计划的轮次和阶段记录。在读取完成前暂用「未执行」占位，已完成或失败的计划也会短暂显示成未执行。

两个客户端共用同一实现。任务分页以子运行 ID 批量读取当前页所需的状态、来源、更新时间和当前原因。任务展开从已返回的摘要显示，保留当时关联顺序、失败与旧执行快照。用户打开某一计划的「阶段明细」时，按该计划读取原有轮次、尝试、失败诊断和截图。已有任务记录、登录校验、自动调度及 SQLite 格式沿用原实现。旧的完整详情接口仍可读。

涉及 `src/core/database.ts`、`src/core/publication-task-integration.ts`、`src/core/publication-tasks.ts`、`src/shared/publication-tasks.ts`、`src/renderer/pages/PublishCenter.tsx`、`src/renderer/components/PublicationTaskProgress.tsx`。Core 回归检查任务页不读阶段、轮次或投稿行，指定计划的详情始终按单个运行 ID 查询。界面回归在两端检查 9 个完成、1 个失败、逐计划按需读和历史截图。

在隔离工作区植入 10 个计划、1,440 条阶段尝试，模拟账号核验额外耗时 1,000 毫秒。旧本机 preview.52 在 Windows 首次展开用 1,107 毫秒、无头 Edge 1,114 毫秒。修改后两端首展均为 3 毫秒，点击对应计划后只显示该计划的 24 轮记录。计时从任务列表已显示后的点击起算。Windows 验收窗口隐藏，浏览器为无头运行，账号服务为本地夹具。

同场景回放了从此前公开更新实测保留的 preview.51 Windows 应用文件，首次展开用 1,079 毫秒。preview.53 安装载荷在隐藏 Windows 和无头 Edge 上的首次展开均为 2 毫秒。配置中的账号服务响应延迟为测试注入值，现场机器的实际延迟取决于网络和库负载。[公开版回放](../../rainfall-studio-build/task-expansion-20261222/public-preview51-windows.log) · [Windows 安装载荷复测](../../rainfall-studio-build/task-expansion-20261222/final-windows-acceptance.log) · [浏览器复测](../../rainfall-studio-build/task-expansion-20261222/final-browser-acceptance.log)

## 交付与回退

正式脚本在隔离源码 `71383a822fc171676d3b9b17dbac4b7bad7b1d40` 生成 preview.53。打包回归 37 项通过，Setup 和便携包 2,965 项内容通过文件校验，随包运行组件通过验证。以本机 preview.52 作为已校验的差分基线，重建校验通过。最终包的 EXE 和 47 项应用构建文件与通过慢网验收的程序一致，随包 Core 回读旧库副本通过。 [安装包](../../rainfall-studio-build/task-expansion-20261222/output/RainfallStudio-0.12.0-preview.53-71383a822fc1-win-x64-Setup.exe) · [成品校验](../../rainfall-studio-build/task-expansion-20261222/package-proof.json) · [验收汇总](../../rainfall-studio-build/task-expansion-20261222/final-package-acceptance.json)

本机原 `RainfallStudio.lnk` 和验收指针已切换，复用原 Windows 与浏览器数据目录。正式库切换前后只读核对一致，原在用窗口未被重启。当前交付为本机入口和安装包，公开自动更新源核对为 preview.51。已执行 `-CleanupInstalled`，有链接的隔离历史目录按脚本规则保留。 [入口切换记录](../../rainfall-studio-build/task-expansion-20261222/windows-entry-switched.json)

回退时从当前用户 Local AppData 的 `RainfallStudioLauncher/backups/task-expansion-20261222` 恢复 `previous-pointer.json` 和同名桌面快捷方式，沿用原库。浏览器源码可回退本次涉及的文件，无需迁移 SQLite。
