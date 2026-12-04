# 任务中心状态筛选与关联执行

任务中心原本在筛选状态时先解析所有匹配定义和执行记录，再在 JavaScript 计算精确总数和分页。上一轮合成库有 10,000 个任务和 10,000 次已结束执行，选「已完成」时解析 20,000 行，中位约 78.63ms。

- `src/core/database.ts` 与 `src/core/publication-tasks.ts` 让列表、状态筛选和展开详情共用当前执行选择。数据库计算筛选后的精确总数与页码，再读取当页任务及所选执行。保留任务名称、关联计划名称、搜索字符转义、任务停用次序、同时间戳排序和原 API 字段。
- 旧父执行若还有运行的关联计划，会优先于更新的终态执行。借用关联计划仍计入活动。普通计划已请求停止和番茄单节点上传的停止状态沿用各自规则。
- `src/shared/publication-tasks.ts`、`src/core/publication-task-integration.ts` 和数据库历史分页支持可选 `anchorRunId`。它按当前排序从任意一页定位被选中的执行。其他任务或找不到的执行使用正常分页，旧调用仍可省略。
- `src/renderer/pages/PublishCenter.tsx` 和 `src/renderer/components/PublicationTaskHistory.tsx` 打开记录时定位列表选中的执行。仍活动时跟随日志。手动翻页使用所选页。展开进度以当前执行 ID 区分查询，丢弃迟到的旧响应。筛选隐藏某任务后暂停读取它的展开进度。
- Core 的定时调度只读取已启用的定时任务，使用新增的部分索引。兼容现有调度顺序和旧库索引补建。手动开始、停止与已运行任务的推进继续走原入口。
- 性能旅程支持 `--task-status-filter`。Browser HTTP 核对实际响应，隐藏 Electron 核对 preload 以及按追踪聚合的 Core 解码行数。10 倍基线通过 `--seed-task-status-filter` 装入同样的终态数据。探针核对状态切换、当页 50 行、精确总数、页码，以及其他任务运行时的筛选。

## 验证与回退

双端界面夹具 12 项通过。历史定位到第 22 次仍有关联计划运行的旧执行，日志继续轮询。旧进度延迟返回后保持当前进度。见 [界面回归](2026-12-03-task-status-ui-qa.md)。

Core 最终合成样本中，10,000 个任务的状态筛选解码 100 行，耗时约 26.82ms。另有无关计划活动时中位约 39.63ms，仍为 100 行。其他连接或旧执行中存在活动子计划时，SQLite 仍可能核对同一任务的旧关联。10,000 个手动任务的一轮调度从约 182.77ms、20,000 次行解析降到约 0.95ms、0 行。见 [Core 证据与回退](2026-12-03-task-status-filtering-core.md)。

Core 综合回归 114 项、Electron 比较脚本测试 24 项均通过，TypeScript 和隔离 Desktop 构建通过。1 倍实际 Browser HTTP 和隐藏 Electron 的状态筛选均通过。Electron 分页用程序化点击排除隐藏窗口的按钮可操作检测等待。修正探针后，隐藏 Electron 的有无活动任务场景约 28.5–39.4ms，并包含计划显示信息在内最多读取 200 行。1 倍匹配基线的相对比较 31 项通过。见同级构建目录 `performance-governance-task-status` 的 `browser-status-active-preflight-1x.json`、`electron-status-final-1x.json` 和 `electron-status-comparison-1x.json`。

最终本机工作流等价性能套件 163 项，162 项通过、零失败，1 项因 Windows 主机禁用文件符号链接创建而跳过。TypeScript、脚本语法、12 段工作流 PowerShell 和合成种子拒绝源码目录检查通过。见 `performance-suite-current.log` 和 `seed-root-guard.log`。

10 倍夹具有 10,000 个任务、9,997 个终态执行和 30,000 条发布记录。最终用全新合成库运行，Windows 隐藏 Electron 与本地鉴权 Browser HTTP 的全部绝对预算通过。Electron 有其他任务运行时筛选和翻页约 90.3–102.4ms，每次最多解码 200 行。Browser 同场景约 90.3–121.0ms，单页回包约 41KB。证据为 `electron-status-final-10x-sql.json` 和 `browser-status-final-10x-sql.json`。

同一轮中，从点击「立即执行」至「停止」可用的四个样本约 61–98ms。测试另行查询并确认两个任务的首个计划同时活动，随后分别停止。任务内计划从上一计划结束到下一计划领取作词的 3 秒门槛由真实 Core 定向用例独立验证，见 [作词调度与阶段耗时](2026-12-03-lyric-wake-and-phase-timings.md)。

旧版和新版相对比较采集相同的导航和 RPC 操作，整个测试及新增场景保留绝对预算。首轮混用样本的对照在四项 RPC 指标失败。对齐后首轮对照 30/31，任务中心点击派发超过该轮相对门槛约 0.7ms。以相反运行顺序复测和最终重新生成夹具的对照均为 31/31。最终对照见 `electron-status-comparison-10x-sql.json`。比较器和数据库行数报告回归共 27 项通过。

原脚本在同一进程写入 10 倍夹具后启动测试宿主超时。已有夹具在相同宿主上可启动。排查中确认旧夹具创建每写一行就重新准备 SQL，独立生成进程曾占用约 12.4 GiB 工作集。现用同一条预编译语句写入合成设置，夹具生成在独立 Node 进程结束后再启动测量，报告单独记录准备耗时。最终三次新建夹具约 6.4–6.7 秒。Browser 启动错误只附允许的诊断代码。两端继续使用带标记的隔离临时根。

回退同步恢复任务列表和历史界面，可保留既有数据。真实库、可见安装版与 GitHub 托管门禁待验收。
