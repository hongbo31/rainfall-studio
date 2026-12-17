# 平台自动化每日验收

每日 16:00 北京时间在 Rainfall Studio 本机项目运行。每轮用当前「平台管理」卡片、`src/shared/platform-directory.ts` 和 `src/shared/platform-config.ts` 取实际已启用的平台和模式。新增平台、切换官网或启用新模式时，把对应路径加入当轮验收。停用项注明状态。

## 每个平台的验收范围

| 流程 | 实际执行路径 | 结束时核对 |
| --- | --- | --- |
| 发布平台 | 选账号和模板 → 打开创作后台 → 识别账号及作品 → 上传或选择音频、歌词、封面 → 填写署名、声明和模板 → 预览授权与提交 → 核对回执 | 逐首核对草稿、提交、拒绝和待核对状态，回执对应本批作品。验证账号切换、批量结果与失败后的接续 |
| 歌曲生成 | 打开创作页 → 核对登录和模式 → 填写并回读歌词、风格、模型等设置 → 提交 → 确认新作品属于本轮 → 下载、归档 | 核对 A/B 作品身份与音频，验证登录过期、等待中、明确拒绝、下载和续取。按平台支持范围覆盖带词、纯音乐、经典、专业及 AI 写歌等分支 |
| 作词 | 打开新对话或选定模型 → 核对模式和引擎 → 生成 → 评审 → 提取成稿 → 交给下游计划 | 核对回复所属对话及完整性，按平台能力检查歌名、词、风格、评分。验证结构符号、空行、字段缺失补跑及重复回执 |

有「平台管理」手动按钮以及计划自动运行两种入口的平台，两条入口都走。正式回执之前核对当前账号和当前作品，区分已明确拒绝、已受理和回执未知。视觉上打开按钮或提示成功不足以判定后一阶段结束。

## 现有测试入口

| 实际平台 | 仓库中的回归入口 |
| --- | --- |
| 番茄发布 | `tests/fanqie-directory-form.test.mjs`、`tests/fanqie-authorization.test.mjs`、`scripts/test-plan-fanqie.mjs` |
| 咪咕发布 | `tests/migu-portal.test.mjs`、`tests/migu-plan-directory-publisher.test.mjs` |
| 汽水发布与妙响生成 | `tests/qishui-studio-page.test.mjs`、`tests/qishui-ai-song-page.test.mjs`、`tests/qishui-ai-publish-flow.test.mjs` |
| QQ 音乐、酷狗发布 | `tests/tme-browser.test.mjs`、`tests/tme-ai-submission-browser.test.mjs`、`tests/external-tme-receipt-barrier.test.mjs`。两种目标分别检查账号、发布位置与回执 |
| 谱乐 AI、苏诺之音生成 | `tests/pule-browser.test.mjs`、`tests/pule-popup-recovery.test.mjs`、`tests/suno-cn-browser.test.mjs` |
| 豆包网页版、文本模型作词 | `tests/doubao-browser.test.mjs`、`tests/doubao-plan.test.mjs`、`tests/lyric-writing-pipeline.test.mjs` |
| 网易云发布、网易天音作词 | 按当前检出中对应适配器和测试定位，分别检查发布回执、歌曲与歌词回流。缺少可回放用例的阶段记录实际验证范围 |

先跑当前应用入口和隔离回归，再核对真实网站。发布、创作、下载和作词各关键页面使用当前网页的实际控件验证，按平台记录可访问名称、选中状态及回执。页面改版时，优先修当前步骤的可访问名称、控件范围和状态等待，以原故障回放和可重验的真实页面复核，必要时补用例。

纯读操作可在已有授权环境进行。真实验证码、收费生成、签约、对外发布及生产素材变更按项目授权口径处理。没有可用于提交的测试账号时，真实页验证至最后一个可执行步骤，再用隔离回执验证后续。原生客户端使用后台构建或隐藏窗口验证，并独立记录范围。

报告逐个平台给出实际官网验证到哪一步、隔离流程是否通过、差异、源码补丁和复验结果。遇到独立的平台失败继续验收其他平台。每轮修复后重跑同一路径并更新交接、项目台账。使用同级构建目录保存日志与候选。
