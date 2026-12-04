# Rainfall Studio preview.19 Windows 发布

2026-12-04，北京时间。

## 源码

发布候选基于 E 盘实际主力源码的已提交版本 7a31553，以 GitHub 上一版发布提交 b5ed4bb 为父提交。采用主力源码中较新的运行逻辑，沿用上一版独有的安装包 works.page 校验与两份交接记录。新的公开交接将该机器的工作区路径写作相对路径。客户端与锁文件版本同步为 0.12.0-preview.19。

本版包含作词撞名后仅重取对应歌名、同引擎最近 500 首滚动校验、苏诺之音原 WAV 续取及菜单重试、250 MB 原音频接收、数据看板导出和咪咕发布流程等当前实现。

## 发布验收

- 使用 Build-Latest.ps1 的 -Local -Installer -DeferCleanup 在同级隔离目录构建。打包源码须与 Release 标签一致。
- GitHub Release 提供 Windows x64 Setup、SHA-256、Squirrel RELEASES 及其引用的完整更新包。上传完整后再将本版设为 Latest。
- 核对公开下载、清单中的包名和字节数、SHA-1 及附件的 SHA-256。更新源沿用项目现有匿名入口。
- 保留既有桌面版本。原生可见窗口及真实模型和平台账号留待对应验收。
