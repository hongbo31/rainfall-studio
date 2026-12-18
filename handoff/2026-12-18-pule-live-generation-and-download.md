# 谱乐 AI 真实生成与双 WAV 下载验证

2026-12-18 01:47 至 01:55，使用计划「谱乐AI_国风技法随机结构」绑定的真实 DeepSeek 和谱乐账号，在隔离库后台执行一次。运行 ID 为 `84a507a6-5a81-4ce8-abf2-cd0aaba227ae`，范围为作词、谱乐生成和双曲下载。生产计划与账号原始文件用于只读取得当前配置和浏览器资料。运行记录和文件输出保存在隔离验收目录。

## 结果

- DeepSeek 正常完成作词、评分和取名。谱乐在 01:48:03 记录唯一一次生成派发，01:49:22 确认两个独立的曲目 ID。
- 两首官网下载、导入及归档已通过。A 版《石桥东》为 390.6935 秒、75,013,326 字节，B 版《旧信封缄》为 356.3335 秒、68,416,206 字节。两份为 48 kHz 双声道 PCM WAV，全量解码通过，归档文件 SHA-256 与库内音频版本相符。
- 整轮计划停在「待封面」，本轮验收到音乐资产成功为止。

## 异常与恢复

- 提交计划前出现 `ROUTE_PROFILE_CHANGED`。保存的文本配置为 DeepSeek 第 4 版，账号当前使用同一模型的第 5 版。通过计划中心正常保存接口刷新隔离副本，保存流程同时将风格模板快照版本从 1 刷新至 5，并显式补上默认的自定义作曲模式。正式计划仍引用旧快照，后续编辑时重新保存可完成同样的路由刷新。
- 实际谱乐下载页捕获到「下载 WAV 音频」弹窗和可用的「下载文件」按钮。两个媒体请求均返回 HTTP 200 及 `audio/wav`。首次下载耗时较长，两个保存回执均有效。按同一回执完成只读下载核对，生成派发总数仍为 1。
- 第一次归档返回 `FFPROBE_MISSING`，原因是验收进程的入口位于隔离目录根，缺少应用约定的媒体工具相对目录。当前和候选预览快照的 `tools/media/ffprobe.exe` 均存在。将验收入口放到 `build/` 并接入现有媒体工具后，只重试 `music_assets`，用原回执与已下载的 WAV 完成归档。正式工具路径与源代码此次无需变更。
- 临时谱乐浏览器资料已清理。正式计划数据库未写入此次运行记录，发布流程未执行。

## 验收证据

- [执行记录](E:/WYX/wyx/rainfall-studio-build/pule-live-plan-4n6hAq/report.json)
- [A 版页面元素](E:/WYX/wyx/rainfall-studio-build/pule-live-plan-4n6hAq/download-probe-moMWKg/page-elements.json)
- [B 版页面元素](E:/WYX/wyx/rainfall-studio-build/pule-live-plan-4n6hAq/download-probe-L020xy/page-elements.json)
- [石桥东 WAV](E:/WYX/wyx/rainfall-studio-build/pule-live-plan-4n6hAq/downloads/番茄音乐/素素/锤七叶/石桥东.wav)
- [旧信封缄 WAV](E:/WYX/wyx/rainfall-studio-build/pule-live-plan-4n6hAq/downloads/番茄音乐/素素/锤七夜/旧信封缄.wav)
