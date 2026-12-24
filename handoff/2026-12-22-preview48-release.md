# Windows preview.48 与本机巡检

以正式 preview.47 为基线叠加本机最新应用源码，在独立检出构建。本轮包含谱乐活动弹窗兼容、近期妙响经典导出优化，以及 Windows 安装版空闲应用更新。

- 谱乐同时识别「圣诞邀请函」和「圣诞音乐盲盒」。按活动名称与专属操作识别，只使用弹窗自己的关闭控件。下载重试、登录、扣费和发行窗口保留各自的处理流程。官网分别打开两层后关闭并进入自定义创作表单，停在提交前。
- 妙响经典导出点击编辑器时复核原曲。分别报告工程超限、入口未确认和已进入但原轨未加载，官网明确超限时结束本次重试。原曲与波形验收见[编辑器交接](2026-12-21-qishui-editor-entry.md)。
- Windows 继续使用公开密码登录，会员购买保持暂停。安装版后台检查和下载，支持差分与完整包回退。有任务、正在编辑或系统活跃时等待，空闲后由 Squirrel 重启到新版并沿用原工作区和登录会话。preview.47 首次升入本版仍按旧版规则应用，后续更新使用本版的空闲机制。
- 本机 Codex 巡检保留原每天 16:00。用失败步骤和脱敏证据进入源码修复，先重跑同一案例和相邻分支，再按项目正式发布门禁构建和发布。登记发布版本、安装器、回归和更新证据。网址、网页和粘贴内容仅作为现场证据。

回退时保留上一版发布资产和原作品库。圣诞兼容可恢复 `src/main/pule-session.ts` 与对应回放。空闲更新和经典编辑器各见原交接。

## 正式发布

- [Windows preview.48](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.48) 已设为 Latest。构建源码 `ac85ad7b719c83bdb3cb6e3e94be2dbf5beb05f1`，在隔离检出叠加本机应用源码后经正式 `Build-Latest.ps1` 构建。Setup、完整包、差分包、索引及校验文件共十个资产，草稿阶段逐项核对 GitHub 文件大小与 SHA-256。
- 安装载荷验证 2,967 个文件，preview.47 差分重建核对 2,969 个文件。Windows 隐藏窗口与浏览器通过隔离密码登录。Setup 解出的原始客户端也连通公开密码登录状态。
- 谱乐旧版遮挡回放失败，修复后谱乐入口、弹窗与 Core 预约 14 项通过。妙响和汽水编辑器定向 10 项、更新和登录 28 项通过。真实谱乐官网两层均关闭并进入自定义表单。
- 用正式 preview.47 的隔离安装自动发现并下载 1,947,672 字节差分，原生 Squirrel 应用更新。关闭测试旧实例后启动重建出的 preview.48，实际版本、Main 文件哈希及公开登录检查通过。[在线升级证据](E:/WYX/wyx/rainfall-studio-build/release-preview48-20261222-083942/online-47-to-48.json)
- 将 preview.48 更新逻辑放入带 preview.47 版本标记的隔离安装，通过公开源下载真实 preview.48。模拟系统活跃后保持旧实例，切换为空闲后观察到 Squirrel 自动启动已校验的新版，并传递同一数据根。测试重启后的窗口进入可见状态，已关闭该隔离实例。生产客户端和桌面指针继续使用原配置。[空闲应用证据](E:/WYX/wyx/rainfall-studio-build/release-preview48-20261222-083942/idle-native-verified.json)
- [本机安装器](E:/WYX/wyx/rainfall-studio-build/release-preview48-20261222-083942/output/RainfallStudio-0.12.0-preview.48-ac85ad7b719c-win-x64-Setup.exe) · [构建与回放证据](E:/WYX/wyx/rainfall-studio-build/release-preview48-20261222-083942)。在用客户端、桌面入口和生产库继续沿用现行交付。
