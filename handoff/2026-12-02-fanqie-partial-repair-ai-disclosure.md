# 番茄局部修复与 AI 声明交接

日期：2026-12-02

## 现象与日志定位

用户提供的目录上传日志显示，失败歌曲是本批第 37 首“深潭夜卧补肾助眠纯音乐”。最早的传输异常在 sequence 2757：`upload:audio` 回读超时，后续自动进入 `upload:timeout-readback` 和 `repair:song`。日志显示歌词、封面、标题和三类署名经历了分项校验/修复；艺人选择与确认回读均成功。

最终失败发生在 sequence 2831 的 `song:readback`，原始脱敏错误为 `FANQIE_METADATA_READBACK_REQUIRED:ai-usage`；sequence 2832 将同一异常传播到 `directory:form`。没有 `browserCode`，因为此处并非 Chromium 网络错误或 Playwright 控件异常，而是应用主动检查发现表单的 AI 作品声明与预期不一致。此前的音频回读超时已经被后续流程接住，并非本次最终中止的错误。

## 根因

`fillSong` 支持仅重填失败字段的部分修复，但 `declare-ai` 原先仅在 `fields` 未提供的完整填充中执行。音频上传在初次填充早期超时后，恢复流程只重传或修复缺失材料和字段；AI 声明因此留在番茄新歌卡片的默认值。等到其它字段修好，最终读回才识别出 `ai-usage` 不匹配。

另一个诊断问题是，trace 的错误分类只接受纯 `FANQIE_...` 代码，不接受带字段后缀的 `FANQIE_METADATA_READBACK_REQUIRED:ai-usage`。于是应用层字段断言被误报成通用 `FANQIE_BROWSER_OPERATION_FAILED`。这解释了 UI 提示与日志底层原因不一致。

## 修复

修改文件：

- `src/main/fanqie/directory-form.ts`：在长文件传输前设置 AI 声明，完整填充和部分恢复都执行幂等选择。选项已正确时只读回，不重复点击；不正确时按预期选择并核验。
- `src/main/fanqie/directory-trace.ts`：将已知元数据字段后缀错误码分类为 `FANQIE_METADATA_READBACK_REQUIRED`，具体字段仍保留在脱敏的 `failure.message`。
- `src/shared/fanqie-downloads.ts`：增加明确的歌曲信息回读不一致提示。

这样，遇到音频超时等中间错误后，局部修复不会遗漏 AI 声明；若该字段仍无法读回，执行日志和页面错误也能直指表单元数据校验。

## 验证与边界

- 对照了日志 sequence 2750–2832 和 `fillSong`、`readSong`、trace 错误分类路径；检查了改动差异。
- 对相关文件运行 `git diff --check`，没有空白错误。没有运行项目测试、类型检查、构建或浏览器/桌面操作。
- 没有修改原始执行记录、数据库、账号配置或歌曲素材；没有重放任何上传，也没有触发签约或合同确认。
- 原始 `upload:audio` 回读超时仍可能由官网处理或网络延迟触发；本次仅修复其恢复路径漏设 AI 声明，若音频超时继续复现，应单独根据上传开始/重试/文件状态日志排查传输原因。
- 源码工作区已修改，未构建或更新已安装客户端。桌面入口验收需遵循当前 verified-desktop 指针和用户授权边界。

## 回退

只回退上述三个文件中本交接对应的小改动：恢复 `declare-ai` 的 `if (!fields)` 条件、删除 trace 中带后缀元数据码的分类分支，并删除新增的 `FANQIE_METADATA_READBACK_REQUIRED` 消息映射。保留这些文件里其它既有工作区修改。
