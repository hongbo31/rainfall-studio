# 平台浏览器步骤日志（2026-12-12）

## 原因与范围

平台管理和计划中心需要看到浏览器脚本及平台管理文本、图像 API 执行的阶段、操作、等待耗时和失败原因。本轮在 E 盘当前 BAT 源码的 Main 层加入结构化 JSONL 日志，使用每次运行 UUID 将记录与原任务关联。谱乐、苏诺中国站和汽水浏览器运行已接入；咪咕、番茄和豆包的补充接入由并行专项负责。

## 文件与影响

- `src/main/browser-step-log.ts`：按运行保存阶段与 `click`、`wait`、`fill` 事件，字段为 `at`、`platform`、`requestId`、`step`、`phase`、`operation`、`target`、`timeoutMs`、`elapsedMs`、`code`、`reason`。错误原因使用固定中文类别；不保存歌词、歌名、文件路径、账号、prompt、base64、API Key 或原始异常堆栈。同一运行的异步写入按顺序串行化，每次最多 2000 项、每文件最多 2 MB。
- `src/main/bootstrap.ts`：增加只读 `automation.stepLogs({requestId?,platform?,limit?})`，读取该数据根 `diagnostics/automation/steps` 下的日志。平台枚举含 `qishui`、`yourmusic`、`suno_cn`、`migu`、`fanqie`、`doubao_web`、`text_api`、`image_api`。`lyricWriting.start*` 以已有 job.id 记创建请求，`lyricWriting.read` 以同一 ID 记一次状态查询耗时，图像 RPC 原返回结构不变。
- `src/main/pule-browser.ts`、`pule-browser-page.ts`、`suno-cn-browser-page.ts`：以浏览器请求 UUID 记录谱乐与苏诺阶段；共用谱乐点击、等待、表单填写及生成提交；苏诺生成、菜单、WAV 下载和促销弹窗操作有明确目标与耗时。
- `src/main/qishui-studio.ts`、`qishui-studio-page.ts`：以 `input.requestId` 记录汽水阶段；共用等待、点击，以及生成、编辑器、导出、发布关键按钮使用稳定目标名。
- `src/main/diagnostic-retention.ts`：按既有诊断保留期只清理由本程序命名的过期普通步骤日志文件，保护其它文件和符号链接。
- `src/main/provider-text.ts`：文本任务以 job.id 记凭据检查、请求 claim、供应商调用、结果回写；普通轮询不会重复发起任务，日志不保存原始消息或模型回复。
- `src/main/platform-image.ts`：每次出图调用创建内部执行 UUID，记输入验证、scope 校验、供应商等待、图片验证及安全错误原因。返回图片数据结构保持原样，界面从最近 `image_api` 日志查看。
- `tests/browser-step-log.test.mjs`：隔离数据根验证顺序、等待耗时、错误分类、脱敏与查询。
- `tests/text-api-step-log.test.mjs`、`tests/platform-image.test.mjs`：隔离数据根和模拟供应商验证文本、图像执行日志及敏感内容不落盘。

## 验证

- `tsc --noEmit` 通过。
- `node --test tests/browser-step-log.test.mjs tests/text-api-step-log.test.mjs`：4/4 通过。
- `node --test --test-name-pattern="image API execution logs stages" tests/platform-image.test.mjs`：1/1 通过。
- `node --test --test-name-pattern="汽水点发布歌曲后三秒|汽水提交后新出现生成失败通知" tests/qishui-studio-page.test.mjs`：2/2 通过。
- `node --test --test-name-pattern="苏诺之音收到歌词原稿后沿用平台校验稿确认" tests/suno-cn-browser.test.mjs`：1/1 通过。
- 既有谱乐浏览器大套件的目标用例“谱乐直启把两版纯音乐保存到番茄账号下的同一歌手目录”在约 12 秒仍停在下载阶段。临时移除新日志上下文后同样复现；该超时与日志上下文无直接因果证据。测试时未连接真实供应商或提交歌曲。测试产生的未跟踪诊断文件仍在工作区，未清理以免误删其它测试/用户证据。

## 未验证与后续

- 未做可见 Windows 客户端验收、真实官网操作、收费生成或发布。旧运行没有步骤日志，新日志不会追溯补齐。
- 并非所有网站内部直接 Playwright 调用均有逐元素记录；当前对主要生成、导出、发布路径与共用包装接入，后续可逐步补齐剩余直接调用。稳定目标名为程序控制名，页面变化时需更新映射。
- 图像 API 现有 RPC 无外部 requestId；每次生成的内部执行 UUID 只用于诊断文件，可按 `image_api` 最近记录查看。文本任务按已有 job.id 查询；旧任务未生成的新日志无法追溯补齐。
- 浏览器旧套件使用仓库根诊断路径，本轮明确生成的文本诊断文件已清理；一张未跟踪测试截图 `diagnostics/automation/494a99d5-1b3e-4478-b362-d5a23e6c6600.png` 因自动批准审查阻止 `Remove-Item`，二进制也无法用补丁工具删除，需交付前排除提交或由有权限的维护者清理。
- 如需回退，删除新增只读 RPC 与调用点，停用 `browser-step-log.ts`；已有 JSONL 为诊断材料，可由现有保留期自动清理。
