# 2026-12-30 Android 1.5.1 多路短信接收入口修复

## 背景

用户确认真机已安装并运行 1.5.0（versionCode 16），连接后真实新短信仍未自动出现在电脑工作坊。手动导入和既有 `sms-v1` 通道此前已证明可用，因此本轮继续处理手机系统接收入口和真机可观测性，不把模拟测试或 APK 构建当作真机验收。

## 修改内容

- `android/internet-remote/src/com/rainfallstudio/remote/SmsReceiver.java`
  - 移除“收件箱 Observer 处于活动状态时直接跳过系统短信广播”的短路逻辑。
  - 广播、收件箱和通知三路来源并行进入会话队列，由既有正文与时间戳去重逻辑合并，避免厂商收件箱 Provider 差异导致唯一链路失效。
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java`
  - 收件箱查询同时使用 `date` 与 `date_sent`，兼容部分机型接收时间字段为 0 或发送时间更可靠的情况。
  - 实际去重时间优先使用接收时间，缺失时回退发送时间；仍以本次服务会话起点前 5 秒为边界，不扩大为历史短信同步。
  - 手机心跳 `/phone/poll` 附带不含短信正文的 `smsStatus` 诊断（监听来源、通道、收到/已同步/待补发计数和错误摘要）。
- `android/internet-remote/src/com/rainfallstudio/remote/SmsAlertListener.java`
  - `EXTRA_BIG_TEXT` 为空或仅空白时回退到 `EXTRA_TEXT`。
- `android/internet-remote/AndroidManifest.xml`
  - 版本升级为 1.5.1 / versionCode 17。
  - `SmsAlertListener` 改为 `android:exported="true"`；该服务仍由 `BIND_NOTIFICATION_LISTENER_SERVICE` 系统权限保护，修复部分系统不绑定 `exported=false` 通知监听服务的问题。
- `remote-assist-service/server.mjs`
  - 接收并校验手机上报的 `smsStatus`，仅保留 30 秒；`desk/list` 返回当前在线设备的诊断字段。
  - 解除配对、移除设备或 presence 过期时清理诊断。诊断不包含短信正文。
- `src/shared/internet-remote-assist.ts`
  - `InternetRemoteDevice` 增加可选 `smsStatus`。
- `src/renderer/components/InternetRemoteAssist.tsx`
  - 短信面板展示手机上报的内容无关诊断。
- `tests/internet-remote-sms.test.mjs`、`remote-assist-service/server.test.mjs`
  - 更新并行接收、`date_sent`、通知服务导出、空白通知回退、诊断上报和过期清理断言。

## 验证

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：16/16 通过。
- `npm run typecheck`：通过。
- `npm run desktop:build`：Main / preload / Core / renderer 构建通过。
- `android/internet-remote/Build-Android.ps1 -ArmOnly`：构建通过，APK v2/v3 签名验证通过，`aapt` 显示 `versionCode='17' versionName='1.5.1'`，包含 `arm64-v8a` 与 `armeabi-v7a`。
- 新 APK：
  - `E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-61039ed28277\Rainfall-Remote.apk`
  - SHA-256：`fc93b8e78ce296386960206878244478379355574de95de88921dde64d2de9d4`
  - 大小：11,063,755 字节。
- 公网实际下载位：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
  - 本地 `127.0.0.1:18271` 与当前公网 origin 的 `.sha256` 均匹配上述哈希，HEAD 长度一致。
  - 已从公网完整下载到 `E:\WYX\wyx\rainfall-studio\output\remote-sms-acceptance\public-1.5.1.apk`，完整文件 SHA-256 匹配。

## 部署边界与未验证事项

- 替换下载位无需重启信令，当前公网 APK 已为 1.5.1；未主动结束可能正在使用的手机会话或桌面客户端。
- 当前运行中的信令进程启动于服务端诊断代码修改前，因此 `desk/list.smsStatus` 字段会在该信令进程下一次由后台守护重启或会员后台重启后生效。短信三路接收修复位于 APK 内，不依赖该服务端重启。
- 桌面诊断 UI 已通过源码构建，但未打包/替换用户正在运行的桌面版本；当前桌面进程不会原地获得该 UI。服务端重启后也可直接通过受控 `desk/list` 接口读取手机诊断。
- 尚未执行完整 `scripts/run-tests.mjs`；历史上该全量脚本存在既有 esbuild external 配置错误，本轮只报告已实际运行的专项、类型和桌面构建结果。
- 唯一最终验收仍未完成：用户覆盖安装 1.5.1、授予短信和通知访问权限、保持远控连接，然后发送一条真实新短信（含任意发件号码的登录/注册验证码），确认完整正文自动出现在电脑工作坊。手动导入、模拟消息、构建、验签和公网下载均不能替代该验收。

## 回退

- 1.5.0 旧包及校验文件备份在：
  - `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v16-b59acc0efaac\Rainfall-Remote-1.5.0.apk`
- 回退下载位时，将备份 APK 和 `.sha256` 复制回 `apk-abf245652e64\Rainfall-Remote.apk(.sha256)`。Android 已安装 versionCode 17 后不能直接降级安装，需先卸载或使用更高 versionCode 的修复包。
- 配对数据库、TURN 状态、控制器凭据和工作坊数据根均未修改。
