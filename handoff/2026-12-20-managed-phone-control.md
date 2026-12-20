
# 工作坊远控 Android 和 iPhone

工作坊「远控 → 连接设置 → 连接类型」提供原 Android 扫码配对、Android 测试设备和 iPhone 测试设备。测试设备共用画面、点按、拖动滑动、滚轮和主屏幕按钮。离开当前标签页、关闭工作台或会话超时会断开。同一时间操作一台手机。

## Windows 上连接 Android 测试机

1. 安装 Node.js、Android SDK Platform-Tools、兼容的 JDK 和 Appium。在自有测试机打开 USB 调试，接上 Windows 并在手机上确认授权。运行 `adb devices -l`，记下状态为 `device` 的设备序列号。
2. 安装 Android 驱动并在 Windows 监听本机端口。保留此进程运行。环境检查请参照 [UiAutomator2 安装文档](https://appium.github.io/appium-uiautomator2-driver/latest/getting-started/)。

```powershell
npm install -g appium
appium driver install uiautomator2
appium driver doctor uiautomator2
appium --address 127.0.0.1 --port 4723 --log-level warn
```

3. 到工作坊选择「Android · 测试设备」，填序列号并连接。首次连接可能需要手机确认测试组件安装。请先自行解锁测试机。

## 在 Mac 部署 iPhone 测试机

1. 在 Mac 安装与手机系统匹配的 Xcode，启动一次 Xcode 完成初始化并添加可对测试机签名的开发者账号。在 macOS 中安装 Node.js 和 Appium，再安装 XCUITest 驱动。通过 USB 连接 iPhone，在手机上选择信任此电脑。在「隐私与安全性」打开「开发者模式」，若设备上有「启用 UI 自动化」设置，也按驱动文档打开。
2. 在 Xcode「Window → Devices and Simulators」确认这台设备可用，复制 Identifier。准备 Apple Development 签名与可安装到该测试机的 WebDriverAgent 描述文件。建议先在 Xcode 为目标设备构建 WebDriverAgent，确认签名和设备信任通过。遇到签名、描述文件或系统兼容错误，以 [真机准备](https://github.com/appium/appium-xcuitest-driver/blob/master/docs/getting-started/device-setup.md) 和 [XCUITest 签名参数](https://appium.github.io/appium-xcuitest-driver/latest/reference/capabilities/) 为准。
3. 在 Mac 上运行下列命令。把 `YOUR_TEAM_ID` 和示例 Bundle ID 换成实际签名配置。

```bash
npm install -g appium
appium driver install xcuitest
appium driver run xcuitest open-wda
appium --address 127.0.0.1 --port 4723 --log-level warn \
  --default-capabilities '{"appium:xcodeOrgId":"YOUR_TEAM_ID","appium:xcodeSigningId":"Apple Development","appium:updatedWDABundleId":"com.example.RainfallTestWDA"}'
```

4. 在 Mac 系统设置「通用 → 共享」打开「远程登录」，仅授权实际使用的 Mac 用户。让 Windows 与 Mac 可经局域网或已有私有网络互访。在 Windows PowerShell 建立隧道，并保留这个窗口。替换 `mac-user@mac-host` 为你的 Mac 账号和主机名。首次连入时核对 Mac 的 SSH 主机指纹。SSH 步骤见 [苹果远程登录说明](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac)。

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4724:127.0.0.1:4723 mac-user@mac-host
Invoke-RestMethod http://127.0.0.1:4724/status
```

第二条命令在另一 PowerShell 窗口执行。返回 Appium 状态后，在工作坊选择「iPhone · 测试设备」，输入 UDID 并连接。Android 和 iPhone 各占 Windows 的本地 4723、4724，Mac 的 Appium 只监听回环地址。

## 看短信

连接已授权设备后，点工作坊的「手机主屏幕」，在手机画面里打开系统「信息／短信」应用，点进要看的会话。可阅读手机当时显示的新旧短信，适用范围是该设备和系统允许显示的画面。工作坊没有短信批量导入、后台监听或跨设备短信数据库。苹果的消息过滤扩展也只处理特定未知号码的 SMS/MMS，见 [Apple IdentityLookup 说明](https://developer.apple.com/documentation/identitylookup/sms-and-mms-message-filtering)。

现有 Android 扫码入口的「查看手机所选应用」也可由机主共享短信应用画面。扫码配对的输入权限保持原有范围。

## 改动与回退

`src/main/managed-phone-assist.ts` 管理固定回环端口、WebDriver 会话及手势，`managed-phone-frame.ts` 限制图片解码并转码为工作坊已有的显示格式。沿用主进程 IPC、浏览器客户端桥接与同一个远控页面。工作坊的画面缓冲只在内存中，退出和断开会清除。没有库表或账号数据迁移。回退时恢复远控页面、共享类型和服务入口、移除本轮两个适配文件及测试，重建即可。


## 验证情况

C、E 两检出 TypeScript 检查通过。E 原工作台入口的后台构建通过，快照 `source-392c4be3`。19 项定向回归覆盖浏览器桥接、Android 旧配对与权限边界、两个测试设备模式、截图与点按滑动、过期画面、旋转检查、断开和退出。Windows 隐藏 Electron 使用隔离数据与两个本地模拟 Appium 服务，通过 IPC 验证 Android/iPhone 的画面、点按、滑动与会话关闭。Mac 签名、SSH 实网链路、真实手机和短信投递未实测。现用客户端未重启。

[定向回归](../../rainfall-studio-build/managed-phone-qa/test.log) · [Windows 隐藏窗口验收](../../rainfall-studio-build/managed-phone-qa/native-managed-phone-result.json)

### vivo 默认 Appium 链路修复

Windows 直连 Appium 4.1.0、UiAutomator2 10.8.8。将探针缩减为读取窗口尺寸仍能稳定复现超时。事件日志在 16:20:06.178 记录了 `am_app_frozen`，目标是 `io.appium.uiautomator2.server`，原因为 `from fast_freezer`。这比该会话的手机测试组件启动晚约 5 秒。驱动的空闲等待已降为零时仍能复现，根因定位在 vivo Funtouch 13.5 的后台耗电策略。

在 vivo「设置 → 电池 → 后台耗电管理」只将 `io.appium.uiautomator2.server` 从「智能控制后台耗电」改为「允许后台高耗电」，并返回列表核对已保存。手机端可以在同一位置还原这个设置。[vivo 后台耗电管理说明](https://bbs.vivo.com/in/thread/11952)

`src/renderer/pages/RemoteAssist.tsx` 同时修复成功手势后的画面状态。Appium 执行手势后，主进程会使旧画面的坐标失效。渲染端继续显示最后一帧，等新帧就绪再允许下一次手势，减少连续点按时的画面更新提示。代码回退只需恢复该文件这一处改动。

默认驱动完成 24 轮窗口尺寸、截图和 W3C 拖动请求，全部返回成功，会话正常关闭。Windows 工作坊通过候选快照 `source-02d8b532` 直连 `127.0.0.1:4723`，验证了 576 × 1280 实时画面、点按进入设置、连续三次鼠标拖动、进入 vivo 系统短信并打开一条已读短信的原文。工作坊实际加载的正文画面与真机画面在内存中核对，结果只保留通过状态。TypeScript 检查和 3 项远控会话测试通过。浏览器侧共享渲染变更，未另做浏览器真机验收。本轮未使用临时桥接，未测 iPhone，未重启现用客户端，也未切换桌面入口。
