# 2026-12-30 Android 1.5.2 短信接收入口事件探针与通知补扫

## 真机证据

用户确认 V2219A 已安装 1.5.1（versionCode 17），并在 12:20 后授予通知使用权。服务端 `desk/list` 持续显示：

- `新收件箱监听 + 通知正文`
- `短信通道已连接`
- `收到 0 条，已同步 0 条，待补发 0 条`

12:16–12:23 的轮询日志保存在 `output/remote-sms-acceptance/sms-diagnostic-watch.log`。该证据排除了桌面短信列表、`sms-v1` 通道打开状态和通知权限开关本身，但 1.5.1 没有记录系统广播、Provider 查询行数、通知包名过滤、通知摘要/空正文等细分事件，因此不能在厂商系统未投递、Provider 查询未命中和通知过滤之间作唯一归因。监控期间也未能独立确认授权后是否又产生了一条全新的真实短信。

## 修改内容

- 新增 `SmsTelemetry.java`：仅保存计数和不含正文的最后事件原因，包括广播、查询轮次、Provider 行数、时间过滤后新行数、去重命中、查询异常、通知事件、默认短信包匹配、摘要通知、空正文、旧通知、通知发送和活动通知补扫次数。
- `RemoteProjection.java`
  - 会话开始时重置探针。
  - 收件箱查询改为 `Telephony.Sms.CONTENT_URI` 并限定 `type = 1`，同时保留 `date/date_sent` 时间兼容；记录查询、行数、新行、命中和异常类型。
  - `smsStatus()` 增加 App 版本和探针摘要，继续通过既有 `/phone/poll.smsStatus` 上报；不包含短信正文。
  - 增加本次会话短信时间判断，供通知补扫排除授权前的旧通知。
  - 服务启动和通知监听重连后主动补扫当前活动通知，但只处理本次连接开始时间前 5 秒内的通知。
- `SmsReceiver.java`：记录系统广播到达、无活动会话、解析失败、分片异常和正文解析成功。
- `SmsAlertListener.java`
  - 保存当前 Listener 实例，支持服务已绑定时主动扫描。
  - 区分非默认短信包、群组合并摘要、空正文、旧通知、超长正文和成功进入发送队列等事件。
  - 保留关键词提醒独立开关；实时正文同步不依赖关键词规则。
- `AndroidManifest.xml`：升级为 1.5.2 / versionCode 18。
- `tests/internet-remote-sms.test.mjs`：更新 Provider 查询、版本诊断、广播/通知计数和活动通知补扫断言。

## 验证

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：17/17 通过。
- `android/internet-remote/Build-Android.ps1 -ArmOnly`：构建成功，v2/v3 签名验证通过，`aapt` 显示 1.5.2 / versionCode 18，包含双 ARM ABI。
- APK：
  - 构建产物 `E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-de40e3dc5454\Rainfall-Remote.apk`
  - SHA-256 `0b722d75a4540123401319530fa01704f8ebec4181d32fdf34e43cde66ff49f6`
  - 11,063,755 字节。
- 公网实际下载位 `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk` 已替换；`.sha256`、公网完整 GET 下载文件哈希均匹配。
- 1.5.1 备份在 `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v17-fc93b8e78ce2\Rainfall-Remote-1.5.1.apk`。

## 安装后判读

用户覆盖安装并重新连接后，必须发送一条连接后新到的真实短信或验证码。服务端诊断会出现以下关键分支：

- `广播0`、`查询行0`、`通知0`：系统/厂商没有把该短信投递给标准广播、短信 Provider 或通知监听；需继续针对 V2219A 的短信应用、验证码安全保护、后台管理或默认短信应用做设备侧适配。
- `广播>0` 但 `命中0`：查看最后事件是否为解析异常或无活动会话。
- `查询行>0`、`新0`：短信时间字段或会话边界异常。
- `通知>0`、`短信包0`：最后事件会给出实际通知包名，需按厂商默认短信/验证码通知包扩展匹配。
- `通知摘要` 或 `空文` 增加：厂商把验证码正文折叠在其他 EXTRA 或需要直接读取短信 Provider。
- `命中>0`、`发送0` 或待补发增加：问题回到 WebRTC `sms-v1` 通道；此前手动导入已证明桌面展示和通道可工作，但仍需以自动消息复验。

## 回退

Android versionCode 18 不能直接降级安装。回退下载位可恢复上述 1.5.1 备份；真机需卸载后安装旧包，或发布更高 versionCode 的修复包。配对数据库、TURN、控制器和工作坊数据未修改。
