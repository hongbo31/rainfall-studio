# 番茄缺封面提示列出歌曲名

## 原因

下载目录扫描结果已为每首歌记录标题和 `FANQIE_DOWNLOAD_COVER_REQUIRED`，`directory:scan` 日志也有 `blockedItems` 歌名，但计划执行结束后只保存通用错误码，没有把歌曲名写进计划详情。扫描页汇总与逐首文案也需要显式展示标题。

## 改动

- `src/renderer/components/FanqieDownloadUpload.tsx`：缺封面汇总提示列出最多 5 首歌曲；更多歌曲显示其余数量。同名歌曲追加对应音频文件名。逐首缺封面提示写成“歌曲《歌名》：缺少对应的 JPG 或 PNG 封面”。
- `src/main/fanqie/plan-directory-publisher.ts`：缺封面导致计划待处理时，将同一组歌曲名写入 `reasonDetail`，由计划详情直接显示；多于 5 首时附剩余数量，同名歌曲追加音频文件名。

## 影响与兼容

仅改提示呈现，使用已有扫描标题与音频文件名；不改变封面匹配规则、上传候选、封面文件、批次指纹或投稿执行记录。renderer 代码由浏览器版和 Windows 客户端共用。

## 验证与未验证事项

从用户日志确认本次缺封面的两首为“棉被蒙住的呼吸深度睡眠安神催眠曲”和“深潭静卧补肾助眠纯音乐”；另有 17 首 ready 歌曲在材料准备阶段遇到 `FANQIE_AUDIO_PROPERTIES`，属于另一项失败。静态核对 `title`、`audioName`、`issue` 到预检及计划详情的呈现路径；`git diff --check` 未发现差异格式错误。未运行测试、类型检查、构建、浏览器或桌面验收。

## 回退

恢复 `FanqieDownloadUpload.tsx` 中缺封面的通用 `blockedMessage` 和原有 `issueText` 返回；恢复 `plan-directory-publisher.ts` 中不生成缺封面详情的逻辑；删除本文件及 `handoff/PROJECT-HANDOFF.md` 顶部对应条目。
