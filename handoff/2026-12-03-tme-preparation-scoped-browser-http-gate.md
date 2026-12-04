# 腾讯准备历史限域与 Browser HTTP 性能门禁

## 改动

- 腾讯准备页核对和登记时按作品读取。回读授权、开始准备时按授权读取。计划发布还同时校验本地发布任务和账号，并且只返回同一归属的准备记录。Core 复用 settings 的作品、授权索引，投影时复用已加载的授权行。无参数的旧历史查询保留完整列表，旧授权仍能按作品和授权读取。
- Browser 性能门禁新增无头 Chromium 通过带鉴权的本地 HTTP 调用真实 Electron Main/Core 的旅程。测试从新建的合成库读取 50 行计划、50 行任务和展开后的关联计划。两页的首次进入和后续 20 次切换分别统计。工作流在 10 倍规模运行并上传 JSON，超预算或响应不符时失败。

业务文件为 `src/core/tme-ai-prepare.ts`、`src/core/tme-ai-prepare-integration.ts`、`src/main/tme/ai-prepare.ts` 和 `src/main/tme/plan-center-publication.ts`。回归位于 `tests/performance/fanqie-download-worker.test.mjs` 和 `tests/plan-publication.test.mjs`。门禁位于 `scripts/performance/benchmark-browser-http-journey.mjs`、共享 Electron 夹具和 `.github/workflows/performance-regression.yml`。

## 验证

- 同一 Core worker 的 10,003 条授权及 10,003 条准备记录中，完整历史 11,078,559 字节，指定任务 1,457 字节，单次耗时约 0.5–0.8ms。此前旧代码以另一份 10,001 条授权及任务的夹具测得全量调用中位数 484.81ms。回归检查同作品跨账号隔离、旧授权可读和错配任务拒绝。
- 性能套件 154 项通过，1 项受 Windows 文件符号链接策略限制跳过。真实 Core 合成调度首次启动约 1.7ms，成功、失败、停止和阻塞后的最大交接时间 2,025.9ms。此值衡量调度器交接，外部生成和下载耗时另计。
- 计划发布、准备范围、准备 broker、腾讯投稿集成分别通过 19、11、22、18 项。TypeScript 和隔离 Desktop 构建通过。
- 实际 Browser HTTP 10 倍合成库有 10,000 个计划、10,000 个任务和 30,000 条发布回执。计划中心和任务中心首次就绪 479.1ms、355.4ms，后续 20 次切换 P95 为 57.8ms、46.7ms。首次展开关联计划为 33.8ms。另用已有输出文件触发写报告失败，验证退出码 1、原文件保留、夹具清理完成、日志没有临时登录片段。
- 原生 Windows Electron 隐藏窗口的 10 倍合成旅程通过，计划中心、任务中心就绪 P95 为 371.8ms、362.9ms，展开任务为 13.2ms。同为 10 倍且时间戳唯一的上轮报告参与 31 项比较，全部通过。

报告及日志在同级构建目录 `../rainfall-studio-build/performance-governance-tme-preparation-scope/`，重点文件为 `candidate-browser-http-gated-10x.json`、`candidate-electron-final-10x.json`、`comparison-electron-final-10x.json` 和 `performance.log`。桌面交付指针缺失，实际作品库和已安装版本仍待核验。未进行可视验收或运行托管 GitHub Actions。

## 回退

代码回退时一起还原 Core 列表范围和 Main 调用方式。此轮共用已有索引，数据库记录无需迁移或回滚。HTTP 门禁可独立回退，移除工作流步骤和对应脚本，并恢复隐藏 Electron 夹具中的原清理调用。
