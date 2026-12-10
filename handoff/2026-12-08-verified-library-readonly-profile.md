# 正式资料库只读性能核对入口（2026-12-08）

## 原因与改动

当前十倍合成库的 Browser HTTP 与隐藏 Electron 预算已经通过，但缺少正式资料库规模与 SQL 耗时证据。当前 Windows 用户的 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 不存在，按交付规则不能猜测 dataRoot。因此增加 `scripts/performance/inspect-verified-library-readonly.mjs`：只接受已验收的桌面指针，从其 `dataRoot` 读 `production/library.sqlite`，通过 SQLite 只读连接和 `query_only` 获取若干表的行数、数据库/WAL 大小及三项小范围查询的 P50/P95/P99。报告没有作品 ID、标题、配置内容或路径；若其他连接同时提交，标记 `concurrentWriteObserved`。不创建或迁移数据库，不启动应用。

入口用法和测量边界写入 `scripts/performance/README.md`；`tests/performance/verified-library-readonly.test.mjs` 用隔离库验证接受指针、统计输出不包含私有值、数据库哈希不变，以及缺失/未验收指针拒绝读取。命令行异常只输出固定错误码，避免不存在的正式库路径进入日志。浏览器和 Windows 客户端均使用同一正式库，这项工具测的是 SQLite 只读基线，不替代两端交互验收。

## 验证

- 合成库专项 4/4 通过，含未 checkpoint 的 WAL 行可见且 WAL 内容哈希不变；Node 语法和差异空白检查通过。
- 当前用户真实指针缺失时，命令返回 `VERIFIED_DESKTOP_POINTER_UNREADABLE` 并退出 1；未碰生产资料库。
- 正式库的行数和 SQL 样本、真实并发写入场景、可见客户端、托管 CI 尚未实测。SQLite WAL 模式可能维护自身的 `-shm` 旁文件；脚本不更新业务行。

## 后续与回退

当前用户的已验收指针可用后，在后台运行脚本，把 JSON 重定向到源码同级构建目录，并结合真实 Browser/Windows 交互 trace 判读瓶颈。撤销时删除脚本、专项测试及 README 段落；无数据迁移。
