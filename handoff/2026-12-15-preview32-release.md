# Windows preview.32 发布记录（2026-12-15）

## 目标与范围

以 GitHub `main` 的 preview.31 代码为基线，将本地可安全合入的改动整合为 `0.12.0-preview.32`。保留当前 `.31` 主线，未把基于 preview.18 的旧快照整体覆盖到主线。

- `package.json`、`package-lock.json`：版本升到 `0.12.0-preview.32`。
- `src/shared/publication-history.ts`、`src/core/publication-history.ts`、`src/core/publication-history-export.ts`、`src/renderer/components/PublicationHistory.tsx`：数据看板增加北京时间上传日期范围、导出全部数据和导出完整筛选结果；保持 XLSX 格式与番茄音乐默认平台。
- `src/core/download-artifact.ts`：AI 作词 TXT 保存到对应歌手目录下的「作词原稿」子目录。
- `src/core/plan-pule.ts`：保存谱乐作品时保留自定义歌词格式元数据。
- `.github/workflows/publish-preview32.yml`：Windows 隔离构建、安装载荷校验、preview.31→.32 差分与完整更新资产核验，成功后发布 GitHub Latest。

合并时发现结构化歌词归档和谱乐失败证据的少数本地片段只剩未连接执行路径的导入/工具文件；这些不完整片段没有纳入候选，也不在版本说明中作为已交付功能。原有谱乐/苏诺歌词提交路径以 preview.31 主线实现为准。

## 影响范围

浏览器预览和 Windows 客户端共用源码。新增数据看板筛选/导出与 AI 作词原稿目录布局会影响界面查询结果和新下载文件路径；不迁移旧文件、不改写作品库或账号配置。桌面安装入口和生产数据根保持不动。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：本轮整合数据看板改动后通过。
- `node --test --test-concurrency=1 tests/publication-history-export-ui.test.mjs`：数据看板日期范围、筛选导出/全部导出及 XLSX 下载界面通过。
- `tests/publication-history.test.mjs` 共 11 项中 9 项通过、2 项失败：汽水派发夹具出现 `QISHUI_RELEASE_SONG_MISMATCH`，咪咕历史夹具返回空列表而用例预期 `计划投稿`。本轮未改对应实现，不能据此宣称该套件全绿。
- 先前组合回归中另有 1 项平台图像错误码断言不匹配（合成 `ENOTFOUND` 输入实际返回 `HTTP_DNS_FAILED`）；其余更新器差分/完整包校验断言通过。完整测试套件未完成，不作为发布通过证据。
- 完整 Windows 候选构建：通过。`Build-Latest.ps1 -Local -Installer -DeferCleanup` 基于提交 `835445107c4d3dd05a01f92b6a145af5882f319b` 构建；安装程序包内载荷匹配 3,565 个文件，SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium、Android APK 布局隔离校验通过；preview.31→.32 差分包 2,405,587 字节。隔离产物位于 `E:\WYX\wyx\rainfall-studio-build\release-preview32-20261215\out-final`，本机安装程序 SHA-256：`0912d2df6c5f255b4c8d8e0b18cdbe2c5284ebed16335fde576467c7035062b6`。
- GitHub Actions 发布运行 `49376826044` 成功。`v0.12.0-preview.32` 已公开且 `releases/latest` 指向该版本；远端安装程序 `RainfallStudio-0.12.0-preview.32-835445107c4d-win-x64-Setup.exe`（563,476,480 字节，SHA-256 `0f3d4b347d3293d86046b074bc6aa8727c59356d4f3517369ff9d94cc2e78248`）、完整更新包（564,712,498 字节，SHA-256 `7b9179f0021c8cf2f9d01443aba055afdd87daeac031a5fc842d3a31bcaabc7e`）、差分包（2,405,590 字节，SHA-256 `1f7c4ef772b0a9c5b44897058edd74c9d09e6db8367ccc75f383bd35363327dd`）及各自校验文件、`RELEASES`、差分索引共 10 项资产均已上传。Release 说明了本轮改动与更新入口。
- 性能回归运行 `49376826113` 失败，聚焦性能测试 63 项中 61 通过、2 失败：workspace restore 后 stop 校验实际为 `EPERM`，以及 workflow publication fixture 因 `WORKFLOW_CONNECTIONS_REQUIRED` 缺少连接边；测试报告上传另因路径包含 `..` 被 Actions 拒绝。失败未阻止发布构建，但尚未修复。
- 本机可见客户端检查更新与桌面原生验收未执行；未改桌面入口、生产数据根或快捷方式。公开 Release 资产与 Latest 指向已由 GitHub API 核验，但没有声称本机按钮实测通过。

## 后续与回退

构建或远端资产校验失败时保留 preview.31，不发布半成品。发布后以 GitHub preview.31 完整安装包回退；如需撤销代码行为，另发修复版本，不重写已发布 Release。桌面入口切换需另行验收。
