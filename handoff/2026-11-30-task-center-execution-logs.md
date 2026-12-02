# 任务中心执行日志

## 目标

在任务中心每次执行记录中保留关联计划、歌曲和自动化步骤的时间线，使失败能定位到具体计划、歌曲、阶段及阶段原因。

## 改动

- `src/shared/publication-tasks.ts`：增加日志类型、来源类别和独立执行日志/去重游标键；旧任务日志仍兼容。
- `src/core/publication-tasks.ts`：将任务状态日志与关联计划活动合并到历史接口；按活动来源指纹追加，避免任务状态轮询重复写入；按现有诊断保留期清理。
- `src/core/publication-task-integration.ts`：将每个关联计划的计划状态、歌曲状态、阶段尝试、平台发布状态和失败原因整理为活动日志，并接入谱乐/苏诺页面操作事件。
- `src/shared/pule-browser.ts`、`src/core/plan-pule.ts`：定义并校验浏览器操作步骤；按当前计划运行/歌曲/阶段将事件写入本地设置记录。
- `src/main/plan-pule.ts`、`src/main/pule-browser-page.ts`、`src/main/pule-wav-transfer.ts`、`src/main/suno-cn-browser-page.ts`：将打开页面、检查登录、填写信息、上传音频、提交生成、改名、下载、接收文件及封面等步骤等待写入完成后再继续。
- `src/renderer/pages/PublishCenter.tsx`、`src/renderer/publication-tasks.css`：任务中心“记录”按时间展示任务、计划、歌曲、步骤和发布日志类别。

## 影响与兼容

- 每个任务运行的执行日志单独存储，按运行 ID 归属；任务状态日志继续放在原运行记录中。
- 关联计划的阶段状态、歌曲状态和发布状态由任务中心轮询时归并；谱乐与苏诺的浏览器步骤在执行当下持久化，因此较快的页面操作也不会被轮询间隔漏掉。
- 保留已有 `run.logs` 数据并在“记录”中继续显示。功能上线前已经结束的运行不具备已丢弃的操作历史；再次读取时只能补记仍存在的当前计划状态。
- 浏览器端和 Windows Electron 端共用 Core/Main 流程与同一任务中心页面实现。

## 验证

- 对本轮涉及文件运行 `git diff --check`：通过。全仓差异检查仍能看到此前其他改动在 `src/core/database.ts` 与 `src/core/workflow/provider-text.ts` 的尾随空格，本轮未触碰这些行。
- `Start-Rainfall-Browser.bat -BuildOnly`：成功，按完整指纹 `4aaf5c960367376c95e1d3d009974f24f98289bb96519faf1ceed70593285184` 完成构建；Vite 报告大分块体积提示。
- `tsc --noEmit`：失败于其它代码/依赖问题：`src/core/workflow/provider-text.ts` 的 `errorCode` 声明顺序；`src/main/fanqie/directory-run.ts` 的下载跟踪联合类型；`src/main/fanqie/native-upload.ts` 的 Locator 类型；缺少 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator`；`src/renderer/pages/BrowserPublishWorkbench.tsx` 的 RPC 选项类型。本轮日志实现涉及的类型没有出现在诊断中。
- 未运行测试套件；未打开浏览器预览、原生客户端或桌面应用；未核对生产数据或真实自动化运行；未更新 `Rainfall Studio 音乐客户端.lnk`。

## 未验证事项

- 原生界面打开记录、长时间任务保留期、多个同时运行任务的历史隔离尚未实机验收。
- 其他非谱乐/苏诺浏览器集成会记录每个计划阶段/平台发布状态，但其内部页面操作若没有事件接口，只能看到阶段边界。
- 历史旧运行不会重建早先未落库的细步骤。

## 后续与回退

- 后续可为新增平台自动化沿用 `PuleStepSchema` 对应的事件写入方式，并在集成层增加具体操作名称；不要把歌词、提示词正文或密钥放入诊断日志。
- 如需局部回退，可移除 `stepProgress` RPC 及 `plan-center:activity:` 的采集，保留 Core 历史合并；再移除日志分类 UI。旧 `run.logs` 不需要迁移或删除。涉及多个已有改动的文件应按本轮新增代码块回退，不整文件还原。
