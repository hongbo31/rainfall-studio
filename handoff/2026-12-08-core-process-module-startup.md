# Core 子进程与模块启动减量（2026-12-08）

## 原因与修改

上一轮只知道 Core 就绪约 283ms，库打开和 Studio 初始化约 16ms，无法分辨子进程启动和模块加载。`src/main/bootstrap.ts` 现记录 `utilityProcess.fork` 到 Electron `spawn` 事件，以及收到 Core 模块加载标记的耗时；`src/core/index.ts` 在静态导入完成后立即发送标记。`src/main/performance-telemetry.ts` 将两个固定名称加入白名单；`scripts/performance/benchmark-electron-journey.mjs` 在候选 `--require-startup-phases` 门禁中检查两项，旧基线仍无需此参数。事件只有阶段名和毫秒数，沿用 7 天诊断保留。

隔离样本显示子进程约 55ms 出现 `spawn`，Core 模块标记约 268ms 到 Main，之后约 18ms 就绪。两者间隔含模块求值和消息投递，不能完全归因于代码导入。`scripts/build-desktop.mjs` 因而只对 Core bundle 启用 esbuild `minifyWhitespace`、`minifySyntax`，保持标识符、外部依赖和 sourcemap 策略；Main、preload 与渲染器构建参数未改。Core 包体 2,143,594→1,751,983 字节。`scripts/performance/README.md` 更新指标口径。

## 验证与结果

- 同源未压缩与压缩 Core 各做 3 次隐藏 Electron 配对样本，合成库为 1,000 计划/任务。未压缩的 Core 模块标记中位数 268.69ms、Core 就绪 286.12ms、进程创建到“总览”916.8ms；压缩后分别为 250.43ms、268.32ms、884.5ms。三对均通过门禁。样本量小、系统负载波动，结果仅说明本机方向，不作为稳定 P95 或可见首帧承诺。报告在 `../rainfall-studio-build/performance-core-minify-experiment-20261208/` 的 `baseline-*.json` 和 `minified-*.json`。
- 正式脚本隔离构建通过，产物在 `../rainfall-studio-build/performance-core-minified-candidate-20261208/desktop-build/`。TypeScript 通过；Core/Browser/遥测测试 51 通过、0 失败、1 项因主机文件 symlink 策略跳过。
- 新构建的 10 倍无头 Browser HTTP 与隐藏 Electron 旅程均通过，0 项性能失败；报告在上述候选构建目录的上级 `browser-10x.json`、`electron-10x.json`。后者具备所有 Main/Core 启动阶段。测试只用隔离合成库，未接触正式作品、账号或配置。
- 另外用已安装的项目依赖运行候选 Core 的 3 个业务集成文件：最初 37/38，旧模拟生成用例在压缩和未压缩 Core 均失败。后续只读确认候选为 `DOWNLOAD_OR_AUDIO_VALIDATION_FAILED`，原因是隔离代码构建缺少 `ffprobe.exe`；补齐隔离工具后压缩版 38/38 通过。[环境修正与证据](2026-12-08-core-media-integration-fixture.md)。

## 影响、未验与回退

构建层的语法减量仍可能影响依赖于函数源码字符串的少数路径；当前专项、补齐工具的业务集成和双端合成旅程通过，未覆盖所有真实自动化、正式数据根、可见桌面首帧或 GitHub 托管 CI。桌面指针与入口未变。后续在取得原生可见验收条件后核对首帧，再观察正式发布门禁。

如出现兼容问题，先从 `scripts/build-desktop.mjs` 移除 Core 的两个 `minify` 选项并重新构建；阶段探针可独立保留。若撤销探针，则同时移除 Main 白名单、Core 标记和候选门禁的两个必需阶段。无需修改或迁移用户数据。
