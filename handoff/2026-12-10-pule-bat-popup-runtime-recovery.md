# 谱乐 BAT 实际运行源码与叠层弹窗恢复

## 原因与证据

- 用户正在运行的 `Start-Rainfall-Browser.bat` 从 `E:\WYX\wyx\rainfall-studio` 启动；Electron 使用 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-a7bfb72c` 私有快照。C 盘检出中的前期修复不会热更新到该进程。
- 旧快照仍用 `getByRole("dialog")` 查找弹窗；截图与 HTML 中可见的积分层却被 Radix 标记为 `aria-hidden="true"`、`pointer-events:none`，可能被角色定位遗漏。积分层之下还有 Nano Banana 公告；普通点击又受到指针锁影响。
- 已有关闭实现还会在弹窗 DOM 移除后通过旧 Locator 恢复按钮样式，等待该已消失按钮约 30 秒，表现为卡顿。改用点击前取得的 `ElementHandle` 恢复。
- 现场锁定谱乐 Chrome 窗口后，初始无障碍树只包含 Nano Banana 公告，虽然积分离开弹窗视觉上在最前。第一次点积分弹窗“关闭”的位置实际关闭了下层公告；这时积分弹窗才出现在无障碍树，第二次点击关闭后创作页出现且账号按钮为 `YM7173868492 · 更多`。这证明两层的可视顺序和可点击顺序不同，且账号并未失去登录。

## 修改

- `src/main/pule-session.ts`：共用完整加载、离开提示每页最多一次刷新、账号检查与安全弹窗关闭。只识别已知推广层或明确被动可关闭层；先选当前指针命中可达的关闭按钮，再依据层级扫描，关闭后重扫。修复移除后样式恢复的长等待。
- 新增站点活动轮播精确场景：第二份 body HTML 显示 `section[aria-label="创作指南与活动"]`，内部存在 `button[aria-label="关闭"]`，但该 section 没有 dialog/modal/overlay 角色或类名，旧弹窗扫描会跳过它。现将该确切 section 列为候选并归类公告；只允许点击它内部唯一的明确关闭按钮，命中检测失败则报告并停止，不会点轮播活动卡片或“查看活动规则”。第一份附件只有 `<head>`，没有 body 节点，因此不能从该文件验证活动弹窗真实 DOM；实现依据第二份完整 body 中可观察到的站点活动区关闭控件。
- `src/main/pule-browser-page.ts`：创作页等待加载、按既有要求刷新一次，等待公告水合、执行离开提示恢复和逐层关闭，再进入账号与创作流程。
- `src/main/task-music-windows.ts`：登录快照预检也复用恢复逻辑；可见隔离任务页导航前置前。只有登录账号标记明确确认后才继续。
- `tests/pule-popup-recovery.test.mjs`：无头页面覆盖单次刷新后账号确认，以及 `body` 指针锁、`aria-hidden` 积分层叠加公告时依次关闭两层，不触发“登录领取积分”。

## 验证和边界

- E 盘 TypeScript `tsc --noEmit` 通过。
- `node --test tests/pule-popup-recovery.test.mjs` 两项通过；夹具模拟公告指针可达、积分层 `aria-hidden` 且不可命中，验证先公告后积分，关闭约 1.6 秒。
- `node --test tests/pule-page-recovery.test.mjs` 五项通过，覆盖 `/home`、`/create` 页面恢复与健康入口。
- 现场 Chrome 窗口中两层已由两次安全关闭操作清除，页面呈已登录创作台。没有点击“立即制作”；当前窗口仍运行旧源码快照，此观察不等于新构建的真实端到端验收。
- 旧快照窗口稍后又出现积分弹窗，符合旧代码仍在运行。用户最后明确选择“暂不重启，我自己验收”；因此未重启、未切换运行中的工作台，也不代用户重跑已提交作品。
- 另外运行现有 `pule-browser.test.mjs` 的单例 `谱乐直启结构歌词 vocal`，其生成提交与候选确认均完成，但在后续 `下载 WAV 音频` 菜单可见等待时报 `PULE_BROWSER_INTERRUPTED`；该失败位于本次弹窗启动修复之外，仍需单独排查。
- 追加活动区识别后，E、C 两盘 TypeScript `tsc --noEmit` 均通过；E 盘 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 通过，代码指纹 `303d00527b4ea0115a736c9079f65deea7403741323efbabb1bf8a4dc31dc951`，私有快照 `source-32165346`。该项只做源码与构建检查，不重启现有 Chrome 工作台。活动场景尚未连接官网实测。
- `Start-Rainfall-Browser.ps1 -BuildOnly` 在 E 盘后台构建通过，生成新私有快照；没有打开、关闭或重启可见客户端。构建缓存命中代码指纹 `8f017f604f48b5de45fb204810ca0abb7bc3e63627ceaa39b05501d7568809a3`。
- 未连接谱乐官网真实账号，未提交歌曲生成、消耗积分或读取/改写正式作品库。浏览器与 Windows 客户端共享 `src/main` 逻辑，但可见原生验收未做。当前运行进程仍加载旧快照，必须由用户退出旧工作台并用同一 BAT 重新启动才能验证新逻辑。

## 后续与回退

- 用户选择由自己从同一 BAT 重启并验收。若活动区仍未关闭，查看任务诊断中的弹窗扫描事件和 `diagnostics/pule-browser` 的截图、HTML；不要盲目重复收费提交。
- 回退只需恢复上述三个源码文件及测试；不要清理当前数据根、运行快照或回退包。既有运行进程无需变更即可继续使用旧版。
