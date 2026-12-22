# preview.49 Windows 静默升级兼容

以已经公开手动预发布的 preview.49 源码为基线构建，保留登录提速和谱乐弹窗修复。正式候选源码为 `7a8e8832172797d5297fbb3b829a64be7ba95fcc`，应用版本仍为 `0.12.0-preview.49`。其他工作区改动独立保留。

## 改动

- `src/main/desktop-entry.ts` 在 Squirrel 生命周期命令处理完后退出，常规启动继续经 `src/main/bootstrap.ts`。安装回调不再进入单实例逻辑，也不会唤醒仍运行的旧窗口。
- `src/main/legacy-update-relaunch.ts` 在安装回调确认同一 Squirrel 安装中存在 preview.48 时，在新版本目录写入一次性记录。preview.49 取得工作区锁后消费该记录。旧版使用原工作区参数重启时，新版保持隐藏，不改后台偏好。后台未开启时提供临时托盘入口，主动打开工作台后恢复正常托盘行为。从快捷方式正常启动时可以直接显示窗口。
- 兼容记录仅用于这次版本迁移，旧版主动执行「重启并更新」若使用相同的重启参数也走这条一次性路径。新版本之间使用明确的自动更新参数。更新只改应用包，不迁移作品数据。

## 验证和回退

- 正式 `Build-Latest.ps1` 在独立检出中校验安装载荷 2,965 个文件，以及 SQLite、PowerShell 7、FFmpeg、Sharp 和 Chromium。preview.48 差分大小为 2,022,099 字节。构建内 32 项回归、隐藏 Windows 密码登录和候选包的无头浏览器登录页已通过。
- 两种后台设置的 Windows 更新使用真实已发布 preview.48 和经校验的候选差分。Windows 测试在独立桌面观察窗口，作词服务用本机回执，系统空闲用固定输入。安装、传参、工作区锁、持久化作业、重启和原生窗口走真实代码。隔离 Squirrel 保留更新和重启命令并保护正式快捷方式。
- 首轮进程句柄检查把 Windows 输入法辅助窗口计入工作台。复验改为枚举窗口 PID、窗口类和标题，并用独立桌面上完整的窗口生命周期核对。关闭后台的场景保留旧客户端原先已打开的工作台，升级过程以没有新增工作台或提示框为准。
- 开启和关闭后台两轮均在系统空闲时继续等待作词回执 27.021 秒。作词完成后分别经过 21.079 秒和 21.378 秒，旧进程正常退出，preview.49 自动进入原工作区。关闭后台的一轮确认旧版未传后台参数，新版仍保持隐藏。两轮都通过同一数据库回读、后台偏好保留、主动打开窗口及安装包 Main 哈希核对。测试进程结束，实机快捷方式未改。
- 正式渠道切换以完整的两轮原生证据、原库回读、浏览器验证以及 GitHub 资产核对为门禁。之前手动预发布的原标签及安装器独立保留。发布回退通过把 GitHub Latest 指回 preview.48，使尚未升级的安装继续接收原版本。源码回退恢复 Main 构建入口并撤销本次一次性兼容。

## 正式发布

两轮门禁通过后已把 GitHub Latest 切至 `v0.12.0-preview.49-silent`。独立公网复查确认 Latest 与 `RELEASES` 指向提交 `7a8e88321727` 的 preview.49，下载了发布清单、差分索引和差分包并校验 SHA-256。Setup 和完整更新包下载可达，上传时均已校验大小与摘要。正式更新源切换期间未启动、安装或重启现用客户端，两个隔离实例均已结束。

[正式发布与安装器](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.49-silent) · [公网核对](E:/WYX/wyx/rainfall-studio-build/preview48-to49-silent-20261222035038/public-proof.json) · [原生升级门禁](E:/WYX/wyx/rainfall-studio-build/preview48-to49-silent-20261222035038/native-gate.json) · [原库任务回读](E:/WYX/wyx/rainfall-studio-build/preview48-to49-silent-20261222035038/upgraded-task-readback.json) · [上一轮现场复现](2026-12-22-preview48-to49-silent-update.md)
