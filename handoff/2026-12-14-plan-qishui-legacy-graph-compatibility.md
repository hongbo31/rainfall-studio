# 计划中心与任务中心读取失败：妙响旧工作流兼容

## 根因

合并远程提交 `68cec80` 时，`src/shared/plan-workflow-graph.ts` 将旧的 `lyrics` / `doubao_lyrics` 节点从 `text` 分类改为 `lyrics`，以区分歌词节点与文本模型节点；妙响（汽水）专用图校验分支仍只查找 `nodeKind === "text"` 的上游节点。已有 `lyrics -> music:qishui_studio` 图因此无法通过 `WORKFLOW_CONNECTIONS_REQUIRED`。

读取采用严格校验，未通过的记录留在库中但读取失败。只读核对 `E:\WYX\wyx\rainfall-studio-browser-dev\data\production\library.sqlite`：39 个计划中 14 个旧计划无效；1,408 条执行记录中 212 条无效。以上失败都只落在 `workflow.graph`，均为妙响旧歌词连接；SQLite `quick_check` 通过。另有 2 条该类执行记录处于 `blocked` 活动态。

计划中心列表会读取并校验计划/运行记录；任务中心的计划选项也读取同一批计划记录，所以同一校验错误导致两个界面返回 `OPERATION_FAILED`。Core 每秒 tick 先运行 Plan Center；两个活动旧快照导致 `schedulerSnapshot()` 校验失败时，本次 `Studio.tick()` 会在后续 Publication Tasks、Production Flow、收件箱扫描、每日计划和音乐对账阶段之前退出。此点由调用顺序和当前活动记录确认，未读取或清理历史日志来确认实际错误计数。

## 改动

- `src/shared/plan-workflow-graph.ts`：妙响图允许文本模型或歌词专用节点作为唯一上游，保持既有图形和连线规则。
- `tests/plan-workflow-refactor.test.mjs`：增加旧 `lyrics` 和新 `tianyin_lyrics` 接入妙响节点的回归断言。

## 影响范围

本次确认的是 Plan Center graph schema 的兼容性回归，涉及计划列表/详情、执行记录读取、任务中心计划选项及 Core 的后续周期任务。对其它页面和功能未发现同类结构化记录校验错误；这不等于完成全量双端验收。数据库没有修改，所有原记录保留。

## 验证

- 定向回归：`node --test --test-name-pattern="Qishui graph schema keeps legacy lyric connections readable" tests/plan-workflow-refactor.test.mjs`，1/1 通过。
- 对浏览器数据目录中的真实 SQLite 文件以只读方式重验所有记录：39/39 计划、1,408/1,408 执行记录通过当前 schema。
- 未运行全套测试、全仓 TypeScript 检查、构建或双端 UI 验收；未改库、未重启客户端。
- 当前正在运行的 Browser 进程加载的是旧 runtime snapshot `source-e8ad305d`，因此本源码修复需在下一次构建/启动后生效。

## 回退

如需回退，仅还原上述图校验和对应回归断言；不要回滚或删除用户已有的计划/执行记录。可用 `git diff -- src/shared/plan-workflow-graph.ts tests/plan-workflow-refactor.test.mjs` 审核本轮增量。
