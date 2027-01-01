# 远控连接期间同步完整短信正文

2026-12-29

## 已实现范围

- Android 1.4.5 声明并在用户主动连接时申请 `RECEIVE_SMS`。系统通过受 `BROADCAST_SMS` 保护的 `SmsReceiver` 交付连接期间的新短信；不读取收件箱历史。
- 接收逻辑不检查发件号码或发件人白名单，拼接同次系统广播的多段正文。中文验证码、英文 verification code、动态密码等文本均允许进入实时短信正文通道。
- `RemoteProjection` 复用当前已授权会话的加密 WebRTC `sms-v1` 数据通道，只在会话有效、短信通道打开且未锁屏时发送。公网信令服务不接收正文，SQLite 无迁移。
- 工作坊按设备在当前页面内保存并展示完整正文，支持单条复制和按顺序导出 UTF-8 TXT；切换设备不混用列表，断开后清空，不写入作品数据库或日志。
- OCR 和关键词提醒继续使用原 `remoteSmsBody` / `SmsBody.alertEligible` 凭据过滤；只有实时短信正文和剪贴板复制改用 `remoteSmsContent`，不会扩大流程指令的敏感文本入口。
- 手机与工作台提示明确写明“不限发件号码、包含验证码”。拒绝短信权限仍可仅共享屏幕，可在连接后重新授权。

## 源码

- `android/internet-remote/AndroidManifest.xml`
- `android/internet-remote/src/com/rainfallstudio/remote/SmsReceiver.java`
- `android/internet-remote/src/com/rainfallstudio/remote/SmsBody.java`
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java`
- `src/shared/internet-remote-assist.ts`
- `src/main/internet-remote-assist.ts`
- `src/renderer/components/InternetRemoteAssist.tsx`
- `tests/internet-remote-sms.test.mjs`

## 验证与候选产物

- `node --test tests/internet-remote-sms.test.mjs`：5/5 通过，覆盖中文/英文验证码、协议拒绝非法值、完整复制和 TXT 顺序。
- `tsc --noEmit`：通过。
- `SmsAlertRulesTest`：通过，确认实时正文保留验证码，同时关键词提醒继续排除凭据类文本。
- `android/internet-remote/Build-Android.ps1 -ArmOnly`：通过；APK 为 `com.rainfallstudio.remote` 1.4.5（versionCode 11），包含 arm64-v8a / armeabi-v7a，v2/v3 验签通过，沿用构建目录中的原签名。
- APK：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-b00bf2b82bd7\Rainfall-Remote.apk`
- SHA-256：`c519fcc1641c9dffc0273c24e1dc101940bebc3c6919de11056230240f83c0db`
- 已替换共用 cpolar 试验入口的 APK 与 `.sha256` 下载位，未重启或中断信令、TURN、工作坊。公网 HEAD 为 200，完整 GET 为 11,059,659 字节，下载文件与上述候选 SHA-256 逐字节一致，公网校验件内容一致。
- 替换前旧 APK 和校验件备份于 `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v10-7bf721e2c17f`，仅用于下载位回退。
- 未操作真实手机。真机需验收：覆盖安装、短信权限弹窗、两个不同发件号码、中文及英文验证码、多段长短信、复制/导出、断开清空。Android 机型与系统可能限制短信权限，实际交付以真机结果为准。

## 回退

撤回 `SmsReceiver`、Manifest 的 `RECEIVE_SMS` 与 receiver 声明、自动权限申请和发送入口；将实时协议及 `copySms` 恢复为 `remoteSmsBody`，并撤回相应提示和测试。该功能没有数据库迁移，不影响既有配对与作品数据。APK 回退须按 Android 版本规则使用更高版本号，不能假设可以直接安装较低 versionCode。
