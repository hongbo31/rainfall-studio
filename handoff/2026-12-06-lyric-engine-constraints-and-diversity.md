# AI 作词风格约束与跨首重复控制（2026-12-06）

## 改动原因

联合评审发现，通用艺人性别、灵感模式、蓝本示例替换和高分稿回退可能盖过用户所选提示词引擎的风格、类型或语言要求。另一个独立问题是没有对同一引擎近期已采用的歌词做可靠的本地重复检查，导致明显复用的句子仍可能通过评分。

## 涉及文件

- `src/core/lyric-writing.ts`：明确模板约束优先级；让艺人计划的灵感模式仍使用其已绑定的提示词引擎；只从相同引擎、歌曲类型和语言的已采用完成版本中查重；高置信重复时受控重写或拒绝采用；禁止不合语言的高分稿回退；为成功任务记录 `resultVersionId`。
- `src/core/lyric-similarity.ts`：新增确定性的歌词片段重复识别，不向模型发送其他作品的完整歌词。
- `src/core/lyric-blueprints.ts`：蓝本示例替换只改明确标记的参考歌名，保留同一句内的固定副歌标题和人声指令。
- `src/shared/lyric-writing.ts`：添加匹配来源/片段诊断字段，并限制可选高分稿的候选资格。
- `src/renderer/components/PlanLyricReview.tsx`、`src/renderer/plan-execution-labels.ts`：展示重复来源和片段，以及语种稿件不可采用时的原因。
- `tests/lyric-similarity.test.mjs`、`tests/lyric-blueprints.test.mjs`、`tests/lyric-writing.test.mjs`：新增和更新定向回归。

## 影响和边界

- 同一逻辑歌曲的重试不会和它自己的前次版本互相拦截；通过 `CenterStore` 判断 `planAttemptId` 和 `itemId`。同一歌曲的 A/B 版本留在单次 Job 内，不参加跨首比较；只检查最终选中的 `resultVersionId`。
- 旧作词记录没有引擎 ID、采用版本 ID 或完整状态时不会推测归属，也不会用于拦截；草稿和未采用版本不计入历史窗口。
- 当前检测优先保证低误报的精确句子和相邻句组合命中；短常见词句会被忽略。它不判断语义改写、相似意象、套路编曲文案或整体主题趋同，因此不能承诺“所有风格都彻底无相似”。这些能力需要另行评估误报、成本与业务接受方式。
- 自动重写沿用该歌曲的引擎、类型、语言、声音、人声、必要歌词结构和指定内容，只要求改写命中的段落；重写额度耗尽仍有重复时，本次稿件不会被采用。
- 保留在现有作词 Job 记录中的新增诊断为可选字段，不新增数据库表或迁移。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- `node --test --test-name-pattern="highest scored lyric fallback|a plan with an inspiration field" tests/lyric-writing.test.mjs`：2 项通过。
- `node --test tests/lyric-similarity.test.mjs tests/lyric-blueprints.test.mjs`：17 项通过。
- `git diff --check`（本次涉及的代码与测试文件）：通过。
- 更大范围 `tests/lyric-writing.test.mjs` 仍有 13 项旧作词业务断言失败，涉及既有标签分隔符、Migu/灵感兼容、标题提示和旧评分预期；本轮新增的定向用例通过。未在干净基线上复现这些旧失败，故不声称整套作词回归全绿。
- 未调用真实付费模型，未触碰生产作品/账号数据，未打开可见客户端或浏览器；Windows 原生客户端、安装版、真实业务样稿尚待用户验收。当前 verified-desktop 指针文件不存在，因此未切换桌面入口或构建发布包。

## 后续与回退

下一步用多种实际提示词引擎、歌曲类型、语言（包括纯音乐和汽水灵感/专业模式）做业务样稿验收，确认“提示词引擎优先”与合法例外，再评估对语义近似/意象惯用句的误报控制。若出现误拦，先调整 `src/core/lyric-similarity.ts` 的精确匹配阈值或特征，不要放宽引擎、类型、语种隔离；若重写效果不符，保留诊断并调整 `lyric-writing.ts` 的重写提示/次数策略。回退本功能时恢复本交接所列代码和测试文件的变更，并同步移除 `PROJECT-HANDOFF.md` 与 `docs/project/board.md` 的本条目；不得回退或覆盖工作树中其他人的变更。
