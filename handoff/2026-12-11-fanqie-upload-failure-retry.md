# 番茄音乐上传失败重试（2026-12-11）

## 原因与范围

用户截图显示歌词 TXT 已出现“上传失败”，重试控件是该文件行 `.main-detail-action-*` 中的 `svg.serial-fm-icon-general_reload.music-batch-upload-file-action`。已有流程按旧 `[class*="upload-list-item-"]` 读取回执和定位重试图标；上传行 class 变化时，失败状态被读成空值，最终等待超时。截图中的删除图标与重试图标同属 `.music-batch-upload-file-action`，因此必须额外限定 reload 类。

## 改动

- `src/main/fanqie/directory-files.ts`：在单个上传字段内直接读取唯一可见文件名与状态，不依赖上传行 class。多份或不成对回执仍拒绝继续。
- `src/main/fanqie/directory-form.ts`：在同一字段内要求唯一“上传失败/上传出错”叶子 `span` 和唯一 reload 图标才点击。音频和歌词各最多重试三次；第三次后若仍失败，报 `FANQIE_UPLOAD_RETRIES_EXHAUSTED`，不进入下一步或提交。歌词等待期间也检查停止请求。
- `tests/fixtures/fanqie-directory-site.mjs`、`tests/fanqie-directory-form.test.mjs`：模拟上传行 class 变化、失败后重试和连续失败，核对只点击 reload、不点删除或其他文件。

共用 Main 逻辑同时服务浏览器预览与 Windows 客户端；文件名、状态和现有任务格式未改。

## 验证与边界

C 检出定向无头测试 4/4 通过，音频和歌词三次失败后的退出与禁止提交已覆盖；C/E TypeScript 均通过，E 实际 BAT 源码 `-BuildOnly` 后台构建通过，快照 `source-4ccecbde`。`git diff --check` 通过。完整目录表单旧测试在艺人选择阶段报 `FANQIE_AUTHOR_REGION_UNVERIFIED`：现有模拟页面缺少源码要求的 `artist-autocomplete-select` 类，属于本轮上传重试之外的测试夹具偏差，因此没有宣称整条发布链通过。没有操作真实番茄账号、正式作品或运行中的客户端；原生窗口与真实失败重试待验收。

后续在新快照中用可恢复的测试文件验证“上传失败→重试→上传完成”，并确认三次仍失败时停在上传页。若需回退，只撤回上述回执与重试定位改动；保留既有最大三次计数和正式数据。
