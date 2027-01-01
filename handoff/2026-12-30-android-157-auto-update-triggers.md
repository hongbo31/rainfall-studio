# Android 1.5.7 自动检测更新增强

日期：2026-12-30  
版本：Android `1.5.7` / `versionCode 23`  
最终 APK SHA-256：`bb57142f6482dc4fd649ef8d02d33bea85dd9c3ecaacaa985970856bc1f01806`  
大小：`11,071,947` 字节

## 背景

1.5.5/1.5.6 的自动检查只在 Activity 首次创建后执行一次，且 `updateCheckStarted` 会阻止后续自动重试；App 保持运行、发布新包后不重开页面，或首次检查失败时，手机不能及时发现新版本。用户要求已安装 APK 能自动检测公网最新版并进入更新流程。

## 改动

- 自动检查时机扩展为：
  - Activity 创建后延迟检查；
  - 每次 `onResume` 回前台时节流检查；
  - 远控屏幕共享从停止变为连接成功时节流检查；
  - 页面可见期间每 15 分钟周期检查。
- 自动检查最小间隔为 5 分钟，避免频繁请求 `latest.json`；手动“检查应用更新”仍可立即执行。
- 用 `updateRunning` 替代一次性 `updateCheckStarted`，下载/检查结束或失败后会释放状态，后续可自动重试。
- 更新服务器优先使用当前配对记录；配对对象尚未加载时，从已保存的 `RemoteApi` 读取公网 origin。更新清单和 APK 下载本身不需要控制器 token。
- 发现新版本后自动下载、校验大小和 SHA-256，并拉起系统 PackageInstaller；仍需用户在系统安装器确认，普通第三方应用无法静默安装。
- 下载文案明确为“自动下载”，下载完成后进入未知来源授权或系统安装确认。
- 页面不可见或销毁时移除周期任务，避免 Activity 泄漏。

## 涉及文件

- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
- `android/internet-remote/AndroidManifest.xml`
- `tests/internet-remote-sms.test.mjs`

1.5.6 的事件驱动短信读取改动也包含在本包中。

## 验证与发布

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：30/30 通过。
- `Build-Android.ps1 -ArmOnly` 成功，APK 通过 v2/v3 签名，badging 为 `versionCode='23' versionName='1.5.7'`。
- 已发布到公网信令目录：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
  - 同名 `.sha256`、`.latest.json`
- 公网完整下载校验通过：
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.latest.json`
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`
- 本地副本：
  - `output/remote-sms-acceptance/public-1.5.7.apk`
  - `output/remote-sms-acceptance/public-1.5.7.latest.json`
- 被替换的 1.5.6 公网文件备份：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v22-backup-20261230-175651\`

## 真机升级说明

当前已安装的 1.5.5 只具备“启动 Activity 后检查一次”的旧逻辑。发布 1.5.7 后，需要把手机上的 Rainfall 远控页面完全关闭后重新打开（或直接安装本次 APK），1.5.5 才会请求最新清单并下载 1.5.7。安装 1.5.7 后，后续版本可在回前台、连接成功或页面保持打开的周期检查中自动下载并弹出系统安装确认。

未验证厂商系统是否允许后台 Activity 直接弹出安装器；本次自动安装确认仍发生在 App 前台。后台静默安装需要系统签名、设备所有者或 root，不属于当前普通签名应用能力。

## 回退

将 `public-apk-v22-backup-20261230-175651` 中的 APK、SHA-256 和 `latest.json` 复制回信令 APK 目录即可恢复公网下载指针。已安装 versionCode 23 的设备不能直接用低版本 APK 覆盖安装，需更高 versionCode 回退包或卸载后安装。
