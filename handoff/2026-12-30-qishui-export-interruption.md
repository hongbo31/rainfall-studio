# 经典双工程导出中断和页面报错留图

2026-12-30，xb 汇总。浏览器及 Windows 共用源码已验证，正式交付待验收。

## 用户现场

- 附件第 158–181 行。20:45:14 第一首已显示导出进度，20:51:21 出现可下载结果，20:51:41 第一首下载步骤完成。归档发生在两份文件都下载之后。
- 第 186–291 行。20:51:42 切到第二首，20:52:52 官网出现导出中。原请求诊断记录等待上限 900000 毫秒，未见超时或失败回执。20:54:52 浏览器工作区 native-lifecycle 记载 Utility 被终止，退出码 0xC000013A。20:55:00 新进程启动，20:55:04 计划记录 QISHUI_EXPORT_RECEIPT_UNKNOWN。执行器中断后读到 exporting 检查点，旧代码恢复经典双曲导出时固定指向第一首。Windows 控制中断码不足以确定谁触发了退出。未取得原页面截图，官网上的第二首最终状态仍须核对。
- 第一首成功等待约 366 秒。第二首观察 132 秒后执行环境中断。只读检查用户指针的浏览器工作区诊断，无真实官网点击、重新生成、导出、送审或签约。原请求与新请求隔离。恢复阶段只核对已有记录，绝不据此重新提交。官方后台可能仍已完成第二首，请先核对两首文件与官网回执。

## 实现

- src/shared/qishui.ts、src/core/qishui-studio.ts 增加可选导出序号、进度图 ID 与取图原因。保留原候选身份和发布目标，经典双首仅允许同一对 A 进入 B 或同一变体附一次证据。旧记录可读。src/main/qishui-studio.ts、qishui-studio-page.ts、qishui-ai-song-page.ts 在观察到导出进度时保存本版本脱敏帧，切换前更新检查点，B 不继承 A。成功后移除临时证据。中断在同一请求下展示第二首及中断前页面，继续保留待核对状态。旧数据用同请求阶段日志辅助识别第二首，缺图标明中断。
- src/main/automation-diagnostics.ts、browser-step-log.ts、bootstrap.ts 和 src/shared/automation-browser.ts 共用平台来源校验、脱敏、导航重试和保留期。超时、有结果但被拦截、清理异常、等待或点击失败及重试前留证。进度图暂不列为失败。工作区恢复后按原请求提升为失败证据，计划按运行 ID 和尝试 ID 关联，沿用七天清理。截图及存图失败不会触发重复提交。敏感界面只保留脱敏的控件和提示框布局，页面不在允许的来源、已关闭或不可读时写明原因。
- src/main/browser-accounts.ts、doubao-lyric-runner.ts、tianyin-lyric-runner.ts、netease/album-publisher.ts 与 src/core 的 doubao-lyrics.ts、tianyin-lyrics.ts 在页面关闭前检查作答结果，并将手动和计划错误关联到原任务。src/main/qishui-flow.ts、fanqie/{catalog-session,native-upload}.ts、tme/{manager,ai-cloud-session,album-browser,official-browser-read,official-stable-identity,unified-publish,page-failure}.ts 补临时页、接单、检查和核对结果错误。原生桌面控件不采集整屏。
- src/renderer 的计划中心、自动化设置、妙响生成歌曲、AutomationScreenshotButton 和 plan-execution-labels 显示关联证据、无图原因及中断待核对提示。配置中心 → 浏览器自动化 → 最近执行失败可查看近七天记录。任务结果有截图时也可在执行阶段直接查看。

## 验证

同级构建目录 qishui-evidence-20261230-01。tests/qishui-export-interruption.test.mjs 用隔离 SQLite、无头 Chromium、断网模拟按钮和时间偏移回放。修复前 B 被读为第一首，修复后重开原请求可定位 B 并读取真实 PNG。A、B 点击确认各一次，只有 A 点击下载，恢复不重派。旧记录按请求核对。模拟图 replay-B.png 仅为夹具。tests/automation-browser-settings.test.mjs 与 tests/browser-step-log.test.mjs 验证临时图清理、跨进程可读、敏感布局、重定向、错误重试前等待及原错误保留。另见 tests/platform-page-evidence.test.mjs、豆包、天音和网易云相关测试。

- 隔离 TypeScript、构建、浏览器真实 HTTP Core 与 Windows 隐藏 Electron 通过，两端使用模拟失败记录核对历史截图入口。最终留图及浏览器入口 29/29，另有跨平台和导出中断专项 60/60（与前组有交叉），AI 写歌模拟集成 13/13。导出等待/回执/重试专项首次并行运行 10/11，其中“等待确认导出按钮”受原用例 30 秒预算限制，单独重跑该项与相邻项 2/2 通过。没有放宽生产超时。
- 计划中心全套 34/38，在本次改动前的原检出副本同样 34/38。两项 UI 由离线脚本禁止 esbuild 启动子进程导致，独立加载预构建包后通过。另两项旧例为同计划独立调度和重启核对后再派，隔离原样 32/34。保留原防重派约束。
- 其他隔离证据见同级 qishui-export-restart-20261230-2219 与 qishui-evidence-subqa-20261230。无真实生成、发布、收费操作，未进行可见原生窗口或官网账号验收，未打包发布、重开应用或改桌面入口。

## 后续及回退

正式发布按热更新清单验证。旧版中断前没有图时无法事后恢复图像。进程被强杀时只能读取已落盘的最近进度图。删除或过期的图仍须按官方记录核对，不能作为再次提交依据。回退先保留工作库和关联资料，按上述文件还原本轮差异后重建。恢复前核对仍在执行的检查点，禁止重复派发、改写已有作品或更换数据目录。
