# Android 1.5.5 应用内更新与公网清单

日期：2026-12-30

## 目标

实现普通 Android 真机可稳定使用的标准更新链路：App 检查 `latest.json`、下载 APK、校验 SHA-256、引导“安装未知应用”授权，并通过系统 `PackageInstaller` 拉起安装确认。

普通应用不能在无系统签名、Device Owner/MDM 或 Root 的情况下完全静默安装；本版本不使用不稳定的无障碍自动点击安装器。

## 改动文件

### Rainfall Studio

- `android/internet-remote/AndroidManifest.xml`
  - 版本提升为 `1.5.5 / versionCode 21`。
  - 增加 `REQUEST_INSTALL_PACKAGES`。
  - 注册非导出的 `PackageInstallReceiver`。
- `android/internet-remote/src/com/rainfallstudio/remote/UpdateManager.java`
  - 获取并校验版本清单。
  - 下载 APK 到应用私有缓存，边下载边计算 SHA-256。
  - 校验文件大小、哈希和最大体积；失败时清理 `.part`。
  - 通过 `PackageInstaller.Session` 写入并提交安装，无需 FileProvider。
  - 提供未知来源设置 Intent。
- `android/internet-remote/src/com/rainfallstudio/remote/PackageInstallReceiver.java`
  - 接收 `STATUS_PENDING_USER_ACTION` 并拉起系统安装确认页。
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
  - 已配对设备启动后延迟自动检查一次更新。
  - 设置中增加“检查应用更新”手动入口。
  - 显示下载进度；未授予安装权限时引导授权，从系统设置返回后继续安装。
- `android/internet-remote/Build-Android.ps1`
  - 构建后从 Manifest 读取版本号，生成 `Rainfall-Remote.apk.latest.json`。
- `remote-assist-service/server.mjs`
  - 公网静态路由支持 `/Rainfall-Remote.latest.json`。
  - 保留 APK 与 `.sha256` 路由；清单或文件缺失返回 404。
- `remote-assist-service/server.test.mjs`
  - 增加无控制器凭据访问 APK、SHA-256 和清单的服务端测试。
- `tests/internet-remote-sms.test.mjs`
  - 增加版本号、权限、安装 Receiver、清单生成、哈希校验、PackageInstaller 和 Activity 入口的源码回归断言。

### 会员后台公网代理

- `E:\WYX\wyx\rainfall-membership-admin\membership-client-proxy.mjs`
  - 公网隧道白名单增加 `GET/HEAD /Rainfall-Remote.latest.json`。
- `E:\WYX\wyx\rainfall-membership-admin\test\remote-sharing.test.mjs`
  - 增加清单代理转发与 HEAD 测试。

## 验证结果

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：28/28 通过。
- `npm run typecheck`：通过。
- `node --test test/remote-sharing.test.mjs`（会员后台目录）：1/1 通过。
- `Build-Android.ps1 -ArmOnly`：构建成功，APK v2/v3 签名验证通过。
- 公网完整下载验证：
  - URL：`https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`
  - 版本：`1.5.5`
  - versionCode：`21`
  - 大小：`11,071,947` 字节
  - SHA-256：`1c95f7276eab011b4236dda0cc40fa209381229d81680d89c5958f679561e8e4`
  - 下载副本：`output/remote-sms-acceptance/public-1.5.5.apk`
  - 清单副本：`output/remote-sms-acceptance/public-1.5.5.latest.json`
- 信令重启后设备数据保留：`#14 V2219A online=True`、`#15 BKL-AL20 online=False`。

## 发布与运行状态

- 构建产物：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-4681eda4b6e8\Rainfall-Remote.apk`
- 公网信令实际读取文件：`C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
- 旧 1.5.4 公网文件备份目录：`C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v20-backup-20261230-144629\`
- 本次为加载会员代理新路由，后台进程已重启：
  - 会员代理/后台 PID：`45536`，监听 `8118`、`8119`。
  - 信令 PID：`11092`，监听 `127.0.0.1:18271`。
  - 隐藏启动日志：`E:\WYX\wyx\rainfall-membership-admin\logs\admin-restart-20261230-update.{out,err}.log`。

## 重要升级边界

自动更新器是在 **1.5.5** 中首次加入。当前已经安装的 1.5.4 及更早版本没有更新器，不能自动跳到 1.5.5；需要先用原有二维码/公网 APK 手动覆盖安装一次 1.5.5。此后发布更高 versionCode 的版本时，1.5.5 才会自动检测、下载、校验并拉起系统安装器。

安装时仍需用户在系统弹窗确认；首次可能需要允许“安装未知应用”。这是 Android 普通应用的安全边界，不是下载或签名失败。

## 未验证事项

- 尚未在 V2219A 真机完成 1.5.5 覆盖安装、未知来源授权、系统安装确认和升级后自动检查更新的原生验收。
- 短信自动同步真机最终验收仍未完成；本次更新器不改变短信接收链路。
- 未生成 Windows EXE、未更新桌面快捷方式、未重启用户正在使用的桌面客户端。

## 配对失败排障补充（15:28）

用户反馈扫码后提示“配对失败，请检查网络或重新获取配对连接”。电脑侧核验：

- 公网 `latest.json` 200，约 279ms。
- 公网手机配对路由对无效码返回 `401 PAIR_EXPIRED`，说明 cpolar、会员代理和信令路由均可达。
- 截图二维码解码出的服务器为当前 `https://6e76a26f.r61.cpolar.top`，格式正常；截图生成时码剩余约 138 秒，排查时已超过 180 秒 TTL。
- 当时 `#14 V2219A`、`#15 BKL-AL20` 均不在线，V2219A 没有持续轮询。

服务端新增不含配对码、token、设备名和短信内容的配对结果 JSONL 日志：

- 代码：`remote-assist-service/server.mjs`
- 测试：`remote-assist-service/server.test.mjs`
- 生产日志：`C:\Users\Administrator\AppData\Local\RainfallCpolarTrial\pair-events.log`
- 信令重启后 PID：`44260`；无效码自测已写入 `{"outcome":"rejected","status":401,"code":"PAIR_EXPIRED"}`。
- 专项测试合计 29/29 通过。

后续真机重试后读取该日志：有 `rejected` 可按 `PAIR_EXPIRED/INVALID_REQUEST/...` 判定；完全没有事件则优先检查手机网络、cpolar 公网链路或 App 是否仍使用旧地址。

### 16:23 真机重试定位与指纹兼容修复

用户再次扫码失败后，`pair-events.log` 记录到：

```json
{"outcome":"rejected","status":400,"code":"INVALID_FINGERPRINT"}
```

因此本次不是公网或手机网络不可达，而是已安装客户端上报的指纹字段不满足服务端原先“必须为 64 位小写 SHA-256”的严格校验。具体原值未记录；旧日志只记录错误码，不记录指纹正文。

服务端已改为 `deviceFingerprint()` 归一化：

- 标准 64 位十六进制指纹（含大写）统一转小写并保持原设备身份。
- 旧客户端的 ANDROID_ID、UUID 或其他 8–512 字符稳定标识在服务端加前缀做 SHA-256 归一化，不再阻断配对。
- 过短、超长、含控制字符或非字符串仍拒绝，并在无正文诊断日志中记录类型和长度。
- 配对和已登录轮询补绑使用同一归一化逻辑，避免首次配对与后续心跳生成不同硬件键。
- 新增大写指纹、旧格式指纹复用测试；专项测试合计 30/30 通过。
- 信令重启后 PID `54200`，公网设备列表仍为 2 台。

注意：信令重启会清空内存中的一次性配对码，用户需在工作坊重新生成二维码后再扫。

## 回退方法

1. 服务端 APK 回退：将 `public-apk-v20-backup-20261230-144629` 中的 `Rainfall-Remote.apk*` 复制回信令 APK 路径；清单可保留或删除。
2. 代理回退：移除 `membership-client-proxy.mjs` 中 `latest.json` 白名单并重启会员后台。
3. Android 代码回退到 1.5.4 需发布更高 versionCode 的回退包；不能用 versionCode 20 直接覆盖安装 versionCode 21。
4. 数据库结构本次未变更，无需恢复 SQLite。
