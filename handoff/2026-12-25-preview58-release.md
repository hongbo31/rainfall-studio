# Windows preview.58 发布交接

以正式 preview.57 为基线合入本地妙响工程清理改动。涉及 src/main/qishui-studio-page.ts、src/main/qishui-studio.ts、src/shared/qishui.ts 和页面测试。按官网工程 ID 识别默认名、跨页加载，确认前重新读取账号关联，避免把已有作品和当前工程移入回收站。详见[清理回放](2026-12-25-qishui-project-cleanup.md)。

同步 package.json、锁文件、legacy-update-relaunch.ts 和更新回归的目标版本。保留生产登录发现、GitHub Latest、差分与完整包回退。交付按[热更新验收清单](2026-12-25-client-hot-update.md)进行。使用隔离库验证，正式数据和桌面入口受保护。浏览器与 Windows 共用工程清理实现，隔离模拟页与双端启动已有记录。真实平台删除、真实账号登录及可见窗口未验证。

构建与升级验收结果随发行记录回填。若升级异常，暂停新版分发并恢复已核验的 preview.57 更新源，核对本地运行版本和数据根。源码可在独立分支回退本次提交，官网回收站按平台规则恢复。
