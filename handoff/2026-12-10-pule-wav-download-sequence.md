# 谱乐 WAV 下载后续流程

## 原因

最新计划中心执行在 `music_assets` 下载阶段报 `PULE_WAV_LINK_TIMEOUT`。同一失败截图显示歌曲的“更多”菜单已打开，但“下载导出”分组仍处于折叠状态；脚本只查找“下载 WAV”条目，没有展开分组。另一个定位缺口是确认弹窗只匹配 `section[role="dialog"]`，未覆盖常见的 `<div role="dialog">` 结构，因此页面若以这种容器呈现“下载文件”按钮，等待器就看不到它。

## 修改与影响

- `src/main/pule-browser-page.ts`：基于已核验的歌曲 ID 打开该歌曲的“更多”菜单；找不到 WAV 项时，只展开唯一可见的“下载导出”分组，等待 WAV 操作项后再点击。菜单项缺失和分组无法展开会给出独立错误码，便于下一次从截图和阶段日志确认位置。
- 下载确认框改为匹配 `[role="dialog"]` 和 `.el-dialog`，内部仍要求有“下载文件”或“重试”按钮，避免把普通页面操作误当下载框。原有下载逻辑等待文件按钮、点击按钮、接收浏览器下载或音频响应并完成本地保存。
- WAV 顺序仍为 A 后 B；每首完成保存后，独立谱乐浏览器任务继续保存对应歌词和生成封面。任务中心的计划流在两首 WAV 保存后进入既有封面阶段，歌词在音乐提交前已由作词阶段生成并保存到作品。不会重提已提交的音乐任务。
- C 盘 Windows 工作区和 E 盘 `Start-Rainfall-Browser.bat` 实际源码同步修改。

## 验证与未验证

- C/E `node node_modules/typescript/bin/tsc --noEmit`：通过。
- C/E `git diff --check -- src/main/pule-browser-page.ts handoff/PROJECT-HANDOFF.md handoff/2026-12-10-pule-wav-download-sequence.md`：通过（仅有 Git 的换行符提示）。
- E 盘 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly`：通过；fingerprint `667aa7b04fed4539ec1adecd2c5b70a485069bf6b4b81b02ba1129d13a233835`，私有快照 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-4383d905`。检查脚本确认 BuildOnly 在 `Start-Process` 之前返回，快照源码 SHA-256 与 E 盘源码相同。本轮未启动新 Electron 窗口；未运行浏览器或实际音乐任务。
- 未启动可见工作台/浏览器，未运行真实音乐生成或下载；弹窗和两首落盘仍待用户自验。

## 回退

只回退本文件所列的 WAV 分组展开和确认弹窗定位改动，删除本文件及 `handoff/PROJECT-HANDOFF.md` 对应条目。保留作品库、账号 profile、运行日志、其他未提交修改和历史构建快照。
