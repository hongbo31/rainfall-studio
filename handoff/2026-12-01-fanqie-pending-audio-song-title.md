# 番茄未决投稿核对与重试

## 原因

最终确认请求已记录但番茄没有返回唯一作品回执时，任务进入未决状态。若将其跳过并把批次报告完成，会导致歌曲实际未上传却从批次中消失；若直接重投，又可能造成重复投稿。用户要求所有歌曲最终都上传，且正常歌曲不应被一首未决歌曲阻塞。

## 改动

- `src/main/fanqie/directory-run.ts`：预览中的有问题歌曲也写入计划批次 journal；未决歌曲设为 `needs_review`，保存内部 `pendingJobId` 以便新计划运行核对旧投稿任务，公开批次响应不暴露该 ID。未决项不作为跳过或完成。若本轮回执读取失败且同批仍有排队歌曲，记录待核对歌曲后继续后续轮次；不重投回执不明的歌曲。最终确认之前的任务经完整目录核对未发现回执且编辑页关闭时，归档旧 job 并自动重新排队；最终确认之后不自动重发。
- `src/main/fanqie/upload-broker.ts`、`src/renderer/components/FanqieDownloadUpload.tsx`：提供回执核对与针对单首的显式重试。用户先确认已在番茄核对且无投稿记录；Main 再核对账号、音频来源、原任务、最终确认状态及上传编辑页。若目录已出现作品，按已上传处理，不会重投。
- `src/main/fanqie/plan-directory-publisher.ts`、`src/core/plan-fanqie-directory.ts`、`src/shared/plan-center.ts`、`src/renderer/pages/PlanCenter.tsx`：计划发布遇到未决歌曲保留 blocked 状态，并在执行详情列出最多 5 首待核对歌曲名及其余数量；旧记录兼容。
- `src/shared/fanqie-downloads.ts`：增加重试范围变化提示。
- 浏览器与 Windows Electron 共用上述业务代码和 Renderer 组件。没有改动账号数据或投稿记录。

## 影响

- 未决歌曲不会被算作成功或跳过；其它 queued 歌曲仍按原批次限制继续上传，包括本轮回执读取失败后的后续轮次。只有核对发现作品回执后才将该首记为已上传。
- 请求未到最终确认阶段时，完整目录无记录且无打开编辑页，才能自动重新排队；最终确认阶段的未知结果需先由用户核对，不自动冒险重投。
- 计划执行的 `reasonDetail` 为可选字段，旧计划执行记录兼容；最长 1000 字符。

## 验证

- 静态检查确认未决歌曲保持 `needs_review`、后续队列继续运行；最终确认后的重试要求显式用户确认，并由 Main 再核对范围。
- `git -c core.whitespace=cr-at-eol diff --check`：通过；显式按工作区 CRLF 处理检查。
- 未运行测试、类型检查或构建；未打开番茄账号、生产数据库或 Windows 客户端。

## 未验证与回退

- 尚未用真实账号确认回执、自动继续批次和单首重试；未运行测试、类型检查或构建。当前 Windows 桌面指针缺失，未更新客户端。
- 如需回退本轮改动，只回退目录 runner 的逐首待核对/安全重试分支、上传界面的核对入口、重试 IPC 校验及计划 `reasonDetail` 字段；不要回退整份文件，以免覆盖工作区中的其它功能改动。

## 2026-12-01 补充：仅释放番茄未决回执，再手动重新执行

### 日志分析

用户提供的 JSONL 记录共 88 行，24 首候选中 23 首通过材料检查，随后在打开上传表单之前命中 `FANQIE_AUDIO_JOB_PENDING`；另 1 首因缺封面未进入上传。日志不能证明这 23 首已成功投稿，因此没有自动重发。

### 改动

- 计划执行详情增加「释放未决回执」。用户确认已核对官网且没有投稿记录后，Main 只处理该计划、该番茄账号、音频 SHA-256 完全匹配的 `unknown + first-step:confirm-upload` 上传任务；有官方作品回执、已观察到归档证据或范围不唯一时拒绝释放。
- 释放把旧 job 移到 `uploads/opening-history/` 留存，不立即上传、不删除历史。旧计划仍留在阻塞记录并显示已释放歌曲；用户需回计划列表点击「立刻执行」，由新的计划 run 扫描并重新上传。
- 同音频哈希冲突 `FANQIE_DUPLICATE_AUDIO_PENDING` 不作为未决回执释放，继续保持保护；界面仅对可释放的回执显示操作。
- 涉及 `src/main/fanqie/directory-run.ts`、`src/main/fanqie/plan-directory-publisher.ts`、`src/main/fanqie/upload-broker.ts`、`src/core/plan-fanqie-directory.ts`、`src/main/bootstrap.ts`、`src/shared/schemas.ts`、`src/shared/fanqie-downloads.ts`、`src/main/fanqie/catalog-session.ts`、`src/renderer/pages/PlanCenter.tsx`。

### 验证与边界

- 仅做静态代码检查；没有运行测试、类型检查、构建、真实账号操作或 Windows 客户端验收。
- 未查询生产数据，也未确认上述歌曲在番茄官网的真实投稿状态。用户必须先在官网核对，再使用释放操作；未生成新安装包，已安装客户端不会因此自动更新。
- 回退时只移除本补充涉及的释放 IPC、范围校验、上传任务归档操作、计划详情按钮及对应提示；保留已有逐首诊断与回执保护逻辑。

## 2026-12-01 复查：释放成功条件错误

### 根因

新执行日志仍有 23 首在材料准备阶段命中 `FANQIE_AUDIO_JOB_PENDING`，`directory:batch-selection` 的 `batchSize` 为 0，说明都在打开上传表单前被拦截。对照计划账号模型后查明：释放代码把计划配置中的本地账号 UUID（`plan.accountId`）与上传任务保存的番茄官网 UID（`job.input.scope.accountId`）直接比较，两者不是同一种 ID，因此有效旧任务无法匹配，释放动作不能归档它们。原实现还只针对 journal 指向的单个 job，可能留下同账号、同音频哈希的其他未决 job。

### 修复

- `src/main/fanqie/directory-run.ts`：账号隔离由调用方选中的账号专属 broker/state directory 保证；与 job 对比时使用绑定的 `accountKey`（番茄 UID 哈希）和音频 SHA-256，不再把本地账号 UUID 与官网 UID 混比。对同账号、同音频的全部 job 一并处理；只允许 `unknown + first-step:confirm-upload` 且没有官网回执/归档证据的 job。归档后再次读取活动 job 清单，确认该账号的对应音频没有残留活动任务，否则保持失败并提示重新核对。
- 同一歌曲的释放操作可重入：旧 journal 仍标为待核对但活动任务已不存在时，可完成本地状态标记；每首歌曲的诊断日志记录同哈希匹配数与归档数。
- `src/main/fanqie/plan-directory-publisher.ts`：释放结果显示处理歌曲数和归档任务数。

### 验证与边界

- 对附件 JSONL 静态解析：共 79 条事件，24 首候选、23 首材料就绪；23 首全部在 `directory:materials` 阶段报 `FANQIE_AUDIO_JOB_PENDING`，未进入上传表单，批次大小为 0。该日志没有包含释放动作自身的返回结果；上述 ID 类型不匹配是由代码与数据模型对照确认的根因。
- 尚未运行测试、类型检查、构建或真实账号流程；没有读取/改写生产数据库或本地真实上传任务。`git -c core.whitespace=cr-at-eol diff --check`：通过。
- 回退只撤销本段对 release 账号匹配、同哈希任务归档、归档后校验和计数诊断的更改；保留此前的显式用户确认、回执保护和其他任务改动。

## 2026-12-01 补充：计划执行时自动核对并释放可重试回执

### 改动

- `src/main/fanqie/directory-run.ts`：计划新一轮执行扫描到 `FANQIE_AUDIO_JOB_PENDING` 后，先按歌曲名读取番茄目录并验证这些目标歌曲的查询结果完整、账号身份一致、上传编辑页已关闭，再逐首复核同账号、同音频 SHA 的旧任务。扫描也会用账号范围内的音频 SHA 兜底识别路径/目录 ID 已变化的未决任务，避免它们到材料准备阶段才被拦下。
- 如果完整的目标歌曲查询结果显示旧任务基线之后没有对应新作品，且同音频的活动任务全都处于无回执的最终确认阶段、没有已读回执或归档证据，就自动将其归档，并把歌曲放回当前轮次队列继续上传。
- 如果发现唯一的新作品记录，就保存官方回执并跳过重传；若有多个结果、同名歌曲歧义、页面/目录读取异常、账号变化、上传编辑页仍打开或任务范围不匹配，则保留待核对，不释放。
- 单首范围不匹配或同名歧义只保留该歌曲待核对；其他已排队歌曲仍可继续上传。账号/会话级故障（如目录 HTTP 读取失败）仍按现有规则暂停受影响的执行轮次。逐首释放、已投稿保护、歧义原因和计数都记录在执行 trace 中。原显式释放入口保留，供旧版已阻塞记录使用。
- `src/main/fanqie/directory-trace.ts` 补充新诊断计数字段和释放/回执结果标记。

### 验证与边界

- 静态审阅及 `git -c core.whitespace=cr-at-eol diff --check -- src/main/fanqie/directory-run.ts src/main/fanqie/directory-trace.ts`：通过；输出仅有 Git 的换行风格提示。
- 未运行测试、类型检查、构建或真实番茄账号流程；没有读取或改写正式作品库/上传任务，也未启动或更新 Windows 客户端。
- 当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，无法识别并更新正式运行包。该行为需要进入后续候选包并完成桌面验收后才会在客户端生效。

### 回退

- 本轮续修回退范围还包括 src/core/plan-fanqie-directory.ts、src/main/fanqie/upload-broker.ts 与 src/renderer/components/FanqieUploadPanel.tsx、FanqieCatalogPanel.tsx；src/main/fanqie/directory-run.ts 的差异仅回退本次的缺失本地 job 重新排队、释放后新扫描和唯一历史快照路径。
- 只回退 `directory-run.ts` 中 `autoReleasePendingReceipts` 及其 `start()` 调用，并回退 `directory-trace.ts` 对应的新增诊断字段；保留之前修复的账号/音频范围校验与显式释放功能。

## 2026-12-02 补充：重复歌名不拦截不同音频

### 原因与修复

- 本次续修补上“旧本地状态缺失仍卡在待核对”的恢复路径：完整读取目标账号目录、确认账号一致且上传编辑页关闭后，journal 指向的活动 job 如果已不存在，该首歌曲重新排队上传并写入缺失 job 的 trace。此条件不依赖歌名，也不会将其他同名作品当作该音频的回执。
- 显式释放后的计划重试现在会启动新扫描；前一批次以唯一文件名保存到 download-history，避免新一轮覆盖旧状态。其他 journal 状态或范围不匹配仍要求先核对，避免静默丢弃未决状态。
- 复查发现 checkFanqieNewUpload 在官网出现同名作品时直接返回 FANQIE_OFFICIAL_RECORD_ALREADY_EXISTS，上传预检因此把歌名当成音频身份，和“同名不同音频允许上传”的要求冲突。
- src/shared/fanqie-catalog.ts 现在在完整目录读取后允许同名；src/main/fanqie/upload-broker.ts 的检查、准备、上传和最终确认预检不再因旧同名作品拒绝歌曲。
- src/main/fanqie/directory-run.ts 的最终确认前恢复也不再用歌名拦截。最终确认后的未知结果仍由同账号活动任务、音频 SHA、提交前目录基线和官网回执共同核对；无法唯一确认的同音频任务仍保持待核对，避免误判或重复投稿。重复歌名本身不会拦住其它不同音频。
- src/main/fanqie/catalog-session.ts 与 src/shared/fanqie-downloads.ts 将旧错误提示改为说明“本次上传后出现同名新作品，尚不能确认是否为这份音频”，避免把旧的同名作品误报成拦截原因；src/renderer/components/FanqieUploadPanel.tsx 与 FanqieCatalogPanel.tsx 也显示同名仅供参考、不同音频可继续上传。

### 影响与限制

- 当前账号 broker 中确实找不到该歌曲的活动 job 时，计划重试会在官网目录读取完整、账号匹配、上传编辑页关闭后继续上传；单独缺少 launcher 指针不能证明活动 job 已不存在，因此不据此改写生产回执。
- 本地没有对应活动 job 时，重复歌名不再阻止上传；若存在同账号、同音频 SHA 的最终确认未决 job，仍需要核对该音频的提交结果。
- RainfallStudioLauncher 文件夹缺失表示当前无法通过正式指针定位生产 dataRoot，不能据此推断 23 个旧 job 一定不存在，也不能安全归档它们。只在仓库验证输出中发现的同名 JSON 是测试夹具，不能恢复或替代生产指针。尚未处理那 23 条生产活动任务。
- 未运行测试、类型检查、构建或官网/桌面操作；变更只存在于当前源码，已安装客户端未更新。

### 回退

- 回退本次续修时，额外撤销 `src/core/plan-fanqie-directory.ts` 中“缺失或已释放待核对批次走新扫描”的分流，以及 `src/main/fanqie/directory-run.ts` 中缺失 job 重新入队、旧批次唯一历史快照的改动；保留此前同名允许上传的修复。
仅回退本补充在 src/shared/fanqie-catalog.ts、src/main/fanqie/directory-run.ts、src/main/fanqie/upload-broker.ts、src/main/fanqie/catalog-session.ts、src/shared/fanqie-downloads.ts 的重复歌名检查与提示改动。保留各文件其它既有未提交功能。

## 2026-12-02 补充：正常上传在回执阶段被旧任务 ID 误拦

### 日志与数据定位

- 新附件 trace 共 961 个事件。10 首素材完成上传表单检查，`first-step:confirm-upload:click` 和随后 4 秒拒绝提示检查均成功，`first-step:authorization-readback` 也成功；页面截图已进入“选择签约模式”的后续页面。
- 失败发生在 `directory:receipts`：`FANQIE_BATCH_SCOPE_CHANGED`。只读核对 trace 明确给出的账号目录及本次 `batch.json`：2 首已有番茄官方作品 ID（状态“待授权”）；8 首已过最终确认但没有本地可核对的官方回执；另有 23 首旧的待决任务和 1 首缺封面。未改写这些任务、未归档、未点击重跑或重传。
- 23 条旧任务均通过 `pendingJobId` 关联到本账号任务，账号哈希和番茄 UID 一致；它们来自目录/文件重扫前，旧 `download.id` 与当前扫描 item ID 不同。旧实现同时要求两个 ID 相等，抛错并中止整轮回执处理；错误不是番茄拒绝上传，也不是歌曲名重复。该错误发生在确认上传之后，因此 8 首仍按未知结果保护，不能据此释放或重投。

### 修复

- `src/main/fanqie/directory-run.ts`：允许通过 journal 中持久化的 `pendingJobId` 关联任务，即使重扫后的下载 item ID 已改变；若无可靠 journal 引用，仍要求下载 item ID 匹配。两种路径都继续严格核对 `accountKey` 和番茄平台 UID，防止跨账号串单。范围错误附带歌曲名和三项匹配诊断。
- 附件中的 23 条旧活动 job 实际状态为 `unknown + upload:lyrics` 4 条、`unknown + open-finished-release` 19 条，全部无官方作品回执且 `archiveObservedAt` 为空，即还没到最终“确认上传”。扫描 item ID 改变时，`prepare()` 仍按同账号、相同音频 SHA 归档这些可安全重试的旧 job，并继续上传；如果计划 journal 已携带这类待决项，也会自动归档并重新排队。账号 UID 不匹配、job 正在上传、已到最终确认、已有回执或已观察到归档证据时仍不会释放。
- 账号活动目录里找不到对应音频 job 时，在已核对账号且上传编辑页关闭的前提下，journal 项会重新排队；不会仅因旧任务文件缺失而阻止上传。
- 最终回执查询增加 `receiptBaselineIds`：轮询只会在作品 ID 不属于提交前基线时结束；已有同名作品不会冒充新回执。最多 4 个查询并行轮询，15 秒窗口内重查；状态变化时保留同一作品 ID 的最新状态，避免把审核进度变化当作目录损坏。若仍未得到新回执，已观察到归档证据的最终确认任务仍保留待核对，不自动重发。`directory:receipts` 失败日志列出回执数、待核对歌曲和查询数。
- 回执开始日志现在统计引用任务数和下载 item ID 变化数，复用本轮已加载的 job 列表，避免增加额外磁盘遍历。
- 该修复让旧待决项不再因 item ID 变化中止当前批次回执核对；不会将确认后没有回执的歌曲标成成功，也不会自动重传 8 首状态未知的歌曲。2 首已取官方 ID 的作品仍受已投稿保护。

### 验证、影响与限制

- 对 961 行 JSONL、终止事件截图、run journal 及该 trace 明确指向的账号任务做了只读核对；未改动生产数据库/任务 JSON，也没有向番茄提交新作品。
- `git -c core.whitespace=cr-at-eol diff --check` 通过。全仓 `tsc --noEmit` 仍有一个工作区错误：`src/core/publication-tasks.ts:226` 的 `Row` 未声明；本轮番茄代码无额外类型错误。未运行测试或构建，未启动/更新客户端。源码改动不会修正已安装版本；当前正式桌面指针缺失，未切换交付入口。真实客户端验收和后续重跑都未做。
- 8 首已经点击过最终确认但缺少本地官方回执；必须先在番茄作品列表核对，之后才能决定继续签约或是否重传。不得按本次范围修复自动清理它们。

### 回退

- 若需回退本轮，只撤销 `directory-run.ts` 的跨扫描 job 引用核对、未到最终确认 job 按音频 SHA 自动重排、缺失本地 job 重排、作品回执基线查询与相应日志字段；撤销 `catalog-lookup.ts` 的基线回执轮询、`directory-trace.ts` 新增诊断字段、`shared/fanqie-catalog.ts` 的可选基线字段，以及本节交接记录。保留这些文件中的其他既有未提交更改。

## 2026-12-02 补充：确认上传后等待签约页完整加载

### 改动

- 用户反馈番茄上传进入“选择签约模式”时应先等页面加载完成。之前页面只等待固定 3 秒、标题和作品列表出现；签约模式卡片仍可能处于异步渲染中，自动化随即尝试点击。
- `src/main/fanqie/authorization.ts` 在 `authorization:mode` 之前新增 `authorization:wait-signing-mode-page`。要求文档 `readyState` 为 `complete`、当前待授权作品列表仍逐项匹配、独家与非独家卡片都可见且所选卡片可用，并连续两次（间隔 250ms）保持就绪才开始选模式；最多等待 20 秒。
- 超时会以 `FANQIE_AUTHORIZATION_PAGE_LOADING_TIMEOUT` 结束该步、保留当时页面截图，并显示可操作提示；不会在页面尚未就绪时继续签约操作。未采用 `networkidle`，避免官网长连接让等待永不结束。

### 验证与回退

- 仅检查代码差异；未运行测试、类型检查、构建、真实官网流程或客户端验收。当前桌面指针缺失，未更新已安装客户端。
- 回退只移除 `authorization.ts` 的签约模式就绪等待，`catalog-session.ts` 的对应提示映射，`directory-trace.ts` 的错误码归类，以及本段记录；保留其他上传修复。

## 2026-12-01 复查：15:39 执行仍在材料阶段忽略 23 首

### Trace 定位

- 附件 JSONL 共 81 条事件，扫描 24 首，其中 23 首材料就绪，1 首《棉被蒙住的呼吸深度睡眠安神催眠曲》因缺封面被排除。
- 23 首分别在 `directory:materials` 阶段命中 `FANQIE_AUDIO_JOB_PENDING`，每首 `matchingJobCount=1`；没有进入上传表单，`directory:batch-selection.batchSize=0`。
- 本次没有任何 `directory:pending-receipt:auto-*` 事件。说明这次运行没有执行自动核对/释放分支；旧任务仍由主目录上传 broker 的活动 `uploads/*.json` 读取，尚未归档到 `uploads/opening-history/`。Trace 只给歌曲名和计数，没有写账户状态目录或 job 文件名。
- 对照当前源码，自动释放分支在新一轮 `start()` 才执行；此日志属于未带该分支/文件 SHA 兜底的运行版本，或未经过新分支的旧执行路径。不能仅凭该 trace 判断 23 首的官网回执都不存在。

### 本地素材定位

使用用户之前给出的 `G:\AI音乐` 只读搜索，23 首素材的 WAV、TXT、JPG 均可找到，分布在：

- `G:\AI音乐\素素_锤绵绵_纯音乐精心版`：15 首，含用户明确列举的前 5 首。
- `G:\AI音乐\素素_锤七叶_国风技法随机结构`：1 首《鸳鸯》。
- `G:\AI音乐\素素_锤水水_睡眠养生·中医五行版提示词引擎`：3 首。
- `G:\AI音乐\素素_锤睡睡_睡眠养生·中医五行版提示词引擎`：3 首。
- `G:\AI音乐\素素_锤月晚_国风技法版`：1 首《这一出》。

### 当前不能做的操作

- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在。项目规则要求通过该指针确定 production `dataRoot`；trace 未包含物理路径，故不能猜测账户 broker 目录或改写活动回执。
- 未归档任何任务、未启动客户端、未重跑/重传歌曲。需恢复当前 `verified-desktop.json` 后，逐首核对官网回执和 job 范围，再执行安全归档。

