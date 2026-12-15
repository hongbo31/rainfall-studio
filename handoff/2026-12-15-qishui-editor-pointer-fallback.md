# 汽水编辑器入口命中检测回退

2026-12-15，E 盘源码检出。

「素素_汽水」《浮光筏》的提交阶段失败于 `QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT`。本机操作明细对应请求 `b9977e45`：首次编辑器入口等待 300 秒，随后三次各等 5 秒重试，四次都记录 `QISHUI_SONG_DETAIL_ACTION_POINTER_BLOCKED`。失败截图中歌曲详情面板仍显示本曲和可见的「编辑器」按钮。因此这次不是缺少入口，也不是候选尚未生成；现有点击器把命中探测无结果当作持续阻塞，反复等待和重试没有改变动作路径。

- `src/main/qishui-song-detail-action.ts`：常规网页命中检查仍优先执行。若歌曲详情入口唯一、可见、启用，但所有探测点均无命中，只调用一次 Playwright 强制输入点击，并记录 `song-detail-action-pointer-fallback`；点击已发出后不重复。带 `beforeReleaseClick` 的发行按钮不走该回退，保留原先的发布前检查与确认边界。
- 该共用点击器也服务汽水经典编辑器、AI 写歌详情入口及同曲恢复路径；Windows 客户端和浏览器版共用 Main 实现。
- 未触碰数据库、作品文件、浏览器账号资料；未重放《浮光筏》，也未打包、发布或切换客户端入口。

## 验证与回退

`node node_modules/typescript/bin/tsc --noEmit` 通过，`git diff --check` 通过。未运行自动化测试，未做官网真实账号或可见客户端验收；`verified-desktop.json` 不存在，桌面指针未改。需要回退时，仅撤销 `qishui-song-detail-action.ts` 新增的一次性回退分支，并保留此交接中的历史诊断记录。
