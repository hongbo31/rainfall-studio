# 作品歌词预览跟随所选录音

歌词发布预览按当前作品、歌词版本、所选录音及确认记录更新。切换 A/B 或替换当前录音时发起该范围的新预览，旧范围的回包无法覆盖新预览。每个预览范围独立保存勾选状态。点击保存后若在复核期间切换录音，作废前一次勾选，即使两份录音的哈希相同。

`src/renderer/components/LyricsPublicationPanel.tsx` 复用共用查询队列和响应顺序保护。相同作品的不同录音与手动重读各用独立请求键，避免等待已经开始的旧录音读取。预览在当前作品已加载后请求，使用现有的作品状态刷新，无独立轮询。浏览器和 Windows 客户端共用该渲染组件。现有 `lyrics.preview` 与 `lyrics.confirm` 的请求格式继续适用，此次界面修复无需迁移数据。

`tests/performance/work-lyric-preview-ui.test.mjs` 用无头 Chromium 挂载实际组件，控制各预览回包顺序，核对原稿和纯文本、勾选、安全保存、选中录音替换与读取次数。修改前 2 项均因切 B 只有 `[A, A]` 请求而失败，修改后 2 项通过。将 `tests/fixtures/cover-lyrics-ui.tsx` 和 `tests/cover-lyrics-ui.test.mjs` 改为通过公开接口验证服务端渲染初态，隔离运行 1 项通过。TypeScript 检查通过。原始回归日志在同级构建目录 `performance-governance-lyric-history` 下的 `work-lyric-preview-ui-red.log` 和 `work-lyric-preview-ui-green.log`。

补跑 `tests/creation-work-detail.test.mjs` 时，当前代码和只替换回修改前歌词组件的构建均在等待「下载 B 版」时超时。夹具只有旧快照，没有回答 `assets.readMany`。补齐按 ID 返回资产、作品、系列与修订信号之后，全套作品详情旅程通过，覆盖 B 版原音频下载与系列顺序。性能工作流加入该用例。原始证据为 `creation-work-detail-final.log`。作品编辑的 `onChanged` 会以刚读回的作品覆盖编辑表单。在导入或确认尚未完成时输入、自动保存尚未触发的文字有被覆盖的风险，此处仍需独立验证。当前界面用例使用合成回执，正式作品库及可视 Windows 窗口待验收。

旧库样例覆盖截断 JSON 与错误记录类型。合法 JSON 中缺少版本 ID 或来源的历史行仍可进入预览数组，属于修改前已有的数据异常边界。后续可用合成旧库验证并对缺失字段做降级处理。

回退时只反向应用本条记录涉及的预览、SSR 夹具和定向测试改动，保留 `LyricsPublicationPanel.tsx` 中既有的 `useWork` 修改，移除本交接记录。
