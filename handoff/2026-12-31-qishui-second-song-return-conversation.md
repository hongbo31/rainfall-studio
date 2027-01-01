# 汽水双歌曲下载：第二首前返回原对话

日期：2026-12-31

## 背景

真实任务 `6ddb795d-57e7-469d-bded-e46f9526b900` 中，第一首于 12:48:11 关闭导出结果；12:48:12 开始第二首后，只点击了“回到底部”，最终在 12:48:42 报 `QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE`。

用户要求：需要下载两首歌时，应找到此前生成的歌曲列表，点击第二首，并复用第一首的详情、编辑器、分轨等待、导出和下载流程。

真实页面快照还显示，第一首导出后可能仍是“左侧原对话 + 右侧 DAW 工程工作区”的同页分栏，URL 不一定离开原会话；仅比较 URL 会误判为仍在干净对话页。

## 修改内容

- `src/main/qishui-ai-song-page.ts`
  - `QishuiAiSongExportSettings` 增加可选 `conversationUrl`。
  - 导出前规范化原对话地址，移除 `locate_type=music_project`、`locate_payload` 工程覆盖参数。
  - 当当前页不是同一干净对话、URL 带工程覆盖参数，或右侧仍有选中的 `data-tab-key^="project:"` 工程标签时，先回到保存的原对话。
  - 返回后继续使用既有 `locateQishuiAiSongCard(candidate)` 按 `messageId + ordinal + 标题/时长` 定位第二首，不另建第二套导出流程。
  - 返回原对话失败时抛出明确的 `QISHUI_AI_RETURN_TO_SONG_LIST_FAILED`；导航本身的汽水错误码保持原样。
- `src/main/qishui-studio.ts`
  - 普通 AI 双首下载循环和番茄待导出条目循环均传入 `task.view.conversationUrl`。
  - 番茄中断恢复只剩余第二首时也能使用同一原对话地址，不依赖循环下标。
- `src/shared/qishui.ts`
  - 增加 `QISHUI_AI_RETURN_TO_SONG_LIST_FAILED` 用户可见说明。
- `tests/qishui-ai-song-page.test.mjs`
  - 导出夹具的两张歌曲卡都记录 `openedOrdinal`。
  - 新增回归：当前 URL 仍是原会话但右侧打开第一首工程标签时，第二首导出前重新导航到干净原对话，并点击 `ordinal=1`，最终保存第二首音频。

## 验证

- 定向测试：`node --test --test-name-pattern="第二首导出前" tests/qishui-ai-song-page.test.mjs`，1/1 通过。
- 完整测试：`node --test tests/qishui-ai-song-page.test.mjs`，108/108 通过。
- 类型检查：`npm run typecheck`，退出码 0。
- 导出中断回归：`node --test tests/qishui-export-interruption.test.mjs`，3/3 通过。
- `git diff --check` 针对上述源码和测试文件通过。

## 未验证与边界

- 未触发真实汽水/妙响第二首下载、分轨、导出或付费操作；真实站点的虚拟列表滚动和右侧工程标签仍需真机/真账号验收。
- 本次只在自动化后台修改和离线测试，未启动可见客户端、未打包、未更新桌面入口。
- 若真实页面没有可识别的工程标签且 URL 完全不变，现有卡片滚动定位仍负责找回历史消息；若虚拟列表仍不挂载原消息，需要用新的脱敏 HTML/步骤日志补充滚动容器或消息定位选择器。

## 回退

移除 `conversationUrl` 传参、`qishuiAiExportConversation` / `qishuiAiEmbeddedProjectOpen` 前置导航和新增错误文案即可恢复此前直接定位候选卡的行为；新增测试可单独删除。
