# 番茄签约短信桥全局心跳与刷新后远控会话恢复（2026-12-31）

## 用户问题

番茄上传选择“是，签署后继续”后，电子牵流程再次停在“数据安全验证”页，验证码输入框为空，自动化没有点击“获取验证码”。用户要求按正常授权合同流程继续。

现场批次 `48c0821a-7e26-4434-8147-93758bafa2e4` 为 `awaiting_signature`，合同 ID `7725347358980177944`，验证证据已写入；15:37 后只有目录周期对账，没有新的取码、填码或签署步骤。

## 确认的断点

1. 目录签约自动机要求主进程 `contractSmsRouter.latest()` 至少收到一次渲染层快照。
2. 旧的定时推送只挂在番茄上传/合同 React 面板；刷新后若直接落在番茄路由、面板未挂载，或当前由周期对账持有签约状态，router 可能一直是 `undefined`，自动机不会启动。
3. 渲染层即使尝试推送空快照，`internetRemoteAssist("contractSms", ...)` 也位于公网远控地址和会员可用性检查之后；本地短信桥被远端配置/会员状态误拦截时，异常又被推送层静默忽略。
4. 已配对设备的自动重连意图虽持久化，但远控 React 组件此前只有访问过远控页后才挂载；刷新后停留在番茄页时，短信 DataChannel 不会按既有期望自动恢复。

## 本轮修改

- `src/main/internet-remote-assist.ts`
  - 将 `contractSms` 作为本地 IPC 短信镜像动作提前处理，不再要求公网信令地址、会员可用性或远端 token。
  - 仍由 `contractSmsSnapshotSchema` 经 `onContractSms` 校验，非法快照返回 `INVALID_CONTRACT_SMS`。
- `src/renderer/main.tsx`
  - 从持久化的期望设备列表判断本机是否曾配对并主动连接过手机；存在时应用启动即挂载隐藏的远控会话，沿用既有 Web Locks 选主、自动重连和切页隐藏逻辑。
  - 对已配对设备启用全局签约短信快照心跳，不再依赖番茄上传面板当前是否挂载。实际验证码仍只从已打开的手机短信 DataChannel 进入，不读取历史短信。
- `tests/internet-remote-sms.test.mjs`
  - 增加无公网地址、`available=false`、无 token 时本地 `contractSms` 空快照仍可进入 router 回调的回归。
- `tests/internet-remote-background.test.mjs`
  - 增加“已配对设备刷新后恢复隐藏远控会话 + 全局短信心跳”的源码约束。
  - 同步当前 Android 源码已有的 `onStop()` 周期任务清理写法和 `1.6.1 / versionCode 27` 版本断言；这两项是旧测试断言落后于当前 Android 文件，不是本轮 Android 功能修改。

未把主进程 router 直接初始化为空收件箱：那样会让没有渲染层/短信桥的纯单元测试和未配对用户也进入“自动请求短信”分支，破坏既有“无短信桥时保留人工操作”的测试边界。全局心跳只代表真实工作坊渲染层已启动；手机 DataChannel 未连接时，签约机仍会按既有短信等待/超时 issue 暂停。

## 验证

Windows + PowerShell 7，后台测试，未重启用户正在使用的预览，未操作真实合同提交：

- `node --test tests/internet-remote-sms.test.mjs`：21/21 通过。
- `node --test tests/internet-remote-background.test.mjs`：5/5 通过。
- `node --test tests/contract-sms-router.test.mjs tests/fanqie-contract-signing.test.mjs tests/fanqie-contract-queue.test.mjs tests/fanqie-signing-page-classify.test.mjs`：27/27 通过。
- `node --test tests/fanqie-downloads.test.mjs`：59/59 通过。
- `npm run typecheck`：退出码 0。
- `git diff --check` 对本轮已跟踪改动文件通过（仅有 Git LF/CRLF 提示）。

## 未验证与现场恢复

- 本轮源码尚未进入当前运行的 `source-01ceec7b` 预览包；需按用户确认的方式重启浏览器预览后生效。
- 重启后对 `48c0821a...` 批次执行状态恢复/对账时，既有 `contractId` 恢复路径会查找或打开番茄合同页并重新挂签约观察器；若旧 letsign 标签仍在，可能由官网会话自身决定是否复用，未做强制关闭或重复提交。
- 真实验收仍要求：手机 V2219A 与工作坊的短信 DataChannel 连接，电子牵点击“获取验证码”后，一条新短信正文自动进入并完成填码、已保存签名、签署和二段验证。历史短信、手动导入或离线测试不能替代该验收。
- Android 14+ 每次屏幕捕获会话的系统确认仍不能绕过；若要完全脱离屏幕共享会话做纯短信常驻，仍需独立短信 DataChannel/后台链路及 APK 改造。
- 未打包 EXE、未更新桌面入口、未执行真实签署/发布/收费操作。

## 回退

移除 `main.tsx` 中 `useContractSmsPush`、`readDesiredRemoteDevices`、`remoteSmsEnabled` 和隐藏远控启动条件，恢复 `internet-remote-assist.ts` 中 `contractSms` 分支到远端配置/会员检查之后，并删除两个测试文件中的新增断言即可。无数据目录、合同 JSON、数据库或账号配置迁移。
