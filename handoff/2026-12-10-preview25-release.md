# preview.25 发布记录

## 目标与原因

把集成到当前 GitHub `main` 的 Rainfall Studio 最新代码打包为 `0.12.0-preview.25`，供用户从客户端检查更新。发布包继续使用 GitHub Latest 下载源，不修改任何用户数据目录或已安装桌面入口。

## 涉及内容

- 将 `package.json` 与 `package-lock.json` 版本同步提升到 `0.12.0-preview.25`。
- 候选代码基于 `0.12.0-preview.24` 之后的 `main` 与当前已集成的 Rainfall Studio 工作成果；覆盖工作流、平台自动化、歌词处理、任务与计划中心、更新器及其回归材料。
- 对齐一条豆包浏览器测试的断言时序；产品代码不变。
- 本记录跟随发布代码提交。打包使用 `Build-Latest.ps1`，输出和临时构建资料放在源码同级构建目录。

## 影响范围

- GitHub 仓库代码和 preview.25 Windows x64 客户端发布资产。
- 客户端更新器依赖 GitHub `releases/latest/download/`；发布时必须将 preview.25 设为 Latest 并验证更新索引和资产。
- 不切换桌面入口、不启动客户端、不触碰作品、账号、配置及现有数据根。

## 验证状态

- TypeScript 类型检查通过。
- TypeScript 类型检查通过。
- 首轮单元回归在 `.codex` 隔离检出为 323/366 通过、43/366 失败；preview.24 基线为 325/366 通过、41/366 失败。差异已定位为豆包测试断言时序和安全策略禁止的测试数据根位置；已修正断言，改在构建目录下复跑回归。
- 首轮安装程序核对了 3,566 个清单文件，并通过 SQLite、PowerShell、FFmpeg/FFprobe、Sharp、Chromium 和 APK 组件检查；生成的 preview.25 包含约 2.38 MB 的 preview.24 增量包。该构建提交早于测试修正，将重新构建最终提交后才发布。
- 最终单元回归、安装包清单、文件哈希、随包运行组件隔离验证、GitHub Release 和自动更新链路：待完成。
- Windows 原生客户端、沿用既有数据根和桌面入口验收：本次未做。

## 后续、限制与回退

- 完成隔离打包后，在此记录中补充构建提交、产物名称与哈希、回归结果、GitHub Release/Latest 验证及未覆盖事项。
- 若构建或校验失败，保留 preview.24 与全部现有成品，不删除旧包、不切换桌面入口；修复后重新生成 preview.25 候选。
- 若发布后更新验证失败，先撤回 Latest 指向并保留 preview.24 更新资产，再修复或重发；不让客户端下载未验证资产。
