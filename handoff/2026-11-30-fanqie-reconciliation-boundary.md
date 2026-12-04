# 番茄上传待核对：确认边界与具体阻断原因（2026-11-30）

## 现象与范围

用户反馈：歌曲上传显示“上传状态未能安全核对，已暂停以避免重复投稿”。
已在当前检出定位到共享错误 `FANQIE_RECONCILIATION_REQUIRED` 及目录上传路径。
没有取得本次歌曲名称、失败阶段或 trace；不能据源码复现判定用户这一次的实际官网状态。

当前权威指针 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 不存在。未猜测正式数据根，未读取或修改正式任务、作品和账号库，未启动可见客户端/浏览器，未重新投稿、签约或操作官网。已向用户请求本次日志路径或相邻错误行。

## 已复现的代码问题

1. `canRetryDownload` 原仅检查任务不是 uploading、没有归档标记及来源一致，未区分 final confirmation。确认上传后回执未知的任务可能在预检显示可上传；仓库已有“an interrupted final confirmation is reconciled by official ID without replaying the upload”用例在修改前失败。
2. 原材料准备把“同音频已有未决任务”“原上传编辑页仍打开”“转换音频哈希重复”全部折叠为通用待核对码。用户无法从任务摘要直接区分处理动作。

这两项是可复现的源码问题，不是对缺失的现场日志的推断。

## 修改

- `src/main/fanqie/directory-run.ts`：
  - 没有官网回执且 pending 已到 `first-step:confirm-upload` 或缺失 pending 的任务不再被预检当成可重传草稿，保留原任务以供核对。
  - 明确的提交前草稿恢复仍沿用原有来源、账号、目录和编辑页检查；不自动关闭页面、清记录或解除未决投稿。
  - 三种材料阻断分别返回 `FANQIE_AUDIO_JOB_PENDING`、`FANQIE_UPLOAD_EDITOR_OPEN`、`FANQIE_DUPLICATE_AUDIO_PENDING`，保留 failureReason、歌曲名称与失败阶段，并继续标为 needs_review。
- `src/shared/fanqie-downloads.ts`：三个原因增加对应中文提示。浏览器发布台与 Windows 客户端共用这些映射和业务逻辑。
- `tests/fanqie-downloads.test.mjs`：新增4项真实 broker/journal 回归，官网交互使用合成传输，不接触真实账号。

本轮未修改其它已有未提交文件；相关作者头像与发布调度器等工作区改动保持原状。

## 验证

- 新增回归先观察到预期失败，再实施修复；既有确认回执恢复用例也由红转绿。
- 7项定向回归通过：确认后回执未知保护、按官网ID恢复不重传、关闭原编辑页后的草稿重试、只核对不自动上传、编辑页具体原因、改名同音频待核对、转换后重复音频保持 needs_review。
- `node --test tests/fanqie-plan-checkpoint.test.mjs`：28/28通过。
- 包内默认 test 命令对应的 `node --test tests.mjs`：3/3通过。当前环境 npm 不在PATH，直接使用同一node命令。
- 完整 `node --test tests/fanqie-downloads.test.mjs`：38项，22通过、16失败。
- 将本轮两处运行时变更还原到隔离副本，用同一测试文件/依赖对比：38项，17通过、21失败。差集仅为本轮4项新增用例和上文既有确认恢复用例；没有新增失败。其余16项两边逐名一致。
- 全仓 `tsc --noEmit` 仍有12条诊断；同一隔离基线也有相同12条，归一化行号后诊断全文一致，无本轮新增诊断。包含 directory-run 旧素材回收可空类型、native-upload Locator类型、缺失依赖、苏诺Node类型及计划标签重复键。
- 定向 `git diff --check` 通过（只有仓库行尾转换提示）。
- 未构建安装包、未做真实官网或Windows原生验收，未更新桌面入口；当前安装客户端不自动获得源码修复。

验证输出：`E:/WYX/wyx/rainfall-studio-build/fanqie-reconciliation-20261130-2d1c63e3`。
主输出：`directory-tests.log`、`baseline-source-tests.log`、`typecheck.log`、`baseline-typecheck.log`。
该目录是隔离验证产物，不是正式歌曲库。

### 仍失败的目录套件用例（修改前后相同）

1. scans only this account and binds each recording to its directory singer and sidecars
2. selection refuses ambiguous account aliases and ignores linked directories
3. a standalone Fanqie plan scans its configured account locally and preserves verified receipts
4. a fresh directory batch sends singers outside the first roster page to the upload form
5. directory resolves all new singers once before opening a form and isolates an ambiguous singer
6. verifies a consented directory batch, uses exact singers and prepares one contract from fresh official IDs
7. recycles confirmed round materials and waits for official signing before the next signed round
8. recycles the numbered export after upload readback and before contract preparation
9. recycles only songs with confirmed upload IDs and recovers a delayed receipt without resubmitting
10. continues signing while a held download waits for background recycling across restart
11. stopping a task during audio readback stops its directory plan before any upload confirmation
12. retries historical plan cleanup locally with exactly the original saved receipts
13. recovers a pending plan batch whose legacy journal marked cleanup without recycling
14. recycling a submitted cover preserves that file when another recording still needs it as proof
15. a completed round preserves copyright proof when the same file is another submitted cover
16. a settings change after a signed round releases unsent songs for a freshly confirmed run

## 继续处理现场

取得本次日志后，先确认歌曲/账号/失败阶段及 failureReason，再核对该账号原页面与官网回执。原任务已到最终确认时按原作品ID/本次新增记录恢复，不能因暂时查不到作品就新投。提交前草稿只有在原编辑页处理完并关闭、来源及官网核对通过后，才沿用现有受控恢复入口。

不能把本轮源码修复描述为“本次歌曲已恢复”或“官网核对完成”。

## 回退

仅撤销本交接列明的3个源/测试文件的本轮差异及本交接索引，不回滚用户已有改动。保留正式数据、账号登录态、回执及原任务。

