# 妙响纯音乐开关（2026-12-23）

00:31 的计划在 `music_submit` 检测到创作表单和创作模式后，点击「纯音乐」开关等待约 25 秒，报 `QISHUI_STUDIO_PURE_MUSIC_UNVERIFIED`。现场脱敏 DOM 显示标题、可见滑块和供状态回读的原生 checkbox 分别处于同一组控件内。

`src/main/qishui-studio-page.ts` 在带「纯音乐」标签的当前开关中，将实际点击目标改为 `//label[text()="纯音乐"]/../div/div[@aria-hidden="true"]`。仍用同一开关的 checkbox 回读状态，确认稳定后继续填写。无标签的旧版控件沿用原定位。计划和工作台共用这个适配器。

`tests/qishui-studio-page.test.mjs` 用脱敏结构和被挡住的外层复现原失败。相同测试哈希下，修改后核对滑块只点击一次，延迟回读成功后才写入输入框，模拟只提交一次并返回本次候选。旧版控件同组复跑通过。[隔离证据](E:/WYX/wyx/rainfall-studio-build/qishui-pure-switch-20261223-082416)

定向回归 4/4，通过新旧开关、经典纯音乐和专业带词与纯音乐切换。TypeScript、隔离构建、浏览器 HTTP 工作坊和 Windows 隐藏窗口烟测通过。当前检出已有 `tsconfig.json` 的删除改动，隔离验证用 Git 中的配置副本。

回退时仅撤回这次的滑块定位和相应用例差异。本轮未重新生成现场作品、接管已有任务、切换入口或发布安装包。
