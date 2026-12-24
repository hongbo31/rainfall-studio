# 妙响经典歌曲编辑器进入与原音轨核对

2026-12-21，用户报告工程文件过多时，点击歌曲详情的「编辑器」后无法进入工程。此前《暖阳伴花香》的 20:32 任务记录了入口点击和多次原音轨等待超时，无法从旧日志判断卡在打开工程还是加载音轨。

## 实现

- `src/main/qishui-song-detail-action.ts` 对经典歌曲详情的外层「编辑器」采用可信指针点击，在悬停后复核落点。
- `src/main/qishui-studio-page.ts` 和 `src/main/qishui-ai-song-page.ts` 先确认进入工程，再核对本次候选对应的原轨与波形。只接受新出现的工程界面或与本次歌曲匹配的轨道，原轨核对失败时保留单轨与三轨的检查结果。经典打开和导出使用同一确认逻辑。
- 官网出现新的明确工程数量提示时，记录 `QISHUI_EDITOR_PROJECT_LIMIT` 和 `editor-project-limit-notice`，停止现有打开重试。官网无明确提示且未确认进入时记录 `QISHUI_EDITOR_OPEN_UNCONFIRMED`。进入后原轨未就绪时记录 `QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT` 或 `QISHUI_EDITOR_SOURCE_EMPTY`。工程初始化保留原有最长 90 秒的等待预算。
- `src/shared/qishui.ts` 与 `src/renderer/plan-execution-labels.ts` 对应显示工程数量、编辑器打开和原轨加载状态。

## 验收范围

使用隔离的后台 Chrome 会话，从妙响已有作品中随机抽到《微醺敬流年》（04:08）。真实进入编辑器后看到一条同名原音轨并核对其波形。只执行到原轨确认，未重新生成、导出、发布或删除工程。日志为同级构建目录 `qishui-editor-entry-20261221-205416/live-final.log`。

`tests/qishui-studio-page.test.mjs` 回放官网工程数量提示、无进入回执、进入后无源轨以及同曲波形延迟。官网工程数量过多由用户现场确认，新增提示识别使用隔离页面回放。

经典流程定向 10/10，AI 与发行入口回归 7/7。TypeScript、隔离桌面构建、浏览器真实 Core 和 Windows 隐藏窗口烟测通过。对应日志为 `classic-project-limit-tests.log`、`ai-project-limit-tests.log`、`typecheck-project-limit.log` 和 `build-dual-project-limit.log`。

## 交付与回退

当前 Windows 客户端和浏览器入口未切换。需要回退时，从上述源文件和测试撤回本条交接对应的编辑器改动，保留其他工作树改动、生产作品及工程。

隔离测试的 Chrome 配置副本仍在本轮构建目录下，清理命令被执行策略拦截。
