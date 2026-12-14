# 谱乐网页失败现场采集

日期：2026-12-09

## 原因与目标

谱乐网页自动化失败后，原流程只留下阶段错误和结构化事件；错误页面随任务窗口关闭，缺少足够 DOM 现场来定位官网结构变化、登录遮挡和按钮定位问题。

## 改动

- 新增 src/main/pule-failure-evidence.ts：页面失败时保存 page.html、page.png 和 capture.json；使用随机 UUID 目录，文件以独占创建写入，目录/文件尽可能限制为仅当前用户可读写。
- src/main/plan-pule.ts 在谱乐计划任务窗口失败回调中采集资料；src/main/task-music-windows.ts 也在隔离任务页启动、登录态恢复或弹窗预检失败时、关闭窗口前采集。两条路径都会把 artifactId、阶段、步骤、错误类型及 HTML/截图保存状态记录到计划执行明细。
- 计划详情出现“打开失败资料”按钮；Core 核验 artifactId 已关联到该次阶段记录，Main 只打开应用自有诊断目录中的 UUID 文件夹。
- src/main/diagnostic-retention.ts 将页面证据纳入现有 7 天诊断保留策略。
- 根据用户提供的页面 HTML 和截图，确认官网账号栏为已登录，同时出现 HappyWan 公告与带图片标题的离开提示。最新 DOM 显示 Radix 底层弹窗仍为 `data-state="open"`，但带 `aria-hidden="true"` 和 `pointer-events:none`；旧关闭按钮定位使用 `getByRole`，会跳过该隐藏可访问性子树，导致顶层弹窗消失后仍找不到底层的关闭按钮。`src/main/pule-session.ts` 现用原始 DOM 定位关闭按钮，再由元素命中测试确认按钮已处于最上层才点击；继续按图片 alt 识别、逐层关闭、点击后确认消失（最多 3 次），并在空扫描后短暂复扫一次。
- HTML 按用户要求保留完整页面 DOM，可能含歌词、风格、标题和账号展示信息；不写浏览器存储/Cookie，不上传。

## 验证与限制

- node node_modules/typescript/bin/tsc --noEmit 通过。
- 最新弹窗识别与分层修正仅做源码静态检查；未在真实谱乐页面验证两个叠层的关闭回执。
- 未运行测试、真实浏览器或生成任务；未检查真实账号页面，因此尚未实测真实弹窗下文件能否完整写入。
- %LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json 当前缺失，桌面客户端尚未更新。

## 回退

移除失败证据采集器、Main 失败回调、Core failureEvidence 校验、Plan Center 打开资料按钮、证据保留逻辑和本交接条目；保留既有谱乐阶段诊断。
