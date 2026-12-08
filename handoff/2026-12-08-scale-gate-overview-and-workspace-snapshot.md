# 2026-12-08 性能治理续轮：增长门禁、首页系列与工作区快照

## 原因与范围

上一轮的 Windows 性能工作流分别把 1 倍、10 倍候选与相同规模旧版比较，却没有检查候选本身在 10 倍数据量下的固定结果查询增长。首页 `Overview` 每次读取所有系列，并对全部系列的作品 ID 发起名称批读；原有首页合成旅程以空系列运行，遗漏这一扇出。完整 `Studio.snapshot()` 虽已避开作品历史，但仍加载全部投稿额度桶及其账本，并发送给日常页面。

本轮保留现有完整 API、作品库和配置。正式数据根只能取自当前 Windows 用户的 `verified-desktop.json`；该指针本机不存在，因此未读取正式库，也未切换桌面入口或启动可见客户端。

## 修改

- `.github/workflows/performance-regression.yml`、`scripts/performance/compare-core-scale-growth.mjs`、`tests/performance/core-scale-growth.test.mjs`：候选 1 倍和 10 倍各 30 次样本后，比较 16 个固定结果的索引读取。P95 上限为 1 倍的 2 倍或绝对 0.15ms 中较高者；缺探针、样本或规模不符直接失败。全量及结果行数随规模增长的查询仍按同规模旧版比较。
- `src/core/database.ts`、`src/core/studio.ts`、`src/core/index.ts`、`src/shared/schemas.ts`、`src/shared/offline-acceptance.ts`、`src/renderer/query-scheduler.ts`、`src/renderer/use-series.ts`、`src/renderer/pages/Overview.tsx`：新增 `series.page`，按 SQLite 旧版 rowid 顺序每次取 50 条；首页仅展示首批，管理面板支持加载更多，展开单条时才读取其作品名称。原 `series.list` 保留给其他页面和旧调用方。旧页返回晚于保存后刷新时会被丢弃。
- `src/core/studio.ts`、`src/shared/schemas.ts`、`src/renderer/main.tsx`、`src/renderer/pages/BrowserPublishWorkbench.tsx`、`src/main/bootstrap.ts`、`src/main/publish-workbench.ts` 及两个共享方法白名单：新增 `snapshot.workspace` 给主界面和浏览器发布台，保留完整 `snapshot` 的所有投稿额度余额语义。轻量返回的 `resources.submissions` 为空数组，仍读取当日 cost/candidate、账号、艺人、配置等页面字段。因 `ensureBucket` 可能写库，新方法未进入 Core 并发只读白名单。
- `tests/performance/overview-series-page.test.mjs`、`tests/performance/snapshot-submission-growth.test.mjs` 及直接挂载主 UI 的测试 mock：加入真实 Repository、无头 Renderer 的规模和兼容性断言，测试 mock 支持新快照方法。`tests/creation-work-detail.test.mjs` 同步适配首页请求。性能门禁用法补在 `scripts/performance/README.md`。

## 验证结果

- `node --test tests/creation-work-detail.test.mjs tests/performance/core-scale-growth.test.mjs tests/performance/overview-series-page.test.mjs tests/performance/snapshot-submission-growth.test.mjs`：8/8 通过。`node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。隔离桌面构建通过；目标文件的 `git -c core.whitespace=cr-at-eol diff --check` 无空白错误。
- 1,000 系列 × 每系列 100 个作品 ID：首页首屏 1 次 `series.page`、0 次 `works.readMany`，SQL 读取 51 条以判断下一页、只解码展示的 50 条；展开一个系列才读取 100 个作品 ID。旧做法理论上需约 500 个 200 ID 批次。加载更多、失败重试和保存刷新竞态均通过。
- 1 万投稿额度桶、2 万对应账本、10 万无关账本、30 次采样：完整快照逐条余额和旧日期核对通过，P95 约 35.86ms / 1,982,758B；轻量快照 P95 约 0.64ms / 4,870B。查询遥测确认轻量调用不解析投稿桶，相关账本查询返回 0 行；原完整快照继续返回全部 1 万桶。
- 1 倍 1 万、10 倍 10 万作品的 Core 报告，16/16 固定结果查询过增长门禁；候选按输出身份查询约 0.019→0.060ms，比例超过 2 但仍在 0.15ms 绝对噪声预算内。报告在源码同级 `../rainfall-studio-build/performance-20261208-scale-growth/`。
- 新隔离构建 `../rainfall-studio-build/performance-20261208-workspace-scale-final/desktop`：10 倍 Browser HTTP 合成旅程与隐藏 Electron 合成旅程均 `passed=true`、各 1 万计划/任务、零失败。报告分别为同目录 `browser-10x-serial.json`、`electron-10x.json`。两套夹具首次并行启动时 Browser 在播种阶段泛化报错；随后单独串行运行通过，未将首次异常算作页面延迟。
- 完整本机性能测试集 `node --test --test-concurrency=1` 逐一运行 `tests/performance/*.test.mjs`：333 项中 332 通过、0 失败、1 项因本机策略不允许创建文件符号链接而跳过；用时约 475.9 秒。逐项日志在同一隔离目录的 `performance-suite.log`。

## 未验证与后续

- 公开 GitHub Actions 目前没有本工作区修改的成功托管运行；本地未提交的多项工作和远端版本不同，不能把本机门禁称作托管通过。
- 原 `tests/publish-workbench.test.mjs` 单独运行仍有 2 项旧测试失败：一个使用固定旧 `build/ui` 或旧任务列表 fixture，另一个期望 Suno 打开 `suno.com`，当前会使用 `fixture.invalid`。用本轮新构建路径重试后，任务导航可见但仍卡在旧任务数据断言；该文件不属于 Windows 性能工作流。后续应单独更新其数据夹具及平台登录预期，勿据此推断轻量快照故障。
- 正式库规模、可见 Windows 客户端、真实账号/外部平台和完整托管 CI 未验；现有 `verified-desktop.json` 缺失，按项目约定不得猜测正式库位置。下一轮优先完成可提交的隔离性能分支与托管 CI，再做已验收桌面入口的只读性能核对和可见验收。

## 回退

如首页行为回归，撤销 `series.page` 路由及 `Overview/use-series` 分页调用并恢复旧 `series.list`；其他页面本来仍用旧接口。如日常快照字段缺失，主界面及发布台可暂回旧 `snapshot`，完整 API 未删除。门禁误报可先核对固定结果白名单和 30 次原始报告，再仅调整跨规模比较器；不要删除旧版同规模对照或正式数据。
