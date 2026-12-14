# 本地浏览器预览响应优化（2026-11-30）

## 目标与判断

用户反馈通过 `Start-Rainfall-Browser.bat` 启动后页面加载和点击操作较慢。代码核对发现两处可直接减少的额外开销：每次启动都重新构建相同源码；普通操作成功后同步等待全量工作台快照。全量快照包含多张 SQLite 表的完整读取和 JSON 反序列化。2026-11-27 的隔离实测已显示静态 HTTP 本身不是主要瓶颈，并已有 Core 队列合并和范围查询优化；本轮保留这些改动。

## 改动与影响

- `scripts/Start-Rainfall-Browser.ps1`：按 Node 版本、锁文件、更新源、源码/资源/模板/脚本内容和随包 APK 哈希计算构建指纹。源码内容不变时，从同级构建目录下的 `browser-preview-builds/<指纹>` 复用构建结果；源码变化、缓存缺失或关键产物不完整时仍执行常规私有构建。缓存写入或复制失败不阻断当前会话，并继续使用私有源码快照；构建本身失败时按原行为停止。保留 `Start-Rainfall-Browser.bat` 作为唯一入口。
- `src/core/database.ts`、`src/core/studio.ts`、`src/shared/schemas.ts`：增加轻量 `snapshot.revision` RPC，结合 SQLite 变更版本和分钟时间桶，让渲染端能先判断是否需要完整快照。
- `src/renderer/snapshot-refresh.ts`、`src/renderer/main.tsx`：后台轮询先读取轻量版本，数据未变化时不读取/反序列化全量快照；普通 RPC 成功后不再等待全量刷新，后台检查发现变更后再同步界面。明确要求同步刷新的调用仍保留原行为。
- 渲染端逻辑同时用于本地浏览器预览和 Windows 桌面客户端；此轮只更新源码，不构建或切换已安装客户端。

## 验证

- 使用 PowerShell 7 运行 `Start-Rainfall-Browser.ps1 -BuildOnly`：缓存未命中时，Desktop Main、preload、Core 和 renderer 构建成功；紧接着的相同输入构建命中缓存。测得本轮两次构建调用约 1.65 秒和 0.90 秒，仅代表后台构建调用，不是页面加载或点击延迟实测。
- 目标文件 `git diff --check`（按仓库 CRLF 约定处理）通过。Vite 输出既有的大 chunk 提示。
- 未运行测试；未打开浏览器或客户端，未采集真实页面交互耗时，也未更新桌面入口。

## 未验证事项

- 真实使用中的点击等待可能来自具体页面 API、数据库负载或外部音乐/AI 服务；没有本次用户运行时日志和性能时间线，尚不能将所有数秒延迟归因于本轮两处开销。
- 未做浏览器及 Windows 原生验收；需用户从同一个 `Start-Rainfall-Browser.bat` 入口体验冷启动、再次启动和常用页面操作后确认。

## 回退

只回退本轮在上述脚本、Core/schema、renderer 文件中的改动段，保留这些共享文件内其他任务的修改。若需停用构建缓存，可移除 `Start-Rainfall-Browser.ps1` 中指纹/复用分支；本轮缓存位于源码同级 `rainfall-studio-build/browser-preview-builds` 下，未清理任何现有构建或运行数据。
