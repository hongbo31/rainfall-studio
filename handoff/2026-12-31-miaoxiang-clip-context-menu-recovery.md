# 妙响 AI 音轨分离右键落点与失败恢复修复

时间：2026-12-31

## 对应现场

- 失败任务：`番茄音乐_妙响_东北土嗨曲` / `回村过大年`
- requestId：`c2471f6a-9427-459b-a3ea-433a8030fbb4`
- runId：`e1a90087-a9bb-4ba4-9b8e-0632bc46e6d5`
- 失败步骤：`editor-find-split-menu`
- 错误码：`QISHUI_AI_SPLIT_MENU_UNAVAILABLE`，随后恢复对话时报 `QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE`
- 证据：
  - `browser-dev/data/diagnostics/automation/42ce073c-c91a-44e9-84e0-c60085ada79f.png`
  - 同目录 `.html` / `.json`
  - `466e3c3b-c01f-4b51-81bc-f38e5217d0d8.png`
  - `browser-dev/data/diagnostics/automation/steps/qishui--c2471f6a-9427-459b-a3ea-433a8030fbb4.jsonl`

## 原因判断

1. 11:33:59 的步骤日志显示源轨音量控件、波形 canvas 和右键点击动作均在几十毫秒内返回；11:34:30 的失败截图中右键菜单仍展开，底部可见“音轨分离”。
2. 脱敏 HTML 不保留中文文本，但保留了真实结构：`.custom-menu-*`、`.trackSeparation-gyraFO`、`.trackSeparationLabel-*`、`.options-qhIyzZ`、`[role="menu"]` 和两个 `.subMenuItem-*`。因此不能简单判断为“完全没有右键”；旧等待对文本、唯一节点和菜单重绘/禁用态较严格，可能在菜单已出现时仍未完成识别。
3. 分轨失败后的外层恢复返回原对话并重新打开详情/编辑器。第二张诊断截图显示时间轴已变空，随后虚拟对话列表中的原歌曲卡 30 秒不可用，最终形成 `QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE`。对尚未保存为独立工程的 AI 片段，返回对话重开可能卸载当前 clip，不能作为分轨菜单的首选重试方式。

## 本次修改

文件：`src/main/qishui-ai-song-page.ts`

- 编辑器内本地重试改为在同一波形片段的两个横向位置（约 38%、62%）发起右键，重试间只发送 `Escape` 关闭残留菜单，不离开当前编辑器。
- 右键前读取 canvas 实际 bounding box 并计算片段内坐标；合成 `contextmenu` 兜底也复用同一落点，避免始终点在固定中心或轨道头部。
- 菜单等待从“必须恰好 1 个匹配节点”放宽为“至少 1 个可见门户节点”，hover/点击使用最后一个可见匹配，兼容 React 残留门户和嵌套 label。
- 继续使用新版结构化菜单选择“两轨 / 人声+伴奏”，不误点“全轨”；保留旧版“2轨/双轨”文本兜底。
- AI 导出外层 `ai-restore-original-song-editor` 不再把分轨提交前错误纳入“返回对话并重开详情”的重试集合。分轨瞬时问题由编辑器内本地重试处理，耗尽后保留当前编辑器和诊断现场，避免空时间轴与候选消息二次丢失。经典编辑器自己的恢复流程未改。

## 验证

- `npm run typecheck`：0 错误。
- `node --test tests/qishui-ai-song-page.test.mjs`：106/106 通过，duration 约 626s。
- 未启动、重启或操作可见客户端，未执行真实妙响分轨、导出或下载。

## 未验证与后续

- 离线 DOM 仿真不能证明真实官网已经接受右键坐标、hover 二级菜单和“两轨”提交；需在用户授权的下一次真实任务或“从原任务补导”中核对：
  1. 右键音频片段波形；
  2. 悬停/点击“音轨分离”；
  3. 选择“两轨（人声+伴奏）”；
  4. 等待人声/伴奏轨或分轨任务受理；
  5. 继续导出并核对下载文件。
- 已生成但导出待核对的任务不要重新提交音乐生成；优先从原任务/原工程补导。若再次失败，保留新的 PNG、HTML、JSON 和 steps jsonl。
- 本次仅源码与交接变更，未打包 EXE、未更新热更或桌面入口。

## 回退

- 本次改动集中在 `splitQishuiAiSongWithLocalRetries`、`splitQishuiAiSongTwoTracks`、`splitQishuiSourceTrack` 和 `exportQishuiAiSong` 的外层可恢复错误列表。工作区还存在此前任务的未提交修改，回退时按上述函数精确撤销，不要整文件 `git checkout`。
