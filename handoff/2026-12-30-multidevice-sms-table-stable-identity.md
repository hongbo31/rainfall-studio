# 2026-12-30 远控多设备保活、统一短信表与稳定设备身份

## 本轮原因

用户要求互联网远控从单设备演示推进到可长期使用：

1. 多台设备可同时连接；非用户主动断开、关机、退出或网络失败时自动保活/重连。
2. 所有设备短信进入同一张表，字段为“设备名称、短信正文、验证码”，自动识别 4/6 位验证码。
3. 已配对设备跨版本、覆盖安装、令牌丢失或重新扫码后尽量复用原设备编号和窗口，避免反复生成新的 V2219A 记录。
4. 美化设备卡片、短信表和设备操作区，同时保留连接、断开、放大、扫码配对、下载 APK 等操作。

本轮只完成代码、自动化验证、公网 APK 发布和信令服务重启；**尚未完成两台真机并行、断网恢复和真实新短信自动入表的最终验收**。手动导入、模拟消息和构建成功均不能替代真机新短信验收。

## 修改文件与影响

### 共享协议与验证码

- `src/shared/internet-remote-assist.ts`
  - 新增 `RemoteSmsRecord`。
  - 新增 `extractSmsCode()`：优先在“验证码/校验码/认证码/登录码/OTP/code”等关键词附近提取独立 4 位或 6 位数字；无关键词时优先 6 位，其次非年份/日期上下文的 4 位。
  - 新增 `remoteSmsCsv()`：严格输出 `设备名称,短信正文,验证码`，带 UTF-8 BOM，字段按 CSV 规则转义。

### 工作坊界面与多会话

- `src/renderer/components/InternetRemoteAssist.tsx`
  - 会话状态改为按 `deviceId` 保存的 `Map`，支持多设备独立 PeerConnection、DataChannel、轮询、重连和断开。
  - 新增 `desired/paused/reconnectTimers/reconnectAttempts`：用户主动断开、移除设备、关闭页面或手机明确拒绝录屏时停止自动重试；网络/ICE/轮询可恢复错误进入指数退避，设备离线时等待重新上线。
  - 短信从单设备折叠字符串改为跨设备 `smsRecords` 表，记录设备名、正文、验证码和接收时间；5 秒内按设备和去空白正文抑制广播/收件箱/通知同源重复。
  - 表格支持验证码高亮、复制验证码、复制正文、导出 CSV、清空列表；移除设备时同步清除该设备的内存短信记录。
  - 设备卡片显示编号、名称、在线/连接中/等待确认/自动重连/离线等短状态，并保留连接、立即重连、放大、断开/取消和移除操作。
- `src/renderer/remote-assist.css`
  - 追加响应式设备网格、状态点、操作按钮、统一短信表面板、粘性表头、验证码 chip、空态和窄屏卡片化样式。

短信表目前是渲染进程内存状态，刷新或重启工作坊后清空；本轮未自行扩展为 SQLite 历史短信库。

### 信令服务与稳定身份

- `remote-assist-service/server.mjs`
  - `devices` 表增量新增 `hardware_hash`、`last_paired_at`，并建立 `(owner, hardware_hash)` 普通索引；不删除或重写既有设备。
  - 手机配对支持 64 位 SHA-256 `fingerprint`：同一 owner 和指纹复用最近设备 UUID/编号并轮换 token。
  - 已登录手机轮询时若旧记录尚无指纹，会把 1.5.4 上报的指纹绑定到当前设备，覆盖“旧 token 仍有效、先升级后配对”的路径。
  - 对没有指纹的历史客户端：若同 owner 下机型显示名唯一且旧记录未绑定指纹，重新配对时复用该记录；若已有多台同名设备，则不按名称猜测合并。
  - `desk/start` 允许同一 owner、同一控制器凭据替换本设备自己的旧活动 offer，避免工作坊重连时等待旧会话 25 秒过期或收到 `DEVICE_BUSY`；不同控制器仍不能抢占。
- `remote-assist-service/server.test.mjs`
  - 新增指纹复用、轮询绑定指纹、唯一历史机型名复用、多同名设备不误并、同控制器替换 stale offer 测试。

### Android 端

- `android/internet-remote/src/com/rainfallstudio/remote/DeviceIdentity.java`
  - 新增稳定硬件指纹：`Settings.Secure.ANDROID_ID` 加固定盐后 SHA-256；异常时返回空字符串，不阻断配对。
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
  - 配对请求在指纹可用时携带 `fingerprint`，保留原 token 加密保存流程。
- `android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java`
  - 会话心跳携带指纹，使覆盖安装后仍持旧 token 的设备可在首次轮询时补绑。
- `android/internet-remote/AndroidManifest.xml`
  - 版本升级为 `1.5.4 / versionCode 20`。

1.5.4 不包含超出 1.5.3 的短信接收入口修复；短信链路仍依赖 1.5.3 的 `_id/date/date_sent` 水位、1 秒轮询、厂商短信传输通知包放宽和 MessagingStyle/多行通知解析。

## 验证结果

在 `E:\WYX\wyx\rainfall-studio` 当前源码执行：

```powershell
node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs
npm run typecheck
npm run desktop:build
```

结果：

- 专项测试 **26/26 通过**。
- TypeScript 类型检查通过。
- Desktop Main/preload/Core/renderer 构建通过。
- Android `Build-Android.ps1 -ArmOnly` 构建成功，APK 通过 v2/v3 签名校验，包信息为 `versionCode=20 versionName=1.5.4`。

最终公网 APK：

- URL：`https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`
- SHA-256：`531517e94c43e10bc1a3bd01cdef758f1064fb761f9438fb8ca5dda559fd1bd4`
- 大小：`11,067,851` 字节。
- 公网完整 GET 下载副本与 `.sha256` 均匹配；本地发布副本为：
  `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\apk-abf245652e64\Rainfall-Remote.apk`
- 公网下载核验副本：
  `E:\WYX\wyx\rainfall-studio\output\remote-sms-acceptance\public-1.5.4.apk`

生产共享配对库已在迁移前备份到：

`C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\qa-shared-turn\db-backup-20261230-142429-pre-hardware-id\`

信令服务已由会员后台守护进程自动拉起并运行最新代码；重启后公网列表保留 `#14 V2219A`、`#15 BKL-AL20`。未输出 controller token、TURN secret 或手机 token。

## 当前限制与未验证项

1. **真机短信闭环仍未验收**：服务重启后看到 `#14 V2219A online=True`，但没有 `smsStatus`，说明当前只是手机轮询在线，尚未建立带短信心跳的投影会话，或手机仍运行旧版。需要安装 1.5.4、重新连接并在手机上确认录屏/通知/短信权限，再产生一条真实新短信。
2. 多设备并行、断网恢复、手机切后台/锁屏、手动断开、移除设备、服务端重启后的会话替换，目前只有服务端和前端逻辑/自动化测试，未做两台真机原生验收。
3. Android MediaProjection 重新授权、手机进程被系统杀死、关机、用户手动断开仍属于系统/产品边界；工作坊运行期间的自动重连不能替代手机侧重新授权或进程保活。
4. 指纹可覆盖保留应用数据、覆盖安装、token/Keystore 丢失但 `ANDROID_ID` 不变的情况。极旧客户端若本地数据和 token 全失且服务端无指纹，只能依赖“唯一机型名”保守复用；多台同名设备不会自动合并。
5. 桌面渲染代码只完成构建，未自动重启或覆盖用户正在使用的桌面客户端；当前打开的旧窗口需重新加载/安装后续桌面包才会显示新界面。
6. 未启动可见桌面窗口、未抢焦点、未操作真机 GUI，符合默认后台开发约束；因此没有原生界面截图验收。

## 真机判读

安装 1.5.4 并连接后，用工作坊触发一条新验证码短信，再读取 `/v1/remote/desk/list` 中对应设备的 `smsStatus`：

- `broadcastHits/inboxPoll/notificationEvents` 全为 0：偏向厂商验证码保护、后台限制或权限未真正生效。
- 查询候选/命中增长但工作坊无记录：继续检查 DataChannel 与新版 React 消息处理。
- 通知事件增长但正文为空：继续补厂商 Notification extras。
- `synchronizedSms/sent` 增长且表格无记录：回到桌面消息 schema、设备映射和渲染层。

## 回退

- 公网 APK 可恢复 1.5.3：
  `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v19-a3d1557eb406\Rainfall-Remote-1.5.3.apk`
- Android `versionCode 20` 不能直接降级安装；真机需卸载后安装旧包，或发布更高 versionCode。
- 数据库新增列和索引为 additive migration；如需回退服务端代码，可恢复旧 `server.mjs` 并重启守护进程，旧代码忽略新增列。必要时使用上述配对库备份恢复 `paired.sqlite` 及 WAL/SHM。
- 本轮未清理正式作品、音频、封面、账号库、桌面交付数据根或回退版本。
