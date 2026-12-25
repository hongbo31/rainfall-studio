# Windows preview.57 发布交接

2026-12-25。本次在正式 preview.56 上核对本地优化，使用独立检出生成 Windows x64 Setup。现有桌面、真实账号和作品库按既有交付策略保护。

## 交付范围

- 提示词管理的风格模块内置 53 个分类，共 1,349 组风格描述与歌词分析。支持按文件夹筛选和预览。自定义提示词与历史关联继续可用。
- 计划中心将风格模板挪到发布账号旁，按账号过滤并提供引擎原文预览。不同作词和创作节点分别选择参考字段。只生成歌名时支持引用上游天音歌词。历史执行快照沿用保存时的设置。
- 网易天音只在本轮明确失败且没有新作品卡时重试，最多三次。妙响纯音乐开关与咪咕单行音频重传的点击等待覆盖短时遮挡。
- 延续公网账号密码登录、版本检查、下载进度与流量。Windows 使用 preview.56 完整包作为差分基线，并提供完整回退下载。

## 来源和验证

本机合并后的索引保留内置资料和部分界面，遗漏的工作流、页面入口与适配器经交接及两份同期验收副本逐项比对后纳入。隔离源码的业务实现与工作流验收副本对齐，升级兼容目标采用本次版本。涉及 src/core、src/shared、src/main、src/renderer、scripts/pack-lyric-styles.mjs 及对应 tests。隔离样本库和旧版安装包用于验证，真实生成与对外投稿保持在人工授权边界内。

需要暂停分发时可将上一版恢复为 GitHub Latest。回退前备份工作区，已使用新字段的计划应先切回旧版可识别的文案来源并记录现有设置。

## 正式交付与复核

北京时间 2026-12-25 01:46:43 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.57)。GitHub main 和标签均为 9457997d99039e13b938554fd041893c96d7339d。使用隔离源码的 Build-Latest.ps1 和生产登录发现配置正式打包。安装器与 2,967 个文件的清单一致，随包组件通过验证，37 项更新与会员回归及隐藏 Windows 登录验收通过。10 项发行资产完成大小和 SHA-256 核对。 [Windows x64 安装器](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/out/RainfallStudio-0.12.0-preview.57-9457997d9903-win-x64-Setup.exe) · [更新源核验](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/public-feed-check.json)

本轮在 preview.56 源码上叠加 12 月 25 日工作树和两份验收副本。为避免合并遗漏，另核对纳入 26 个业务文件、10 个配套测试文件，其中风格样式引用、账号切换、旧配置读取、计划参考字段和网易天音重试已覆盖。便携模式与正式工作区沿用原交付。后续开发可从 v0.12.0-preview.57 检出独立分支后逐项合并自己的新改动，切勿直接用远端文件覆盖现有工作树。 [核对的文件范围](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/verified-local-qa-files.txt)

TypeScript 检查通过。风格模块、计划编辑器、网易天音等定向 44 项通过，需外部 ZIP 的专项本轮跳过。核心工作流定向 22 项、网页控件回放 5 项通过。升级后的 Windows 客户端用隔离账号登录后实际进入提示词管理，核实 53 个目录、1,349 组资料，打开含 5 组资料的分类，筛选并清空后恢复全部分类。 [Windows 真实渲染与隔离登录](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/style-module-installed.json) · [界面与天音复验](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/release-focused-tests.log) · [工作流](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/workflow-core.log) · [网页控件](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/browser-control-cases.log)

完整工作流回归对照 preview.56 共 137 项中 33 项失败，本版 158 项中 32 项失败。按用例名称比对，32 项均在前版复现。本次独立性能流水线仍有番茄测试夹具 WORKFLOW_CONNECTIONS_REQUIRED 和报表上传路径错误。 [版本对照](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/plan-comparison.json) · [旧版](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/plan-suite-baseline.log) · [本版](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/plan-suite-candidate.log) · [性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/51636115518)

在同机两个隔离的 Windows 安装目录运行正式 preview.56，使用本轮已核验的本地完整包更新。启用后台时静默重启到 preview.57，保留旧隔离库路径。关闭后台时保持等待，未自动重启。升级后公网密码登录页正常。原始会员凭据、真实生成、上传、签约和真实平台重试均未用于测试。 [自动重启](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/native-auto.json) · [关闭后台](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/native-disabled.json)

正式发布后，在独立 Windows preview.56 安装版点击「配置中心 → 客户端更新 → 检查更新」，GitHub Latest 返回 preview.57。收到差分包 7,509,763 字节，实测显示 10.8% 和 100.0%，完成时为 7,333.8 KB / 7,333.8 KB。Squirrel 完成包重建和安装后关闭隔离旧实例，后台启动升级后的 preview.57，显示登录工作台，公网账号服务可连接并启用密码登录。真实会员密码未用于本次验证。原桌面入口保持既有便携版；使用自动更新请从正式 Setup 安装版启动。 [公开升级回执](E:/WYX/wyx/rainfall-studio-build/release-preview57-20261225-013401/update-live-check.json)
