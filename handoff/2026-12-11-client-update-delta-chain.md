# Windows 客户端跨版本差分更新（2026-12-11）

## 原因与改动

原客户端只接受最新版索引中的一个基包版本。跨版时，即使历史发行已有差分，也会回到完整包。GitHub 上已查到的 `preview.28` 发布只有约 538 MiB 的完整包。这一版的发布资产本轮未修改。[发布附件](https://github.com/hongbo31/rainfall-studio/releases/expanded_assets/v0.12.0-preview.28)

- `src/main/app-update-delta.ts` 从 GitHub Latest 的最新版索引向前查找带版本标签的历史索引，确认链的起点与本机版本匹配。相邻两段核对包名、大小、SHA-1，老索引通过历史发行的 `RELEASES` 和 SHA-256 附件核对。确认完整且累计下载量小于整包后，按发布顺序下载，每段校验文件长度、SHA-1、SHA-256。缺链、基包不符、校验失败或总量不合算时回退到完整包，已暂存的差分会清理。
- `src/main/app-updater.ts` 从差分开始传输时使用下载期限。现有界面显示整条链累计的 KB、百分比和速度。Windows 的 Squirrel 按顺序重建到最新版本，用户用现有入口重启一次。浏览器预览继续使用共用界面，下载由 Windows 安装版执行。
- `scripts/build-windows-update-delta.mjs`、`scripts/package-windows-installer.mjs`、`Build-Latest.ps1` 使正式 GitHub 更新源默认选择当前公开的上一版完整包。先按发布摘要核对已有构建记录与本地包，缓存缺失时从上一版固定标签下载已发布包。按实际运行文件验证重建结果，生成兼容原格式的索引并记录基包 SHA-1。显式 `-UpdateBaseSha256` 仍可用于指定本地已验证基包。自定义源继续支持单段差分。

## 验证与发布

- 更新状态、无头 UI、差分下载与打包基准回归共 46 项通过。覆盖三段连续下载、已有索引兼容、缺链、相邻包不匹配、损坏、总量比较、临时文件清理和官方基包选择。
- TypeScript 检查、`Build-Latest.ps1` 语法检查和后台构建通过。Main、preload、Core 和 renderer 的构建快照为 `source-57b531aa`，指纹 `8b7ee825`。
- 用既有正式 `preview.18` 基包和真实 `preview.19`、`preview.20` 差分，在隔离目录验证原生 Squirrel。更新器选取两段差分共 4,815,256 字节（整包 564,506,304 字节，减少约 99.15%），并按顺序重建。最终 3,571 项安装文件与元数据的载荷指纹匹配已验证的 `preview.20` 完整包。证据见源码同级构建目录 `delta-chain-qa-1fddb5b8/proof.json`。
- 正式发布时将同一构建输出的完整包、`RELEASES`、对应校验文件、差分包和 `rainfall-update-delta.json` 一起发布，保留历史发行中的差分和索引。线上某一段未发布时，跨过该段仍会回退整包。
- 真实安装和重启验收仍未执行。本轮未发布 GitHub 附件、未更新桌面入口、未使用正式数据。

## 回退

源码可单独撤销连续索引读取、下载状态衔接和打包基准选择。若需让线上新一次发布直接提供整包，可随新版本只提供完整包及其 `RELEASES`。本次没有数据或配置迁移。
