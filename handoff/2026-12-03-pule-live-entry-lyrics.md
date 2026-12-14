# 谱曲原稿修复接入浏览器启动入口

2026-12-03，北京时间。RF-037。

## 现场证据

「谱乐AI_国风技法随机结构」02:23 的执行中，《缝完这一针就起身》的 AI 作词最终稿和计划素材逐字一致，均为 806 字符、62 个标点或符号，含 16 行方括号段落标签。浏览器入口当时从 `E:/WYX/wyx/rainfall-studio` 构建私有运行快照 `source-e11ab4cb`。该快照仍在字段校验、计划草稿与 Main 派发三处对歌词使用旧清洗规则。用该快照的 Core 在内存回放同一份素材，待派发歌词为 764 字符、0 个符号。该执行已停止，官网派发结果仍待核对。

前一轮 RF-037 在 Codex 工作树完成了离线验证。用户实际运行的 BAT 从另一个检出构建，源码差异使旧清洗继续生效。

## 修复与影响

- 在 BAT 使用的源码检出同步已验证的送词修复。`src/shared/pule-browser.ts` 校验歌词长度和无效控制字符，保留可见符号、空白和换行。`src/core/plan-workflow.ts`、`src/core/plan-pule.ts`、`src/core/plan-center/index.ts` 为新提交和确认失败后新建的重试使用作词最终稿，并记录尝试格式供以后回执核对。
- `src/main/plan-pule.ts`、`src/main/pule-browser.ts`、`src/main/pule-browser-page.ts`、`src/main/suno-cn-browser-page.ts` 把原稿传入网页歌词框或音乐 API。文本框换行比较遵循浏览器规则。苏诺接收原稿后按官网现有校验确认。已有歌曲的回执继续按提交时的格式续取。保留谱乐同请求 ID 的旧执行去重。
- 应用到启动检出的范围为这八个源文件及对应回归测试。番茄投稿材料派生和更名归档等能力在原独立工作树分别记录。 [原评审和源码交接](2026-12-03-structured-lyrics-handoff-review.md)

## 验证与启用

- 对实际启动检出的隔离副本做前后对照。旧版四项原文断言复现误删，新版 18 项定向离线测试通过。覆盖两个浏览器的送词、谱乐 API、新提交与重试、历史任务认领，以及苏诺官网校验后继续。旧苏诺完整下载夹具的 `PULE_WAV_INVALID` 在修复前后都能复现，送词定向测试通过。
- 实际启动检出 TypeScript 通过。使用同一入口调用的 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 构建 Windows 共用 Main、preload、Core 和 Renderer，生成 `source-00e8fe35`。核对了这份快照的 Core 和 Main 与下一次启动可复用的构建缓存哈希。新快照在内存复跑 02:23 的素材，待派发内容为 806 字符、62 个符号，与原稿逐字一致。
- 用户下一次用原 `Start-Rainfall-Browser.bat` 启动后生效。正式库仅作只读查询。验证使用无头页面和隔离数据，安装版及真实平台送词待各自验收。

回退时先用 `git apply -R -p2 --check` 核对本轮补丁，再在启动检出反向应用 `rainfall-studio-build/rf037-live-entry/lyrics-entry.patch`。保留现有启动快照及数据根。补丁原文件和验后副本在同目录 `original`、`updated`。
