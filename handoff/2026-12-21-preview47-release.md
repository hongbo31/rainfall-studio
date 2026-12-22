# Windows preview.47 发布交接

以已公开的 preview.46 为更新基线，纳入 E 盘工作区尚未发布的平台修复。GitHub Actions 使用正式 Build-Latest.ps1 构建，上传通过校验的安装器、完整包、差分包及其清单与哈希。安装构建保留登录、更新 23 项回归和隐藏 Windows 登录验收。

## 本次优化

- **汽水音乐 / 妙响**。修复部分页面布局下「发行全曲」按钮可见却点不中的问题。点击前复核当前歌曲和遮挡。若尚未点击便中断，可从原对话继续发行已生成的歌曲。点击后结果未确认时保留核对状态。
- **番茄音乐**。添加文件及失败重试前复核当前登录账号。账号变化后停止后续上传。官网明确拒绝音频且无法在原草稿重试时，可重建单首草稿。仅上传超时时保留原结果待核对。
- **谱乐 AI**。保留 WAV 下载重试弹窗，同一轮重试沿用原等待期限。恢复本曲下载时沿用已有结果，保留已保存的 A 版。
- **登录和更新**。新装或会话失效时显示登录工作台，支持已有账号密码登录。保留手动检查、自动检查、下载进度和流量。preview.46 可优先下载差分包，差分无法使用时回退完整更新包。

## 验证与回退

- 汽水详情、发行入口和计划接续分别通过 10、11、5 项隔离回放。番茄上传账号与草稿恢复、谱乐 WAV 续取通过定向复验。[汽水复验](2026-12-21-qishui-release-pointer.md) [平台巡检](2026-12-21-platform-daily-run.md)
- 隔离 Windows 工作坊与浏览器端已验证入口与共用逻辑，官网未使用真实账号提交审核或复跑已提交作品。番茄同名艺人内部 ID 与谱乐扩展夹具仍有待验项。
- 保留 preview.46 发布资产和现有 Windows 桌面入口。应用侧需要回退时恢复上述平台模块和回放，并沿用原安装及数据保护流程。

## 正式发布结果

- 2026-12-21 18:24:14 北京时间，preview.47 已设为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.47)。发布提交 fc73ca37ef4fc5171f3a86b26fe2acb29168c4da，基线为已公开的 preview.46。
- [Windows 正式构建](https://github.com/hongbo31/rainfall-studio/actions/runs/50778547038) 通过 23 项更新与登录回归、隐藏 Windows 账号工作台验收、安装器 2,965 个清单文件和差分重建。上传后比对 10 个资产的大小及 SHA-256。独立检查了公开最新索引、完整包和差分包的下载端点。[公开源核对](E:/WYX/wyx/rainfall-studio-build/release-preview47-20261221-181546/public-feed-check.json)
- 公开账号发现签名、端点证明和状态验证通过。密码登录可用，微信扫码未启用。未用真实用户凭据提交登录。
- 本轮类型检查通过。独立定向首轮 10/11，谱乐截止时间边界单测串行复跑通过。历史同名艺人标签和谱乐扩展夹具仍有待验项，未发起正式作品发布。[独立复盘](E:/WYX/wyx/rainfall-studio-build/preview47-independent-qa-181600/targeted.log)
- 独立性能 CI 仍报旧多分支发布夹具连接校验失败，另有报告目录路径问题。[性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/50778547104)

## 已安装客户端在线升级验收

- 使用 preview.46 正式安装器中与公开更新源哈希一致的 payload 建立隔离的 Windows 安装。以测试账号进入更新页，在自动检查触发前点击「检查更新」。GitHub Latest 下载 2,808,276 字节差分包，界面读到 2.4%、60.9% 和 100% 以及对应下载量与速度。下载接收完成后约 84 秒进入「重启并更新」。
- Squirrel 完成重建、应用并写入 preview.47 安装目录。正常关闭旧测试实例后，以隐藏方式启动已更新的 exe，实际版本为 preview.47，成功打开登录工作台并连通公网密码登录。正式安装验收另以隔离账号验证了密码登录。未切换既有桌面入口或在用客户端。
- [在线更新记录](E:/WYX/wyx/rainfall-studio-build/release-preview47-20261221-181546/update-live-check.json) · [更新就绪截图](E:/WYX/wyx/rainfall-studio-build/release-preview47-20261221-181546/update-ready.png)。

- 本地已完整保存正式安装器并通过 SHA-256 校验。[Windows Setup.exe](E:/WYX/wyx/rainfall-studio-build/release-preview47-20261221-181546/RainfallStudio-0.12.0-preview.47-fc73ca37ef4f-win-x64-Setup.exe)。
