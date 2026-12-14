# 网易云账号登录隔离与风格模板

2026-12-14，E 检出

网易云账号管理虽传入账号 ID，Main 之前仍调用无账号参数的单例窗口，所有网易云账号共用 `netease-profile-cr`，因此打开另一账号时会读到相同的 Cookie。

- `src/main/bootstrap.ts`、`src/main/browser-accounts.ts` 和 `src/main/netease/session.ts` 把专属窗口和登录状态接入既有账号浏览器管理器。`browser-sessions/accounts/<账号 ID>` 存放 Cookie、站点存储和浏览器资料。打开、查看上传页、刷新状态和关闭都使用已核对的账号 ID。
- `src/renderer/components/PublicationAutomationDialog.tsx`、`NeteaseInternalPublisher.tsx`、`src/shared/bridge.ts` 和 `contracts.ts` 让网易云内部上传窗口使用所选发布账号。切换账号后独立读取该账号的会话。账号管理继续用已有轮询按账号刷新。
- `src/renderer/components/LocalArtistCreator.tsx` 与 `src/renderer/pages/PlatformAccounts.tsx` 把网易云账号的艺人模块文案统一为「风格模板」，现有配置和账号关联可继续编辑。番茄模板的提示词引擎命名规则继续单独使用。
- 旧共享资料无法确定账号归属，各账号首次打开专属窗口需单独登录。历史资料保留给没有平台账号选择的网易天音入口，无需迁移或清理正式数据。

## 验证与回退

- TypeScript、差异检查、15 项浏览器会话回归、3 项账号管理和发布窗口无头回归、2 项账号绑定回归通过。`tests/browser-navigation-network.test.mjs` 使用两个持久 Chromium 测试资料验证 Cookie 和本地存储隔离、上传页账号归属、关闭一方及重开后的登录持久化。`tests/account-artists-ui.test.mjs` 验证模板名称、已有配置及切换发布账号后的操作归属。
- 额外运行的平台列表用例在本次和隔离 Git 基线 `72a0e49` 均因实际存在「咪咕音乐」而旧断言漏列失败。
- 浏览器版与 Windows 客户端共用 Main 和 Renderer。Windows 候选 `source-6a7342f8` 后台构建通过。真实网易云登录、原生窗口和桌面切换待验。回退时沿用当前桌面入口，或撤回本交接涉及的源码和测试。按账号的新旧浏览器资料都可保留。
