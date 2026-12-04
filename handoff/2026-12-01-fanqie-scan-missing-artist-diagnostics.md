# 番茄扫描遗漏与歌名上限诊断（2026-12-01）

## 发现

- Fanqie 扫描器此前在 `src/core/fanqie-downloads.ts` 将歌名限制为 40 字；共用材料校验、手动上传包和标题查询也有 40 字限制。41–50 字音频会在扫描材料校验阶段变成 `FANQIE_TITLE_INVALID`，不能进入 ready 列表。
- 扫描器按当前账号前缀找到本地目录后，只接受名称匹配 `accountLocalArtists.profile.singer` 或第二歌手配置的目录。未匹配目录会被 `continue` 静默略过；若同账号还有其他匹配目录，不会触发整体 `FANQIE_DOWNLOAD_ARTIST_FOLDER_NOT_RECOGNIZED`，日志也没有指出被跳过的目录。
- 当前只读检查用户列出的 11 个 G 盘目录：24 个支持格式的音频分布在 5 个目录；1 个路径存在但为空，另 5 个用户列出的路径当前不存在。24 个现存歌名均少于 40 字。一首《棉被蒙住的呼吸深度睡眠安神催眠曲》缺配套封面。故 40 字上限是已确认的代码缺陷，但不能解释这 24 首当前文件；若其中的文件未显示，账号艺人目录映射是待核实的代码路径。
- `%LOCALAPPDATA%\\RainfallStudioLauncher\\verified-desktop.json` 缺失，未读取或猜测正式运行库中的实际账号艺人设置与扫描 `trace.jsonl`，因此不能把目录匹配推断当作此次的已证实根因。

## 变更

- `src/core/fanqie-downloads.ts`：扫描标题长度上限改为 50；扫描诊断记录未匹配的账号艺人文件夹名和数量。
- `src/core/fanqie.ts`：上传材料标题校验上限改为 50。
- `src/main/fanqie/upload-broker.ts`：单曲上传 bundle 与查询输入标题上限改为 50；作者名仍为 40。
- `src/main/fanqie/catalog-lookup.ts`：官网目录查询允许标题及翻唱后缀达到新上限。
- `src/shared/fanqie-downloads.ts`：错误提示同步为 50 字。
- `src/main/fanqie/directory-trace.ts`：安全过滤后将最多 100 个未匹配目录名写入本地扫描日志，名称单项最多 120 字符。
- `handoff/PROJECT-HANDOFF.md`：记录原因、现场数量、影响和验证边界。

## 验证

- 静态核对 Fanqie 扫描、材料验证、单曲上传和官网查询的标题上限，已全部统一为 50；作者名、原唱名等非歌名限制保持 40。
- 对用户列出的目录只读枚举文件名、扩展名和同名 sidecar，不读取音频内容、不执行上传。
- 未运行测试、类型检查、构建或桌面客户端；未读取实际 `trace.jsonl` 或数据库。

## 后续 / 回退

新版扫描的 `artist-folders` trace 会给出 `matchedArtistDirectoryCount`、`unmatchedArtistDirectoryCount` 和 `unmatchedArtistFolders`。取得当前桌面指针后，可据该 trace 对照账号艺人设置确认具体漏扫目录。若需回退，将以上 Fanqie 标题上限恢复为 40，并移除 `unmatchedArtistFolders` 相关 trace 字段和记录；作者名限制保持原值。
