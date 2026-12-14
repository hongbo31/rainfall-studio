# 谱乐可见 profile 登录恢复

## 发现

2026-12-10 10:52–10:54 的任务中心日志在 `opening` 阶段连续记录 `PULE_LOGIN_REQUIRED`，每条都标记 `no-page`。自动化在启动任务窗口前调用 `puleTaskLogin()`，先以后台 persistent context 检查账号 profile；该检查发现登录状态缺失/不可确认后抛错，控制流因此没有到达可见任务浏览器启动器。于是用户看到任务失败，但没有弹出的可操作浏览器窗口。

## 改动

- `src/main/browser-accounts.ts`：可见模式遇到 `PULE_LOGIN_REQUIRED` 或登录快照页缺失时，改为打开同一谱乐账号持久 profile，导航到创作页、等待页面稳定、处理启动弹窗并置前，然后继续原任务页面校验和执行。登录凭据与 profile 均沿用 Rainfall 已有账号目录，没有复制或输出凭据。
- `src/main/task-music-windows.ts`：允许可见任务在明确的 `PULE_LOGIN_REQUIRED` 失败时保留 profile 页面。任务清理只释放任务窗口记录，不关闭这个页面；后台模式仍不保留失败窗口。
- `src/main/plan-pule.ts`：仅为谱乐网页任务启用登录失败时的可见窗口保留策略，浏览器错误回调可在有页面时采集截图和 DOM。
- 同步修改 C 盘 Windows 客户端检出与 E 盘 BAT 源码；共用业务行为，保留两份检出的平台差异。

## 验证

- C、E 两份检出执行 `node node_modules/typescript/bin/tsc --noEmit` 均通过。
- E 盘执行 `pwsh -NoProfile -File scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 成功；最终候选源码快照为 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-8589e502`，构建缓存指纹为 `92cf861e43635eab80e60d86e4f7d14e5d17326344c7b72c3152f384feafb32f`。候选源码及 `build/main.cjs` 已核对包含本次恢复逻辑。
- 未启动客户端、未打开浏览器、未重跑真实谱乐任务；用户当前 profile 是否可登录、登录后是否顺利进入生成/下载流程待用户验收。

## 影响与回退

后台自动化模式行为不变。可见模式登录异常时会弹出并保留该谱乐账号窗口，让用户完成登录；该次尝试仍可能以 `PULE_LOGIN_REQUIRED` 结束，用户登录后需重新运行任务。回退时撤销本轮在 `browser-accounts.ts`、`task-music-windows.ts`、`plan-pule.ts` 的对应改动，并恢复本交接记录。不要清理当前运行数据或已有 profile。
