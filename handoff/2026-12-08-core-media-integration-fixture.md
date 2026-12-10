# Core 音频集成回归的隔离工具与目录（2026-12-08）

## 原因与修改

上一轮用单独的 `build-desktop.mjs` 产物运行旧 `workflow-client` 集成测试时，两条模拟音频均成了 `download_failed`，压缩和未压缩 Core 都复现。只读检查候选记录为 `DOWNLOAD_OR_AUDIO_VALIDATION_FAILED`；该构建只生成代码，Core 解析出的 `tools/media/ffprobe.exe` 在隔离目录不存在。正式打包另有随包工具验证，因此这次失败不能归因于 Core 压缩或工作流逻辑。

为核对真实失败点，在 `../rainfall-studio-build/performance-core-minified-candidate-20261208/tools/media/` 放置本机已有的 `ffprobe.exe`，只用于该隔离构建测试；设置 `NODE_PATH` 指向本项目已安装依赖。`tests/integration/workflow-client.test.cjs` 的四个测试现都尊重 `RAINFALL_TEST_ROOT`，可将测试库放到源码同级构建目录。默认未设置变量时沿用原路径；业务断言和生产代码未变。

## 验证

- 压缩版 Core 的 `workflow-client`、`simple-publishing`、`publish-material-feedback` 三个集成文件共 38/38 通过，原失败的两条模拟音频进入 `ready` 并有本地 WAV 资产。数据写在隔离构建目录的 `integration-test-data` 下。
- 之前 37/38 的结果由缺少 `ffprobe.exe` 的不完整测试环境造成；本轮没有改变 Core 业务执行路径。早期不带 `RAINFALL_TEST_ROOT` 的测试曾在源码 `output/test-runs` 生成临时库，本轮未清理这些历史目录。

## 影响、未验与回退

该测试更改只影响测试库位置；`build-desktop.mjs` 仍只负责代码构建，正式安装包的工具随包校验仍须单独通过。未运行可见客户端、正式库或托管 CI。若回退测试目录变量，删去 `testRoot` 并恢复四处原路径；无需修改用户数据。隔离工具副本属于构建目录，不应作为桌面交付产物。
