# Android 1.6.0 自动更新安装闭环修复

日期：2026-12-30  
版本：`1.6.0` / `versionCode 26`  
APK：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-cc3db7db02db\Rainfall-Remote.apk`  
公网下载：`https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`  
SHA-256：`80794ebf49466a582024851cd966a8f92bd3eb4c02cdedb3967b0303b9b8053f`  
大小：`11,383,729` 字节

## 问题判断

1.5.9 APK 包内已确认包含 `ocean_bg.jpg`、五密度 `ic_launcher.png`、新 `classes.dex` 和“水母远控” manifest，因此不是构建资源漏打包。

旧更新器在 APK 下载、大小和 SHA-256 校验通过后立即关闭进度框并拉起系统安装器，但没有持久记录“待安装版本”，也没有在 App 再次打开时核对系统实际安装的 `versionCode`。如果系统安装确认未完成、用户取消、安装失败或安装后仍打开旧任务，界面会停留在旧版本，而旧逻辑可能已经把本轮下载流程当作结束。

公网信令和会员代理均已返回 `Cache-Control: no-store`；会员代理当前只允许无查询参数的固定 APK 路径，因此本轮没有给下载 URL 增加查询参数，避免被旧代理白名单拒绝。

## 代码改动

- `UpdateManager.java`
  - 增加 `update-state` 持久化：期望版本号、版本名、APK 路径、大小、SHA-256 和安装状态。
  - 下载校验成功后记录 `DOWNLOADED`；提交 PackageInstaller 时记录 `COMMITTED`。
  - 支持 `USER_ACTION`、`SUCCESS`、`FAILED`、`DISMISSED` 状态。
  - 恢复时重新校验本地 APK 文件大小和 SHA-256，避免使用损坏或被替换的缓存包。
  - 清单和 APK 请求均显式禁用连接缓存并发送 `no-cache, no-store` / `Pragma: no-cache`。
- `PackageInstallReceiver.java`
  - 系统要求用户确认时记录 `USER_ACTION`。
  - 收到 `STATUS_SUCCESS` 或失败状态时持久化安装结果。
- `RemoteActivity.java`
  - `onResume()` 优先复核期望版本与当前真实 `versionCode`。
  - 已安装到目标版本时清理待安装状态，并一次性提示“更新已完成”及新版本名。
  - 目标版本未安装且 APK 仍完整时，弹出“完成水母远控更新”，可重新拉起系统安装器或选择稍后。
  - 安装失败、未知来源授权返回和 PackageInstaller 异常均有明确状态与重试入口。
  - 未知来源授权文案同步为水母远控。
- `AndroidManifest.xml`：升级到 `1.6.0/26`；包名、签名、组件和权限不变。
- `tests/internet-remote-sms.test.mjs`：更新版本断言，并覆盖安装状态持久化、成功/失败接收器、安装后复核和未完成安装提示。

## 验证

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：32/32 通过。
- `Build-Android.ps1 -ArmOnly`：构建成功，APK v2/v3 签名验证通过，`aapt dump badging` 显示 `versionCode='26' versionName='1.6.0'`、应用名“水母远控”。
- 公网 `latest.json` 为 1.6.0/26；完整下载 APK 的 SHA-256 与清单一致。
- 公网清单 HEAD 响应包含 `Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。
- 上一版 1.5.9/25 公网文件备份至：
  `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v25-backup-20261230-205511\`
- 公网下载核验副本：
  - `output/remote-sms-acceptance/public-1.6.0.apk`
  - `output/remote-sms-acceptance/public-1.6.0.latest.json`

## 发布与后续边界

- 1.5.9 及更早版本不具备本次新增的安装后复核能力。若手机当前仍为这些版本，需要最后手动覆盖安装一次 1.6.0；可通过工作坊二维码、公网下载地址或系统安装器完成。
- Android 普通应用不能绕过系统安装确认进行静默安装；1.6.0 能保证下载包校验、未安装完成提示、失败重试和安装后版本确认，但用户仍需在 vivo 系统安装页点击“继续安装/安装”。
- 若 vivo 系统拦截安装、要求账号验证或禁止未知来源，必须先完成系统侧授权；这不是 APK 下载失败。
- 后续每次包含页面或资源变化的发布都必须递增 `versionCode/versionName`，否则 Android 与更新器会认为仍是同一版本而不替换代码和资源。
- 本轮未做真机安装验收；最终需在 V2219A 上确认：从旧版触发下载、系统安装、打开后显示 1.6.0 和水母界面，并在未完成安装时出现继续安装提示。短信自动入表真机验收仍未完成。
