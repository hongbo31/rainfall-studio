# 番茄音乐独立合同 · 可见窗口和首次身份验证

## 工作窗口

2026-12-30 本地账号操作日志记录到 FANQIE_BROWSER_PAGE_CLOSED，发生在连接阶段。旧预览还在使用旧定位器。登录目录被不同进程同时使用也会阻止启动，单凭错误码不能证明具体关闭原因。

- src/main/fanqie/catalog-session.ts、upload-broker.ts 仅在独立合同扫描建立可见窗口的阶段尝试一次断线重连。核对工作区代数，保留当前仍有页面的会话，禁止重发签约操作。src/renderer/components/FanqieContracts.tsx 扫描失败时提供针对账号窗口的恢复提示。签约弹窗置前。
- 真实账号已只读核对本地绑定和官网身份。后台与用户授权的可见窗口先后核对同一组 5 份待签合同及唯一入口，仅打开同一首份，确认验证标志、获取按钮、一个验证码输入框及浏览器 API 存在。本人接手前留在官网初次身份验证。未请求正式短信、验证、签署、发布、重新上传或更改桌面入口。账号资料目录由浏览器独占，使用中的窗口须交还后再从工作坊扫描。

## 自动身份验证

- 新版「授权合同」扫描后，本轮可选自动获取并提交首次身份验证码。每份合同仅在已核对弹窗的独立身份页尝试一次。src/main/fanqie/contract-verification.ts 限定官网签约来源、顶层页面、唯一空六位输入框和明确验证按钮。验证码仅在该页面内通过浏览器授权的 WebOTP 处理，不进入后台、RPC、剪贴板和日志。手机、浏览器或官网短信格式不支持时人工接管。有效期至多 120 秒。手工输入、用户停止、页面切换和重新扫描中止等待。
- src/main/fanqie/contract-queue.ts、src/shared/fanqie-downloads.ts、src/renderer/components/FanqieContracts.tsx、src/main/fanqie/upload-broker.ts 衔接队列状态、停止与展示。首次验证结束后停在文件签署，接受合同、签署和再次身份验证由本人完成。见过文件并出现官网完成回执后再进入下一份。此入口不替代上传回执核对。

## 检查和回退

源码同级构建目录隔离副本，tests/fanqie-contract-queue.test.mjs、tests/automation-browser-global-fanqie.test.mjs、tests/fanqie-authorization.test.mjs 联合 42/42，类型检查、桌面主进程、预加载、Core 和渲染构建通过。无头 Chromium 模拟短信验证仅触发首次验证，手工输入、页面变化、重复输入、外站及第二次验证都未执行自动提交。合同及敏感页沿用布局取证，合同页 PNG 和静态 HTML 回归通过。

Windows 可见官网仅核实到第一份身份验证，真实 WebOTP 送达、真实签名和其余四份实际弹窗待核实。运行中的预览和已经打开的签约页不加载后续修改。回退先停止队列，撤销以上文件与关联测试本轮差异，保留既有账号绑定、上传日志和官网合同状态。
