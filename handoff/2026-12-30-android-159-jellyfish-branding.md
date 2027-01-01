# Android 1.5.9 水母品牌界面与覆盖更新授权保留

日期：2026-12-30  
版本：`1.5.9` / `versionCode 25`  
APK：`E:\WYX\wyx\rainfall-studio-build\internet-remote\apk-3aa4f9440c3f\Rainfall-Remote.apk`  
公网下载：`https://6e76a26f.r61.cpolar.top/Rainfall-Remote.apk`  
SHA-256：`56f298bb7e142cfe699e9d0dc7faa3caf7360f907f21103bb6cbeaa733d8c3a0`  
大小：`11,379,633` 字节

## 本轮改动

1. 将用户提供的红底角色图按方形主体区域裁剪为各密度桌面图标：
   - `res/mipmap-mdpi/ic_launcher.png`
   - `res/mipmap-hdpi/ic_launcher.png`
   - `res/mipmap-xhdpi/ic_launcher.png`
   - `res/mipmap-xxhdpi/ic_launcher.png`
   - `res/mipmap-xxxhdpi/ic_launcher.png`
   - 原图备份：`design-assets/jellyfish-icon-source.png`
   - 裁剪预览：`output/remote-sms-acceptance/icon-crop-preview.png`
2. 将用户提供的蓝青海浪竖图压缩为 App 背景：
   - `res/drawable-nodpi/ocean_bg.jpg`
   - 原图备份：`design-assets/ocean-background-source.png`
3. Android 可见品牌改为“水母远控”：
   - 应用名、圆形图标、短信分享入口、无障碍服务名称和屏幕共享前台通知标题同步更新。
   - `RemoteActivity` 改为海洋青蓝半透明卡片、渐变主按钮和海浪背景遮罩，保留原有连接、短信、权限、更新和保活操作入口。
4. 工作坊远控页可见文案同步改为“水母远控”，包括设备标题、下载按钮、扫码配对说明和设备离线提示；浏览器冒烟脚本选择器同步更新。
5. 未修改 Android `applicationId`、签名 keystore、Activity/Service/Receiver/Provider 类名和权限集合。

## 授权保留边界

同包名、同签名、同组件的覆盖安装会由 Android 尽量保留已经授予的运行时权限（短信、相机、通知等）以及通知使用权、无障碍、安装未知应用、电池优化白名单等特殊授权。代码只在权限确实缺失时发起申请，不会在每次启动或更新后主动清除授权。

普通非系统应用无法通过代码保证所有 vivo ROM 在覆盖更新后绝不撤销无障碍、通知使用权或厂商后台权限。若系统或 iManager 主动重置，仍需在手机上重新开启；卸载、改包名、改签名或系统恢复后授权也会丢失。本轮没有实现静默授予无障碍，因为这超出普通签名应用的公开 API 能力。

## 验证

- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：32/32 通过。
- 工作坊文案修改后复跑 `tests/internet-remote-sms.test.mjs`：20/20 通过。
- `npm run typecheck`：通过。
- `Build-Android.ps1 -ArmOnly`：通过，APK v2/v3 签名验证通过，`aapt dump badging` 显示：
  - `package name='com.rainfallstudio.remote' versionCode='25' versionName='1.5.9'`
  - `application-label:'水母远控'`
  - 五个密度图标均已打包。
- 公网 `latest.json` 为 1.5.9/25；完整下载 APK 的 SHA-256 与清单一致。
- 上一版公网 1.5.8 已备份至：
  `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\internet-remote\public-apk-v24-backup-20261230-203858\`
- 公网下载核验副本：
  - `output/remote-sms-acceptance/public-1.5.9.apk`
  - `output/remote-sms-acceptance/public-1.5.9.latest.json`

## 未验证与回退

- 尚未在 V2219A 上确认 1.5.9 安装后的桌面图标、背景实际显示、覆盖安装授权保留和锁屏新短信自动入表。
- 工作坊文案与类型检查已进入源码，但未重新打包/发布 Windows EXE，也未更新桌面快捷方式；当前已安装桌面客户端仍显示旧文案，直到后续桌面版本构建发布。
- 回退时恢复上述 v24 公网备份，并重新发布 1.5.8/24；Android 端可覆盖安装回退包，但版本号降级需先卸载或使用允许降级的安装流程，卸载会清除运行时授权与本地配对状态。
- 短信最终验收仍以安装 1.5.9 后产生一条全新真实短信、工作坊统一表自动出现完整正文和 4/6 位验证码为准；历史短信、手动导入和模拟广播不能替代。
