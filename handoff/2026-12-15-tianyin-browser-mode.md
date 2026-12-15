# 网易天音接入窗口显示方式

网易天音原先启动账号浏览器时未传入窗口模式，默认启动可见窗口。平台管理打开网易天音、读取作词人、手动作词及计划画布作词现在都读取「配置中心 → 浏览器自动化 → 窗口显示方式」。后台使用无头浏览器，显示模式使用可见窗口。

- `src/main/browser-accounts.ts` 在每次新操作开始时读取保存的模式。同一专用账号闲置时切换模式会用原账号目录重开浏览器。已有作词操作使用自己的窗口直至完成。旧计划如果仍绑定普通网易云账号，且已有发布窗口与所需模式不同，就从该账号单独读取网易云登录状态，在隔离会话中执行天音作词。隔离会话用完即关，发布窗口保留。
- `src/main/automation-browser-launch.ts` 为隔离的天音会话沿用简体中文环境。`src/main/netease/tianyin.ts` 移除页面层的强制前置动作，窗口行为由会话统一处理。
- `src/main/bootstrap.ts`、`src/renderer/pages/PlatformAccounts.tsx` 保留账号管理中的可见专属登录入口。`src/renderer/components/TianyinLyricAutomation.tsx` 和 `src/shared/tianyin-lyrics.ts` 在需要登录时指向该入口。账号库和配置格式无需迁移。
- `tests/automation-browser-global-sessions.test.mjs` 复用现有的隔离会话测试和测试根目录清理逻辑，覆盖双向切换、账号目录复用、专属登录和旧网易云发布窗口保留。本次未增加运行期临时文件或缓存目录。

浏览器工作台与 Windows 客户端共用实现。12 项天音和窗口设置定向回归通过，复查时全量类型检查通过，Windows 后台候选 `source-4a719a96` 构建通过。扩展会话测试的谱乐历史回执用例报 `PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE`，本次未改该流程。

真实账号和原生可见窗口未验收，当前客户端与正式桌面入口未切换。如需回退可沿用前一版，无需恢复账号库或转换配置。
