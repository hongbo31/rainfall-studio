# preview.23 GitHub 发布交接

## 目标与范围

发布 Rainfall Studio `0.12.0-preview.23`，使客户端继续通过 GitHub Latest、Squirrel `RELEASES` 和增量包检查并下载更新。正式打包使用 `Build-Latest.ps1`；产物、缓存和发布校验文件位于源码同级隔离构建目录。

## 源码基线与原因

- GitHub `main` 起点为 preview.22：`bbde34c4c399b9ef0360b181ef943335760c7220`；E 盘开发起点为 `7a315531d75086ac9e8c54cd607aea81d54698d2`。
- 在隔离检出合并两条历史，以当前开发工作区为功能基准；将 435 个工作区文件逐一做哈希比对。原 E 盘检出未修改。
- 合并审查发现 5 个只被自身测试引用、与当前歌词 schema 不兼容的旧蓝本/相似度模块，且没有生产调用，因此从发布候选删除。
- 两个歌词测试预期调整为当前规范输出：风格标签在模型请求中的规范化形式为 `民谣 木吉他`；历史歌名引用读取为规范化后的 `A 曲`。歌词正文结构与符号保持原样。
- 三份 12 月 6 日至 8 日 handoff 中的本机绝对路径与 UUID 已脱敏；未发现邮箱、手机号或凭证样式内容。

## 涉及文件

- `package.json`、`package-lock.json`：版本号改为 `0.12.0-preview.23`。
- 删除 `src/core/lyric-blueprint-chart.ts`、`src/core/lyric-blueprint-import.ts`、`src/core/lyric-similarity.ts` 及对应两份旧测试。
- 更新 `tests/lyric-writing.test.mjs`、`tests/lyric-writing-pipeline.test.mjs` 的规范化输出断言。
- 本交接、`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md`：记录候选来源、验证范围、发布与回退信息。
- 其余产品改动对应当前开发工作区已核对的 435 个文件，具体以 release commit 的差异为准。

## 影响与保护

- 客户端更新源为 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`。Release 含 Windows x64 安装程序、Squirrel 完整包、`RELEASES`、增量包、增量索引及 SHA-256 sidecar。
- 原开发检出、当前正式数据、客户端桌面入口和回退版本保持原样；不启动可见客户端，不接触作品、音频、封面、配置或账号数据。
- 外网连接使用经 DNS-over-HTTPS 核验的目标地址固定连接，未经系统合成代理地址解析。远端 tag、资产摘要、下载字节范围和 Latest 均已检查。

## 验证结果

- 正式 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 成功；包源提交 `cc965e1c6dba01a0946edb5063a546d4eb6dfaa3`，TypeScript/build 检查通过。
- Setup 内载荷的 3,566 个清单文件全部匹配；构建记录计数为 3,568（另计两项包层条目）。解包后 SQLite、PowerShell 7 helper、FFmpeg/FFprobe、Sharp、Chromium 和 Android APK 布局均通过。Squirrel `RELEASES` 的 SHA-1、文件名和大小对应完整包；preview.22→.23 增量包还原验证通过，大小 2,763,389 字节。
- 更新器、Squirrel、差分包与网络出口边界：37/37 通过。
- 歌词、歌词流程与豆包：66/66 通过；包含歌词结构/符号及下游传输用例。
- 性能目录：84 个文件、333 项；聚合运行 329 通过，3 项受并行负载/测试夹具/Node 警告影响，1 项因主机符号链接策略跳过。三项失败用例单独重跑均通过（8/8、3/3、4/4）。
- GitHub：commit/tag `cc965e1c6dba01a0946edb5063a546d4eb6dfaa3` / `v0.12.0-preview.23`；Release 已公开并设为 Latest，draft/prerelease 均为 false。8 个远端资产的大小和 SHA-256 digest 与本地一致。
- 公共 Latest 下载入口解析到 `v0.12.0-preview.23`；Setup、完整包和增量包的首尾 HTTP 206 字节范围与本地匹配；四份小型清单和 sidecar 通过 HTTP 200 全文件 SHA-256 核对。
- 匿名 GitHub API 元数据请求被速率限制（HTTP 403）；Release 状态通过认证 API 核对，公开 Latest 跳转和资产下载通过无认证连接核对。
- 更新源保持 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`。

| 资产 | 大小 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.23-cc965e1c6dba-win-x64-Setup.exe` | 563,315,712 | `ffece55657f8a4aa30ff3590633d1b80ed63dba9034d6c704086c84f49d8de3e` |
| `RainfallStudioClient-0.12.0-preview23-full.nupkg` | 564,550,374 | `f3a75e64450ec422841b7cfa10f1d9d7380e3ed162088c0e503c36c547996ea7` |
| `RainfallStudioClient-0.12.0-preview23-delta.nupkg` | 2,763,389 | `e738a0e6b257f2516f2689c3b85134aceb760875854691857fd7c4e9c2f7b4cd` |

Release：[v0.12.0-preview.23](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.23)。

本机可见客户端的“检查更新”按钮及实际安装流程未做可见验收；自动更新测试、公开 Latest 跳转、更新清单和资产字节核对均已完成。

## 未验证事项及回退

- 浏览器登录态、真实音乐平台上传、正式作品目录和正式数据库不属于此发布验收。
- 用户可在 GitHub Releases 将 preview.22 恢复为 Latest；其 Release、tag、完整包和增量更新文件均保留。
- `.23` 安装包、构建日志、资产清单及记录均保留在源码同级隔离构建目录；未清理此前构建或缓存。
