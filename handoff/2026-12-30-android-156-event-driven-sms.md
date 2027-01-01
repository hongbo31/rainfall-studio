# Android 1.5.6 短信事件驱动读取

日期：2026-12-30  
版本：Android `1.5.6` / `versionCode 22`  
最终 APK SHA-256：`3e413a4d02db52370ca4ef9f2ae31ef05361a89bdbcf453120bc54120f5c6886`  
大小：`11,071,947` 字节

## 改动原因

1.5.5 真机诊断中 `查询` 计数持续快速增长（截图约 401 次），原因是 `RemoteProjection` 每秒主动查询一次系统短信收件箱。用户要求改为系统监控到新短信后再读取正文，而不是持续轮询。

## 实现内容

- 删除 `checkInbox` 每 1 秒自调度轮询。
- `InboxObserver` 注册系统短信 Provider 变化后，以 450ms 去抖合并厂商一次短信写入产生的多次 `onChange`，再读取收件箱。
- `SmsReceiver` 收到系统短信广播后先保留原有正文直传，同时触发一次 Provider 水位读取用于补偿和去重。
- 通知监听入口提取到实时通知正文后，也触发一次 Provider 补偿读取；启动时的历史通知补扫不额外触发查询。
- `sms-v1` DataChannel 从非 OPEN 变为 OPEN 时触发一次补偿读取，避免短信到达瞬间通道未就绪且系统事件已结束。
- 仅在以下情况进行有限延迟重试：
  - Provider 查询异常；
  - 新行正文暂时为空，厂商尚未完成数据库写入。
- 重试间隔为 0.7s、1.4s、2.8s、5.6s，最多 4 次；没有新事件时不会常驻查询。
- 会话启动仍执行一次 `_id/date/date_sent` 水位初始化和一次启动补偿读取，用于覆盖授权/建连瞬间到达的短信；这不是周期轮询。
- 探针新增 `inboxEvent`，手机状态文案由 `查询` 改为 `事件/读库`，便于区分“系统通知事件次数”和“实际数据库读取次数”。
- 原有按 Provider ID、时间、正文归一化和 5 秒窗口的去重逻辑保留，广播、通知、Provider 三路不会在电脑表中产生重复短信。

## 涉及文件

- `android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java`
- `android/internet-remote/src/com/rainfallstudio/remote/SmsReceiver.java`
- `android/internet-remote/src/com/rainfallstudio/remote/SmsAlertListener.java`
- `android/internet-remote/src/com/rainfallstudio/remote/SmsTelemetry.java`
- `android/internet-remote/AndroidManifest.xml`
- `tests/internet-remote-sms.test.mjs`

## 验证结果

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：30/30 通过。
- `Build-Android.ps1 -ArmOnly` 构建成功，APK 通过 v2/v3 签名校验，`aapt badging` 显示 `versionCode='22' versionName='1.5.6'`。
- 已发布到公网信令 APK 目录：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
  - 同名 `.sha256` 与 `.latest.json`
- 公网完整下载核验通过：
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.latest.json`
  - `https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`
- 本地核验副本：
  - `output/remote-sms-acceptance/public-1.5.6.apk`
  - `output/remote-sms-acceptance/public-1.5.6.latest.json`
- 发布前 1.5.5 文件备份：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v21-backup-20261230-164151\`

## 升级方式

当前真机已安装 1.5.5，可打开 App 后在设置中手动“检查应用更新”，或等待启动后的自动检查；下载完成后由系统 PackageInstaller 确认安装。若应用内检查未立即触发，可直接安装本次交付的 `public-1.5.6.apk`，签名与历史版本一致。

## 未完成与真机验收边界

本次完成的是事件驱动读取重构、构建、签名、公网发布和下载哈希验证；**尚未用 V2219A 安装 1.5.6 后产生一条全新真实短信完成最终业务验收**。

安装后验收必须满足：

1. 手机保持远控连接，电脑工作坊显示设备在线和短信通道已连接。
2. 向手机发送一条安装后的全新短信（建议重新触发登录验证码）。
3. 手机探针应先出现 `事件` 增长，随后只有少量 `读库`；不应再出现每秒持续增长的查询计数。
4. 电脑统一短信表出现该设备名称、完整短信正文和自动识别的 4/6 位验证码。

若 `事件` 不增长，说明 vivo 仍未向应用投递短信广播、Provider 变更或通知监听事件，需要根据 1.5.6 的无正文探针继续核对系统短信权限、通知使用权、后台运行/电池策略及默认短信应用设置；单元测试和历史短信不能替代该真机新短信验收。

## 回退

如需回退，停止分发 1.5.6，并将上述 `public-apk-v21-backup-20261230-164151` 中的 1.5.5 APK、SHA-256 和 `latest.json` 复制回信令 APK 目录。Android 已安装高版本时不能用 versionCode 21 直接覆盖安装，需先卸载或另行发布更高 versionCode 的回退包。
