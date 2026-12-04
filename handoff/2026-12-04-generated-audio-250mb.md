# 生成歌曲原音频支持单文件 250 MB

2026-12-04，北京时间。

## 原因

「引水归眠」在 11:15:44 接收 B 版 WAV 时记录 `PULE_AUDIO_SIZE`。同轮 A 版已保存在该轮暂存目录，文件长 82,910,556 字节，并有校验哈希。其 B 版临时文件在失败后回收，现有记录没有保留准确长度。旧计划 WAV 下载和 Core 归档分别检查 80 MiB。谱乐 API 网络接收和返回音频也分别限制 50 MiB。只调整某个入口仍会在其他步骤发生相同故障。

## 方案与改动

- `src/shared/music-download.ts` 统一生成后原始音频下载上限为每个文件 250,000,000 字节。A、B 分别校验。完成官网准备后，下载传输本身有独立的时间预算，最长 20 分钟。
- `src/main/pule-browser*.ts` 和 `src/main/pule-wav-transfer.ts` 校验 WAV 格式、长度和哈希，原始文件落盘。谱乐网页内嵌播放也按块接收，并绑定已核对的歌曲与媒体地址。
- `src/main/plan-pule.ts`、`src/core/plan-pule.ts` 和 `src/shared/plan-pule.ts` 传递每版文件的大小和 SHA-256，Core 在当前计划范围内定位和核验暂存文件。苏诺继续识别已有检查点，重试时使用已确认的原歌曲和已下载版本。
- 谱乐 API 在 `src/core/workflow/yourmusic.ts` 使用同一上限，通过受校验的 TLS 流直接落盘。Live Music、生产流程、素材工作台与 Core 交接经过验证的暂存文件。相关入口在 `src/core/workflow/music.ts`、`src/core/index.ts`、`src/core/studio.ts`、`src/main/live-music.ts`、`src/main/production-flow.ts`、`src/main/material-workbench.ts`、`src/main/provider-audio-download.ts`、`src/core/provider-audio-import.ts`、`src/core/production-integration.ts`、`src/core/material-integration.ts` 和 `src/main/bootstrap.ts`。
- 影响苏诺之音网页及谱乐 AI 网页和 API 中已接通的生成下载流程。新增超限提示，沿用原任务、作品版本、已验证文件和独立归档记录。参考音频上传和发行范围依各自入口策略执行。

## 验证

- 两处源码的计划专项各通过 8 项。苏诺用例实际接收两份各 250,000,000 字节的 WAV。B 版多出 1 字节时停在下载，重试复用 A 版，只向原作请求 B 版，生成仅提交一次。谱乐网页与 API 归档采用文件回执，并校验哈希。
- 浏览器专项 E 通过 5 项，C 通过 9 项，覆盖精确大小、超限、晚到文件的清理和真实无头浏览器内嵌媒体分块接收。谱乐 API 与 Live Music 各通过 6 项新增边界及文件交接测试、15 项兼容测试。生产流程和素材工作台也在两处通过文件交接测试。
- 完整计划测试的既有失败名称与基线一致，E 为 20 项，C 为 22 项。E 的旧谱乐流程等待用例在基线同样超时。定向日志、类型检查、Windows 后台构建和原 BAT 的隔离构建记录在同级构建目录下 `music-download-250mb-20261204/`。
- 正式账号和可见 Windows 客户端待验收。浏览器版随原 BAT 下次正常启动生效。

## 回退与旧记录

源码回退备份位于同级构建目录的 `music-download-250mb-20261204/source-before-music-download-250mb`。保留作品档案和旧苏诺 WAV 检查点。

「引水归眠」报错时已保存原作品回执和 A 版校验记录。新版可在原执行上「重试此阶段」续取 B 版，B 版实际大小以重新接收时的文件为准。
