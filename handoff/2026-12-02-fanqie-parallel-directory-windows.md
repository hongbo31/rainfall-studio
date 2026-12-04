# 番茄计划/任务并行上传窗口隔离（2026-12-02）

## 原因

同一账号的目录上传此前有两层干扰：计划发布器按账号串行运行，上传 broker 与目录会话也使用账号级互斥；此外，计划执行在共享 BrowserContext 中根据当前页面猜选工作标签页。当旧页面停留在上传/合同流程而没有安全首页时，启动检查返回 `FANQIE_DIRECTORY_TAB_NOT_READY`，让后续计划卡住。即使移除串行锁，若继续猜选共享页，两个运行仍可能互相导航、复用表单或检查对方的未完成编辑器。

## 改动

- `src/main/fanqie/directory-page.ts`：新增在既有登录上下文中创建独立原生窗口的入口；不启动第二个 Chrome，也不复制/清理持久化 profile。安全首页可复用；只有其他流程页面时开新窗口。
- `src/main/fanqie/directory-run.ts`、`src/main/fanqie/directory-form.ts`：每个计划 run 保存自己的窗口/Page，并把该 Page 明确传入目录表单及页面核对。运行页、编辑器检测和完成清理按 run 归属；计划完成只关闭自己拥有的窗口页，不关闭账号上下文或其他运行窗口。每个 run 仍使用自己的 journal、批次状态与 trace。同批不同目录项若引用字节相同的音频，重复项记为跳过，原项和其他歌曲继续。
- `src/main/fanqie/catalog-session.ts`：同一账号允许多个计划目录 run 共用已登录 BrowserContext；一般账号操作继续使用互斥。并发首次打开会合并为一个连接请求，目录清单快照使用唯一临时文件名。
- `src/main/fanqie/upload-broker.ts`：目录互斥按 plan/run ID 管理，不同 run 可并行；同 run 仍互斥。读取源音频 SHA 后立即同步获取 `accountKey + SHA` 短期 reservation，先占位再检查/归档旧 job，避免两个并发 run 同时通过 prior 检查；准备失败时用 token 释放自己的占位，准备成功后保留到目录操作结束。同批同 item 可幂等恢复，同批不同 item 的同音频只跳过重复项，不会覆盖首项；跨 run 同音频仍按既有未决回执保护。操作结束释放内存 reservation，持久 job 继续提供长期回执保护。
- `src/main/fanqie/plan-directory-publisher.ts`：派发器按 run ID 保持幂等，并允许同账号不同 run 同时运行；重试清理、释放回执与同 run 执行仍共用该 run 锁。

## 兼容和影响

浏览器端和 Windows 客户端共用 Main 进程的同一 Fanqie 逻辑，不变更数据格式或现有目录 journal，也不改变已保存账号登录资料。计划之间的上传窗口/Page 和 journal 独立，但浏览器登录态仍共享，以保留现有会话。这样隔离的是页面导航、窗口所有权、停止/执行日志和运行状态；番茄官方对同账号并发投稿的限制未知，尚未在真实账号确认。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：通过（当前共享工作区整体检查，无诊断）。
- `git diff --check`：本任务六个 Fanqie 文件通过；只显示 Git 的 LF/CRLF 提示。
- 未运行测试/构建；未启动可见客户端或浏览器；未操作真实番茄账号、投稿、合同或正式 profile。浏览器端/Windows 客户端原生行为因此均未验收。

## 后续验收与回退

验收时用同一账号启动两个不同 run，确认各自新窗口和 Page 导航独立、旧窗口保持打开、歌词/音频等不同歌曲仍可并行、同一音频只由一个 run 占位，并确认每个 run 的日志和停止状态只归属自身。另需确认官网是否允许同账号并发投稿。若要回退，恢复上述六个源码文件的本轮独立窗口/按 run 锁/按 run 派发改动；保留已存在的账号 profile、用户数据、其他历史提交和各 run journal，不执行清理。
