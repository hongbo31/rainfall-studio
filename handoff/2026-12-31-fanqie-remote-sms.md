# 番茄授权合同首次身份验证接入远控短信

2026-12-31。远控列表已收到短信，合同窗口仍等待浏览器授权。原有短信同步只更新远控组件，首次身份验证只订阅 WebOTP，且官网「确定」缺少匹配。此记录更新同日首次验证说明中关于短信来源和传输范围的描述。

## 处理范围

- src/renderer/components/InternetRemoteAssist.tsx、src/renderer/fanqie-contract-sms.ts 和 src/renderer/components/FanqieContracts.tsx 在同一个工作坊窗口接通已校验并去重的实时短信事件。扫描后按本轮选项开启，每份合同绑定唯一已连接的短信会话。离线、同时连接多个短信通道、监听冲突、停止或超时均可直接在官网输入。
- 仅接收符合电子牵首次身份验证码格式的单组六位数字，按工作坊收件时间核对本次官网请求，保留前导零。当前手机协议只给正文，收件时间指工作坊收到事件的时间，无法据此证明运营商发送时刻。远控原有列表继续展示短信，合同模块不读历史、不用剪贴板。
- src/shared/fanqie-downloads.ts、src/main/fanqie/upload-broker.ts、contract-queue.ts、contract-verification.ts 通过当前账号及队列的 step 请求传递六位字符串与两个时间戳。队列返回等待起点及结果，正文和验证码不写入合同状态或诊断。首次验证限已核对行打开的官网页面、唯一空输入框和明确验证控件，120 秒后暂停。重新获取更新本次请求，手工输入优先。WebOTP 与远控仅一方填入。到文件签署和签署后验证时交本人操作。

## 验证与切换

- 在同级构建目录隔离检出，tests/fanqie-contract-queue.test.mjs、tests/internet-remote-sms.test.mjs、tests/automation-browser-global-fanqie.test.mjs、tests/fanqie-authorization.test.mjs 共 66/66。无头 Chromium 使用模拟短信通道、真实 React 组件、隔离队列及本地拦截的仿真页面，覆盖切走远控页、新旧短信、拒绝 WebOTP、重发、多个设备、断开、停止和二次验证。TypeScript 无输出检查和 scripts/build-desktop.mjs 通过。
- 浏览器预览与 Windows 客户端共用渲染组件和主进程。现用预览有任务在等待官网回执，保留现场。任务结束后从原 Start-Rainfall-Browser.bat 启动新快照。当前未实测正式短信、真实官网提交或原生窗口，未发布安装包。
- 回退可先取消本轮自动填码，直接在官网输入。源码回退时一并撤销上述远控接线、队列字段、验证助手、本轮面板和对应新增用例，保留先前的合同扫描和 WebOTP。无数据库迁移。
