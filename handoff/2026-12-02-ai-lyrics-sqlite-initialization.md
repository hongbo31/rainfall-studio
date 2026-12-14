# AI 作词本地初始化 SQLite 错误（2026-12-02）

## 现场与原因

苏诺之音“纯音乐精心版”第 25 次执行失败在 `lyric-job-initialize`，原生错误为 `SqliteError · SQLITE_ERROR`。本地初始化发生在生成任务保存及供应商派发之前，所以这条执行记录证明本轮文本 API 请求尚未发送；重试本身仍可能发起收费请求。

这次日志仍没有保留 SQLite 的原始安全错误子类，无法确认 #25 是否就是 JSON 格式问题。代码中找到一个与症状吻合的 SQLite 兼容风险：`startJob` 在本地事务里读取作词标题历史，旧查询先用 `json_extract(data, '$.versions')` 提取 `versions`，再把结果交给单参数 `json_array_length`。当旧记录的 `versions` 是字符串等非数组 JSON 值时，SQLite 会把提取出的文本当作另一份 JSON 文档解析，可能报 `malformed JSON`，进而阻断新作词任务初始化。这是目前最具体的代码根因候选，不是对第 25 次原始错误的事后证明。

## 修改

- `src/core/lyric-writing.ts` 改用 `json_array_length(data, '$.versions')`。对非数组路径值返回 0，不会把提取出的标量文本再次解析成 JSON。
- 新增 `src/core/sqlite-diagnostics.ts`，将本地 SQLite 异常折叠成有限、安全的类别，不记录 SQL 文本、历史数据或原始错误内容。
- `src/core/plan-workflow.ts` 将 SQLite 类别写入计划阶段的 `localSetupDiagnostic`；`PlanCenter` 已展示该类别，便于后续确认是否为 `malformed-json`、缺表/列或其他 SQL 错误。
- `src/core/index.ts` 在独立 AI 作词初始化遇到 SQLite 错误时返回安全类别和“本次文本 API 请求未发送”的说明；`src/renderer/pages/LyricWriting.tsx` 对 `malformed-json` 显示历史记录格式问题提示，其他 SQLite 错误显示本地数据库查询失败，而不再误导为模型配置错误。

## 影响、验证与限制

- 影响范围是 AI 作词开始任务时的标题历史兼容查询与本地错误提示；不改变提示词、模型路由、预算或供应商调用流程。
- `tsc --noEmit --pretty false` 通过；针对本轮代码文件的 CRLF 感知 `git diff --check` 通过（Git 仅提示 LF 将在后续写入时转换为 CRLF）。未新增或运行测试、构建、付费调用、客户端或浏览器。
- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 当前不存在；没有读取或修改生产数据根，也没有更新桌面入口。因此这份源码修复尚未进入用户正在运行的安装版，不能宣称实机问题已经验收。
- 要最终确认第 25 次具体原因，需要之后一次执行写入的 `localSetupDiagnostic.sqliteFailureKind`，或在可验证客户端上观察 SQLite 子类。第 25 次已有记录没有保存原错误文本，无法回填。

## 回退

若后续证据表明该 SQL 调整引入问题，可恢复 `recentEngineTitles` 原表达式，并回退本轮 SQLite 分类与 UI 提示改动；只回退这些具体差异，不覆盖 `src/core/lyric-writing.ts`、`src/core/plan-workflow.ts`、`src/core/index.ts` 和 Renderer 文件中其他任务的更改。
