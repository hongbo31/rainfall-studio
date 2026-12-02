# 苏诺之音文生音乐模式（2026-12-02）

## 改动

- 苏诺之音计划节点新增「自定义模式 / 文生音乐」选择。旧计划和默认选项均保持自定义模式。
- 文生音乐节点可选择上游的歌名、B 版歌名、风格或歌词作为灵感来源。歌名和风格映射继续用于归档命名与封面；文生音乐不再要求单独映射歌词。灵感为空或超过 1000 字时，执行前返回明确错误。
- 苏诺之音的直接执行面板也新增模式选择和灵感输入。两处入口都按已选艺人的歌曲类型设置「纯音乐」开关；Main 再对照艺人配置校验。
- 自动化在文生模式切换到官网「文生音乐」，填写灵感并设置纯音乐开关，然后提交。它以提交前作品列表为基线识别新生成的两首歌曲，按 A/B 歌名改名，再复用现有 WAV、封面和归档步骤。自定义模式的表单和结果识别规则保持原有行为。

## 文件与影响

- `src/shared/plan-workflow-fields.ts` 的音乐节点配置 schema 增加模式和灵感字段；`src/shared/plan-center.ts` 通过该 schema 读取，省略模式的旧配置解析为 `custom`。
- `src/shared/pule-browser.ts`、`src/renderer/components/PuleBrowserGeneration.tsx` 增加直接执行参数和表单。
- `src/renderer/components/PlanWorkflowForm.tsx`、`src/core/plan-workflow.ts`、`src/core/plan-pule.ts` 接入计划节点的模式、上游字段映射、艺人纯音乐类型和参数校验。
- `src/main/suno-cn-browser-page.ts` 分支处理官网文生模式；生成后与自定义模式共用改名、下载和封面处理。`src/main/pule-browser.ts`、`src/main/plan-pule.ts` 传递模式并限制到苏诺之音。
- `src/renderer/plan-execution-labels.ts` 补充可操作错误提示。

## 验证与边界

- `git diff --check` 通过；本轮未运行测试、类型检查、构建或真实官网生成。
- 未启动客户端或操作桌面。`%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 当前不存在，因此没有桌面包或入口更新。
- 官网页面结构依据用户提供的 HTML 和截图定位：模式标签 `文生音乐`、灵感输入 `.song-desc-field textarea`、纯音乐开关 `.pure-music [role="switch"]`、提交按钮 `.create-action .create-btn`。实际账号上的定位和重命名顺序仍待后台验证。
- 文生音乐会自动生成的人声歌词目前不从官网读取；纯音乐仍按现有规则保存音乐风格 TXT。其余生成后的 WAV、封面和归档沿用现有处理。

## 回退

如需回退，只撤销本交接对应的模式配置、表单、计划参数传递和苏诺页面分支，保留仓库中其他未提交改动。模式缺省为 `custom`，所以回退前的计划数据不需要迁移。
