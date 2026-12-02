# 苏诺文生音乐纯音乐开关定位修复

日期：2026-12-02

## 问题与原因

计划第 29 次执行已完成 AI 作词并填写文生音乐灵感描述，随后报告“苏诺之音设置纯音乐选项失败（等待超时）”，明确指出生成请求尚未提交。用户提供的页面 HTML 显示纯音乐控件结构为 `.pure-music` 下的 Element Plus 开关：用于状态的 `input.el-switch__input[role="switch"]` 已挂载，但它是隐藏 input；可见操作面是 `.el-switch__core`。

文生音乐分支把开关 input 传给 `visible()` 过滤器，再等待该 locator `attached`。隐藏 input 被过滤掉后，等待无法成功。自定义模式没有经过该过滤器，因此同一开关模式正常。

艺人类型传递链经静态核对无误：`withWorkflowArtist` 从艺人默认值经 `artistSongType()` 确定 `songType`；Plan Pule 阶段按 `plan.songType === "instrumental"` 设置 `custom.instrumental`；提交任务前还会检查它与艺人 scope 的 `songType` 一致。当前快照 `voice: "instrumental"` 应对应启用纯音乐选项。

## 修改与影响

- `src/main/suno-cn-browser-page.ts`：文生音乐分支直接定位 `.pure-music input.el-switch__input[role="switch"]` 读取状态，继续在状态不符时点击可见 `.pure-music .el-switch__core`，并保留原有状态回读校验。
- `handoff/PROJECT-HANDOFF.md`：增加本轮项目交接摘要。

该修复只影响苏诺之音文生音乐模式下纯音乐开关的定位。既有失败执行记录保留；没有访问或改写生产数据库、账户配置、作品素材，也没有向供应商提交生成请求。

## 验证与未验证事项

- 静态核对用户提供的 DOM，确认隐藏状态 input 和可见 switch core 的结构。
- 静态追踪艺人 `voice`、计划 `songType`、Pule 输入 `instrumental` 至浏览器开关，并检查提交前一致性保护。
- 未运行测试、类型检查、构建或真实浏览器/供应商操作。
- 当前没有可用的 `verified-desktop.json` 数据目录指针，因此没有接触正式客户端或更新桌面入口；客户端中的修复尚未交付。

## 回退

如需撤回，将 `src/main/suno-cn-browser-page.ts` 的文生音乐纯音乐定位恢复为旧 `visible(form.locator(".pure-music [role=\"switch\"]"))` 行，并同步撤回本文件及 `handoff/PROJECT-HANDOFF.md` 中对应摘要。
