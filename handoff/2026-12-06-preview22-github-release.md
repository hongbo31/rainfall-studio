# Rainfall Studio 0.12.0-preview.22 Windows 发布交接

2026-12-06，北京时间。

## 核心改动

- AI 作词按已选提示词引擎、歌曲类型与语言生成。新版通用提示移除对具体场景和动作的默认偏好，同引擎已采用的稿件在本地检查精确重复。[规则与验收](2026-12-06-lyric-engine-constraints-and-diversity.md) · [提示版本](2026-12-06-neutral-lyric-guidance.md)
- 汽水创作新增当前模式和专业表单就绪检查，处理每日生成上限。发行阶段改进候选卡片点击、原作品匹配、页面交接和问卷遮挡。[生成上限](2026-12-06-qishui-generation-daily-limit.md) · [发行页交接](2026-12-06-qishui-release-handoff-and-publish.md)
- 旧客户端可通过 GitHub 最新发布的 `RELEASES` 安装完整更新包。支持差分的安装版可以校验基包与目标包，再使用本次发布的差分索引。

## 发布前验证

- `node node_modules/typescript/bin/tsc --noEmit` 通过。
- 两个回归用例通过：灵感工作流保留正确的提示词选择，旧作词记录继续评分时不写入空的可选相似度字段。
- Qishui 创作和发行浏览器用例已在无头环境运行。源码测试不启动可见客户端，不操作作品库或生产数据。
- 历史兼容组在 preview.21 基线也存在既有失败。本次候选最初多出的两项已修复并单独复验；其他既有失败不属于本次改动范围。

构建包、文件清单、哈希、差分包重建结果及匿名下载核对记录见本轮构建目录的 `release-assets.json` 与校验日志。未在真实桌面上安装或重启客户端。

## 构建与验证

从本版本提交使用 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 生成 Windows x64 Setup、校验文件及 Squirrel 更新附件。以 preview.21 公开完整包的 SHA-256 锁定基包。按构建记录核对安装载荷、附件哈希和更新清单，使用隔离目录验证客户端选包。

公共下载需要调整时，可将上一版已校验的发布设为 Latest，保留版本标签与附件。实际安装及重启由客户端用户触发。
