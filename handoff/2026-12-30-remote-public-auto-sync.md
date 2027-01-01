# 远控公网自动同步与服务守护（2026-12-30）

## 原因与改动

本次故障时后台公网仍返回会员状态，但 18271 信令和 8348 TURN 均已退出，远控请求失去真实后端。已复用原配对数据库恢复服务，没有重置配对、会员或作品数据。

- `rainfall-membership-admin/remote-service-supervisor.mjs`：新增信令接口健康检查、TURN 端口检查和进程守护。后台启动时拉起缺失服务；子进程退出后自动重启。共享中继密钥仅保存在本机私有状态目录，支持单个进程独立恢复，不写入日志。
- `rainfall-membership-admin/login-sharing.mjs`：共用 cpolar 后台启动时接入远控守护，后台关闭时清理本轮拥有的子进程。
- `rainfall-membership-admin/remote-client-config.mjs`：只同步已通过公网健康检查的 HTTPS origin，保留并校验原有控制器配置，原子更新工作坊 `internet-remote-trial.json`。
- `rainfall-membership-admin/cpolar-login-sharing.mjs`：公网地址验证成功后自动同步工作坊配置。
- `rainfall-membership-admin/.env`：持久补齐当前远控项目、状态目录、TURN、控制器文件、1.5.0 APK 和工作坊配置路径。该文件含本机配置，不外发正文。
- `src/main/internet-remote-assist.ts`、`src/main/bootstrap.ts`：桌面端每次远控操作读取最新共享配置，不再只在进程启动时固定 origin；覆盖状态、下载、设备列表及会话请求。
- 测试：`rainfall-membership-admin/test/remote-service-supervisor.test.mjs`、`tests/internet-remote-sms.test.mjs`。

## 验证

- 当前公网设备列表恢复，V2219A 配对记录仍在；公网 ICE 返回 1 个中继配置。
- 后台接管后实际停止信令进程：自动重启成功，公网设备列表恢复。
- 实际停止 TURN 进程：自动重启成功，公网 ICE 仍可用。
- 会员后台全量测试 34/34 通过。
- 工作坊短信及动态公网专项测试 10/10 通过，TypeScript `--noEmit` 通过。
- `scripts/build-desktop.mjs` 构建成功。
- 公网 APK 实际服务路径已纠正为 versionCode 16 / 1.5.0，SHA-256 为 `b59acc0efaac7ca5e89686e5daedd37bf3cb49cebb9976fa2594854b846acb35`。

## 边界与后续

- 按项目保护规则，没有自动关闭或重启用户正在使用的客户端。动态地址读取已通过源码测试和桌面构建，但现有旧进程不会原地获得新代码；需随下一次客户端更新或启动生效。当前这次故障已在服务端恢复，原页面可继续自动重试。
- 真机新短信自动同步仍未完成最终验收；构建、验签、手动导入和模拟测试都不能替代该标准。
- 绝对部署路径属于本机配置；移动项目或构建目录后需同步修改会员后台 `.env`，否则守护会报告具体缺失配置，不影响会员登录。

## 回退

回退源码时移除 `login-sharing.mjs` 对守护模块的接入、`cpolar-login-sharing.mjs` 的地址同步调用，以及桌面端 `settings` 动态读取；保留原 `.env` 备份和配对数据库。需要临时恢复服务时，可使用既有 `Start-SharedTurnTrial.ps1`，执行前核对端口、APK 和进程身份。不得删除配对数据库、会员数据或当前桌面数据根。
