# 数据看板上传记录显示完整时间

## 原因

歌曲上传记录每行原先只显示 `HH:mm`，日期仅在记录分组标题中展示，容易在查看单条歌曲时遗漏上传日期和秒级时间。

## 改动

- `src/core/publication-history.ts`：将解析出的北京时间显示值由 `HH:mm` 提升为 `HH:mm:ss`。
- `src/renderer/components/PublicationHistory.tsx`：上传时间列改为“上传时间（北京时间）”，每条记录显示 `YYYY-MM-DD HH:mm:ss`。若来源只包含日期或没有可识别日期，分别显示“时间未记录”或“日期待核对”。

## 影响与兼容

- 日期筛选仍按北京时间自然日筛选；排序和来源优先级未变。
- 没有改写已存上传记录，也没有伪造缺失的时间。
- Browser Renderer 与 Windows Electron 共用该列表和 Core 解析逻辑。

## 验证与未验证

- 静态检查：确认日期与秒级时间都由上传时间列输出；未知日期/时间采用明确占位文案。
- 未运行测试、构建或 Browser/Windows 原生验收。
- 未访问或修改真实作品库、账号库或运行配置。

## 回退

将 `src/core/publication-history.ts` 的格式恢复为 `HH:mm`，并在 `src/renderer/components/PublicationHistory.tsx` 恢复仅展示 `song.time` 即可；不要回退整个文件，以免覆盖其他工作区改动。
