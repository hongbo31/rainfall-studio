# 网易云音乐和网易天音手机号登录（2026-12-29）

## 范围

两端账号管理原先只能打开网易专属窗口。现在在真实本地库选择网易云音乐或网易天音账号，点击「账号密码」，填写手机号和密码并确认官网三项条款及自动登录授权后保存。支持重新输入替换和清除。再次打开配置只展示脱敏手机号。清除配置停止后续自动填密，浏览器独立登录态仍可复用。

浏览器版和 Windows 共用 `src/renderer/pages/PlatformAccounts.tsx`、`src/renderer/components/NeteaseLoginCredentials.tsx`、`src/renderer/account-session.ts` 和 `NeteaseInternalPublisher.tsx`。主进程 `src/main/bootstrap.ts`、`src/main/browser-accounts.ts` 接入本机登录配置与专属窗口。共享接口和提示见 `src/shared/{schemas,netease-login,tianyin-lyrics}.ts`。本地加密沿用 Electron safeStorage 和 CredentialVault，账号 UUID 和平台参与校验。状态接口仅提供配置标记、可用状态及掩码。保存和清除由主进程处理，账号删除成功后清理对应配置。

## 登录与接管

`src/main/netease/{login-credentials,password-login,security-verification,tianyin}.ts` 用同一个官方登录入口，登录状态有效就跳过表单。配置过的账号在网易音乐人后台、上传入口、天音窗口及作词前按需补登。只对匹配的官网表单和已确认的协议链接执行填表，提交一次后等待状态。官网滑块、原设备扫码、其他验证或密码错误会暂停并保留窗口。验证由账号本人在官网完成。核对后刷新登录状态，再继续原操作。滑块自动解题和十次自动拖动未实现。两平台各自使用所选账号的既有浏览器目录。

## 验证及回退

TypeScript、隔离的 Main、preload、Core 和界面构建通过。同级构建目录中登记的 `netease-account-acceptance-*` 下，第一轮构建分别启动本地 HTTP 浏览器版及 Windows 隐藏 Electron，均在测试库进入账号管理，核对离线验收环境拒绝凭据请求。此项覆盖启动与访问限制，两个平台的弹窗保存、关闭再打开、清除使用无头页面和模拟通信单独测试。最后的验证提示刷新和手动登录入口调整已在 `checked` 目录重新构建，通过类型和定向检查，调整后未重复两端整机启动。

定向回归共 41 项分组复验通过。`tests/netease-password-login.test.mjs` 覆盖密文、协议变化、跳转、状态复用、验证码和人工恢复，`tests/migu-password-login-ui.test.mjs` 复用账号管理界面测试两个入口，`tests/browser-navigation-network.test.mjs` 更新网易用例使用现有的账号对象参数并复验账号隔离。首轮并发的两个旧天音业务重试用例超过 25 秒，单文件串行复跑 `tests/netease-platform-pages.test.mjs` 7/7。咪咕密码保存和登录控制定向回归通过。正式安装、自动更新和桌面指针均未操作。

仅用无头临时环境检查网易官方未登录入口，实际到达手机号模式选择，拦截在协议确认前。未输入真实凭据、未同意官网协议、未进行真人验证或生成、发布。隔离页面用合成账号重放提交、验证和恢复。未进行可见原生窗口、真实账号全链路、安装包与热更新验收。正式库、当前运行进程和桌面指针保持原状。

需要停用时，在账号管理清除该账号的登录配置，之后可使用原手动登录。源码回退只撤回本轮网易凭据和登录路径的改动，保留其他工作树差异、既有账号目录及登录资料。
