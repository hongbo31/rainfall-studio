# 番茄目录上传前补齐封面和歌词文件

2026-12-05，北京时间。

缺少 JPG 或 PNG 时，旧的目录扫描将歌曲直接列为待核对。缺 TXT 时，文件上传步骤可能因歌词附件未提交而中断。目录发布现在在本批实际上传前，对符合发布条件的歌曲逐首补齐缺项，扫描预览只读。手动目录发布、计划目录发布和签约后的后续批次共用该流程。

- `src/core/fanqie-downloads.ts` 为可补封面的歌曲保留经过检查的音频、歌词和证明。旧归档的 A/B 文件仍沿用原来识别出的歌名。`src/core/index.ts` 提供默认图像 API 配置，`src/main/bootstrap.ts` 通过既有凭据和生成接口输出 1440 × 1440 的 JPG。
- `src/main/fanqie/directory-sidecars.ts`、`directory-run.ts`、`upload-broker.ts` 和 `account-sessions.ts` 接入逐首补齐，写入音频所在目录。缺失的 TXT 使用 `暂无歌词`，明确配置为纯音乐时使用 `纯音乐，请欣赏`。已有封面和歌词直接复用，补齐过程中出现原封面时同样复用。材料写入后重新扫描，再沿用上传校验、回执和回收规则。
- `src/shared/fanqie-downloads.ts`、`src/main/fanqie/plan-directory-publisher.ts` 及扫描界面显示逐首失败原因和待补封面的歌曲。缺少默认图像 API 或 Key、服务失败、文件不可写时保留该首歌及日志，其余符合条件的歌曲可继续。确认提示注明缺封面时按默认图像 API 计费。

## 验证与回退

同级构建目录 `rainfall-studio-build/fanqie-sidecars-b9daeff3` 的 12 项定向回归通过，覆盖确认前只扫描、确认后补齐、纯音乐 TXT、旧版 B 版文件名、并发供图、单首接口失败、后续批次和现有投稿校验。类型检查、共用 Main/Core/preload/renderer 构建和原浏览器 BAT 的 `BuildOnly` 通过。验证通过模拟封面接口和无头页面执行，实际供应商生成、官网对默认歌词的审核及已安装 Windows 客户端待验收。

完整目录测试文件有 32 项既有失败。隔离对照保留此前的窗口关闭修改并移除本轮实现，同一批 32 项仍失败。本轮新增的 3 项目录测试均通过。两轮输出保存在同级构建目录的 `fanqie-downloads.test.log`。

回退时撤销上述源码、发布提示和定向测试。本轮无需数据库迁移。已生成的同目录文件可以继续作为素材使用，原文件与执行记录按现有归档规则保留。
