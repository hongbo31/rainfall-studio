# 任务中心失败阶段截图与苏诺原 WAV 现场核对

2026-12-04，北京时间。

## 17:29 执行现场

「素_日系热漫纯音乐提示词引擎」第 1 轮已完成音乐生成。A 版《夜雨浸透的琴房手记》已下载，暂存文件 36,778,428 字节，SHA-256 复核与原回执一致。B 版《未寄出的梅雨慢板纯音乐》准备约 16 分 10 秒，发起四次 WAV 获取并刷新页面一次。终态诊断为 `SUNO_CN_WAV_PROVIDER_TIMEOUT_B`，截图显示官网提示「获取 WAV 文件超时，请稍后重试」，B 版没有进入浏览器文件传输。现有证据能定位到官网返回超时，无法确认苏诺内部原因。本轮原曲未全部齐备，后续轮次仍按计划顺序等待。

现场截图在浏览器版运行数据的 `diagnostics/automation/c7a96398-df0d-4ceb-9bcb-1e9ee2b9a22f.png`。失败阶段更新时间与截图时间相差约 3 毫秒。任务中心原先只渲染文字，计划详情也只按运行取最近一张，缺少按失败阶段打开截图的入口。

## 修改

- `src/main/plan-pule.ts`、`src/main/automation-diagnostics.ts` 和 `src/shared/automation-browser.ts` 为新建的计划音乐浏览器故障记录保存阶段尝试 ID。截图继续沿用现有官网来源校验、登录与验证页过滤和脱敏规则。无可用页面时保留原因。
- `src/main/bootstrap.ts` 和 `src/shared/schemas.ts` 支持用运行 ID 读取该运行保留期内的截图元数据。配置中心继续显示全局最近 50 条，单次执行详情可以查到其仍在保留期内的旧截图。
- `src/renderer/components/AutomationScreenshotButton.tsx`、`src/renderer/components/PublicationTaskProgress.tsx` 和 `src/renderer/pages/PlanCenter.tsx` 在任务中心阶段明细和计划执行详情的失败行显示「查看失败截图」。优先用阶段尝试 ID 查找，旧截图用同运行、原因、阶段和相近时间匹配，只有唯一候选时显示。使用原截图打开入口。此次 17:29 旧记录具备匹配条件。

## 验证和回退

- `tests/automation-stage-screenshot.test.mjs` 在旧实现复现无阶段截图入口、无阶段身份。新实现通过历史截图定位、同运行的不同截图对应正确阶段、无页面原因及超出全局最近 50 条仍可按运行读取。`tests/plan-center-history-ui.test.mjs` 验证计划详情点击正确截图，配置中心回归继续通过。另核对五项苏诺下载回归。
- 使用同级构建目录 `rainfall-studio-build/automation-stage-evidence-20261204/` 隔离验证。截图与界面 5 项、苏诺下载 5 项均通过，TypeScript 与原 BAT 隔离构建通过。核对了 BAT 副本中的八个源码哈希和 Main、Core、preload、renderer 产物。旧 `publish-workbench` 整页夹具仍只模拟已替换的任务列表方法，触及截图断言前即停在列表加载。此次任务阶段使用实际 React 组件的无头回归，计划详情和配置中心也各自用无头页面验证。
- 浏览器版在下次用原 BAT 启动后显示入口。正式客户端可见验证待做，桌面指针缺失。现场任务、暂存 WAV 和既有截图保留。回退仅撤回本轮阶段标识、按运行查询与显示入口，旧截图元数据和已下载 WAV 可继续使用。
