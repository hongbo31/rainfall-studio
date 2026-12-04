# BAT 与 EXE 运行产物定期回收续轮（2026-12-03）

## 原因与改动

用户已看到番茄预备素材首扫，要求 BAT 与安装版 EXE 均在启动、北京时间 00:00 和睡眠跨日后自动清理超过七天的程序垃圾，路径不得固定在 E 盘。只读盘点时 E 数据根的 `prepared` 仍有约 96.01 GiB 未到期材料、正式 `media` 约 27.79 GiB；浏览器工作区约 11.5 GiB 运行快照、0.93 GiB 临时文件，开发构建根约 74.95 GiB。

- 已有 `Browser-ArtifactRetention.ps1` 与 `Start-Rainfall-Browser.ps1` 在 BAT 启动后首扫，30 秒检查北京时间日期并在跨 00:00 或睡眠补跑时清理七天前的私有快照、明确命名的临时目录及可重建构建缓存。此前实际首扫删除 299 个旧快照、1 个旧依赖和 85 个临时目录，卷空闲空间增加约 5.65 GiB；保留当前及其他进程引用的快照、正式数据和未知历史文件。
- `src/main/runtime-artifact-retention.ts` 与 `bootstrap.ts`：BAT、EXE 共用 Main 将诊断清理改为启动首扫、北京时间每日 00:00 和 30 秒睡眠补扫；同轮只清数据根 `runtime/crashes/reports` 内七天前的常规 `.dmp/.meta`。拒绝任何父级重解析点、子目录和陌生文件；浏览器登录、会话、缓存与正式作品不删。番茄预备素材原有调度保持相同节奏。
- Main 每轮输出 `RUNTIME_ARTIFACT_RETENTION` 的诊断删除数、裁剪数和崩溃报告删除数，便于确认启动与跨日清理确实运行；失败另记 `*_INCOMPLETE`。
- `scripts/Build-QaArtifactRetention.ps1` 与 BAT 入口：开发构建根只清带新建时归属标记、路径绑定摘要正确、整棵目录超过七天、无进程或交付指针引用的 QA 直属目录。正式包、回退包、`out`、`verification` 等保留。旧 QA 文件缺归属标记，约 20.18 GiB 超七天年龄候选不会自动删除；后续 QA 产物创建器需逐个接入 `New-RainfallQaArtifactMarker`。安装版 EXE 不扫描开发者构建根。

## 验证与状态

- C/E 两份 Crashpad 与北京时间调度测试各 6/6；C/E PowerShell 浏览器快照和 QA 归属标记夹具通过；E `Start-Rainfall-Browser.ps1` 语法解析 0 错误，C/E TypeScript 无错误。
- E 实际源码使用独立且带 QA 归属标记的构建目录完成后台 Main/preload/Core/Renderer 构建。未启动或重启可见客户端，未运行清理器删除正式数据。新 Main 行为须下次正常启动 BAT 或交付更新后的 EXE 才生效；当前已安装旧 EXE 不会仅因源码变化自动获得此行为。
- `scripts/Start-Rainfall-Browser.ps1` 运行时解析源码同级工作区/构建根，Main 用运行时解析的数据根；无固定盘符或用户名。测试只用系统临时夹具。旧无标记 QA 目录及正式媒体受保护，不能把构建根全部 74.95 GiB 称为可删除垃圾。

回退：移除 BAT 中 `Build-QaArtifactRetention.ps1` 的加载/调用，恢复 Main 诊断清理的原定时器及 Crashpad 调用；保留已写的归属标记和诊断。已删除的缓存/快照可从源码与依赖锁文件重建，不能回滚删除后的崩溃报告。
