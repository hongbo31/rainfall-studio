# 远控自动重连并发启动锁

2026-12-31。处理用户反馈：重启浏览器预览后，V2219A 在“请在手机上确认共享”“可以连接/自动重连中/远控会话已结束”之间循环。

## 根因判断

`InternetRemoteAssist.tsx` 的 `start()` 在 `entries.set(deviceId, session)` 前需要等待 ICE、SDP gather 和 `desk/start` 网络请求；旧实现只有 `entries.has(deviceId)` 防重。自动重连定时器触发后会先删除自身，若启动请求尚未落 session，2.5 秒设备同步可能再次安排启动，慢网/中继场景下产生多个同设备 `desk/start`。信令服务对同一 controller 的新 offer 会替换旧会话，旧轮询随后收到 `SESSION_ENDED`，渲染层再次退避重连，形成循环。

本轮未取得服务端实时会话日志，因此这是由代码路径和现场现象确认的高概率并发缺陷；真机 TURN/Android MediaProjection 失败仍需在修复生效后继续区分。

## 修改

- `src/renderer/components/InternetRemoteAssist.tsx`
  - 新增按设备的 `starting` in-flight 集合。
  - `start()` 入口、`scheduleReconnect()`、定时器回调和设备同步循环均检查/占用该锁。
  - `start()` 结束（成功落 session、失败或提前返回）时在 `finally` 释放；成功后由 `entries` 接管防重。
  - `closeSession()` 先从 `entries` 删除旧会话，再安排退避重连；否则 `scheduleReconnect()` 的 `entries.has()` 守卫会跳过定时器，失败后只能由列表同步以固定短间隔兜底拉起。
- `tests/internet-remote-sms.test.mjs`
  - 在既有工作台渲染回归中固化 `starting` 锁的声明、检查、添加、释放，以及删除旧会话先于安排重连的顺序。

## 验证

- `node --test tests/internet-remote-sms.test.mjs`：20/20 通过（含启动锁与关闭/重连顺序断言）。
- `node --test tests/internet-remote-sms.test.mjs remote-assist-service/server.test.mjs`：32/32 通过。
- `npx tsc --noEmit`：0 错误。

以上为本地源码与离线测试；真机中继、Android 系统录屏确认和 V2219A 实际重连仍需现场验收。

## 回退

仅回退本轮 `starting` 相关 hunk：删除 `starting` ref，并移除 `scheduleReconnect`、定时器、同步循环、`start()` 与 `finally` 中对应判断即可。不要整体 checkout `InternetRemoteAssist.tsx`，该文件还包含前序多设备、统一短信表和自动重连等未提交工作。
