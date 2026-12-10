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
- 最终单元回归为 325/366 通过、41/366 失败，与 preview.24 基线的失败用例名称一致。失败项依赖本轮未挂载的媒体/素材环境等；候选相关歌词透传、标题去重、咪咕模板、汽水节点和大 WAV 下载用例通过。完整测试集没有标记为全绿。
- `Build-Latest.ps1` 已为源码提交 `35a11fae90e3b8a80920d7067bbe824dfba5deb8` 完成安装包构建和隔离核验：安装包清单中的 3,566 个文件匹配，SQLite、PowerShell、FFmpeg/FFprobe、Sharp、Chromium 和 APK 组件通过检查；preview.24 到 preview.25 增量包为 2,382,844 字节。
- 关键产物 SHA-256：

  | 产物 | 大小 | SHA-256 |
  | --- | ---: | --- |
  | `RainfallStudio-0.12.0-preview.25-35a11fae90e3-win-x64-Setup.exe` | 563,359,232 字节 | `546cc2580a9eba92b4131d97472c9fc5f25ad2ad8f04c455a8c3163fbcec70e4` |
  | `RainfallStudioClient-0.12.0-preview25-full.nupkg` | 564,593,373 字节 | `882fc69cee7e6db3e88682043f3397771f612ce599cabe08ed783447751c0439` |
  | `RainfallStudioClient-0.12.0-preview25-delta.nupkg` | 2,382,844 字节 | `f21dd1c93eae4fba29368ed6ab9cb2054ed82632a9da9ae79830f1ca91cb913b` |
- GitHub `main` 已推送到 `35a11fae90e3b8a80920d7067bbe824dfba5deb8`，标签 `v0.12.0-preview.25` 已推送并指向打包提交。
- 尚未创建 GitHub Release 或上传二进制资产；客户端的 GitHub Latest 目前仍为 preview.24。当前没有可用且受支持的 Release 资产认证写入通道，需接通该能力后才能发布并验证更新下载。
- Windows 原生客户端、沿用既有数据根和桌面入口验收：本次未做。

## 后续、限制与回退

- Release 上传后，补充发布链接、资产数量/大小/哈希核对和 `/releases/latest/download/RELEASES` 更新链路验证。
- 若构建或校验失败，保留 preview.24 与全部现有成品，不删除旧包、不切换桌面入口；修复后重新生成 preview.25 候选。
- 若发布后更新验证失败，先撤回 Latest 指向并保留 preview.24 更新资产，再修复或重发；不让客户端下载未验证资产。
