# Android 1.5.8 锁屏短信接收保活

日期：2026-12-30  
版本：Android `1.5.8` / `versionCode 24`  
最终 APK SHA-256：`39de5632951bd2a273ba5ace923d70450489e86e6110dd5cb2b8a677c9798935`  
大小：`11,071,947` 字节

## 需求

手机锁屏后仍需在远控连接期间接收新短信并同步正文到工作坊。

## 实现

- 新增 `WAKE_LOCK` 权限。
- 短信广播、Provider 事件、通知事件或短信入队时，获取 20 秒有界 `PARTIAL_WAKE_LOCK`，避免 CPU 在写库、读取和 DataChannel 发送过程中休眠；每次事件独立超时释放，避免异常路径长期持锁。
- 新增 `CHANGE_WIFI_STATE` 权限。
- 远控屏幕共享前台服务启动时获取 `WIFI_MODE_FULL_HIGH_PERF` Wi-Fi 锁，服务销毁时释放，降低锁屏后 Wi-Fi 射频休眠和 WebRTC/信令连接中断概率；移动数据不使用该锁。
- 新增 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 权限和“锁屏后台保活”设置按钮：
  - 已加入电池优化白名单时提示 vivo 额外后台/自启动/最近任务锁定事项；
  - 未加入时直接拉起系统忽略电池优化授权弹窗；
  - 厂商裁剪该 Intent 时回退到系统电池优化设置页。
- 保留既有前台服务通知、1.5.6 事件驱动收件箱读取、系统广播和通知监听多路入口、短信队列与 DataChannel 恢复补发。

## 系统边界

- 本方案覆盖：手机已至少解锁一次、锁屏/熄屏、App 远控服务仍在运行且未被用户手动结束或厂商强力查杀的场景。
- Android 普通应用无法保证手机重启后、首次解锁前读取短信：此时用户凭据加密存储和短信 Provider 尚未对普通应用开放，清单广播也不能替代 Direct Boot 系统应用。
- vivo/iManager 等厂商 ROM 可能仍禁止自启动、后台联网或锁屏后清理应用；代码可申请 AOSP 电池优化白名单，但不能绕过厂商私有后台策略。真机需同时允许后台运行、自启动，并在最近任务中锁定 Rainfall。
- 本版本没有实现系统签名、设备所有者或 root 级静默保活，也没有把短信入库改为服务端持久化。

## 涉及文件

- `android/internet-remote/AndroidManifest.xml`
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java`
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
- `tests/internet-remote-sms.test.mjs`

## 验证与发布

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：31/31 通过。
- `Build-Android.ps1 -ArmOnly` 成功，v2/v3 签名验证通过，badging 显示 `versionCode='24' versionName='1.5.8'` 及新增权限。
- 已发布到公网信令 APK 目录：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
  - 同名 `.sha256`、`.latest.json`
- 公网完整下载和 SHA-256 校验通过：
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.latest.json`
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`
- 本地副本：
  - `output/remote-sms-acceptance/public-1.5.8.apk`
  - `output/remote-sms-acceptance/public-1.5.8.latest.json`
- 1.5.7 公网文件备份：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v23-backup-20261230-194558\`

## 真机验收步骤

1. 覆盖安装 1.5.8，打开“锁屏后台保活”并允许忽略电池优化。
2. 在 vivo iManager/电池后台管理中允许 Rainfall 后台高耗电、自启动，并在最近任务下拉锁定。
3. 建立远控连接，确认工作坊显示短信通道已连接。
4. 锁定手机屏幕并等待至少 1–2 分钟。
5. 向该手机发送一条全新验证码短信。
6. 不解锁手机，查看工作坊统一短信表是否自动出现完整正文和验证码。
7. 若失败，记录手机端探针中的 `广播/事件/读库/通知` 计数和连接状态：
   - 广播和事件均不增长：系统/厂商未投递或进程已被查杀；
   - 事件增长但读库/命中不增长：Provider 写入或查询过滤问题；
   - 手机显示已收到且待补发增长、电脑未收到：WebRTC/DataChannel 或桌面会话问题。

单元测试、构建和公网下载不能替代上述锁屏真机新短信验收。

## 回退

将 `public-apk-v23-backup-20261230-194558` 中三个发布文件复制回信令 APK 目录。已安装 versionCode 24 的设备不能用低版本直接覆盖，需更高 versionCode 回退包或卸载后安装。
