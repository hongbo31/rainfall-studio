# 番茄目录任务启动窗口与验证后续批

## 启动窗口

`catalog-session.ts` 启动账号会话时已打开番茄首页，`directory-run.ts` 又给同一计划运行创建一个窗口。现在只有发起这次浏览器启动的运行会收到启动页。它复用番茄首页并登记页面归属。并发启动共享连接过程，其他运行仍创建自己的页面。官网登录重定向返回登录提示，登录页保持可用。日志用 `directory:window:reuse-startup` 标记首页复用。

## 验证后的目录扫描

`directory-run.ts` 原先把 `FANQIE_DOWNLOAD_AUDIO_NOT_FOUND` 当作后续扫描失败。现在选择合同生成后继续的运行，会在官网回执和数据安全验证证据匹配后重扫绑定目录。配置及目录根核对后，已识别账号和歌手目录但没有音频的结果记为 `directory:next-round:no-audio`，若有旧队列则将这些已不在目录中的项标为跳过。已上传回执保留，正常走完成和关窗路径。其他目录或扫描错误仍按原错误处理。扫描到可上传的新曲目时追加到原批次日志，由既有上限、材料复核和投稿去重规则开始下一轮。需正式签署的批次仍沿用官网签署确认。

## 验证与回退

`tests/fanqie-downloads.test.mjs` 两项定向回归使用无头 Chromium、拦截的番茄页面、临时下载目录和合成官网回执。检查同一计划只打开一个启动页、空目录完成并关闭任务页、新歌曲进入第二轮且首轮作品 ID 保留。`node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。浏览器入口与 Windows 客户端共用上述 Main 路径。真实账号、可视窗口和已安装客户端更新未验收。

回退时撤回 `catalog-session.ts`、`directory-run.ts` 和 `tests/fanqie-downloads.test.mjs` 中本记录对应的变更，并移除交接索引。既有任务日志和数据无需迁移。

## 首轮扫描直接结束

`plan-directory-publisher.ts` 原先将首次扫描返回的 `FANQIE_DOWNLOAD_AUDIO_NOT_FOUND` 记为失败。现在该结果写为 `completed`，保留无音频提示。扫描在打开番茄浏览器之前完成，因此空目录无需连接官网。其他扫描结果沿用现有状态规则。浏览器入口与桌面端共用该发布器。

新增真实目录扫描与计划发布器定向用例，修复前复现 `failed`，修复后录入 `completed`。与已有空目录结束及续传用例合计 3 项通过，TypeScript 检查通过。已安装客户端和真实官网未验收。若需回退本追加改动，仅撤销 `plan-directory-publisher.ts` 的状态映射、新增用例及本节和对应索引文字。
