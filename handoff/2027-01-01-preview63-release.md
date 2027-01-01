# Windows x64 preview.63 构建与更新

2027-01-01。按用户要求从本地最新 Windows 工作台源码构建安装版，保留正式登录、更新源和进度。正式 preview.62 为基础版本，隔离开发检出中的版本差异，保留未提交业务改动。通过 package.json、package-lock.json、src/main/legacy-update-relaunch.ts、tests/app-updater.test.mjs 把版本和 Squirrel 目标目录一起更新到 .63。

本版包含妙响同名双首恢复、经典模式首轨改名、汽水提交回执与同批候选回退、番茄合同短信与目录待核对提示、网易云普通专辑可选择的四项署名。工作台和 Windows 共用 Main 和表单，正式发行仅上传 Windows x64 安装程序及更新文件。账号、测试数据库和外部素材与源码隔离。真实生成、发行、合同与正式账号不用于自动验收。

按 handoff/2026-12-25-client-hot-update.md 在同级构建根验收。采用 Build-Latest.ps1 -Local -Installer -DeferCleanup。正式标签、摘要、下载量、隐藏切换和登录证据由本地交接回填，桌面数据根与回退版本按原指针保留。若更新异常，暂停本版入口，复核 preview.62 的摘要和公开更新清单。已迁移的数据先核对备份兼容性。
