# 番茄上传历史目录指纹缓存（2026-12-02）

## 原因

番茄发布历史每次刷新都会枚举账号的 `uploads` 与 `opening-history` 文件夹，并逐个 `lstat` 回执 JSON。已有文件内容缓存避免重复解析 JSON，但每次仍重复做文件系统元数据查询。3,000 条合成回执的热扫描 P50 约 73ms，P95 约 83ms；这不是数秒延迟的充分解释，但会在 8 秒轮询时持续占用 Core。

## 改动

- `src/core/fanqie-publication-history.ts`：按上传目录缓存文件名和已解析的有效回执。目录设备号、inode、大小、mtime、ctime 或内容列表发生变化时立即重扫；无变化时复用回执对象，不再逐文件 stat 或枚举目录。
- 同一刷新中按账号、批次、曲目、歌手复用提示词引擎映射，避免一个批次多首歌重复读同一批次元数据。
- 设置 30 秒强制校验周期，兜底发现原位改写；应用内回执保存使用临时文件加原子替换，新增、替换、归档和删除会通过目录指纹立即刷新。
- `tests/publication-history.test.mjs`：覆盖原子替换、新增/删除立即生效和周期校验发现原位修改。
- `tests/performance/publication-history-fanqie-filesystem.test.mjs`：用 3,000 条隔离合成 JSON 门禁验证未变化刷新不做逐文件 stat/目录枚举，P95 小于 50ms。

## 影响

3,000 条合成记录的首次读取为 340ms（完整性能套件中为 409ms）；未变化刷新 P95 从无缓存热扫描约 73–83ms 降到聚焦 12.34ms、完整套件 19.09ms。目录增删和应用内原子替换立即可见。外部工具若原位覆盖 JSON 且不改目录元数据，最多在 30 秒强制重校验后被发现，另加页面下一次刷新间隔；这是本轮为减少重复文件系统调用设置的有界新鲜度。

只影响进程内缓存，不修改上传记录、作品、账号、数据库或配置。真实 dataRoot、正式客户端及 Electron 可视页面均未访问。

## 验证

- `tests/publication-history.test.mjs` 与目录缓存性能测试：6/6 通过；其中 Headless Chromium 历史刷新/筛选也通过。
- `tests/performance/*.test.mjs`：49 项，48 通过、0 失败、1 项因 Windows 主机禁止创建文件 symlink 跳过。
- 全量 `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- `scripts/build-desktop.mjs` 隔离构建通过，输出 `../rainfall-studio-build/performance-publication-history-fanqie-cache-20261202`。
- 未运行真实 Electron `publish.history` IPC、可视 Browser/Electron、生产 dataRoot、桌面入口验收或 GitHub Actions。

## 后续与回退

后续应在隔离 Electron IPC journey 中加入 `publish.history`，覆盖 Main/Preload/Core 的页面读取预算；不使用生产作品库压测。若发现回执新鲜度不符合预期，将 `readUploads()` 恢复为每次 `ownedEntries()` 与逐文件 `read()`，删除 `uploadFolders` 缓存和 30 秒周期；已有内容校验和历史合并逻辑不变，无需恢复数据。
