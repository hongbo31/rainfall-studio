# 苏诺文生音乐字段合并与表单控制诊断（2026-12-02）

## 改动

- 计划中心的苏诺文生音乐节点只保留一个上游字段映射，标签为“音乐风格 / 文生灵感来源”。这个值同时用于归档风格和官网文生音乐的创作灵感，不再让用户分别映射两个同义字段。
- 直接执行面板在文生音乐模式下也只显示一个“音乐风格 / 文生灵感来源”输入，提交时把同一文本传给苏诺之音的风格与灵感参数。自定义模式仍按原表单填写风格、歌词等参数。
- 新配置以 `inputs.style` 为规范字段。读取旧计划时优先使用 `style`，仅在缺少它时回退读取 `inputs.inspiration`；编辑并保存后统一写入 `style`，不改写历史运行快照。
- `SUNO_CN_CONTROL_UNAVAILABLE` 曾由一个宽泛的表单准备错误捕获器产生：模型加载、布局、活动弹窗、登录检查、模型选择、模式切换、灵感填写、纯音乐开关和自定义参数等阶段的未分类错误都会被折叠为同一个码。新错误码使用固定操作阶段和异常类别（如 `SUNO_CN_CONTROL_TEXT_MODE_TIMEOUT`），关键字段读回不匹配也分别记录。错误原因只保留固定阶段和粗略类别，不写入页面内容、选择器或原始 Playwright 错误文本。
- 计划执行记录和直接执行面板均可把新码翻译为具体的表单阶段提示；旧执行记录里的 `SUNO_CN_CONTROL_UNAVAILABLE` 和 `SUNO_CN_FORM_VALUE_CHANGED` 仍有兼容提示。
- 计划文生音乐字段解析优先读 `inputs.style`，旧字段回退仍保留。苏诺外的 YourMusic 自定义调用显式使用 `custom`，仅用于保持类型明确，运行行为不变。

## 对这次错误的判断

旧错误码只能说明失败发生在苏诺页面初始化创作表单的宽泛区间，不能据此断定是加载慢、模式切换失败或字段填写失败。错误捕获位于 `beforeGeneration` 和官网提交按钮之前，因此这类表单准备失败不会提交本次生成请求。由于当次日志只留下泛化码，现有截图无法还原是哪一个控件失败；下一次同类错误会留下阶段与异常类别，便于继续定位。没有通过延长等待时间或重试未知点击来掩盖具体失败。

## 文件与影响

- `src/renderer/components/PlanWorkflowForm.tsx`：计划节点合并字段、旧计划规范化和摘要显示。
- `src/renderer/components/PuleBrowserGeneration.tsx`：直接面板使用同一输入，并显示新诊断提示。
- `src/renderer/plan-execution-labels.ts`：阶段/异常类别和读回不匹配的错误翻译，保留旧码兼容。
- `src/shared/plan-workflow-fields.ts`、`src/core/plan-workflow.ts`、`src/core/plan-pule.ts`：schema、计划校验和字段映射兼容。
- `src/main/suno-cn-browser-page.ts`：苏诺表单准备步骤诊断。
- `src/main/plan-pule.ts`：明确旧自定义模式调用的默认模式类型。

业务字段契约与 Renderer/Main 逻辑共用，因此同一改动适用于 Browser 入口和 Windows 客户端代码。没有生成或修改任何歌曲、任务数据或账号配置。

## 验证与边界

- 全量 `node_modules/.bin/tsc.cmd --noEmit --pretty false` 退出码 0。
- 本轮相关文件 `git diff --check` 退出码 0；Git 提示部分现有工作文件会从 LF 转为 CRLF，没有空白错误。
- 未运行测试、构建或真实苏诺网页操作；未触发收费生成，也未打开客户端。真实网页控件定位和具体账号下的执行结果仍未验证。
- `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 当前不存在，因此没有读取正式数据目录、打包或更新桌面入口。
- 之前这次失败的确切控件步骤仍不可恢复。需要等下一次执行若仍失败时查看新增阶段码；若已成功则无需重放旧歌曲。

## 回退

没有创建提交。需要回退时，只从本轮相关文件撤销上述字段规范化、阶段错误映射和错误提示改动；逐个审阅本轮差异，不要整文件还原，以免覆盖同一工作区中其他未提交工作。旧配置不需要数据迁移。
