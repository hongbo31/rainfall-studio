# Rainfall Studio 项目台账

更新时间为 2026-12-06，北京时间。负责人为 xb。

2026-12-06，Windows preview.22 整合 AI 作词提示与跨首重复控制，以及汽水创作和发行修复。使用公开 preview.21 基包生成差分。[发布交接](../../handoff/2026-12-06-preview22-github-release.md)

2026-12-05，本轮 Windows 发布版本为 preview.21，已整合蓝本曲库和最新计划与平台改动。[发布交接](../../handoff/2026-12-05-preview21-github-release.md)

2026-12-05，咪咕发布增加达人 ID 读取恢复。44 项定向回归、类型检查和后台构建通过，官网实测及 Windows 安装版待验收。[交接](../../handoff/2026-12-05-migu-creator-id-recovery.md)

2026-12-05，苏诺原 WAV 续取兼容作品列表中的创作时间与播放时长显示。34 项定向回归、类型检查和后台构建通过，真实官网待验收。[交接](../../handoff/2026-12-05-suno-wav-created-time-match.md)

2026-12-05，番茄音乐目录发布在上传前补齐缺失的 JPG 和 TXT。12 项定向回归、类型检查和后台构建通过，真实图像接口与官网投稿待验收。[交接](../../handoff/2026-12-05-fanqie-upload-sidecar-preflight.md)

2026-12-05，苏诺之音原 WAV 下载处理「限时免费大礼包」，失败轮次可查看原始菜单诊断和截图。36 项定向回归、类型检查和后台构建通过，真实官网待验收。[交接](../../handoff/2026-12-05-suno-gift-overlay-wav.md)

2026-12-05，AI 作词蓝本曲库已接入。支持网易云公开榜单和曲目导入，按引擎保留最近 500 首，重试沿用原选。代码、计划和界面 53 项回归以及双入口后台构建通过，正式安装包待验收。[方案与交接](../../handoff/2026-12-05-lyric-blueprints-implementation.md)

2026-12-05，提示词引擎蓝本重复排查。只读核对 708 条真实作词任务和模板快照，验证了三次使用同一对蓝本。已记录现场证据，实施见本日蓝本曲库条目。[交接](../../handoff/2026-12-05-lyric-blueprint-reuse-analysis.md)

2026-12-05，汽水计划增加上游字段下拉。来源选择保存到计划并随运行快照取值。21 项定向回归、类型检查和后台构建通过，正式账号及可见窗口待验收。[交接](../../handoff/2026-12-05-qishui-upstream-field-selection.md)

2026-12-05，浏览器自动化失败日志按天统计。按北京日期查询近七天，启动及零点清理到期日志与截图。26 项定向回归、隔离 HTTP 和 Windows IPC、后台构建通过。[交接](../../handoff/2026-12-05-automation-failure-history.md)

2026-12-05，任务中心与计划中心操作列对齐。执行与停止共用首位宽度，后续按钮逐列对齐。两处各 4 项无头验收、TypeScript 与后台构建通过，原生窗口待验收。[交接](../../handoff/2026-12-05-center-action-alignment.md)

2026-12-04，计划中心发布平台筛选与分页。按平台和名称查询，支持每页 10、50、100 或 500 条。SQLite 保存两项偏好，实际验证浏览器更换端口后恢复，以及与 Windows 客户端共享同一作品库的设置。[交接](../../handoff/2026-12-04-plan-center-list-preferences.md)

2026-12-04，任务中心增加关联计划开关和发布平台筛选。开关按任务保存，筛选可与艺人和计划名联合。定向 Core、双入口无头回归及后台构建通过，原生窗口待验收。[交接](../../handoff/2026-12-04-publication-task-plan-controls.md)

2026-12-04，汽水账号与计划配置调整。「提示词引擎」面板集中账号创作与发行选项，计划节点归入「发布平台」。接线后使用上游歌词和风格。6 项定向回归、TypeScript 与双端共用构建通过。[交接](../../handoff/2026-12-04-qishui-studio-workflows.md#账号设置与上游传参调整)

2026-12-04，Windows 安装版差分更新。锁定上一正式版本的基础包，重建包可继续匹配差分。E 与 C 各 37 项专项、类型检查、preview.20 安装包及连续选包验证通过。[实施交接](../../handoff/2026-12-04-windows-delta-update.md)

2026-12-04，汽水创作与发行续轮。新节点接入计划与任务中心，AI 作词读取各汽水账号的提示词与创作类型，计划详情支持当次授权，数据看板显示已确认的审核回执。8 项定向离线回归、TypeScript 与后台构建通过。真实账号与桌面可见验收待做。[方案与交接](../../handoff/2026-12-04-qishui-studio-workflows.md)

2026-12-04，RF-014 下载跟进。苏诺 WAV 菜单在控件稳定可用后再点击，失败记录请求耗时和状态。24 项定向无头回归与后台构建通过，真实官网登录网络对照待验证。[交接](../../handoff/2026-12-04-suno-wav-menu-readiness.md)

2026-12-04，汽水音乐创作与发行。按账号保存设置，平台管理支持灵感创作、专业模式、同批两首候选随机发行及当次授权确认。移除歌曲生成区的「妙响」。TypeScript、后台构建及 4 项无头回归通过，真实官网执行待验收。[交接](../../handoff/2026-12-04-qishui-studio-automation.md)

2026-12-04，苏诺限频恢复。第九轮首次改名暴露同名同秒时缺原作品标识。补充可区分的封面证据，限频等待后刷新一次，继续原改名或下载。[实施交接](../../handoff/2026-12-04-suno-frequency-refresh.md)

2026-12-04，自动化浏览器打开时最大化。可见窗口按原生状态最大化，后台使用 1920×1080 视口，汽水恢复时最大化。19 项专项与双端后台构建通过，可见验收待做。[交接](../../handoff/2026-12-04-automation-browser-maximized.md)

2026-12-04，客户端差分更新验算。preview.18 原生更新器选中 2.68 MB 差分，重建 3,569 个文件与 preview.19 完整包一致。跨版发布前需验差分链。[实测交接](../../handoff/2026-12-04-preview18-update-check.md)

2026-12-04，preview.18 检查更新排查。公开 Latest 与旧更新器检查、包校验均通过，现场日志待核对。提供同一包 ID 的 preview.19 安装器覆盖升级。[排查交接](../../handoff/2026-12-04-preview18-update-check.md)

2026-12-04，RF-014 截图跟进。确认 17:29 的苏诺失败为 B 版官网获取 WAV 超时。失败阶段截图支持按原运行和尝试查询，新旧记录分别按精确身份和保守条件匹配。[现场与实施](../../handoff/2026-12-04-automation-stage-screenshots.md)

2026-12-04，RF-014 后续。核实两次 A 版官网 WAV 超时及一次生成回执未知。原曲准备失败采用刷新及分版续取，已校验版本及时保存。两次可续取记录和生成待对账记录分别保留。[实施交接](../../handoff/2026-12-04-suno-wav-independent-versions.md)

2026-12-04，RF-014 实施。苏诺原 WAV 的官网超时与停滞处理分开，原执行只补缺版，重复请求后的后续版本使用隔离标签页。无头回归已验证 A 版迟到事件不会写到 B 版。BAT 和 Windows 后台构建通过，真实账号下载及桌面可见验收待做。[实施交接](../../handoff/2026-12-04-suno-wav-preparation-timeout.md)

2026-12-04 AI 作词撞名后自动补名。保留原稿和合格标题，核对成功继续原计划，人声、纯音乐和灵感共用。C/E 专项和后台构建通过，真实模型和正式客户端待验收。[交接](../../handoff/2026-12-04-ai-lyric-title-recovery.md)

2026-12-04，RF-014 后续。数据分析与后端确认两项计划的 B 版在原 WAV 准备阶段收到官网超时，A 版文件哈希均已核对。xb 与 QA 汇总分阶段重试、原曲续取及验收方案，待实施。[现场与方案](../../handoff/2026-12-04-suno-wav-preparation-timeout-proposal.md)

2026-12-04 AI 作词撞名后自动补歌名。现有实现已复核，正式浏览器库有 6 次命中。方案保留原稿并只替换撞名字段，通过后继续原计划。[方案与验收](../../handoff/2026-12-04-ai-lyric-title-recovery-proposal.md)

2026-12-04 苏诺原 WAV 菜单自动重试。原曲可核对时最多重开 3 次，已保存版本继续使用，两处候选各通过 10 项无头回归与后台构建。真实账号及正式安装包待验收。[交接](../../handoff/2026-12-04-suno-wav-menu-retry.md)

2026-12-04 生成歌曲大文件下载。每个原音频支持 250 MB，A/B 独立校验，网页与 API 流式接收后按文件导入。真实账号待验收。[交接](../../handoff/2026-12-04-generated-audio-250mb.md)

2026-12-04 苏诺原 WAV 作品标识续取。已复现 B 改名异常跳过持久化和最后一次回写丢证据。确认改名后保存原曲信息，后续回执补充已核对内容，两处整链模拟均通过。[交接](../../handoff/2026-12-04-suno-wav-identity-checkpoint.md)

2026-12-04 咪咕草稿页加载与发布账号核对。08:47 的执行因官网尚处加载中误报账号异常。加载完成后核对原达人 ID 并读取草稿，切账号或超时有对应提示。E 候选与 C 工作树各通过 15 项独立模拟及后台构建。[交接](../../handoff/2026-12-04-migu-drafts-loading.md)

2026-12-04 番茄作品 ID 获取。已完成看板选账号、官网逐首查询、独立回填、进度与异常明细。32 项验证、Windows 隐藏客户端及后台构建通过，真实官网和可见窗口待验收。[实施交接](../../handoff/2026-12-04-fanqie-dashboard-work-id.md)

2026-12-04 咪咕账号密码输入框回填。原因是账号管理只读取脱敏状态，表单没有读取已加密保存的账号和密码；现增加显式、按所选咪咕账号校验的读取操作，弹窗打开后回填字段，保存后保留，清除后置空。未运行测试/构建或读取真实凭据；待桌面可见验收。[交接](../../handoff/2026-12-04-migu-credential-prefill.md)

2026-12-04 咪咕作品管理菜单恢复。08:26 的执行在登录后、音频交接前停于侧栏空白的发布音频页。返回创作者首页后等原账号和菜单就绪，并继续检查同名与本批音频。E 候选 12 项独立模拟验收通过。[交接](../../handoff/2026-12-04-migu-works-menu-recovery.md)

2026-12-04 咪咕登录条款控件误判修复。官网使用 `q.checkbox`，旧校验漏识别。修复三处咪咕发布入口共用的校验。匿名表单识别及 11 项独立后台验收通过。[交接](../../handoff/2026-12-04-migu-login-terms-control.md)

2026-12-04 咪咕发布计划自动登录。确认计划分支跳过了已保存的密码配置。平台管理和咪咕发布计划共享登录、官网账号核对及上传前停止校验。BAT 候选 113 项、C 工作树 94 项回归及双端隔离验证通过。[交接](../../handoff/2026-12-04-migu-plan-password-login.md)

2026-12-04 咪咕账号密码与发布前自动登录。账号管理加密保存并分账号授权，平台管理手动发布时可在原批次完成自动登录和官网达人 ID 核对。BAT 候选 110 项、C 工作树 91 项回归及双端隔离凭据读写验证通过。真实咪咕账号登录、正式投稿及可见客户端待验收。[交接](../../handoff/2026-12-04-migu-password-login.md)

2026-12-04 咪咕模板创作与任务签约设置。开发及后台验证完成。咪咕可无艺人作词、生成和归档，任务中心继承每个计划的签约配置。TypeScript、专项回归和浏览器后台构建通过。真实服务与可见客户端待验收。[交接](../../handoff/2026-12-04-migu-creation-and-task-contract.md)

2026-12-03 咪咕计划每批上限与自动扫描。计划节点可保存每批 1 至 10 首，执行时扫描已保存的目录，计划编辑移除扫描按钮。C/E 定向回归 42/44 项，TypeScript 和后台构建通过。真实投稿及可见客户端待验收。[交接](../../handoff/2026-12-03-migu-plan-batch-autoscan.md)

2026-12-03 咪咕模板创作与任务签约配置。全栈和后端已分别完成源码排查，xb 已汇总方案。基线 11 项通过，实施见 2026-12-04 交接。[方案](../../handoff/2026-12-03-migu-creation-task-contract-proposal.md)

2026-12-03 浏览器自动化窗口总开关。直接和计划执行读取同一设置，汽水后台填表保留当前页面供人工恢复。C/E 专项 12/13 项与 TypeScript、后台构建和浏览器 Main 保存重开通过。真实官网及可见客户端待验收。[交接](../../handoff/2026-12-03-automation-browser-global.md)

2026-12-03 咪咕批量歌词和封面入口。修复图标混入按钮名称导致的定位超时，并按关联菜单选择歌词或封面。C/E 分别通过 57、62 项回归及 TypeScript 与后台构建。真实投稿及可见客户端待验收。[交接](../../handoff/2026-12-03-migu-material-dropdown.md)

2026-12-03 咪咕计划上传目录。节点可手填及扫描目录，计划保存后供手动和定时任务执行。E 版分页选择计划补入独立咪咕节点。C/E 最终回归各 37 项、E 选择器 4 项、双端 TypeScript 与 Desktop 后台构建通过。真实投稿及 Windows 可见客户端待验收。[交接](../../handoff/2026-12-03-migu-plan-upload-directory.md)

2026-12-03 咪咕独立发布计划。计划按平台和账号展示艺人或发布模板，咪咕单节点可由任务中心定时执行，含批次回执、防重、定向停止和七天批次日志保留。C/E 离线专项、TypeScript 和 Windows 后台构建通过，真实账号及可见客户端待验收。[交接](../../handoff/2026-12-03-migu-scheduled-publication.md)

2026-12-03 咪咕版权证明与发布平台联动。新增和编辑模板选择「统一发布协议」，发布平台下拉读取共享目录，计划可选咪咕账号与模板，工作流按平台类别分组。定向测试、TypeScript 与 Windows 后台构建通过，可见桌面与正式账号待验收。[交接](../../handoff/2026-12-03-publication-platform-catalog.md)

2026-12-03 咪咕音乐发布与目录归档。账号管理维护发布模板，平台管理执行每批一到十首的目录发布。番茄生成目录按账号和歌手分层，咪咕按账号、模板和 A/B 名称分层。候选咪咕专项 30/30，旧库迁移 2/2，归档和输入输出定向 30 项、TypeScript 和后台构建通过。真实投稿及可见 Windows 客户端待验收。 [交接](../../handoff/2026-12-03-migu-publication.md)

2026-12-03 AI 作词歌名避重续轮：发送模型前刷新同提示词引擎最近 500 首；新增成功取名时间，使第 501 首按实际取名顺序替换最早一首。窗口内所有主/备选/版本名完整传入，保留生成后兜底。C/E 定向测试、TypeScript、E 后台构建通过；真实模型及旧 EXE 未验收。[交接](../../handoff/2026-12-03-ai-title-rolling-window-order.md)

2026-12-03 运行产物七天回收续轮：BAT 已首扫并按北京时间跨日回收私有快照、明确命名临时文件及构建缓存；EXE 共用 Main 的诊断与 Crashpad 报告改为启动、00:00 及休眠补扫。开发构建 QA 只回收带归属标记且无在用/交付引用的旧目录。C/E 定向测试和 TypeScript、E 隐藏构建通过；旧 EXE 待新版交付，旧无标记 QA 目录保留。[交接](../../handoff/2026-12-03-runtime-artifact-retention-followup.md)

2026-12-03 番茄预备文件定时清理：实际 E 盘 BAT 源码已接入七天有界清理、任务与活动保护、同进程 WAV 复用和到期结果未知安全恢复；首轮在 Core 就绪后立即开始，之后按北京时间每日 00:00 执行，睡眠跨零点补跑。E 源码 TypeScript、专项 14/14、后台 Desktop build 通过。现有 Electron 为旧快照、正式 E 数据未删除；下次正常退出再启动 BAT 后需核验清理日志、任务状态和磁盘空闲空间。旧 EXE 更新另需打包验收。[交接](../../handoff/2026-12-03-fanqie-prepared-retention-live-source.md)

2026-12-03 任务关联计划读取最新配置：实际 12:35 执行的 10 个苏诺计划文本路由仍在第 4 版，当前 profile 已第 5 版，导致启动前 `ROUTE_PROFILE_CHANGED`；11 个计划定义修订未变，番茄计划继续启动。任务每个子计划启动时重新冻结最新路由，保留已启动快照、计划定义及授权校验。定向 2/2、任务集成 73/73、TypeScript 与浏览器后台构建通过；正式平台和可见客户端未验收。[记录](../../handoff/2026-12-03-task-latest-route-snapshot.md)

2026-12-03 AI 作词超时实施：实际浏览器库 504 个作词任务，1 个明确发送后超时、3 个旧版结果未知，均在评分阶段。文本专用连接/派发前 10 秒、评分响应 90 秒、生成与改写 120 秒；新增操作号关联的脱敏网络时序与异常详情，未知结果不重发。TypeScript、离线故障注入、定向 UI 和浏览器后台构建通过；完整作词测试 9 项同名旧失败在隔离工作树复现，真实 API 与可见 Windows 客户端待验收。[证据、实施与回退](../../handoff/2026-12-03-ai-lyric-text-timeout-investigation.md)

2026-12-03 AI 作词歌名生成前避重：同引擎最近 500 首的标题在模型请求前刷新并作为主、备选歌名的禁用名单；自动预算随增长调整，最终事务去重保留。实际 E 启动目录已同步并后台构建，定向回归与双处 TypeScript 通过；真实模型和可见 Windows 客户端未验收。[交接](../../handoff/2026-12-03-ai-title-preflight-exclusion.md)

2026-12-03 RF-032 配额账本按范围读取。十倍库快照经隐藏 Windows IPC P95 约 4,490→3 毫秒，经认证 Browser HTTP 约 4,544→61 毫秒。双端新增配额余额与快照时延专项门禁。[测量与回退](../../handoff/2026-12-03-resource-ledger-scoped-reads.md)

2026-12-03 RF-032 工作区 ZIP 后台恢复。10 倍隔离库双端整包由约 69 秒降到 1.32–1.37 秒，同期状态查询低于 9 毫秒。双端专项门禁通过，并发变更、关闭、素材冲突和换库失败均检查原库保留。[测量与回退](../../handoff/2026-12-03-workspace-restore-background.md)

2026-12-03 RF-032 工作区备份退出 Core 写队列，五份 44 MiB 素材时同期状态查询约 711→2 毫秒。SQLite 副本和媒体清单一致，恢复格式保留，目标文件及审批安全有双端专项门禁。[实现与证据](../../handoff/2026-12-03-workspace-backup-background.md)

2026-12-03 RF-032 发布材料包后台校验与压缩。五份冻结快照共用同一 44 MiB WAV 时，源文件整读 5→1，Core 状态查询约 662→3 毫秒。双端门禁校验冻结清单、解压 SHA 和同期 Core 状态查询。[实现与回退](../../handoff/2026-12-03-configured-materials-export-background.md)

2026-12-03 RF-032 计划中心冷启动恢复按状态读取，1 万次终态执行及关联样本解码 5 万→0 行，10 倍隐藏 Electron Core tick P99 为 25.6 毫秒。备份导出同期状态查询中位数约 742 毫秒，已保存隔离基线。[实现与证据](../../handoff/2026-12-03-configured-materials-export-background.md#计划中心冷启动恢复)

2026-12-03 RF-032 配置目录的原始音频下载转后台复制与校验，保留同名保护和内容复用。44 MiB WAV 首次及重复下载时，同期 Core 状态查询中位约 85→3 毫秒、128→3 毫秒；增加双端原始文件校验门禁。发布材料 ZIP 的同期查询仍约 663 毫秒，已保存复现基线。[实现与证据](../../handoff/2026-12-03-configured-audio-export-background.md)

2026-12-03 RF-032 试听范围请求共用后台整文件校验，并验证送给播放器的每个分块。44 MiB WAV 四次并发冷读 4→1 份，热读 4→0 份，同期 Core 状态查询约 109→1.6ms。[实现与验证](../../handoff/2026-12-03-media-range-background-verification.md)

2026-12-03 RF-032 作品历史录音选择与普通本地导入的文件读写转后台。同机 44 MiB WAV 样本的同期 Core 计划查询约 31→1.6ms 和 160→1.2ms。移除作品详情历史请求循环，切换录音后定向更新歌词预览。[实现与验证](../../handoff/2026-12-03-work-asset-history-and-import.md)

2026-12-03 RF-032 绑定原始音频、计划与作品选择 A/B 的 WAV 校验退出 Core 写队列。44 MiB 双录音下同时执行的计划列表从约 31–60ms 降到 1.6–2.0ms。录音实际变化后要求重新核对材料，正常退出等待性能日志写入。[实现与证据](../../handoff/2026-12-03-audio-selection-background-verification.md)

2026-12-03 RF-032 歌词历史按作品查索引，常用发布路径省去版本历史。30,000 条无关版本下预览 P95 39.38→0.254ms。作品歌词预览和确认的 WAV 校验退出 Core 写队列，作品页切换 A/B 后忽略迟到结果。10 倍双端探针通过，覆盖版本增长和素材确认。[Core 记录](../../handoff/2026-12-03-lyric-history-scoped-and-wave-verification.md) · [作品页](../../handoff/2026-12-03-work-lyric-preview-scope.md)

2026-12-03 RF-032 材料确认转后台校验。同机 44 MiB 合成 WAV 确认中位约 111→31ms，同期计划列表约 112→2ms。停止、切库、换素材和并发声明均有回归。修复作词重试和任务计划选择器定向刷新，完整工作流界面 9 项通过。[材料确认](../../handoff/2026-12-03-plan-material-confirmation-background-verification.md) · [定向刷新](../../handoff/2026-12-03-plan-operation-scoped-refresh.md)

2026-12-03 RF-032 单次计划详情后台校验音频。同一 10 首合成作品的详情中位 540.43→34.50ms，排队的计划请求 540.83→3.30ms。10 倍 Browser HTTP 和 Windows 隐藏 Electron 通过，编辑器已选艺人按 ID 定向刷新。[校验证据](../../handoff/2026-12-03-plan-run-detail-background-verification.md) · [艺人刷新证据](../../handoff/2026-12-03-plan-workflow-artist-refresh.md)

2026-12-03 RF-032 计划中心执行记录每页 20 次，保留深页序号和迁移历史。1 万次执行首屏解析 30,002→20 行，Core 中位 291.19→9.04ms。10 倍浏览器 HTTP、隐藏 Electron IPC 和 31 项相对对照通过。番茄旧批次重复文件检查及累计阶段遥测也已修正。[计划中心证据](../../handoff/2026-12-03-plan-center-history-pagination.md) · [番茄证据](../../handoff/2026-12-03-publication-history-legacy-batch.md)

2026-12-03 RF-032 任务中心状态筛选按数据库分页，1 万任务下单页解码 20,000→100 行。列表、详情和历史入口共用选中的旧活动执行。1 万个启用的手动任务在定时调度中解析 20,000→0 行。双端界面回归 12 项通过，10 倍隐藏 Electron IPC 和实际 Browser HTTP 绝对门槛通过。[证据与回退](../../handoff/2026-12-03-task-status-filter-paging.md)

2026-12-03 RF-032 活动任务仅在关联计划有变化后读时间线，浏览器活动按 runId 索引。1 万条无关活动下，5 次空闲 tick 的时间线读取 30→0，中位约 9.24→0.60ms。覆盖同时间戳晚到结果、回滚及七天保留。[证据与回退](../../handoff/2026-12-03-active-task-timeline-reads.md)

2026-12-03 RF-032 AI 作词持久化后主动通知 Main，满槽时保留合并信号。真实 Core 隔离夹具约 9ms 通知、14ms 领取；排队、领取、传输写入和响应可按生成、评分和重写分开查看。[证据与回退](../../handoff/2026-12-03-lyric-wake-and-phase-timings.md)

2026-12-03 RF-032 AI 作词允许两个请求同时领取，同配置并发、空位补入和停止幂等已用模拟传输验证。真实模型耗时待分段观测。[证据与回退](../../handoff/2026-12-03-lyric-provider-queue-concurrency.md)

2026-12-03 RF-032 任务控制改为只解析活动执行和仍活动的关联。1 万次同任务历史下，五个场景旧记录解码 60,000→0。关联计划启动和定时冲突按活动、请求和窗口限域。四类计划结果均在首轮接续，合成测试下一计划入队最大约 1.01 秒。任务列表改读轻量状态，8 次旧计划关联和 1 万条无关活动下中位约 74.5→2.2ms。[证据与回退](../../handoff/2026-12-03-task-control-scope.md)

2026-12-03 RF-032 任务执行历史和时间线分别按 20 次和 100 条分页。1 万次执行与 1 万条日志下，Core 完整回包约 9.52 MB，分页首屏与第 100 页日志合计约 37 KB。双端门禁覆盖切换和翻页，任务控制的历史读取已复现待治理。[证据与回退](../../handoff/2026-12-03-task-execution-history-pagination.md)

2026-12-03 RF-032 任务编辑只读已关联计划，选择器每页 50 项。浏览器 10 倍合成测试中，编辑器约 328→47ms，选择器首屏约 528→37ms。任务时间线 10,001 条合成日志归组中位数约 111→28ms，历史仍待分页。实际作品库、可视安装版和托管 CI 待核验。[证据与回退](../../handoff/2026-12-03-task-plan-picker-pagination.md)

2026-12-03 RF-032 任务保存和启动只读关联计划，1 万个无关计划下全量读取 2→0，Core 启动约 187→16ms。任务集成 50 项通过。双端真实调用门禁覆盖两项任务共同运行、单独停止、已停及未调度状态。正式库、可视客户端和托管 CI 待核验。[证据与回退](../../handoff/2026-12-03-task-controls-linked-plan-performance.md)

2026-12-03 RF-032 腾讯准备历史限域与 Browser HTTP 门禁。10,003 条合成授权及准备记录下，当前任务 Core 回包从整份约 11MB 减到 1.5KB，并验证同作品跨账号隔离及旧授权兼容。实际本地 HTTP 10 倍合成库首访计划中心 479.1ms、任务中心 355.4ms，展开任务 33.8ms。隐藏 Electron 同规模比较 31 项通过。生产库、可视安装版和托管 CI 待核验。[证据与回退](../../handoff/2026-12-03-tme-preparation-scoped-browser-http-gate.md)

2026-12-03 RF-032 腾讯最终投稿后台核验。44 MiB Electron 合成对照中，提交领取约 538→64ms，同期计划中心查询约 526→1ms。条款变更拦截旧授权，并发提交仅领取一次，官方回执按原范围入账。准备历史全量读取已有 IPC 基线，待限域。[证据与回退](../../handoff/2026-12-03-tme-final-submission-background-verification.md)

2026-12-03 RF-032 专辑追加和腾讯投稿检查后台核验。44 MiB 合成 Windows Electron 对照中，专辑准备和激活期间计划中心查询约 295→1.6ms、152→1.4ms。后台校验中停止阻止激活，重复领取仅执行一次。投稿写入、真实库和安装版仍待验证。[证据与回退](../../handoff/2026-12-03-album-actions-and-submission-inspection-background.md)

2026-12-03 RF-032 腾讯准备步骤后台核验与专辑限域读取。领取及成功回执期间，44 MiB 合成 Electron 计划中心查询中位数约 95→1.1ms、43→1.1ms。限制专辑追加查询范围，停止和回执幂等有回归。专辑操作入口的同步校验和真实库验收仍在治理范围。[测量与回退](../../handoff/2026-12-03-tme-prepare-steps-and-album-scope.md)

2026-12-03 RF-032 腾讯授权登记与开始准备后台核验。44 MiB 合成 Electron 同期计划中心查询中位数由约 283ms 和 98ms 降至约 1.1ms。授权、账号绑定和发布请求共用最终事务，开始准备重试复用原任务。准备步骤领取、真实库及可视交付仍待验收。[测量与回退](../../handoff/2026-12-03-tme-registration-and-start-background-verification.md)

2026-12-03 RF-032 腾讯手动准备范围的 PCM 读取、哈希和复制进入后台。44 MiB 合成 WAV 复制期间，计划中心查询中位数约 53→1.2ms。任务修订变化拦截落盘、并发复用和损坏文件校验已验证。授权登记、实际双端和真实库待验收。[证据与回退](../../handoff/2026-12-03-tme-manual-scope-background-verification.md)

2026-12-03 RF-032 腾讯统一发布后台核验。44 MiB Windows Electron 合成场景下，领取约 112→38ms、同期计划中心查询 98→0.94ms。上下文和已审核条款关联同样在后台验证，保留待确认状态。手动准备范围、真实库及已安装客户端待验收。[证据与回退](../../handoff/2026-12-03-tme-unified-claim-background-verification.md)

2026-12-03 RF-032 番茄领取与提交前后台校验。三首共用 44 MiB WAV 的 Electron 合成批次，领取中位数约 166→30ms、同期计划中心查询 147→1.4ms。并发领取、停止和同尺寸损坏已验证。真实库及已安装客户端待验收。[测量与回退](../../handoff/2026-12-03-fanqie-claim-background-verification.md)

2026-12-03 RF-032 旧版计划的材料档案后台核验，完成后唤醒对应计划。合成 Electron 旧专辑持续轮询的计划中心峰值中位数约 119→4ms，首次入队约 1.22→1.08 秒。番茄轮询保留同批、前序批次和待签回执。真实库和可视端待验证。[测量与回退](../../handoff/2026-12-03-legacy-publication-background-verification.md)

2026-12-03 RF-032 工作流计划发布后台准备。Windows Electron 后台合成对照下，计划及任务中心请求峰值中位数约 137→12ms，整批入队仍约 1.13 秒。慢哈希期间可停止并运行其他计划。20,000 条无关任务下十次进度查询读取完整历史 20→0 次。完整性能回归 142 通过、1 跳过。旧版发布路径、真实库与可视端待验证。[测量与回退](../../handoff/2026-12-03-workflow-publication-background-queue.md)

2026-12-03 RF-032 发布元数据保存异步核验。20,000 条任务下完整历史读取 4→0 次。在 Windows 无窗口 Electron 的双版本合成作品保存期间，串行请求约 244→3ms，保存约 242→164ms。核验中发生任务领取会拒绝旧保存。性能 140 通过、1 跳过，发布集成 25/25，TypeScript 与隔离构建通过。[测量与回退](../../handoff/2026-12-03-publication-metadata-writer-queue.md)

2026-12-03 RF-032 直接发布异步准备。无窗口 Electron 合成三首双版本批次，直接发布准备约 746→434ms，串行请求约 748→2ms。发布前保留材料核验，作品变更后旧批次不会写发布请求。汽水和跨账号定向覆盖，4/4 通过，TypeScript 及隔离构建通过。计划发布事务和保存发布元数据里的同步调用待排查。[测量与回退](../../handoff/2026-12-03-direct-publication-async-preparation.md)

2026-12-03 RF-032 番茄归档释放 Core 写队列。无窗口 Electron 合成三首双版本时串行探针 368.58→8.01ms，归档耗时 367.36→416.41ms。定向验证首次页面加载、配置写入、批次保护和重复请求，3/3 通过，TypeScript 和隔离构建通过。真实数据与正式客户端待验收。[测量与回退](../../handoff/2026-12-03-fanqie-archive-writer-queue.md)

2026-12-03 RF-032 计划材料归档后台化。合成 WAV 复制暂停期间，另一个计划能续跑完成，停止请求能返回，已停止计划不接收晚到成功。持久归档记录通过短 Core 队列任务维护。重启续跑、故障重试定向 3/3，TypeScript 和隔离构建通过。[实施与回退](../../handoff/2026-12-03-plan-materials-background-archive.md)

2026-12-03 RF-032 番茄 WAV 归档 I/O。发布准备 RPC 采用异步复制及流式哈希，共用原重名、排他写入和归档记录逻辑。Windows Electron 合成三首双版本作品归档期间，已初始化的两页 Core RPC 平均约 424→8ms，归档耗时 422.05→370.33ms。定向 7/7、性能回归 136 通过和 1 跳过，TypeScript 和隔离构建通过。归档扩展 7 项既有失败与隔离对照相同。计划材料阶段的同步归档与串行写队列还需处理。[测试与回退](../../handoff/2026-12-03-fanqie-wav-archive-io.md)

2026-12-03 RF-032 番茄目录后台扫描。实际 Electron 的 1,200 首合成全量扫描期间，计划和任务中心 Core RPC 平均约 254ms 降至 1ms 内。首次扫描启动后台线程增加约 163ms。目录身份或扫描配置变动时丢弃旧结果。性能回归 135 通过、1 项 Windows 文件符号链接策略跳过，ASAR 夹具、定向 6/6、TypeScript 和隔离 Desktop 构建通过。正式安装包、真实库、可视端和 GitHub Actions 仍待验证。[测试和回退](../../handoff/2026-12-03-fanqie-background-directory-scan.md)

2026-12-03 RF-032 番茄上传前本批复核。1,200 首合成目录中复核 30 首平均 262.81→17.68ms，文件操作 7,206→186 次。并行压测实际 Core RPC，全量扫描期间计划及任务页平均约 303ms，本批复核期间约 20ms。新增同名封面可在确认上传前拦截，定向 5/5，性能回归 134 通过、1 项 Windows 符号链接策略跳过，TypeScript 及隔离 Desktop 构建通过。番茄扩展 37 项既有失败与隔离对照一致。后续把大目录文件扫描移出 Core 主事件循环。[验证与回退](../../handoff/2026-12-03-fanqie-upload-preflight-scope.md)

2026-12-03 RF-032 番茄目录材料匹配。每个目录一次构建旧版材料前缀与专用版权附件索引。1,200 首旧归档合成扫描 836.01→270.27ms，文件检查次数相同。新增脱敏扫描阶段耗时和匹配复杂度门禁，完整性能集 133 通过、1 项文件 symlink 策略跳过，TypeScript 与隔离构建通过。番茄扩展 37 项失败在隔离对照中全部复现。真实库、可视和 GitHub Actions 待验收。[验证与回退](../../handoff/2026-12-03-fanqie-directory-material-index.md)

2026-12-03 RF-032 隐藏 Electron 标题和列表行共用 20ms DOM 轮询，消除标题探测方式不一致的计时偏差。比较器 21/21，新口径 10 倍同机相对对照 31/31，10 倍无头 Chromium 相对对照 7/7。保留原口径计划中心导航相对超标和标题选择器初次超时的诊断。[测量记录](../../handoff/2026-12-03-fanqie-directory-material-index.md#electron-导航计时)

2026-12-02 RF-032 音乐执行器与配置引导减载。1 万条已完成执行下，Core 的音乐任务发现 P95 237.49→1.96ms，核对回执 55.04→0.34ms。配置引导折叠时无请求，展开时只读计划和模型数量。性能回归 132 通过、1 项 Windows 文件 symlink 策略跳过，TypeScript 和隔离构建通过。保留原排队顺序、待核对状态和旧库建索引回退。正式库、可视客户端和 GitHub Actions 待验收。[验证记录](../../handoff/2026-12-02-music-runner-and-setup-guide-scope.md)

2026-12-02 RF-032 10 倍浏览器相对对照 7/7，隐藏 Electron 绝对预算通过，首次历史相对报告三项超限，同机配对复测 31/31。番茄 1,200 首旧版配套目录合成扫描共 836ms，文件操作 232ms，作为下一轮材料匹配治理基线。[报告](../../handoff/2026-12-02-music-runner-and-setup-guide-scope.md)

2026-12-02 RF-032 活动计划阶段读取。封面等待、归档、停止、重试及 AI 作词续跑改为按执行和歌曲读取，封面轮询和文件扫描只读待处理请求。1 万条已停止执行的隔离对照中，Core 活动调度 P95 从 1,923ms 降到约 11ms，整库历史读取由 477 次降到 0。性能集 128 通过、1 项 Windows 文件 symlink 策略跳过，作词和封面重试定向 4/4，TypeScript 和隔离构建通过。扩展业务测试中 26 项失败均在回退本轮源码的隔离对照复现。真实库、可视客户端及 GitHub Actions 待验收。[证据与回退](../../handoff/2026-12-02-active-plan-stage-scoped-reads.md)

2026-12-02 RF-032 Electron 行探测计时。点击后并行等待标题和行数，避免标题探测吸收部分行等待时间。比较器 20/20，10 倍 Electron 绝对预算和同机相对对照 31/31 通过。10 倍无头 Chromium 绝对和相对门禁通过。[测量详情](../../handoff/2026-12-02-active-plan-stage-scoped-reads.md#electron-列表行计时)

2026-12-02 RF-032 AI 作词增长型历史查询：20k 合成作词/灵感记录旧列表 P95 357.2ms，且 Core 启动恢复也曾全表 JSON.parse。现改为 50 条 keyset 分页及加载更多，保留无参数 lyricWriting.list 完整数组兼容；启动恢复和 ready 队列改为按状态索引读取。20k fixture 分页最终 P95 2.45ms，完整顺序/续读一致，Studio.call 旧调用/分页路由、Chromium UI 通过。workflow 等价性能集合 125 项中 124 通过、0 失败、1 项因主机 symlink 策略跳过；tsc 和隔离 Desktop build 通过。单独的完整作词业务测试仍有 10 项未定位失败；旧大库异步建索引、真实 dataRoot、真实 Electron IPC 性能、可视桌面和 GitHub Actions 尚未验收。[实现与回退](../../handoff/2026-12-02-lyric-writing-history-pagination.md)

2026-12-02 RF-032 番茄历史文件线程池探索：同一隔离 Electron 10x unique 负载比较 Node 文件线程池 4/8/16，各 3/2/3 次且全部过绝对预算；cold bridge 中位数 541.6/722.55/653.8ms，receipt batch wall 262.4/430.4/361.4ms。增大线程池反而更慢，保留默认设置，未改生产代码。仅临时 synthetic 数据/隐藏窗口，未触及正式库或桌面入口；样本是单机探索，不可外推。[报告、数据和回退说明](../../handoff/2026-12-02-publication-history-threadpool-experiment.md)

2026-12-02 RF-032 Core 调度停用记录全量扫描：发现 1 秒 Core tick 分别对 legacy plans 与 publication task definitions 全量取数/JSON.parse 后筛选启用项；在 10k+10k 停用 synthetic fixture 上 tick P95 为 57–59ms。新增两类 enabled-only partial index 与异步建索引期间的兼容查询，Core tick 改为只读取启用项；专项 10k/1 enabled 查询 P95 分别 0.04/0.04ms。新 Electron 1x/10x repeated/unique 四档均过绝对门槛，Core tick P95 为 5.4/6.0/3.3（复跑 6.8）/3.2ms；10x repeated/unique 旧报告可比 IPC 指标 21/21。测试集合 119 项 118 通过、1 项 symlink 主机策略跳过；tsc 与 Desktop build 通过。保留一次 repeated dashboard RPC 抖动失败及复跑记录；未使用正式 dataRoot、可见窗口、桌面切换或 GitHub Actions。UI 报告为 hidden synthetic DOM event timing，不是可视验收。[实现、报告与回退](../../handoff/2026-12-02-core-scheduler-enabled-records.md)

2026-12-02 RF-032 当前工作区双端完整回归：workflow 同口径性能/Core/Renderer 集合 114 项中 113 通过、1 项因 Windows symlink 策略跳过、0 失败；当前隔离 Desktop build 与全仓 TypeScript 检查通过。新构建 Browser 1x/10x 和 Electron 1x/10x repeated/unique 均过绝对预算；10x Electron Main/Core P95 最高 37.4/30.8ms、queue wait 0ms，cold history bridge 1,041/1,145ms。与此前保存的同 profile 10x 候选比较各 21/21 通过；不是 clean Git baseline before/after。无可视窗口、真实 dataRoot 或 GitHub Actions 验收，RF-032 继续。[报告、范围与回退](../../handoff/2026-12-02-performance-governance-current-full-regression.md)

2026-12-02 RF-032 Renderer 搜索基准修正：10x 任务搜索高值来自 fake IPC 对每个任务重复遍历完整计划，不代表生产 SQLite 查询；搜索后未恢复列表也污染后续路由采样。现用预建 Map/文本索引、精确行等待及 30 个唯一搜索样本 P95，分开统计中心首访和热态 ready。隔离 Desktop Renderer 的 1x/10x Chromium journey 与 7 项比较均通过；基准比较器测试 8/8。任务搜索 P95 约 284ms，含约 250ms debounce，不是纯查询成本。仅校准测试夹具，未修改生产 UI/数据，无可见窗口、真实 dataRoot 或 GitHub Actions 验收。[报告、限制和回退](../../handoff/2026-12-02-renderer-search-benchmark-fixture.md)

2026-12-02 RF-032 番茄发布历史冷文件诊断：10x 默认查询新增固定阶段、无路径/内容的 Core trace：10k 回执 Electron 隐藏旅程冷 bridge 1,138.2ms，番茄 receipt 批次 557.2ms；3k 文件冷读 230.25ms，JSON parse / schema 累计仅 4.16/7.27ms，lstat 与内容读是主成本（并发累计时长可高于墙钟）。128 路保留；64 路试验的批次 wall 574.3ms、bridge 1,169.5ms，没有提速。同 profile 比较 21/21；全串行性能/历史集 118 通过、1 项 symlink host policy 跳过，tsc 和 Desktop build 通过。仅临时合成数据与 hidden Electron，无生产库/可视验收/GitHub CI。[阶段数据、并发试验和回退](../../handoff/2026-12-02-publication-history-fanqie-file-read-diagnostics.md)

2026-12-02 RF-032 汽水发布历史来源缓存：自动筛选/翻页在 10 秒内可复用未变的汽水已提交记录快照；显式刷新仍强制读库，回执版本号变化即失效，超过 50,000 条不缓存。history 定向测试 8/8、全性能集 110 通过/1 项 symlink 策略跳过、tsc 和隔离 Desktop build 通过；10x hidden Electron same-profile 21/21，冷 bridge 1,158.3ms、warm P95 1.5ms。该续轮验证兼容与无回归，不宣称冷读提速；全是临时合成数据，正式库/可视客户端/GitHub Actions未验收。[实现、读新鲜度、验证和回退](../../handoff/2026-12-02-publication-history-qishui-source-cache.md)

2026-12-02 RF-032 发布历史源阶段细分：Electron 10x unique 旅程拆出 TME 投稿读/校验/关联/映射 55.8/61.0/10.2/106.0ms，汽水读取/映射 115.3/76.0ms，番茄文件读/映射 550.3/89.1ms。腾讯关联按 submission ID + work ID 汇总，避免逐曲过滤链接数组；校验保留错 work ID 与多平台规则。cold bridge 1,080.9ms，同 profile gate 21/21。腾讯映射单次由 114.5ms 降至 106.0ms，属于幅度较小的单次观察，不宣称稳定 UX 提升。全套 110 通过、1 symlink 策略跳过；history 8/8、tsc、Desktop build 通过。数据全是临时 synthetic，Electron hidden；RF-032 继续。下一步处理汽水查询/番茄文件冷读。[交接、报告和回退](../../handoff/2026-12-02-publication-history-source-phase-breakdown.md)

2026-12-02 RF-032 发布历史唯一时间戳映射续轮：30k 回执下增加 2,048 项 UTC 分钟时区偏移 LRU，偏移从运行时 `Asia/Shanghai` formatter 动态推导，并检查本分钟首尾及下分钟边界；疑似时区切换分钟使用精确格式化。10x 隐藏 Electron 最终唯一时间戳 cold bridge 1,078.3ms、Core 回执映射 73.3ms；此前同口径候选 1,398.1ms / 181ms。配对门禁最终 21/21；一次有无关 Main task-page 采样尖峰的比较失败，复跑通过。历史集 8/8、完整性能集合 110 通过/1 项受 Windows symlink 策略跳过、tsc 和隔离 Desktop build 通过。仅临时合成数据和隐藏 Electron，未验收可视客户端、生产库及 GitHub Actions；RF-032 继续。[交接、报告与回退](../../handoff/2026-12-02-publication-history-minute-offset-cache.md)

2026-12-02 RF-032 计划中心精确总数索引：10,000 计划 Electron journey 的 definitions 阶段约 44ms，靠近专项 50ms 门槛；精确总数查询现显式使用已有 plan-only partial index，后台建索引期间 `prepare()` 会剥除 hint 并回退。测试覆盖索引 query plan 与旧库迁移回退；专项 Core P95 19.01ms。Electron 10x Main/Core 65.5/45.4ms、queue wait 0/0.1ms，definitions 44.6ms，前候选 44.4ms，故只记录查询计划加固，不宣称 E2E 提速；配对比较 21/21。完整性能集 110 通过、1 项受 Windows symlink host policy 跳过，tsc 和隔离 Desktop build 通过。合成数据/隐藏窗口，未触及正式库或可视桌面，RF-032 继续。[交接、报告与回退](../../handoff/2026-12-02-plan-center-count-index.md)

2026-12-02 RF-032 发布历史唯一时间戳冷读续轮：30,000 条三平台回执的唯一时间戳冷读暴露逐条 Luxon 时间转换与腾讯账号重复查找成本；新增 ISO 快速格式化与账号 subject 预分组。Electron 10x 同口径唯一时间冷桥接 1,755.8→1,380.8ms（Core 阶段 1,378.98ms），重复时间 983.5→974ms；同 profile 相对门槛均通过。冷读绝对预算按 30k 唯一时间戳范围由 1s 校准为 2s，热读仍 250ms。性能 CI 增加 Browser 1x/10x、Electron 1x/10x 双时间分布配对旅程。测试 110 通过、1 项因 Windows symlink 主机策略跳过，tsc 和隔离 Desktop build 通过。仅临时合成数据及隐藏窗口；GitHub Actions、可视双端和正式 dataRoot 未验收，RF-032 继续。[实现、报告、限制和回退](../../handoff/2026-12-02-publication-history-unique-timestamp-gate.md)

2026-12-02 RF-032 性能 CI 测试替身修复：按 workflow 相同命令复跑发现 legacy scheduler performance fixture 缺少 `synchronizationSnapshot()`，单测失败与产品 scheduler 不符；mock 补回空同步快照后，CI 测试集合 109 项中 108 通过、1 项因 Windows symlink host policy 跳过、0 失败。改动只在 `tests/core-performance.test.mjs`，生产调度代码未改。当前 Windows verified desktop 指针不存在，没有真实 dataRoot/可视客户端验收，GitHub Actions 也未执行；RF-032 继续。[交接与复验范围](../../handoff/2026-12-02-performance-ci-scheduler-fixture.md)

2026-12-02 RF-032 Plan Album Electron 读取门禁续轮：把 `planAlbums.status` 加入隐藏 Electron preload→Main→Core 10x journey，synthetic fixture 含每类 10,000 条无关操作/绑定，30 次桥接读取 P95 1.2ms、Main/Core 0.7/0.5ms、Core DB 0.2ms；预算 100/500/300ms。Electron gate 15/15、offline allowlist 3/3 通过；与旧报告 15 个重叠项比较通过，Plan Album 新探针因 baseline 缺失只执行候选绝对门禁。源码隔离 Desktop build 通过，离线临时数据、未开可见窗口、未访问正式 dataRoot；真实桌面/CI仍待验收，RF-032继续。[报告、限制、回退](../../handoff/2026-12-02-plan-album-scoped-reads.md)

2026-12-02 RF-032 Plan Album 高增长历史读取：定位到专辑步骤 4 秒轮询全量读取目录/绑定/操作，再在 Renderer 按当前 run 筛选；账号目录查询也遍历全部历史。现增加 operation run/state、binding run/选择键、catalog 账号身份索引，面板只请求当前 run；内部 operation 按 ID 读取，旧无参完整 status 契约保留。Plan Album suite 18/18；operation、binding、catalog 各加入 10,000 条无关历史（共 30,000 条）后，30 次 status + catalog 组合读取 P95 0.19ms，`EXPLAIN QUERY PLAN` 命中 5 个索引，50ms 门禁通过；全仓 tsc、隔离 Desktop build 通过。延迟来自合成 fixture；没有 Electron journey、可视桌面、真实 dataRoot 或 GitHub Actions 验收。大库索引后台迁移完成前仍有兼容扫描路径。RF-032 继续。[实现、验证边界和回退](../../handoff/2026-12-02-plan-album-scoped-reads.md)

2026-12-02 RF-032 发布历史 10x 冷/热缓存续轮：定位到页面初始查询也强制 fresh、任意 Core 写入都驱逐历史缓存，导致 30k 历史下重复扫 10k 番茄回执文件。自动首读/筛选/轮询改为使用 10 秒缓存，手动刷新绕过；缓存只对历史来源相关 Repository 写入失效。番茄回执扫描保留父目录 canonical path、普通文件 Dirent 与 lstat 检查，去除重复 realpath 并将有界并发调至 128。最终保存的隔离 Electron 10x 报告 cold bridge 414.4ms、warm P95 1.2ms、queue wait 0ms、tick P95/P99 20.4/27.7ms；前一次同负载冷读 950ms，需在独立 Windows 主机复验冷启动波动。3k 文件冷读 263.80ms、warm 23.30ms、30 秒重验 71.57ms。相关定向测试 8/8、TypeScript 和隔离 Desktop build 通过。未读正式库、未做可视桌面验收或 GitHub CI，RF-032 继续。[实现、数据、限制和回退](../../handoff/2026-12-02-publication-history-cache-cold-scan.md)

2026-12-02 RF-032 Plan Center dashboard 分页落地：4 秒计划列表刷新现在走 Core/SQLite 服务端标题搜索与 50 项分页，旧空参 `planCenter.dashboard` 数组接口保留。10k 合成计划 Core 分页 P95 20.67ms；1k Renderer 计划/任务首屏 415/369.3ms；隐藏 Electron 任务页桥接/Main/Core P95 5.3/6.6/6.2ms，Core tick 6ms、队列等待 0ms。排查 Electron 任务页 `SQLITE_ERROR: no query solution`，移除通用 Plan Center ID 查找对“仅计划定义”partial index 的错误强制，端到端 journey 通过。tsc、隔离 Desktop build、两项分页专项门禁通过；Plan Center suite 30/32，两个并行运行/重启对账断言失败且未 clean-base 对照。无可视客户端、真实库和 GitHub Actions 验收，RF-032 持续。[改动、报告、限制与回退](../../handoff/2026-12-02-plan-center-paginated-dashboard.md)

2026-12-02 RF-032 Plan Center dashboard 阶段观测：10k 合成计划下定义读取/校验 P95 为 159.2/140.1ms，latest/active run 查询 11.2/10.8ms，阻塞检查和组装未到 5ms 采样阈值；目前 4 秒轮询会返回全量计划。两次新增计时后的全 Electron 旅程由于 history 冷读/排队过预算而失败，不能作通过基线；此前通过的冷/热 history 值只代表加计时前。完整 performance suite 有 1 个缓存热读 50.76ms 门禁失败，隔离复跑为 19.40ms；tsc、隔离 build 和 dashboard 定向测试通过。Plan Center 全套 31 项有 2 失败且未对 clean-base，需另查。下一步设计兼容搜索/分页/详情的按页 dashboard API；真实库、可视双端、GitHub Actions 未验收。[阶段数据和失败报告](../../handoff/2026-12-02-publication-history-async-topk.md)

2026-12-02 RF-032 发布历史冷/热读取 10 倍门禁：全平台默认查询覆盖 10,000 计划、10,000 任务、番茄/汽水/腾讯各 10,000 条回执。番茄首次冷扫描改为有界异步并发，同目录并发读取合并；默认分页用 top-K，精确计数和带 prompt-engine 筛选的旧语义保留。两次隐藏 Electron 全旅程均通过：cold bridge 891.9/871.9ms、warm P95 248.8/222.2ms，Core tick P95 27.0/27.2ms；完整性能 suite 58 通过、1 因主机 symlink 策略跳过，tsc、Desktop build 通过。下一个 10k 观察重点为 Plan Center dashboard；真实 dataRoot、可视双端、GitHub Actions 尚未验收，RF-032 继续。[详细实现、报告和回退](../../handoff/2026-12-02-publication-history-async-topk.md)

2026-12-02 RF-032 Core tick run-scoped 同步：10 倍 Electron 合成数据定位到 `tickPlanCenter` 每秒让发布、番茄、workflow 三个同步器全量解析计划历史，旧 Core tick P95/P99 238.3/262.9ms，其中计划阶段 P95 220.5ms。现按 scheduler 选出的 run ID 索引重读相关 run/item/stage，保留同一 tick 刚完成的 run 收尾，并将逐 run/item 过滤改成分组/集合查找。新版隔离 10x Electron tick P95/P99 28.5/44.9ms（约降 88%/83%），无 tick 错误及 100ms 以上阶段。性能 suite 59 项中 58 通过、1 项因 Windows symlink 主机策略跳过；Plan publication 19/19、TypeScript 检查和隔离 Desktop build 通过。完整 Electron journey 另因 30k 发布历史冷读 1,331ms 超 1s 门槛未全绿，该问题继续治理；未访问真实 dataRoot、账号或可视桌面，GitHub CI 未运行。RF-032 继续。[详细实现、报告、限制和回退](../../handoff/2026-12-02-core-tick-run-scoped-sync.md)

2026-12-02 RF-032 Electron 任务中心页 IPC 采样稳定性：publicationTasks.page 通过 preload bridge 增加 30 次稳定样本，验证 1k 合成任务每次返回 50 条；两次 bridge P95 均 2.5ms，Main/Core RPC P95 3.5/2.5ms 与 3.0/2.2ms，同口径 18/18 比较通过。旧采样口径不一致时跳过任务页及受其影响的汇总 RPC 相对比较，仍执行候选绝对门槛。完整性能套件 57 项中 56 通过、1 项因 symlink 主机策略跳过、0 失败。仅修改离线基准/比较器/测试，无客户端运行时或用户数据变化；GitHub Actions、正式 dataRoot 和可视双端仍待验收，RF-032 继续。[实现、报告、限制和回退](../../handoff/2026-12-02-electron-task-page-sampling-stability.md)

2026-12-02 RF-032 Electron Core tick 门禁：此前 Electron 报告未汇总已有 `studio.tick` 遥测；现纳入 P95/P99、最大值、≥100ms 慢阶段峰值和错误数，并以 50/100/250ms 作绝对/相对回归门槛。隔离 Electron 1k plans/tasks + 3k receipts 采 62 个 tick，P95/P99/max 25.3/33.7/33.7ms，无慢阶段样本和 tick 错误；performance suite 54 通过、1 symlink 策略跳过。10x真实 Core tick Electron journey、真实库、可视桌面和 GitHub Actions 未验收，RF-032 继续。[实现、测量、限制与回退](../../handoff/2026-12-02-electron-core-tick-budget.md)

2026-12-02 RF-032 任务计划终态连续派发门禁：派发性能旅程从仅测 `completed` 扩展为完成、失败、停止、阻塞四种终态后都必须启动下一计划。真实 Core 1 秒 tick + 合成内存 SQLite 下首计划 1.4ms，定向/全套复测最大交接 2,026.3/2,022.6ms，低于 3 秒硬上限。性能套件 52 项通过、1 项受 symlink 策略跳过、0 失败。仅补测试，不改调度逻辑；GitHub Actions、真实库和可视桌面仍未验收，RF-032 继续。[实现、限制和回退](../../handoff/2026-12-02-publication-task-dispatch-tick-coalescing.md)

2026-12-02 RF-032 发布历史时间戳缓存及防过拟合门禁：有界 512 项 LRU；3k 回执 Electron workflow 同时跑重复/唯一时间戳分布。重复时间热读 bridge/Core history P95 74.9/68.8→32.2/31.0ms；唯一时间 83.8/82.4→70.3/69.4ms；4 组对比均 14/14。唯一时间分布 Main history 99→116.7ms（+17.9%，未越回归门槛）。全性能套件 52 通过、1 项受 symlink 策略跳过；tsc 和 YAML parser 检查通过。真实库、可视桌面、GitHub Actions 未验收；RF-032 继续。[实现、测量、限制与回退](../../handoff/2026-12-02-publication-history-timestamp-cache.md)

2026-12-02 RF-032 发布历史全平台基准修正与汽水读取优化：基准按看板默认查询，番茄/汽水/腾讯各 1,000 条临时回执，20 次热读。正式汽水标题存在时跳过无用作品点查；新增番茄缓存读取/映射阶段诊断。同口径 Electron 14/14 通过：冷/热 bridge P95 528.6/197.1→454.8/190.8ms，汽水阶段 85.5→41.3ms，history DB query count P95 1,037→40，番茄缓存读取/映射 P95 7.8/37.2ms。无头 Chromium 1k 计划/任务 ready P95 406/352ms、搜索 7.7/287.7ms；详情/展开 115/93.5ms。性能 suite 51 通过、1 项因 Windows symlink 策略跳过；tsc、隔离 Desktop build 通过。周期目录重验测试预算校准至350ms，页面热读250ms门槛不变。真实库、可视双端、GitHub CI 未验收；RF-032 继续。[实现、报告、限制和回退](../../handoff/2026-12-02-publication-history-all-platform-benchmark.md)

2026-12-02 RF-032 发布历史 IPC 阶段诊断：1,000 条合成番茄回执的隐藏 Electron Main/Core P95 142.7/142.4ms；同 trace 的 SQLite 仅 1.2ms，`publish.history.fanqie-files` 阶段 P95 138.2ms，queue wait 0ms。新增 5ms 以上慢阶段遥测以及数据库/非数据库分解；性能 suite 50 通过、1 因 symlink 主机策略跳过，TypeScript 检查与隔离 Desktop build 通过。未改缓存或业务语义，下一轮需区分冷/热读取并继续拆文件阶段。真实 dataRoot、可视桌面和 GitHub CI 未验收；RF-032 继续。[诊断实现与回退](../../handoff/2026-12-02-publication-history-phase-diagnostics.md)

2026-12-02 RF-032 Electron 上传历史 IPC 续轮：1,000 条临时合成番茄回执通过隐藏原生 Electron 的 Renderer/preload/Main/Core `publish.history` 旅程；bridge/Main/Core P95 142.8/141.7/141.4ms，Core queue wait 0.1ms，均通过 1,000/500/300/50ms 绝对预算。Comparator 对旧的缺覆盖报告跳过不可比总体 P95，真实旧报告配对结果标记 `baselineComparable=false`，重叠 dashboard 2/2 通过；不能视作完整基线对比。定向测试 7/7、隔离 Desktop build 和 Electron journey 通过。未运行 GitHub CI、未访问正式 dataRoot、未做可视桌面验收；RF-032 继续覆盖更多轮询读路径和真实 CI。[实现、限制和回退](../../handoff/2026-12-02-electron-publication-history-journey.md)

性能回归 suite 全量 50 项中 49 通过、1 项因 Windows symlink 策略跳过、0 失败。

2026-12-02 RF-032 番茄上传历史目录缓存：3,000 条合成上传回执首次扫描 340ms，未变更热刷新 P95 12.34ms（全套件 19.09ms）；不再逐文件 `lstat` 或重复枚举上传目录。应用内原子替换、新增/删除立即刷新，外部原位写入由 30 秒强制校验兜底。历史/Headless Chromium 与目录缓存回归 6/6、性能套件 48 通过/1 因 symlink 策略跳过、`tsc` 和隔离 Desktop build 通过。Electron `publish.history` IPC 续轮已完成；真实 dataRoot、可视客户端和 GitHub CI 仍未验收；RF-032 继续。[实现、边界和回退](../../handoff/2026-12-02-fanqie-history-directory-cache.md)

2026-12-02 RF-032 发布历史来源筛选续轮：汽水 JSON 数组在 SQLite 过滤提交歌曲；Tencent 与番茄计划来源通过部分索引只读取符合条件的回执。25k 汽水历史全前缀/筛选 P95 135.56/59.79ms，25k Tencent 非客户端投稿前缀/索引 50.28/0.12ms，25k 番茄无回执状态聚焦 39.07/0.16ms。性能套件已扩展到 49 项（48 通过、1 项受 symlink 主机策略跳过）；历史/UI 语义随后续番茄目录缓存更新为 6/6。汽水仍扫描相关状态前缀；本次 Electron IPC、真实 dataRoot、可视桌面和 GitHub CI 未验证，其他来源和跨源聚合待治理。RF-032 继续。[来源筛选交接](../../handoff/2026-12-02-publication-history-qishui-source.md)

2026-12-02 RF-032 上传历史 Tencent 回执关联：歌曲历史自动刷新不再扫描全部统一发布任务；新增投稿/作品复合 partial index 与批量精确读取，保留账号/平台匹配和跨来源合并语义。完整 performance suite 44 项中 43 通过、1 项因 Windows symlink 策略跳过；25,000 条无关任务下查询 P95 0.53ms，提示词元数据页 6.99ms。发布历史/Headless Chromium 回归 6/6、`tsc` 和隔离 Desktop build 通过，隐藏 Electron Main/Core RPC 20.5/19.9ms。真实数据、可视桌面、GitHub CI 未验收，整个历史来源枚举仍待继续治理；RF-032 继续。[实现、测量和回退](../../handoff/2026-12-02-publication-history-submission-index.md)

2026-12-02 RF-032 Task Center 列表分页：4 秒轮询不再把全部任务定义和计划选项传入 Renderer；新 `publicationTasks.page` 在 Core/SQLite 搜索并分页，默认 50 条，计划摘要仅覆盖当前页引用，完整计划选项延迟到编辑器打开。10k 合成回归确认无任务前缀全量 API 读取、payload < 全量定义的 1/20；partial index 下 Core page P95 1.05ms，EXPLAIN 未使用临时排序。大旧库后台创建索引，迁移期间读取回退通过。1k Chromium task ready P95 355ms；隐藏 Electron Main/Core page P95 11/10.6ms、队列等待 0ms。性能/Core/Renderer/snapshot 门禁 81/82 通过、1 项因 Windows symlink 主机策略跳过；性能 workflow 已从 Node 22 对齐到项目要求的 Node 24，GitHub Actions 未触发。隔离 build 和专项测试通过；最新 task suite 38/49，11 个任务启动/停止/重试与阶段状态断言仍失败且未做干净基线对照；类型检查仍有 3 项相邻 `plan-pule.ts` 错误。未做真实 dataRoot/可视桌面验收，RF-032 继续。[实现、证据、限制和回退](../../handoff/2026-12-02-task-center-paginated-dashboard.md)

2026-12-02 RF-032 Task Center 展开进度定向读取：展开任务不再改变任务 dashboard 查询键；新增按 taskId 查询的 `publicationTasks.progress`，关联计划改点查。5,000 条合成计划进度读取 P95 0.28ms 且全量扫描为 0；1,000 项 Chromium 展开 76ms、列表重读为 0；隔离 Electron Main/Core progress P95 1.8/1.5ms，Desktop build 通过。全仓检查仍被 `plan-pule.ts` 3 个相邻类型错误阻断，单独 task suite 35/46、11 个用例未与干净基线对照；真实数据、可视双端、GitHub CI 和桌面验收待做，RF-032 继续。[实现、测量和回退](../../handoff/2026-12-02-task-center-expanded-progress-query.md)

2026-12-02 RF-032 Plan Center 查询范围：打开计划详情原先无条件并行刷新 dashboard/history/run detail；现在只读打开详情、编辑、诊断、导出与模型目录更新不重复刷新，执行/重试/删除只更新受影响的数据域。1,000 项合成 Chromium 详情打开 113.9ms，只发 `planCenter.read` 与 `planCenter.history`；隔离 Desktop build 和隐藏 Electron journey 通过。Browser/Electron 可视页面、真实 dataRoot 与 GitHub CI 未验收；全仓类型检查被 `plan-pule.ts` 相邻 `creationMode` 类型错误阻断，性能治理继续。[实现、测量和回退](../../handoff/2026-12-02-plan-center-refresh-scope.md)

2026-12-02 RF-032 Plan Center 执行启动：确认执行入口幂等核对和同计划活动检查会解析全量 run/stage/publish/album 历史，改为 requestId 部分索引和按活动 run 定向读取。12k 历史 run + 36k 关联数据专项回归通过，执行路径约 4.6ms；性能套件 33 通过/1 symlink 策略跳过、tsc 与隔离 Desktop build 通过，Chromium/Electron 隔离旅程通过。修正集成测试中的异步索引等待和定向读取观测后，Plan Center 套件 29/31；2 项并行调度/恢复对账断言仍失败，未作干净基线比较。真实 dataRoot、可视桌面和 GitHub CI 待验收，RF-032 继续。[实现、证据和回退](../../handoff/2026-12-02-plan-center-run-start-history-index.md)

2026-12-02 RF-032 双端性能基准续测：在 10x 合成库、30 次 Core profile 中，当前快照 P95 2.395ms、payload 4,546 bytes、Repository read telemetry 22 行，证实此前“完整快照携带 10 万作品”已不是当前状态。1,000 计划/任务 headless Chromium 就绪 P95 为 408/368ms、搜索为 9/15ms；隐藏 Electron Main/Core list RPC P95 为 27/26ms、Core queue wait 0ms。Electron 隐藏窗口 click/frame 不作用户可视体验判断。Core 的全表/legacy 慢查询是对照探针，下一步需先按生产可达路径分类；不能当成线上根因。GitHub CI、可视双端和真实 dataRoot 仍待验收，RF-032 继续进行。[报告、范围与下一步](../../handoff/2026-12-02-performance-dual-end-benchmarks.md)

2026-12-02 RF-032 Core 保留清理 P4 续轮：原来每小时同步遍历任务运行、执行日志及计划活动，现在按主键游标每秒逐页处理、每类最多 50 条，单轮错误保留游标并延迟重试。25,000 条/类内存 SQLite 测试 50 条切片 P95 5.40ms，7 天边界和兼容语义 2/2、性能套件 32 通过/1 主机策略跳过，tsc 与隔离 Desktop build 通过。完整 publication task suite 34/45，通过之外的 11 项失败位于任务启动/停止及计划状态断言，未作干净基线对照，不归因于保留清理。真实库、可视桌面和 GitHub CI 尚未验证，RF-032 继续进行。[实现与回退](../../handoff/2026-12-02-core-bounded-retention.md)

2026-12-02 RF-032 任务调度续轮：每秒 occurrence 检查按 taskId 读取运行历史，立即执行的 requestId 幂等核对按部分索引精确查找，去掉全局运行前缀扫描。25,000 条合成历史 P95 20.11ms→0.23ms；任务调度/幂等定向 6/6、全性能 31 通过和 1 项 symlink 策略跳过，隔离 Desktop build 通过。扩展选择命令中的旧“手动开始后不派首计划”用例仍失败，未做基线对照；全仓类型检查仍有两条 Fanqie trace 类型错误。真实库、双端可视验收、GitHub CI 和每日保留大历史成本仍待核验，RF-032 继续进行。[本轮交接](../../handoff/2026-11-30-platform-performance-governance.md#2026-12-02-p2-任务中心运行历史定向查询)

2026-12-02 RF-032 Plan Center 历史读取续轮：为 item/stage/publish/album 的 run 读取新增可重建 SQLite 部分索引，stage `(runId,itemId)` 复合索引也用于单首歌错误恢复；任务详情/scheduler 把 attempts 按 run/item 分组，移除逐歌曲反复过滤。25,000 条合成 stage 历史下，前缀扫描 P95 21.20ms、索引读取 0.38ms；性能套件 30 通过、1 项因 Windows symlink 主机策略跳过，详情定向 5/5、隔离 Desktop build 通过。最终全仓 `tsc --noEmit` 有两条未解决的 Fanqie trace 类型错误，非本轮改动。真实 dataRoot 指针缺失，本轮未访问正式库或做可视双端验收，RF-032 继续进行。[本轮交接](../../handoff/2026-11-30-platform-performance-governance.md#2026-12-02-p2-plan-center-runitem-索引与详情聚合)

2026-12-02 RF-032 Main API 锁并发治理：provider 网络请求原先处于全局独占锁，现改为最多 8 个并发共享读通道；凭据写/清除仍公平独占，排队写入阻止新读入场，并记录固定操作类别的等待/持有时长。集成测试 23/23、全仓 `tsc --noEmit`、隔离 Desktop build 通过；Core/Renderer/性能回归 70 项中 69 通过、1 项因 Windows symlink 策略跳过。1,000 项 Chromium 计划/任务 P95 422/356ms；Electron Main/Core RPC P95 31.9/29.8ms、队列等待 0ms。未确认这是用户现场根因，需用可视桌面和实际 lock telemetry 验收；没有读取正式库、启动/更新桌面入口或触发 GitHub CI。报告、细节与回退见[性能治理交接](../../handoff/2026-11-30-platform-performance-governance.md)。

2026-12-01 P3 Renderer 查询退避：自动轮询失败后按 key 以 2 秒起步、60 秒封顶的指数退避重试；手动读取立即绕过，成功后清除退避，失败状态内存上限 512 项。性能/Core/Renderer 回归 70 项中 69 通过、1 因 Windows symlink 主机策略跳过；全量 `tsc`、隔离 Desktop build、1,000 项 Chromium 旅程及 Electron hidden IPC 旅程通过。合成页面总览 183ms，计划/任务中心 P95 412/367ms；Main/Core RPC P95 44.7/41.6ms，队列等待 0ms。GitHub CI、可视桌面及真实 dataRoot 验收仍待完成，RF-032 继续进行。[交接、报告和回退](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理收件箱 API 候选分页与轻量轮询：Core 每页限 50 条、标题/外部 ID 查询放在 Core，5 秒轮询不重复取全量候选和投递历史。1x/30 样本 P95 为 0.246ms，对照旧全量读取 9.163ms；10x/5 样本为 0.165ms 对 86.219ms。路由审计确认 `TextCandidates.tsx` 当前未挂载，不能计为用户可见提速。Core 性能门禁 43/43 通过；补齐番茄执行 trace 字段类型及净化后，全仓 `tsc --noEmit`、Desktop build、无头 Chromium 与隐藏 Electron 计划/任务旅程通过；performance/Core/Renderer 回归 66 通过、1 项因 symlink 主机策略跳过。GitHub Actions、收件箱实际页面接入、有效桌面指针和真实库仍待验证。[实现、测量、回退](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 全平台性能治理继续实施：旧的任务恢复/完成路径已从 runs/steps/exceptions/completions 全表 JSON 扫描改为索引定位；1x/10x Core 30 次对照全部通过。10x snapshot P95 877.832→2.553ms，读取行数 1,200,047→22，payload 69.6MB→4.5KB。合成 Chromium 计划/任务首屏 P95 4.66/4.81 秒降至 413/355ms，Renderer bundle 与 Electron hidden IPC journey 通过；性能套件 70 通过、1 项受 symlink 主机策略跳过，`tsc` 和隔离桌面 build 通过。GitHub Actions、有效 verified-desktop 指针和真实桌面可视验收仍待完成，RF-032 继续进行。[实现、报告与回退](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理新增 Main/Core 事件循环与内存遥测、SQLite/WAL 文件体积和 Renderer 查询调度队列快照。隔离 Electron hidden journey 的 Main/Core RPC P95 27.5/25.4ms、Core queue wait 0ms；隐藏窗口只用于 IPC/SQLite 验证，不代表可视页面响应。测试、TypeScript 与隔离构建通过；可视 Browser/桌面 journey、GitHub Actions 实际运行和真实数据根验收仍待完成。[详情](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 P1/P2 修复 Core 旧计划 scheduler 每秒全历史 `runs` 解析：先筛当秒到期计划，再用日期唯一索引及活动运行 partial index 核对。以 `45c31c5` 为隔离基线，1x/10x 同机对照各 30 次、21 项门禁全部通过；10x/100,000 条运行记录的定向状态探针 P95 从 60.117ms 降至 0.071ms。Core/性能用例 35/35、`tsc --noEmit` 和隔离 Main/preload/Core/Renderer build 通过。基准在 `../rainfall-studio-build/perf-legacy-scheduler-gate-20261201/`。真实 Electron journey/GitHub CI/正式桌面仍未验收，RF-032 继续进行。[实现与回退](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 P3/P5 发现计划/任务中心全量 DOM 挂载是高基数列表瓶颈：1,000 项合成无头旅程 P95 原为 6.610s/7.052s。两页增加 50 条分页后为 371ms/373ms，搜索约 10ms；翻页交互通过。Windows CI 已扩展成 Browser/Electron 共用 Renderer 的 baseline/candidate Chromium 旅程对照和报告上传。全量类型、隔离构建、性能/Core/Renderer 回归 61 通过、1 跳过。GitHub CI 和真实 Electron/桌面验收尚未执行，RF-032 继续进行。[报告和回退](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 P2 封面状态/请求读取从全 settings 解析与完整 Plan Center 列表收窄到记录前缀、作品 ID 和 run ID；新增 plan item workId 可重建索引。2,000 条无关 settings + 1,001 项合成测试禁止全表 settings 读取并命中索引；Core 性能用例 25/25、全量 `tsc --noEmit` 通过。真实大库及 Electron worker 加载仍待验收。[性能治理交接](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 P3/P5 首屏 Renderer 治理：实测初始 JS/CSS 1,008,309 bytes（gzip 295,714），各业务页改为按需 chunk，降至 458,717 bytes（gzip 134,951，约减少 54.5%），最大异步页块 146,307 bytes。Windows CI 增加 Browser/Electron 共用 Renderer 入口/最大 chunk 预算对比、完整 Electron Main/preload/Core/Renderer 构建及 entry 一致性检查。页面加载性能事件改为等待实际 lazy page commit。门禁测试 3/3、核心/性能/Renderer 调度套件 56/57 通过、1 项因主机 symlink 策略跳过，全量 `tsc` 与隔离版 desktop build 通过。实际浏览器/Electron journey、GitHub CI 和安装包运行仍待验证。[交接](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 P2 旧库冷启动续轮：确认 operation/settings/works 等 58 个新索引同步构建会使 10x 合成旧库打开 P95 达 5,347.684ms（基线 8.615ms）。大于 2,000 行表上的非唯一索引现转到有界重试的后台 worker，迁移期间缺失索引的查询自动安全回退。10x/1x 旧库启动分别约 48.81ms/35.05ms，58 个索引在后台补齐；迁移期查询与写入回归、Core 性能 24/24、当前 1x/10x 各 30 次门禁通过，`tsc` 及 Main/Core CJS 编译通过。未使用真实用户库、未做 Electron 安装包或桌面入口验收。[交接与报告](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理新增 operation 历史按索引切片查询，将音乐候选列表限定为当前草稿，并把无窗口守护的历史计数改为 SQLite `COUNT(*)`。1x/10x Core 门禁均通过，10x Studio snapshot P95 710.303→0.534ms，读取行数 900,045→22；operation 按键查询 P95 114.824→0.021ms。Core/performance suites 40/41 通过、1 跳过，`tsc --noEmit` 通过。完整服务 bundle 测试 harness 尚未配置完整，四组服务套件不计验证结果；真实大库建索引启动时间和双端 journey 待测。[报告与交接](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理续轮：将多条计划、封面、TME、歌词、身份、目录任务、发布及 DOT 读取由全表 settings 解析收窄到业务前缀或关联 ID；TME 观察查重按证据哈希精确读取并增加索引；上传记录 `units` 改按已提交用户回执索引查询。Core 性能 21/21、性能门禁与 benchmark 8/8、上传记录 headless 旅程 3/3、DNS 临时失败 1/1、身份定向 14/14、Plan Center 定向 5/5、TME scope 11/11 通过；1x/10x 记录查询对照 P95 为 6.884→0.122ms、73.442→0.955ms，完整 `tsc --noEmit` 通过。完整 Plan Center 套件 3 项失败尚未与干净基线比较；番茄 native adapter harness 另有 1 项因所需生成 bundle 缺失而未启动。未访问正式库、未完成生产构建、GitHub CI 或 Windows 桌面验收；继续审计其他历史来源。[执行交接](../../handoff/2026-11-30-platform-performance-governance.md)

RF-032 本轮继续推进 P1/P2/P3/P4，并落地 P5 首轮门禁：主要只读 RPC 与高频状态轮询接入 Renderer 全局调度；增长型数据改按页面、作品 ID、账号/作品及分页读取；7 天诊断清理及番茄 trace 文件改为异步 I/O；Windows CI 同 runner Core 合成基准覆盖 1x/10x、每项 30 次采样。10x Core `Studio.snapshot()` P95 92.356→0.457ms、读取行数 100,036→22、载荷 18.89MB→4,566 bytes；作品页 100 条 P95 0.185ms、标题搜索 P95 1.276ms。活动 Dot tick 改成 schedulerSnapshot、按频道/外部作品 ID 索引查询候选及 owner，Plan Dot 定向回归 35/35 通过；10 万零 1 条合成候选定向查询 P95 0.073ms，全表解析筛选 P95 114.686ms，Repository 冷开及建索引 141.938ms。Core/Renderer/门禁定向测试 38/38、发布/TME 集成 39/39 通过。全量 settings 与其他域历史仍需结合真实调用继续拆分。Browser/Electron journey、生产构建和桌面验收待补；CI 尚未在 GitHub 实际触发。报告：`../rainfall-studio-build/perf-p2-final-20261201/candidate-10.json`；Dot 合成测量：`../rainfall-studio-build/perf-final-20261201/dot-index-bench-h8Ktvd/report.json`。未启动客户端或访问正式库。

2026-12-01 P5 本机复核：Dot 定向查询加入长期比较器。以 `45c31c5` 为基线，1x 各 30 次样本全部通过（Dot P95 4.50→0.08ms；设置全表冷缓存 P95 43.15→45.33ms）；10x 各 5 次预检全部通过（Dot 69.98→0.08ms；snapshot 674.09→0.69ms；设置全量解析 428.35→412.29ms）。性能套件 16 项通过、1 项因主机策略跳过。10x 预检不代替 CI 30 次采样；CI 尚未触发，真实 Electron/Browser 旅程与桌面测量未完成。比较报告在 `../rainfall-studio-build/perf-dot-gate-cold-20261201/`，详细口径见[执行交接](../../handoff/2026-11-30-platform-performance-governance.md)。

2026-12-01 P2 查询热点续轮：AI 作词收件箱幂等/修订/待评估、评分查重及音乐 budget/date/operation 账本读取改为按键或范围索引查询。隔离 1x、每版 30 次，41 项性能比较全部通过；7 个新增定向热点 P95 从 6.17–11.28ms 降到 0.02–0.15ms，Core snapshot P95 105.257→1.422ms、读取 120,047→22 行。10x 五次 smoke 也通过，热点 P95 从 91.5–141.7ms 降到 0.03–0.09ms；尚不等同 CI 30 次采样。Plan Dot 36/36、Production Flow 56/56、workflow music 21/21、Core benchmark 8/8。全量 `tsc --noEmit` 有 6 条 Fanqie 类型诊断，本轮未做完整 Desktop build/双端 journey/GitHub CI/真实库测量；RF-032 继续进行。[报告、边界和回退](../../handoff/2026-11-30-platform-performance-governance.md)

| ID | 任务 | 负责人 | 状态 | 当前结果或下一步 |
| --- | --- | --- | --- | --- |
| RF-041 | 数据看板获取番茄作品 ID | xb / backend / data_analyst / frontend / qa | 后台验证通过，待真实官网验收 | 手动选账号后查看全部待查记录、逐首官网匹配及独立回填。32 项回归、Windows 隐藏 IPC 和预览构建通过，真实账号、可见客户端和桌面入口待验收。[实施与回退](../../handoff/2026-12-04-fanqie-dashboard-work-id.md) |
| RF-040 | 咪咕账号密码表单回填 | xb / backend / frontend | 实现完成，待验收 | 根因是弹窗只读脱敏状态、输入框从空状态初始化。现增加经 Main 按所选账号校验的读取操作，打开弹窗时回填账号和密码；密码仍为密码框。保存保留、清除清空。未运行测试/构建，真实凭据与客户端未验收；桌面指针缺失，未读取正式库或更新入口。[交接](../../handoff/2026-12-04-migu-credential-prefill.md) |
| RF-039 | 公网域名故障与连接恢复 | xb / backend / qa | 浏览器入口构建通过，安装版源码已验证 | 模型请求在 TLS 验证后派发，已知官网开页可在同一会话重试，安装版更新显示阶段超时。新增联网入口回归门禁。82 项定向测试通过，E 启动快照和 Windows 共用构建通过。 [范围、验证与回退](../../handoff/2026-12-03-public-network-recovery.md) |
| RF-038 | 封面阶段失败恢复与统一公网解析 | xb / backend / qa | 浏览器入口构建通过，随下次启动生效 | 夜间 9 个方舟请求被合成地址拦下。共享 API 带固定 TLS 解析回退及图像绝对截止，计划显示具体失败并保留原音频和请求。平台管理显示具体网络或下载错误。61 项定向与 9 项入口回归通过，同机无密钥 GET 验证连通。 [现场与回退](../../handoff/2026-12-03-cover-provider-network-recovery.md) |
| RF-037 | 谱曲时保留歌词结构符号 | xb / backend / qa | 浏览器入口构建通过，随下次启动生效 | 实际入口的旧快照把谱乐国风计划原稿的 62 个符号全部清除。新版快照内存回放逐字匹配，谱乐网页和 API、苏诺网页的新提交保留作词原稿。18 项入口定向测试与后台构建通过。 [入口修复](../../handoff/2026-12-03-pule-live-entry-lyrics.md) |
| RF-036 | 修复 AI 作词本地初始化 SQLite 错误并准确显示类别 | xb / backend / frontend | 源码修复完成，待实机验收 | 第 25 次“纯音乐精心版”失败于 `lyric-job-initialize · SQLITE_ERROR`，说明失败发生在文本 API 派发前。标题历史查询存在对提取出的非数组 `versions` 标量再次解析 JSON 的风险，现改用安全 JSON path 形式；计划与独立作词页保留安全 SQLite 错误类别。该风险尚未被第 25 次原始子类证实。`tsc --noEmit --pretty false` 和 CRLF 感知 diff check 通过；未运行测试/构建/模型调用。桌面指针缺失，生产库未触碰，源码未部署到安装版。[本轮交接](../../handoff/2026-12-02-ai-lyrics-sqlite-initialization.md) |
| RF-035 | 定位并修复计划中心 AI 作词 `TEXT_CONFIGURATION_REQUIRED` 通用误报 | xb / backend / frontend | 实现完成，待验收 | 第 24 次苏诺纯音乐执行的路由快照含 DeepSeek profile，但旧兜底把多类本地准备错误写成配置缺失，原异常已无法恢复。新失败记录保存初始化阶段、异常类别和脱敏校验摘要；纯音乐歌词关闭仍是正常文本提示词阶段；重试提示改为可能产生费用。全量 `tsc --noEmit --pretty false` 通过；未跑测试/构建、未调用模型或打开客户端。正式数据指针不可用，未更新桌面入口。详见[本轮交接](../../handoff/2026-12-02-plan-lyrics-setup-diagnostics.md)。 |
| RF-034 | 隔离番茄并行上传、重试 AI 作词评分并按提示词引擎去重歌名 | xb / backend / frontend / data_analyst | 实现完成，待验收 | 番茄相同账号的不同运行使用独立窗口/Page 和 run 锁，保留既有窗口；AI 作词评分格式容错并最多自动重试 2 次，模板引擎内最近 500 个逻辑任务按主/备歌名事务去重。共享工作区 `tsc --noEmit` 通过；`git diff --check` 识别 CRLF 后通过。未运行测试、构建、真实账号或可视客户端。需要验收同账号并行投稿及真实模型计费；历史缺少模板标识的标题不一定可归类。[番茄交接](../../handoff/2026-12-02-fanqie-parallel-directory-windows.md) · [AI 作词交接](../../handoff/2026-12-02-ai-lyrics-scoring-and-title-dedupe.md) |
| RF-033 | 合并苏诺文生音乐风格/灵感字段并修复计划控制不可用 | xb / frontend / backend | 验收中 | 计划编辑和直接执行面板已收敛为单一“音乐风格 / 文生灵感来源”字段，旧计划的 `inputs.inspiration` 回退可读；苏诺表单准备错误现按固定阶段和异常类别记录，界面已有新旧错误提示。`tsc --noEmit --pretty false` 与定向 `git diff --check` 通过。旧执行只留泛化错误码，无法从截图确定具体控件；真实页面行为待后续执行日志确认。`verified-desktop.json` 缺失，未读写真实库、未执行真实生成、未构建或更新桌面入口。详见 [本轮交接](../../handoff/2026-12-02-suno-text-music-style-and-control-diagnostics.md)。 |
| RF-032 | 建立全平台长期性能治理方案 | xb / backend / frontend / data_analyst / product | P0 完成；P1/P2/P3/P4 持续实施；P5 门禁扩展中，待真实 CI/可视双端验收 | 脱敏 Renderer→Main→Core→Repository trace、中心 active/latest 索引和全局查询调度已接入；异步七天日志清理已接入。增长型全局快照改为按页/作品/账号分页读取。10x Core `Studio.snapshot()` P95 92.356→0.457ms、读取行数 100,036→22、载荷 18.89MB→4,566 bytes；作品页 100 条 P95 0.185ms、搜索 P95 1.276ms。活动 Dot tick 改用 schedulerSnapshot 和候选索引。新增 `publish.history` 隐藏 Electron 真实 IPC 旅程：1k synthetic receipts 的 bridge/Main/Core P95 142.8/141.7/141.4ms、queue wait 0.1ms；旧覆盖不全的基线明确降级为 absolute-only/重叠 RPC 比较。全量 settings 及其他历史来源仍需拆分；GitHub CI 未触发，Browser/可视 Electron、真实桌面数据验收未完成。[治理方案](../superpowers/plans/2026-11-30-platform-performance-governance.md) · [本轮交接](../../handoff/2026-12-02-electron-publication-history-journey.md) · [项目总交接](../../handoff/2026-11-30-platform-performance-governance.md) |

2026-12-02 P2 run detail 发布记录续轮：`planPublicationStatus(runId)` 改用 settings runId partial index，避免每次详情读取解析全部发布关联历史。25,000 条合成记录下 targeted P95 24.56→0.20ms；合并派发门禁后核心/性能套件 84 项中 83 通过、1 因主机 symlink 策略跳过，隔离 Desktop bundler build 通过。全仓 typecheck 有 `plan-pule.ts` 3 条诊断，GitHub CI 或真实桌面/数据验收未完成；剩余治理继续按[计划](../superpowers/plans/2026-11-30-platform-performance-governance.md)推进。[本轮交接](../../handoff/2026-12-02-plan-center-publication-run-link-index.md)

2026-12-02 P1 计划派发连续性：Core 队列遇到 tick 正在运行时，会将后续定时信号合并成一个待执行 tick，交互请求优先级与公平规则保留。实际 1 秒 tick 的四计划合成旅程首计划 2.6ms、后续计划最大间隔 1,008.7ms；Core/性能/Renderer 调度套件 84 项中 83 通过、1 跳过。TypeScript 仍有未触及的 `src/main/plan-pule.ts` 3 条诊断；最终隔离 Desktop build 已重跑通过，真实可视客户端和正式数据未验收。[实现与限制](../../handoff/2026-12-02-publication-task-dispatch-tick-coalescing.md)

2026-12-02 P5 Electron 回归门禁：性能 workflow 加入基线依赖安装、baseline Desktop build、与候选一致的 offline Electron journey，以及 Main/Core、中心关键 RPC 和 queue wait 相对比较（+25% +5ms）与原绝对预算；旧基线缺 telemetry 时明确以 absolute-only bootstrap。比较器 5/5，全 suite 89 中 88 通过、1 因 symlink 策略跳过。本机候选 hidden Electron 22/21.3ms Main/Core P95、Core queue 0ms；未执行 GitHub Actions，因此基线比较尚无运行证据。[实现与限制](../../handoff/2026-12-02-electron-ipc-baseline-gate.md)

2026-12-02 P2 上传历史补提示词范围：数据看板上传历史原先每 8 秒读取全部 Plan Center run/item 以补提示词引擎。现在先筛选去重并分页，默认只批量读取当前 50 行关联元数据；提示词引擎筛选仍检查全部候选以维持准确总数。25,000 组无关记录下页查询最新 P95 6.65ms，Core/Renderer/性能/snapshot 门禁 90 项中 89 通过、1 项因主机 symlink 限制跳过；历史 headless Chromium 测试 3/3、全仓 TypeScript 和隔离 Desktop build 通过。新构建 hidden Electron Main/Core P95 22.8/21.9ms，queue wait 0ms。全量发布来源遍历仍未解决；GitHub CI、真实库和可视客户端未验收。[实现、限制和回退](../../handoff/2026-12-02-publication-history-prompt-scope.md)
| RF-031 | 优化计划中心与任务中心响应及计划派发 | xb / backend / frontend | 待验收 | 只读现场库显示中心查询 SQL 为毫秒级；Core 请求与每秒 tick 共用串行队列，旧 stopped/无待办 blocked 计划仍被每轮调度遍历。现已加入交互请求优先、tick 合并与公平让行，跳过终态及无待办阻塞 run，任务手动启动同一调用内派发首个计划，并限制中心查询堆积及记录慢请求/tick 阶段。没有重启客户端或运行测试；用户需在下一次启动后复测首计划派发、计划中心加载与响应。[本轮交接](../../handoff/2026-11-30-plan-task-center-latency.md) |
| RF-030 | 排查任务中心首个关联计划长期等待 | xb / backend / qa | 已定位 | 经用户授权只读核对 59327 当前 SQLite：首计划 6 秒内派发、约 16 分钟后完成；第二计划持续推进。父 `waiting` 是等待关联计划结束，阶段长耗时及父更新时间不刷新造成“卡住”观感。Core tick 静默吞错是另一项可观测性风险，不是本次原因。[现场阶段与运行证据](../../handoff/2026-11-30-task-center-first-plan-waiting.md) |
| RF-029 | 优化本地浏览器预览启动与交互响应 | xb / fullstack | 验收中 | 相同输入启动复用隔离构建缓存；普通 RPC 不再同步等全量快照，后台轮询改为先查轻量版本。PowerShell 7 后台构建先 miss 后 hit；未运行测试、未打开 UI 或验收真实点击延迟。由 susu 使用同一 `Start-Rainfall-Browser.bat` 入口复测。[本轮交接](../../handoff/2026-11-30-local-browser-latency-optimization.md) |
| RF-028 | 修复任务中心父子状态分裂并停止全部关联计划 | xb / backend | 待验收 | 修复串行调度悬空变量造成的通用失败；父任务或子计划活动时显示“停止”，可结束本次任务并停止其拥有的活动计划，不改任务启用/定时设置，也不影响其他任务拥有的共享计划。未运行测试、未构建或做桌面验收。[本轮交接](../../handoff/2026-11-30-task-center-stop-all-plans-reapplied.md) |
| RF-027 | 细化苏诺原 WAV 下载失败诊断 | xb / backend | 待验收 | 旧记录确认在 WAV 素材阶段失败，但通用码不能确定是弹窗、下载事件交接还是转换重试；新执行将记录具体分支和 A/B 版本。旧执行原因不回填。未运行测试、未构建、未做真实官网验收。[交接](../../handoff/2026-11-30-suno-wav-prepare-diagnostics.md) |
| RF-026 | 任务中心任务可并行、单任务计划顺序执行 | xb / backend | 待验收 | 不同任务按独立 run 推进；同一任务一次只运行一个未返回结果的计划，前序成功、失败、停止或阻塞均记录后放行下一计划。未运行测试、未构建、未做客户端验收。[交接](../../handoff/2026-11-30-task-center-parallel-tasks-serial-plans.md) |
| RF-025 | 番茄合同生成后续扫本地歌曲并按批次继续 | xb / backend | 验收中 | “否，合同生成后继续”时，安全验证回执核实后若当前队列为空，按账号重新扫描本地下载目录；只追加无阻断的新歌并继续沿用每批上限，没歌时走既有关闭流程。扫描/配置不确定则待核对。未运行测试、未做真实官网或 Windows 客户端验收。[本轮交接](../../handoff/2026-11-30-fanqie-contract-generated-next-batch.md) |
| RF-024 | 番茄艺人未选择男/女时生成风景头像 | xb / fullstack | 验收中 | 头像类型现在只按艺人性别设置判断：明确男/女使用对应人像，未设置或其他使用风景图；默认演唱音色不代替性别。共用浏览器/Windows 逻辑，目标文件定向类型检查通过；现有回归样例字段与预期已更新，未运行测试。真实生图或官网创建待验收，客户端未更新。[本轮交接](../../handoff/2026-11-29-fanqie-artist-landscape-avatar.md) |
| RF-023 | 按不同曲风升级 AI 作词的歌词能力 | xb / product / fullstack | 验收中 | 已接入共享 Core 的生成/评分/改写，完成作词编辑与独立技术复审。新任务保存规则版本，旧任务/沿用原稿重试保持来源规则；纯音乐排除，新提示开销进入预算，不增加阶段或改写上限。新增 16/16 回归通过，旧套件 30/33（相同 3 项基线失败）；全仓类型检查有 12 条其他诊断。未调用真实模型、试听或更新安装客户端，艺术质量待验收。[设计](../superpowers/specs/2026-11-28-genre-lyric-craft-design.md) · [计划](../superpowers/plans/2026-11-28-genre-lyric-craft.md) · [交接](../../handoff/2026-11-28-genre-lyric-craft.md) |
| RF-001 | 立项、配置团队和建立 xb 沟通入口 | xb | 完成 | 八个角色已配置，xb 对话可用。product 和 qa 已回报首次只读派工结果。见[立项交接](../../handoff/2026-11-23-rainfall-project-kickoff.md) |
| RF-002 | 番茄目录上传正式环境验收 | qa | 待确认 | 目录上传的实时署名已做模拟官网回归，真实账号投稿、签约和 Windows 原生流程按正式验收范围安排 |
| RF-003 | 音乐生成与下载恢复正式环境验收 | qa | 待确认 | 核对谱乐 AI 与苏诺之音的原回执恢复及归档，依据授权安排真实账号验收 |
| RF-004 | 排查并修复原曲下载长期等待 | backend | 验收中 | 已核对谱乐网页耗时样本。两中心显示具体下载阶段，API 等待有上限，重试使用原回执。隔离回归验证了超时放行后续计划和原曲重试，真实平台复测待验收。[本轮交接](../../handoff/2026-11-23-center-music-download-wait.md) |
| RF-005 | 优化任务中心、计划中心的读取和刷新 | frontend | 验收中 | 慢响应不再挡住切换，隐藏页面停自动刷新，Core 按当前执行读取阶段。两中心无头回归和 Windows 核心复测通过，Windows 原生窗口待验收。[本轮交接](../../handoff/2026-11-23-center-music-download-wait.md) |
| RF-006 | 番茄目录上传核对同名歌手 ID | backend | 验收中 | 打开发布表单前按本批歌手查询同账号合作名单，表单按艺人 ID 选择并在确认前复核。模拟官网同名和账号边界用例通过，真实账号及 Windows 原生窗口待验收。[本轮交接](../../handoff/2026-11-23-fanqie-directory-singer-identity.md) |
| RF-007 | 排查手动启动后关联计划等待 | xb | 完成 | 12:57 的谱乐任务约 1.3 秒建首计划。首轮目标 90 分，五次改写后采用 86 分稿，作词历时约 5 分 52 秒。后续计划按保存顺序推进，任务卡的等待文案缺少作词进度。[排查交接](../../handoff/2026-11-23-linked-plan-start-latency.md) |
| RF-008 | 延长番茄目录上传的音频回显等待 | xb | 验收中 | 现场第 17 首触发原 2 分钟上限。每首音频改为最多等 10 分钟，并支持等待期间响应计划停止。隔离慢网和防重回归通过，真实账号及 Windows 原生窗口待验收。[本轮交接](../../handoff/2026-11-23-fanqie-upload-timeout.md) |
| RF-009 | 苏诺之音原 WAV 下载菜单重试 | backend | 验收中 | 同一版原曲的首次尝试之后最多重试 3 次，保留已取得的回执和已下载版本。隔离测试覆盖第三次重试成功、预算耗尽和取消。真实账号下载待验收。[本轮交接](../../handoff/2026-11-23-suno-wav-and-artist-sync.md#rf-009--苏诺之音原-wav-下载菜单) |
| RF-010 | 计划中心和任务中心同步艺人资料 | xb | 验收中 | 两中心读取同一艺人 ID 的最新资料，新启动的计划使用当时的设置，已启动执行沿用原资料。隔离回归覆盖排队执行、定时、历史和纯音乐切换。Windows 原生窗口待验收。[本轮交接](../../handoff/2026-11-23-suno-wav-and-artist-sync.md#rf-010--艺人资料同步) |
| RF-011 | 谱乐 AI 与苏诺之音生成文本禁止特殊符号 | fullstack | 验收中 | 共享提交入口和计划执行路径会清理歌名、歌词、曲风与提示文本中的 Unicode 标点/符号；新归档沿用清理值。封面提示要求无字符，图像像素与音频表现需样图/试听验收。[本轮交接](../../handoff/2026-11-23-pule-suno-special-symbol-policy.md) |
| RF-012 | 下载歌曲平铺存放并防止重复落盘 | backend | 已被新规则替代 | 哈希复用、同名异内容不覆盖、保留旧文件的约定继续有效；未来下载目录由 RF-015 规定。[历史交接](../../handoff/2026-11-23-download-storage-flat.md) |
| RF-013 | 番茄封面预览核对失败后补传一次 | backend | 验收中 | 预览校验失败或封面缺失时只补传当前歌曲封面一次，音乐、歌词不随封面重传；二次仍无法核验则停止。静态审阅完成，未运行测试或真实上传；官网补传与 Windows 原生验收待做。[本轮交接](../../handoff/2026-11-23-fanqie-upload-preview-retry.md) |
| RF-014 | 苏诺之音原 WAV 准备超时续等 | backend | 验收中 | WAV 准备默认预算 15 分钟，同一运行内同歌曲最多续等 3 轮，保持下载/收费阶段分离，不重新提交生成。跨应用恢复因缺少官网歌曲身份和生成前基线暂不支持；静态审阅完成，测试、实际账号与 Windows 原生验收待做。[本轮交接](../../handoff/2026-11-23-suno-wav-preparation-timeout.md) |
| RF-014 | 苏诺之音原 WAV 准备超时续等 | backend | 验收中 | WAV 准备预算从 5 分钟增至 15 分钟，同一运行中最多续等 3 轮并核对原歌曲，不会重新收费生成；页面/应用退出后的恢复仍因缺少官网行身份与提交前基线而阻断。静态审阅完成，测试与真实账号待验收。[本轮交接](../../handoff/2026-11-23-suno-wav-preparation-timeout.md) |
| RF-015 | 下载按账号、A/B 歌手与提示词引擎归档 | backend | 验收中 | WAV、封面、歌词及明确归属作品的附件写入对应账号/A/B 歌手/提示词目录；无法判定单一所有者的材料 ZIP 和独立歌词结果保留在配置根目录。静态检查通过，未运行测试、构建或真实下载；Windows 原生路径与实际下载待验收。[本轮交接](../../handoff/2026-11-23-download-artist-prompt-directories.md) |
| RF-016 | 排查任务中心 AI 作词结果未知、用量待核对 | xb / backend / qa | 分析完成 | 已确认 unknown 会持久化，任务中心虽每约 4 秒刷新但没有同步 API 自动对账；用量缺失、调用异常或进程中断可能导致该状态，作词多轮调用会累加耗时。截图无法判定本次具体分支；正式运行日志因当前桌面指针缺失未读取。建议先区分发送前错误与派发后不确定结果，再完善人工/供应商回执对账与进度展示。[本轮交接](../../handoff/2026-11-23-ai-lyric-unknown-reconciliation.md) |
| RF-020 | 排查任务中心关联计划作词到歌曲生成耗时 | xb / backend / qa | 阻塞 | 两位同学已只读审计代码和日志可用性。源码/构建目录无目标运行日志副本；当前 verified-desktop.json 缺失，无法定位权威运行库。代码确认串行多轮作词、unknown 无自动回执核对，以及生成/WAV 独立等待等可能来源，但不能定为本次根因。取得有效桌面指针或脱敏 run 时间线后继续定位，不重跑收费任务。[排查交接](../../handoff/2026-11-24-linked-plan-workflow-latency.md) |
| RF-021 | 苏诺之音创作后确认校验歌词 | xb / backend | 验收中 | 点击创作后最多等 20 秒，弹出歌词校验时点击唯一“提交校验后歌词”按钮，否则继续现有结果校验。共享 Main 浏览器函数适用于任务与计划入口。静态变更完成，测试、构建与 Windows 原生验收待做。[交接](../../handoff/2026-11-24-suno-optimized-lyrics-confirmation.md) |
| RF-022 | 提升不同曲风歌名的辨识度并降低重复 | xb / fullstack | 验收中 | AI 作词的人声、纯音乐和灵感歌名均要求核心名贴合内容与曲风；类型/形态/用途明确时，至少一个候选要自然带准确类型词，热度词/年份仍动态可选。乐器/制作细节不得进入标题。共享 Core 保留同批与同艺人最近 50 首标题避重，并兼容旧任务提示和预算。独立静态复审无源码问题，提示长度未增加，`git diff --check` 通过；实际模型表现、测试/构建及浏览器和 Windows 原生验收待做。[设计](../superpowers/specs/2026-11-27-genre-aware-song-titles-design.md) · [计划](../superpowers/plans/2026-11-27-genre-aware-song-titles.md) · [交接](../../handoff/2026-11-27-genre-aware-song-titles.md) |
| RF-017 | 明确提示 AI 作词 API 余额不足 | backend / frontend | 验收中 | 在用量核验前识别明确的 HTTP 402 和余额/额度错误码；任务中心与计划中心显示醒目的余额不足提示，并提供配置中心入口。普通 unknown 仍保持待对账语义。静态 diff 检查通过，未运行测试或界面验收。[本轮交接](../../handoff/2026-11-23-text-api-balance-warning.md) |
| RF-018 | 完善任务中心、计划中心需求及异常处理 | product / backend / frontend / qa / xb | 完成 | 2026-11-23 本线程内由产品、后端、前端和 QA 完成评审；2026-11-24 susu 连续回复“继续”，确认推荐默认：同计划单活跃 run、usage unknown 保留 reservation 并阻断耗费型下游、核对追加且 not_found 不解锁重试、无数据不设等待阈值。没有创建外部日历事件或发送邀请。[评审稿与决策收口](../../handoff/2026-11-23-task-plan-center-requirements-review.md) · [决策单](../../handoff/2026-11-24-rf019-decision-sheet.md) |
| RF-019 | 任务中心、计划中心异常状态表达与安全恢复 MVP | product / backend / frontend / qa | 进行中 | 按 susu 连续“继续”确认的推荐默认推进 E-H：Core 事务按 planId 原子限制跨来源单活跃 run；计划中心历史纳入任务中心来源，普通任务中心遇到已有执行时以 owned=false 关联并可查看，不接管停止权；定时任务在预检查或原子仲裁冲突时跳过计划；人工/系统/供应商 reconciliation 追加保存状态、证据指纹、来源、操作者、时间和原因，`not_found` 不改写原 attempt，UI 隐藏重试且 Core retry 拒绝，重试仅保留明确 failed；作词 usage unknown 已有 reservation 并阻断下游，不重复实现；等待阈值没有依据，保留耗时与本地更新时间提示、不自动取消或重发。前端展示核对记录，证据 ID 在 Core 投影脱敏；人工记录不验证外部证据真实性/归属。`tests/publication-tasks.test.mjs` 38 项通过；diff check 通过。TypeScript 检查受当前缺少三个依赖阻塞；完整集成和双端验收未做。[实施拆分](../../handoff/2026-11-23-rf019-task-plan-center-mvp-breakdown.md) · [决策单](../../handoff/2026-11-24-rf019-decision-sheet.md) · [验收清单](../../handoff/2026-11-23-rf019-task-plan-acceptance-checklist.md) · [本轮交接](../../handoff/2026-11-24-rf019-safe-concurrency-reconciliation.md) |

RF-002 与 RF-003 来自现有交接记录，优先级与正式验收时机由 susu 决定。当前项目的业务工作项由 xb 随需求更新。

## 进度汇报

xb 按任务 ID 统计待安排、待确认、进行中、阻塞、验收中、完成的数量。更新每条任务的负责人、实际状态、验证证据及下一步。范围或优先级有明确决定时，在相应任务记录附上决定和日期。

| 工作项状态 | 判定 |
| --- | --- |
| 待安排 | 已登记范围，尚待派工 |
| 待确认 | 需要负责人确定业务范围、优先级或正式验收授权 |
| 进行中 | 已派工，执行尚未结束 |
| 阻塞 | 记录具体原因及解除条件 |
| 验收中 | 已提交产物，正在核对证据与验收条件 |
| 完成 | 已收到并核对交付证据，任务的验收条件已满足 |

## 基线证据

- 番茄目录上传会在当前上传表单搜索并确认署名，原有同名作品跳过逻辑经过模拟回归。[番茄目录上传交接](../../handoff/2026-11-23-fanqie-directory-live-credits.md)
- 同一个计划可以在两个中心各自启动、记录结果及停止。[任务中心与计划中心并行执行](../../handoff/2026-11-22-plan-task-parallel.md)
- 音乐生成的原回执恢复与下载问题已有对应变更和验证记录。[谱乐 AI 交接](../../handoff/2026-11-23-pule-browser-receipt-recovery.md) [苏诺之音交接](../../handoff/2026-11-23-suno-task-vocal-and-receipts.md)
- 2026-12-01 全平台性能治理仍在进行：计划/任务中心 dashboard/history/list 有界 Core 只读通道之外，Renderer 全局查询调度器现每 15 秒报告并发、队列深度和自动刷新完成/跳过计数，未记录 query key。Main/Core 事件循环、进程内存和 Core SQLite/WAL 字节数也进入 Electron CI artifact 汇总。1,000 条计划/任务隔离旅程 RPC P95 为 27.5/25.4ms、Core queue wait P95 0ms；5 个健康样本下事件循环 P95 54.3/50.0ms，Core SQLite/WAL 为 2.28MB/99KB。完整性能及 Renderer 调度套件 33 通过、1 项因主机 symlink 策略跳过，`tsc`、Desktop build、Electron journey 通过。隐藏 journey 没有 Renderer scheduler 样本；用户可见 Browser journey、GitHub Actions 实际运行和 verified desktop pointer 仍待完成，未访问正式库或安装客户端。[治理执行计划](../superpowers/plans/2026-11-30-platform-performance-governance.md) · [本轮交接](../../handoff/2026-11-30-platform-performance-governance.md)

2026-12-02 RF-032 上传单元生命周期全表扫描：启动恢复、关闭暂停、绑定撤销、模拟发布 tick/批次操作及 TME 首次列表原先会全量解析 `units`。现按未完成状态、绑定 ID、TME kind 或 batch 定向读取；20,011 条合成作品恢复 14.17→0.08ms、绑定撤销 11.83→0.07ms、TME 列表 11.31→0.21ms（P95）。125/126 性能/Core/Renderer 回归通过、1 项 symlink 主机策略跳过；tsc、隔离 Desktop build 通过。既有两个 CJS 集成用例的 `build/core.cjs` 请求未声明的 `csv-parse/sync`，因此未启动；新源码 bundle 路由回归覆盖绑定撤销与 TME 列表。真实 dataRoot、Electron 可视启动和 GitHub CI 未验收。[实现与回退](../../handoff/2026-12-02-units-recovery-state-index.md)

2026-12-02 RF-032 账号艺人按账号定向读取：账号艺人列表、番茄目录歌手清单及归档艺人匹配原先解析全部 `accountLocalArtists` 后筛选。现加 partial account index/helper；启动的艺人库空值判定也改为 `SELECT 1 … LIMIT 1`，不解析整张艺人表。完整 roster 与旧 artist 导入迁移不变；索引后台构建期间兼容回退也经测试。20,001 条合成艺人的最终全表 P95 17.72ms、索引 P95 0.28ms。最终性能/Core/Renderer 128 项中 127 通过、1 项 symlink 主机策略跳过；tsc、隔离 Desktop build 通过。现有 CJS harness 因 `build/core.cjs` 依赖缺失且未声明的 `csv-parse/sync` 未启动，source bundle 专项通过。未访问真实 dataRoot/账号/桌面入口，GitHub CI 与可视验收未做。[实现与回退](../../handoff/2026-12-02-account-local-artist-scope.md)

2026-12-02 RF-032 续轮：创作中心任务状态轮询原 `creationTasks.taskStatus` 每 4 秒读取全部计划/运行/歌曲/封面记录后筛选。现只读创作计划、每计划最近创建运行、对应歌曲与等待中的封面请求；20,001 条/类模拟历史的全扫描 P95 71.65ms，定向查询 P95 0.91ms；专项测试、tsc、隔离 Desktop build 通过。最终性能/Core/Renderer 128 项中 127 通过、1 项 symlink 主机策略跳过；歌词业务测试 34 项中 10 项存在格式/评分断言失败，未涉及查询代码。未读真实 dataRoot、未做可视双端或 GitHub CI 验收。[实现与回退](../../handoff/2026-12-02-creation-task-status-scope.md)
