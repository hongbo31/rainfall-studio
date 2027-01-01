# Android 1.6.1 配对后自动接回

日期：2026-12-31  
版本：`1.6.1` / `versionCode 27`  
APK：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-60b01d1173c8\Rainfall-Remote.apk`  
公网下载：`https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`  
SHA-256：`7e90bdb7f3f24be0ef45004d69dfee155649f3ec9713a8f2af52b09bb8950ec7`  
大小：`11,383,729` 字节

## 需求与系统边界

用户要求：同一台手机只要连接/配对过一次，之后打开 App 就能自动接回工作坊，不希望每次都在手机上确认连接和权限。

本版完成应用层可自动化的部分：

- 已保存配对凭据的手机打开 `RemoteActivity` 后继续按既有 1.5 秒轮询上线。
- 收到同一账号工作坊发起的有效连接会话时，默认自动执行原“接受连接”流程，不再要求手动点主按钮。
- 首次配对成功会显式打开自动接回开关；设置中新增“自动接回：开/关”，用户可关闭。
- 自动接回仍复用原短信、通知、无障碍和屏幕共享权限检查；已授予的运行时权限不会重复申请，只有权限缺失或被系统/用户撤销时才出现系统授权页。
- 自动发起屏幕共享时，页面明确提示用户在 Android 系统弹窗点“立即开始”。

不能由普通应用绕过的边界：Android 14（API 34）及以上要求每个 MediaProjection 捕获会话都重新取得用户同意，返回的 consent Intent 和单个 MediaProjection 实例不能重复用于多次 `createVirtualDisplay()`。因此，工作坊信令连接、手机端接受和已授权权限可以自动复用，但屏幕捕获会话被系统结束、进程重建或重新发起捕获后，Android 仍会强制显示系统录屏确认。该限制来自系统，不是配对 token 失效或应用内确认按钮。

参考：Android 官方行为变更说明 `https://developer.android.com/about/versions/14/behavior-changes-14?hl=zh-cn`。

若后续要彻底去掉“仅同步短信”场景的录屏确认，需要另做独立短信 DataChannel/前台服务链路：短信同步不启动 MediaProjection，只有远程画面/触控才进入屏幕捕获。本轮未做该架构拆分。

## 修改文件

- `android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java`
  - 新增 `connection-preferences/autoAcceptPaired`，默认 `true`。
  - 首次配对成功保存并启用自动接回。
  - 轮询获得有效 offer 且自动接回开启时，复用 `approve()` 进入既有授权与屏幕共享流程。
  - 设置页新增自动接回开关和状态文案；自动接回等待系统录屏确认时显示对应提示。
- `android/internet-remote/AndroidManifest.xml`：版本升级到 `1.6.1/27`，包名、签名、组件和权限不变。
- `tests/internet-remote-sms.test.mjs`：更新版本断言，并覆盖自动接回偏好、开关文案、轮询后接受连接和系统确认提示。

## 验证

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：32/32 通过。
- `Build-Android.ps1 -ArmOnly`：构建和 v2/v3 签名通过，`aapt dump badging` 显示 `1.6.1/27`、应用名“水母远控”和原稳定组件。
- 公网 `latest.json` 为 1.6.1/27；完整下载 APK 的 SHA-256 与清单一致。
- 上一版 1.6.0/26 公网文件备份至：
  `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v26-backup-20261231-001754\`
- 公网核验副本：
  - `output/remote-sms-acceptance/public-1.6.1.apk`
  - `output/remote-sms-acceptance/public-1.6.1.latest.json`

## 未验证与回退

- 未在 V2219A 真机验证：已配对状态下杀进程重开、工作坊重新发起连接、短信权限已保留时是否只出现 Android 强制录屏弹窗；也未验证 vivo 后台查杀后的到达率。
- 自动接回只在 `RemoteActivity` 可见且轮询运行时生效；App 被系统彻底杀死且无后台服务时，不会自行启动 Activity。现有锁屏保活不等于开机自启或进程被杀后的永久后台连接。
- 回退可恢复上述 v26 备份并重新发布 1.6.0；手机端可在设置中关闭“自动接回”，无需卸载。
- 短信最终验收仍需安装后产生一条全新真实短信，并确认完整正文和 4/6 位验证码自动进入工作坊统一表。
