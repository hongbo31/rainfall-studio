# AI 作词评分格式自动重试与提示词引擎标题去重

2026-12-02

## 原因

- 评分回复由 `readLyricReview` 直接 `JSON.parse` 后校验字段。模型在 JSON 外带说明文字、使用 Markdown 代码围栏，或返回字段/rubric 不完整时，Core 将回复转成 `LYRIC_REVIEW_INVALID` 并阻塞；此前没有对可恢复的评分格式错误自动重试。revision 与当前请求不匹配属于绑定范围问题，不能按格式错误重试。
- 标题避让只向模型提供同一艺人最近 50 个已保存作品歌名及同一计划的前序标题；没有在保存生成结果前检查历史标题。普通作词、计划作词、灵感/纯音乐任务及并发响应因此可能复用同一个标题。

## 改动

- `src/core/lyric-writing.ts` 对评分 JSON 增加代码围栏和前后说明文字容错解析；评分 JSON、字段和 rubric 格式问题在同一作词 Job 中最多额外重评 2 次。默认 Job 额度为这两次重评预留费用；用户显式配置的额度仍为硬上限。revision scope mismatch 不重试。重试耗尽、额度不足和范围不匹配分别记录 `LYRIC_REVIEW_RETRY_EXHAUSTED`、`LYRIC_REVIEW_RETRY_BUDGET_INSUFFICIENT`、`LYRIC_REVIEW_SCOPE_MISMATCH`，最终失败保留 `reviewIssue`。计划工作流可从前两个可恢复状态沿用原未评审稿创建新 attempt；scope mismatch 不自动续跑。
- 收尾修正：标题重复计数只用 `titleRetryCount`，不再让 `textRecoveryUsed` 消耗标题重生成次数。标题碰撞始终最多有两次独立重生。计划 Job 的默认预算另为 `recoverFailedResponse` 的一次独立恢复预留最坏适用阶段费用；DeepSeek 计划截断按翻倍输出 token 估算，普通用户显式预算仍为硬上限。标题冲突进入 `ready/generate` 时，合并状态会显式覆盖 `textIssue` 为 `undefined`；`Repository.save()` 使用 `JSON.stringify(row)`，因此 source JSON 中删除旧截断诊断，而不是只在预算估算时暂时忽略它。
- 新 Job 保存 `promptTemplateId`、模板 revision 和 `promptEngineId`。同一稳定模板 ID 的编辑版本仍属于同一提示词引擎；未配置模板时使用稳定内置引擎 ID。
- 对最近 500 条含已生成标题的逻辑作词任务建立同引擎历史，跨普通作词/计划作词、灵感、纯音乐及 `lyricJobs` / `inspirationJobs`。每个 Job 只算一首，包含主歌名、备选歌名和改写版本歌名。按 NFKC、大小写、标点及空白规范化后比对。
- 标题历史只靠 prompt 提醒不够：生成响应在 Core 数据库事务内重新读取当前历史并核对。并发时先入库的结果会被后到的响应看到；重复标题不会入库，而是刷新避让名单并进入 `ready/generate`，最多追加两次有预算保障的生成。额度不足或重复重试耗尽时阻塞，不接受重复标题。两个标题失败码可由 Plan Center 的“重试此阶段”创建新作词 Job，从 `generate` 重新读取历史；普通 AI 作词页没有阻塞任务续跑按钮，需要重新提交表单创建新 Job。
- 旧 Job 尚无模板 ID 时，仅将保存的提示词内容完全匹配（hash 相同）的记录归到对应模板。旧作品 `works` 和模板修改前且没有稳定 ID/内容匹配的历史无法可靠归属；未按艺人 ID 或显示名称把它们粗略并入模板历史。无数据库迁移。

## 文件

- `src/core/lyric-writing.ts`
- `src/shared/lyric-writing.ts`
- 本交接文件

## 验证范围与限制

- `node node_modules/typescript/bin/tsc --noEmit`：在共享改动收尾后通过，无诊断。
- AI 作词源文件、Renderer 提示/重试入口的 `git diff --check` 通过；只有 Git 的 LF/CRLF 行尾提示。
- 未运行测试、模型调用或可视客户端；真实服务计费、主机上的 Job 历史规模和并发体验未验收。当前设备 verified-desktop 指针不存在，本轮未访问正式库或更新桌面入口。
- 历史查询在每个 Job 表按模板/内容条件读取最近候选；未新增索引，未对大型真实作词历史测量查询耗时。旧模板 ID 缺失且模板内容已被改动的记录可能不在去重窗口内。

## 回退

无数据迁移。回退时只撤销本轮在两个源码文件中的对应 diff hunks，并保留此前已存在的未提交差异；不要整文件 checkout。移除本 handoff 文件即可恢复文档状态。
