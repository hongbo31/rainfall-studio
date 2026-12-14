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
- 完整 Windows 候选构建：待执行。
- GitHub Actions 发布、公开 Release 资产/哈希/Latest 更新索引：待执行。
- 本机可见客户端检查更新与桌面原生验收：未执行。

## 后续与回退

构建或远端资产校验失败时保留 preview.31，不发布半成品。发布后以 GitHub preview.31 完整安装包回退；如需撤销代码行为，另发修复版本，不重写已发布 Release。桌面入口切换需另行验收。
