# 咪咕、番茄、豆包执行步骤日志（2026-12-12）

## 原因与范围

计划中心和平台管理需要查询每次自动化的等待、点击目标、实际耗时和失败原因。咪咕原有诊断只含阶段，番茄有独立目录追踪，豆包只记录任务状态；本轮在这些既有流程上接入 Main 共用只读步骤日志，不改变提交及回执判定。

修改 `src/main/migu/portal-page.ts` 的共用控件等待与点击，`src/main/migu/portal.ts`、`portal-template.ts`、`portal-outcome.ts` 的文件上传、模板填写和失败音频删除；`src/main/migu/publication.ts` 为手动批次生成独立 UUID，计划批次沿用 runId。`src/main/doubao-browser.ts` 记录模式选择、输入、发送、首次会话就绪与回复等待；`src/main/doubao-lyric-runner.ts` 由统一日志上下文记录阶段和失败。`src/main/fanqie/directory-run.ts`、`src/main/fanqie/upload-broker.ts` 为目录、手动操作、艺人新增及授权建立每次运行日志上下文；`src/main/fanqie/directory-trace.ts` 将既有 begin/ok/error 及耗时镜像至统一日志；`src/main/fanqie/native-upload.ts`、`first-step.ts`、`authorization.ts`、`artist-creation.ts` 记录上传、确认、协议预览与艺人新增的关键点击和等待。新增 `tests/fanqie-unified-step-log.test.mjs`、`tests/migu-unified-step-log.test.mjs` 验证点击、等待、错误可写入和按本次运行 ID 读取。

统一日志只写固定步骤代码和固定元素标识；歌词、提示词、文件路径、账号及原始浏览器错误栈不写入。番茄既有独立 trace 保留。

## 验证

- TypeScript `tsc --noEmit` 通过。
- 番茄与咪咕统一日志写读定向测试 2/2 通过。
- 番茄授权定向 24/24 通过；咪咕关键入口与模板定向 2/2 通过；豆包正常模式与新会话定向 2/2 通过。
- 番茄艺人创建定向 2/2 通过。
- 咪咕 portal 筛选运行 12 项中 9 通过、3 失败；失败包括批次表单与音频入口断言，尚未完成与本次改动的差异归因。
- 豆包浏览器模式错误用例单跑 1/1 失败，抛出 `DOUBAO_MODE_UNAVAILABLE`；此用例不经过本轮新增的发送/回复操作，尚未完成差异归因。
- 番茄目录表单大套件运行期间有多项失败并中止；本轮专门日志写读测试通过。

浏览器预览与 Windows 客户端共用 Main 执行器和 JSONL 日志接口，类型检查覆盖两端；真实账号、原生窗口和正式发布未执行。

## 未覆盖与回退

本轮明确记录共用操作包装的目标、时限及耗时。最后一轮又为 `src/main/fanqie/work-id-page.ts` 的 5 处填写/点击、`directory-signature.ts` 的 5 处点击/等待、`catalog.ts` 的 2 处翻页/等待和 `catalog-session.ts` 的 2 处登录状态等待加入逐步日志；`src/main/migu/password-login.ts` 的登录入口、密码页填写与提交也已逐步记录，账号和密码值不写日志。番茄目录表单内部分重复定位仍归入外层 begin/ok/error trace；这些内部定位没有独立的用户写操作。番茄原 trace 的步骤若只有 `ok/error` 而无 `begin`，本次统一日志没有可计算的实际耗时。部分只读状态检查在没有运行日志上下文的调用路径下不会另建日志文件；计划详情的 requestId 映射由 xb 一并处理。

需要回退时撤去上述 Main 埋点与两项新增测试；既有独立诊断和正式数据无需迁移。历史步骤文件可继续只读，旧版本不依赖它。
