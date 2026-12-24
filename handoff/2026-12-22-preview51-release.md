# Windows preview.51 发布交接

本次从本地 E 盘现行代码出包，继承正式 preview.50 构建校验，公开 preview.50 完整包作为差分基线。将本地旧版本号和 preview.48 一次性静默重启目标对齐到发布版本 preview.51。

## 本次优化

- **官网操作更稳**。咪咕、番茄、谱乐、苏诺、豆包、网易天音和腾讯网页的关键入口会先滚入视口，再核对点击落点。遇到遮挡时重新定位，已点击的操作走原结果核对。
- **汽水音乐与妙响**。发行全曲时支持识别视口外和滚动后加载的「发行信息」。发行范围、音乐人主页关联和上架时间沿用原流程。
- **腾讯音乐人**。音频和封面上传控件即使初始在视口外，也会先滚动定位、核对点击命中再操作。既有文件检查和授权步骤继续生效。
- **登录和更新**。正式安装包保留公网密码登录页、断线后的会话恢复、下载进度和流量。preview.50 优先使用差分更新，其他版本可使用完整更新包。直接从 preview.48 升级时保留静默重启兼容。
- **本机工作区**。浏览器工作坊沿用已验收的浏览器库路径，Windows 安装版继续使用自己的作品库。

## 验证范围

- 汽水双视口实测到发行信息、范围和主页关联控件，停在授权前；腾讯原生滚动与官网登录选项实测，登录后上传表单待验。平台执行回放和两端入口验收详见专项记录。[控件回退](2026-12-22-browser-control-viewport.md) · [官网实测](2026-12-22-priority-platform-viewport-live.md)
- 既有正式安装包、已验收入口与原作品库保留。会员管理后台的独立密码重置改动通过其自己的维护入口交付。

## 正式发布结果

- 北京时间 2026-12-22 12:46:28 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.51)。主分支及发布标签对应 8944880c652c033edb174174be2a6ddcc9161bd8。
- 正式流水线 37 项回归全部通过。隐藏 Windows 密码登录验收通过，安装器匹配 2,965 项载荷，preview.50 公开基线差分可重建。上传后逐项核对 10 个资产的大小和哈希。[正式构建](https://github.com/hongbo31/rainfall-studio/actions/runs/50973924906)
- 公开更新目录的 RELEASES、差分索引和校验文件通过核对。完整下载 1734840 字节差分并验证 SHA-256。公开 EXE 与完整包下载端点可达。[公开源核对](E:/WYX/wyx/rainfall-studio-build/release-preview51-20261222-123846/public-feed-check.json)
- 本地 64 项控件、腾讯原生和更新回归通过，汽水两个视口定位单测均通过。公开登录服务的身份校验及状态检查 HTTP 200，密码登录启用。[定向回归](E:/WYX/wyx/rainfall-studio-build/release-preview51-20261222-123846/release-focused-tests.log) · [汽水视口测试](E:/WYX/wyx/rainfall-studio-build/release-preview51-20261222-123846/qishui-viewport-tests.log)
- 独立性能流水线仍报旧多分支发布用例 WORKFLOW_CONNECTIONS_REQUIRED，另有报表上传路径错误。当前 Windows 现用客户端、入口及原库未切换。正式平台授权、实际音乐发布和腾讯登录后的真实上传仍未实测。[性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/50973924943)
- 正式安装器已在本机保存并验证 SHA-256。[本地 EXE](E:/WYX/wyx/rainfall-studio-build/release-preview51-20261222-123846/RainfallStudio-0.12.0-preview.51-8944880c652c-win-x64-Setup.exe)。

## 在线升级实测

隔离 Windows 使用正式 preview.50 完整包并手动点击检查更新。GitHub Latest 下载 1,734,840 字节差分，界面显示 0 至 1,694.2 KB 及 100%。Squirrel 安装就绪后正常关闭旧实例，再后台启动升级后的 preview.51。登录工作台真实显示，公网密码登录可连接。未登录真实生产账号或操作正式库。[原生实测](E:/WYX/wyx/rainfall-studio-build/release-preview51-20261222-123846/update-live-check.json)
