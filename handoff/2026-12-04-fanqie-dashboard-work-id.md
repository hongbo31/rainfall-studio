# 番茄音乐作品 ID 获取实施交接

2026-12-04，北京时间 · RF-041

## 功能与范围

- 数据看板选中番茄音乐时，在「刷新记录」旁显示「作品ID获取」。弹窗要求手动选择一个已配置的番茄账号。获取范围是该账号本次扫描到的全部合资格记录，使用 50 条一页的 Core 快照读入，独立于看板分页和筛选。
- 浏览器复用所选账号的专属登录会话，在本批页面按「作品管理 → 成品发行」搜索。检查官方账号绑定、当前搜索请求、响应页数和可见结果行。登录失效时可打开专属窗口后继续。账号的官网身份需要确认时，引导到账号管理「同步官网资料」。现有投稿和签约操作使用各自的页面。
- 只将可唯一核对的完整字符串 ID 即时回填。已有官方 ID 或格式有效的旧人工作品 ID 保留。旧占位号、缺 ID 且有投稿证据的目录、直接上传、计划和人工记录可进入候选。回填用独立关联保存原记录来源及官网账号，事务防止覆盖或重复占用 ID。作品 ID 查询可命中已回填结果。
- 无结果、同名难以确认与查询失败在明细里列出歌名。普通搜索失败有界重试，登录、账号、限流和布局异常保留对应提示。停止后可以继续查询已保存结果，重新获取时扫描仍缺 ID 的记录。

## 涉及文件

- `src/renderer/components/PublicationHistory.tsx`、`FanqieWorkIdLookup.tsx` 和 `src/renderer/publication-history.css` 提供入口与进度。轮询接入 `src/renderer/query-scheduler.ts`。
- `src/main/fanqie/work-id-runner.ts`、`work-id-page.ts` 负责逐首查询，复用 `catalog-session.ts`、`account-sessions.ts` 的登录和页面归属。`src/main/bootstrap.ts` 接入两端共用的可信接口。异常截图和日志进入番茄现有诊断路径。
- `src/shared/fanqie-work-id-backfill.ts`、`src/shared/schemas.ts` 声明接口。Core 入口和分段读取位于 `src/core/index.ts`。候选和事务写入位于 `src/core/fanqie-work-id-backfill.ts`。`src/core/publication-history.ts` 和 `src/core/fanqie-publication-history.ts` 兼容旧来源并将已核对 ID 投影到看板。SQLite 关联存放在设置库的 `fanqie-work-id:` 和 `fanqie-work-id-claim:` 项中。

## 验证

- 定向和既有回归 32 项通过。覆盖 Browser HTTP 无头看板、显式账号选择、分页、慢速结果渲染、19 位相邻 ID、登录与停止、已打开的其他页面、跨账号并发、1,001 条候选及既有看板性能测试。
- 隔离 Windows 隐藏 Electron 通过了实际 preload、看板入口与离线限制验证。构建后的 Core UtilityProcess 通过 IPC 返回三页共 103 条候选，三页数量为 50、50、3，回填后按完整 ID 查询命中。
- TypeScript、差异检查和浏览器后台构建通过，已核对候选源码哈希。旧目录查询套件另有两个失败，分别为目录歌手文件夹未识别和旧夹具响应 JSON 校验，均在改动前的隔离候选复现。
- 未登录真实番茄、执行真实投稿或读取正式作品库。实测官网搜索触发和页面返回待验收。本机未找到正式桌面版本指针，Windows 可见窗口验收及桌面入口切换待完成。

## 回退

回退以上入口、执行器、候选投影及接口后用同一预览入口构建。保留 SQLite 关联与原投稿回执，回退版本按原规则读取投稿回执。
