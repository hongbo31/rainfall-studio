# AI 作词历史分页与启动读取优化

## 原因

页面初次读取历史时，Core 把 lyricJobs 和 inspirationJobs 的全部 JSON 载荷读入并解析，再排序并生成摘要。20,000 条合成历史（约 36.4MB JSON）在本机内存 SQLite 的 P95 为 357.2ms。Core 初始化恢复也曾通过 repo.all() 解析两张表所有记录，只为恢复 state=dispatching 的任务。

## 改动

- src/core/database.ts：为两张历史表添加创建时间索引，以及 ready/dispatching 状态部分索引；增加有上限的 keyset 页读取和按状态读取，并按统一 query telemetry 报告 SQL/JSON 时间。超过原有大表阈值时继续走异步索引迁移机制；索引构建期间按 Repository.prepare 的既有兼容路径读取。
- src/core/lyric-writing.ts：带分页参数时最多返回 100 项，默认 50 项；无参数 list() 保持旧完整数组 API。启动恢复只读取 dispatching 任务，ready() 只读取 ready 任务。
- src/core/studio.ts：转发 lyricWriting.list 的可选分页参数。
- src/shared/lyric-writing.ts、src/renderer/pages/LyricWriting.tsx：增加共享分页参数/结果类型；页面首次读取 50 条，保留“加载更多”以访问全部历史。
- .github/workflows/performance-regression.yml、tests/performance/lyric-writing-history-page.test.mjs、tests/core-performance.test.mjs、tests/lyric-writing-ui.test.mjs：为 20k 合成历史、游标排序/覆盖、启动恢复、Studio.call 参数校验、无参数兼容建立 Core 性能门禁，并覆盖 Browser/共享 Renderer 加载更多交互。
- handoff/PROJECT-HANDOFF.md、docs/project/board.md、docs/superpowers/plans/2026-11-30-platform-performance-governance.md：同步记录背景、结果与未验证项。

## 影响与兼容性

用户每次进入 AI 作词页只解析当前 50 条记录；之后手动加载下一页，不截断可访问历史。并列时间戳顺序保持旧 API 的稳定顺序，页面可以无遗漏地逐页访问。所有既有记录只读；新索引为可重建 SQLite 索引，不迁移/改写作品、音频、封面或账号资料。无参数 lyricWriting.list() 仍返回旧数组，既有调用不受影响。浏览器与 Electron 使用相同 Renderer 页面，Electron 的 core call route 传递相同参数。

## 验证

- 合成 10,000 lyricJobs + 10,000 inspirationJobs，并另加 1 条 ready 与 1 条 dispatching 记录。
- 分页聚合的 ID 顺序与旧全量 list() 一致；覆盖相同 createdAt 跨页、无重复、无遗漏。启动只读取 dispatching 数据并仍标记其为 unknown，ready 队列仍返回 ready 记录。
- 首 50 条重复 30 次 P95：2.45ms；门槛 50ms。此 P95 为本机内存 SQLite synthetic fixture，不代表真实磁盘库。
- workflow 等价全性能/Core/Renderer 集合 125 项：124 通过、0 失败、1 项因 Windows 主机策略不能创建 symlink 而跳过。
- 作词分页 Core 性能测试 3/3、Studio IPC 路由测试 1/1、AI 作词 Chromium UI 测试 3/3；全仓 TypeScript 检查通过。
- 隔离 Electron Main/preload/Core/Renderer Desktop build 通过，输出位于 ../rainfall-studio-build/lyric-writing-history-desktop-build。
- 另单独运行 tests/lyric-writing.test.mjs 与 tests/lyric-writing-ui.test.mjs：37 项中 27 通过、10 失败；失败集中于歌曲内容格式/风格分隔、标题空格、模型提示词断言及评分/重试状态。作词历史分页改动未触碰这些生成/评分规则；本轮未定位它们的来源，后续需单独复核。

## 未验证范围

没有当前 verified desktop 指针，因此没有打开/重启桌面客户端，也未读取真实 dataRoot。尚未做真实 Electron preload/Main/Core IPC 的作词分页性能旅程、旧大数据库异步索引迁移资源测量或 GitHub Actions。本轮 Chromium UI 使用 mock IPC，覆盖共享 Renderer 行为但不代表可视桌面验收。

## 回退方法

恢复上述源码、共享类型、UI、性能 workflow 与测试文件到本改动前的版本即可回退逻辑；无需恢复任何用户数据。遗留的新增索引可由 SQLite 忽略，也可以在确认没有旧应用并关闭数据库后按索引名删除：lyric_jobs_created_at_idx、inspiration_jobs_created_at_idx、lyric_jobs_ready_idx、lyric_jobs_dispatching_idx、inspiration_jobs_ready_idx、inspiration_jobs_dispatching_idx。
