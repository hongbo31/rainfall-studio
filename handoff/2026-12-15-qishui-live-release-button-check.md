# 汽水发行入口现场调试

2026-12-15，Windows 检出

在用户指定的 Chrome 窗口确认《天天美》3:18 详情显示原生「发行全曲」按钮。点击后进入官网预填表单，展开「上传歌曲」确认歌曲标题为《天天美》。停在表单，没有点击「发布歌曲」或接受授权。此次现场验证定位了按钮和页面结果，未重放原失败任务，也未把应用发布执行器接到该浏览器窗口。

- `src/main/qishui-ai-song-page.ts` 原逻辑遇到已展开的详情会先收起，再从对话重查卡片。对话滚动或重新挂载时可能在实际点击前中断。当前会话、候选卡片、歌曲标题、同名候选时长和可区分的封面吻合时，直接沿用已打开的详情，并在发行前复核。证据不足时继续定位本轮卡片。
- `src/main/qishui-song-detail-action.ts`、`src/main/qishui-studio-page.ts`、`src/main/qishui-flow.ts`、`src/main/qishui-session.ts` 使用共用的发行入口等待策略。歌曲详情、本地作品上传和工程导出菜单均确认页面和可见加载标记就绪并稳定 2 秒，最长等待 60 秒。
- `tests/qishui-ai-song-page.test.mjs` 覆盖现场结构中的两张同名卡片、不同封面、不同歌曲时长及已打开的右侧详情，也确认详情切换封面时中止。`tests/qishui-flow.test.mjs`、`tests/qishui-studio-page.test.mjs` 验证本地作品首页和工程菜单不会在加载期间点击发行。

14 项后台定向回归、TypeScript 检查和 Windows 后台构建通过，候选 `source-4ef40aea`。浏览器工作台和 Windows 客户端共用这段执行逻辑，正式桌面入口未切换。需要回退时继续沿用现有正式入口，原歌曲和生成记录可复用。
