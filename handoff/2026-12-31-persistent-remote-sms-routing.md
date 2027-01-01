# 远控短信跨页面路由与多端共享修复（2026-12-31）

## 用户问题与验收边界

用户反馈远控模块识别到短信后，验证码仍没有进入番茄签约机，并明确长期要求：

- 手机只要与当前客户端的任一入口保持连接，工作坊内切换页面、刷新页面或多开页面都应共享同一连接和短信。
- 不能因为切换到番茄页面或签约组件卸载而停止接收/推送短信。
- 最终验收仍以真机收到一条新短信后，验证码自动进入签约窗口为准；本轮没有重启用户正在使用的预览，也没有执行真实签署。

## 已确认的直接断点

1. `InternetRemoteAssist.tsx` 原来在短信表变化后调用 `fanqieUpload("contractSms", { accountId: "internet-remote-sms" })`。该 ID 不是合法番茄账号 UUID，且会经过账号拆分/账号会话路由，不能稳定进入当前签约 broker 的 `ContractSmsInbox`。
2. `useContractSmsPush` 只在番茄签约面板挂载时运行；离开番茄页面后，定时镜像也会停止。
3. 多个浏览器标签各自创建 WebRTC 控制端时，会按同一控制器会话互相替换；刷新后仅靠内存 `desired` 集合也不能自动恢复连接意图。
4. 若自动化在验证码已经到达、倒计时已经开始后才接入，签约状态机把该码视为 baseline 历史码；即使时间窗很近也不会填。

## 本轮代码改动

### 主进程签约短信统一入口

- 新增 `src/main/fanqie/contract-sms-router.ts`：进程级短信快照校验与唯一 inbox，供远控 IPC 和番茄上传 broker 共用。
- `src/main/fanqie/upload-broker.ts` 不再持有 broker 私有 `ContractSmsInbox`；`contractSms` IPC 与签约队列 `setSmsReader` 都改读 `contractSmsRouter`。
- `src/main/internet-remote-assist.ts` 新增 `contractSms` action 和 `onContractSms` 回调；`src/main/bootstrap.ts` 将回调接到统一 router。

这样远控页不需要知道真实番茄账号 ID，也不依赖番茄账号面板当前是否挂载。

### 渲染进程即时推送与跨标签共享

- `src/renderer/fanqie-contract-sms.ts` 新增 `pushContractSmsSnapshot()`，通过已有的 `internetRemoteAssist("contractSms", snapshot)` 桥发送。
- `src/renderer/components/InternetRemoteAssist.tsx` 在短信进入共享提取器后立即推送，并通过 BroadcastChannel 同步给其他打开的工作坊标签。
- `src/renderer/use-contract-sms-push.ts` 改为复用同一账号无关推送通道；保留 `active` 生命周期，账号参数仅为兼容旧调用点。
- 新增 `src/renderer/remote-assist-coordinator.ts`：
  - Web Locks 选主，同一浏览器配置只让一个标签持有手机 WebRTC 控制连接，其他标签作为短信/状态跟随页，避免多控制端互踢。
  - `localStorage` 持久化用户明确连接过的设备 ID；刷新后由主标签自动重连。手动断开、移除设备或配对解除时清除。
- 远控页在非主标签显示“另一个工作坊页面正在保持手机连接”，并禁用本页重复连接按钮。

工作坊内部路由切换沿用 `main.tsx` 已有的隐藏挂载方式：访问过远控页后切到番茄等页面不会卸载远控会话。

### 已开始倒计时的当前短信补认

- `src/main/fanqie/contract-signing.ts` 的 DOM 检查新增 `countdownRemainingSeconds`。
- 当状态机接入一个已经在倒计时的验证框时，按常见 60 秒重发窗口反推请求开始时间；该窗口内的当前验证码不会仅因已存在于启动 baseline 而被排除。
- 正常由状态机自己点击“获取验证码”的流程仍使用真实点击时间，不扩大历史码复用范围。

## 验证结果

在 `E:\WYX\wyx\rainfall-studio` 后台执行：

- `node --test tests/internet-remote-sms.test.mjs tests/contract-sms-router.test.mjs`：22/22 通过。
- `node --test tests/fanqie-contract-signing.test.mjs`：6/6 通过，包含“自动化接入时短信和 42s 倒计时已存在”的回归用例。
- `node --test tests/fanqie-contract-queue.test.mjs`：10/10 通过；测试 mock 已改为模拟 `internetRemoteAssist("contractSms")`。
- `npm run typecheck`：通过，0 错误。
- `npm test`：3/3 通过。

此前组合运行中 `tests/platform-management-ui.test.mjs` 自身通过；组合命令曾因合同队列测试仍模拟旧 `fanqieUpload` 推送而失败，更新测试后合同队列已单独复跑全绿。

## 未验证与架构边界

- 未进行真机新短信验收，未确认电子牵真实页面 DOM 倒计时格式与反推窗口完全一致。
- 未重启或替换用户当前正在使用的预览。提示中的运行目录是 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-2dc5202b33c328a1\source-5a8dd7ef`（PID 59892），本轮修改在源码检出 `E:\WYX\wyx\rainfall-studio`，需重新构建/启动预览后才会进入运行包。
- 刷新页面后仍需重新建立 WebRTC/DataChannel；自动重连只缩短中断，不能让浏览器 JS 连接在页面销毁时继续存在。Android 14+ 每个屏幕捕获会话的系统确认也不能由普通应用绕过。
- 若要求“即使没有任何屏幕/WebRTC 会话，手机短信仍由独立常驻链路送达服务端或电脑”，仍需拆分 Android 短信 DataChannel/后台链路或服务端短信邮箱，并涉及 APK 改动、安装与真机验收；本轮没有改 Android 代码或发布新 APK。
- 没有执行真实合同确认、签署、发布或收费操作。

## 回退

移除 `contract-sms-router.ts` 与 `remote-assist-coordinator.ts`，恢复 `upload-broker.ts` 的 broker 内 inbox、`InternetRemoteAssist.tsx` 的旧 `fanqieUpload("contractSms")` 推送、`use-contract-sms-push.ts` 的旧账号推送，以及 `contract-signing.ts` 的倒计时反推即可。无数据库迁移、配置迁移或账号数据格式变更；`localStorage` 仅新增可删除的期望设备 ID 列表。
