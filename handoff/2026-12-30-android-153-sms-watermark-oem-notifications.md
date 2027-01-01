# 2026-12-30 Android 1.5.3 重构短信收件箱水位与厂商通知提取

## 1.5.2 真机证据

用户提供的 V2219A 截图显示 App 1.5.2 已连接，系统短信列表 12:33 有电子牵验证码，但工作坊仍为 0 条。服务端/截图诊断为：

- 广播计数为 0。
- 收件箱轮询持续执行，但旧的 `(date >= ? OR date_sent >= ?) AND type = 1` 查询没有产生候选行。
- 通知事件来自 `com.android.mms.service`，旧逻辑要求通知包必须等于 `Telephony.Sms.getDefaultSmsPackage()`，因此被当作非短信包忽略。
- 通知活动补扫已执行，但没有进入正文提取。

这说明桌面渲染、`sms-v1` 通道和手动导入链路不是当前主要断点；自动入口同时存在厂商时间/查询条件不命中和通知包过滤过窄两个问题。

## 修改内容

### 收件箱：ID 水位优先，时间仅兜底

`RemoteProjection.InboxObserver` 重构：

- 会话启动时查询当前 `_id/date/date_sent` 最大值作为水位，避免读取历史短信。
- 轮询和 ContentObserver 查询改为 `_id > ? OR date >= ? OR date_sent >= ?`，不再只依赖厂商 `date/date_sent` 时钟，也不再在 SQL 中强制 `type = 1`。
- 遍历后区分非收件箱类型、空正文和命中；`type=1` 或兼容的 `type=0` 才进入发送队列。
- 轮询间隔从 2 秒缩短到 1 秒。
- 保留 `id:timestamp` 去重和跨广播/通知/收件箱的正文+5 秒去重。

### 通知：信任系统短信传输包并兼容多种正文结构

`SmsAlertListener` 重构：

- 短信来源判断从“必须等于默认短信 App 包名”改为：
  - 默认短信包；
  - `com.android.mms`、`com.android.mms.service` 及包名包含 `.mms/.sms` 的系统传输包；
  - 或申请 `READ_SMS/RECEIVE_SMS` 权限的第三方短信 App。
- 群摘要不再直接跳过，而是继续尝试提取最新消息，最终仍由跨来源去重避免重复。
- 正文提取顺序：
  - `Notification.EXTRA_MESSAGES` / `MessagingStyle.Message.getMessagesFromBundleArray` 的最后一条；
  - `EXTRA_BIG_TEXT`、`EXTRA_TEXT`、`EXTRA_SUMMARY_TEXT` 及兼容字符串键；
  - `EXTRA_TEXT_LINES` 最后一行。
- 活动通知补扫仍只接收本次会话起点前后 5 秒内的通知，避免同步授权前的历史通知。
- 探针新增忽略包、非收件箱类型、空库文、通知提取成功等计数；诊断仍不含短信正文。

### 版本与测试

- `AndroidManifest.xml`：1.5.3 / versionCode 19。
- `tests/internet-remote-sms.test.mjs` 更新 ID 水位、快速轮询、系统短信包、短信权限和通知字段提取断言。
- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：17/17 通过。
- `Build-Android.ps1 -ArmOnly`：构建成功，v2/v3 签名验证通过，aapt 显示 1.5.3 / versionCode 19。

## 公网产物

- 构建目录：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-98e9cbefb56b\Rainfall-Remote.apk`
- SHA-256：`a3d1557eb4065cd7f3e7d37c7a73c4f093d326687b41074b146335c706cd8400`
- 大小：11,067,851 字节。
- 公网下载位：`C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
- 公网完整 GET 下载文件和 `.sha256` 均与上述哈希一致；本地核验副本：`output/remote-sms-acceptance/public-1.5.3.apk`。
- 1.5.2 备份：`C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v18-0b722d75a454\Rainfall-Remote-1.5.2.apk`。

## 真机验收判读

覆盖安装 1.5.3、重新连接并产生一条连接后的真实新短信/验证码。服务端 `smsStatus` 应出现：

- `候选>0`、`命中>0`：收件箱入口成功；若 `非收件箱类型` 增长，说明 V2219A 使用了其他 type，需要按实际类型放开。
- `通知来源>0`、`提取>0`、`发送>0`：通知入口成功；若 `空文` 增长且最后事件带包名，需要继续增加该厂商专用 EXTRA 键。
- 若 `命中/发送` 增长但桌面无正文，再回到 `sms-v1` DataChannel 与桌面消息处理；此前手动导入已证明该展示链路可工作。
- 若三类系统计数仍全为 0，且通知包不再是 mms.service，则需要考虑 V2219A 验证码安全保护/后台冻结，并改用无障碍通知事件或厂商短信内容提供者专项适配。

## 回退

versionCode 19 不能直接降级安装。公网下载位可恢复 1.5.2 备份；真机需卸载后安装旧包，或发布更高 versionCode。配对库、TURN、控制器凭据、工作坊数据根和桌面入口均未修改。
