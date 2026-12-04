# 番茄署名缺失错误显示具体艺人名

## 原因

`FANQIE_ARTIST_NAME_NOT_FOUND` 仅映射到固定提示，缺少扫描歌曲中的署名。目录预检虽然已经有歌曲的 `singer`，但批次摘要和执行日志的安全字段筛选没有传递该名称；实时查询合作艺人列表失败时也只保留了错误码。手动上传署名校验同样抛出不带作者名的错误。

## 改动

- `src/shared/fanqie-downloads.ts`：通用提示说明具体名称会出现在歌曲行提示中，保留错误码。
- `src/renderer/components/FanqieDownloadUpload.tsx`：扫描行和批次行显示未匹配的艺人名；全部歌曲被阻断时，摘要显示最多五个不同名称及剩余数量；有详细服务端错误时显示该错误。
- `src/main/fanqie/directory-run.ts`、`src/main/fanqie/directory-trace.ts`：扫描阻断项、运行时逐首失败及后续轮次日志记录经过清理和限长的 `missingArtistName`。
- `src/main/fanqie/upload-broker.ts`、`src/main/fanqie/catalog-session.ts`：手动上传署名校验在错误对象中保留作者名，IPC 错误消息明确返回未匹配的署名。

## 影响与兼容

只增加诊断信息，不改变署名匹配规则、歌曲跳过行为或 `FANQIE_ARTIST_NAME_NOT_FOUND` 错误码。名称会去除控制字符并限制为 80 个字符。日志会保留对应歌曲标题和署名，便于从同一行定位问题。

## 验证与未验证事项

已静态核对三条来源（扫描预检、自动执行期间的合作艺人查询、手动上传表单署名校验）及界面错误展示与日志白名单字段。

未运行测试、类型检查、构建、番茄浏览器操作或桌面验收；未重放上传。现有执行记录和生产数据未改。构建、测试和正式桌面入口更新仍需按项目验收流程进行。

## 回退

恢复上述五个源码文件中与 `missingArtistName` 和动态错误消息相关的改动，并删除本交接文件及 `PROJECT-HANDOFF.md` 顶部的本条记录。保留其他与本任务无关的工作区改动。
