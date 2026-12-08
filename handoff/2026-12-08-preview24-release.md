# preview.24 GitHub Release 交接

## 发布范围

Rainfall Studio `0.12.0-preview.24` 已上传 GitHub，源码 tag `v0.12.0-preview.24` 指向构建提交 `8a631764c4753b8e4d54b14e5068670c758cd373`。GitHub `main` 已快进到同一提交；Release 正式发布，GitHub API 的 Latest 为 preview.24。客户端更新源仍为 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`。

本轮从 preview.23 提交 `cc965e1c6dba01a0946edb5063a546d4eb6dfaa3` 继续，包内源码提交与发布 tag 一致。首个未提交候选构建按脚本定义只复制 Git 提交树，没有包含工作区内容；该构建未交付，随后将候选提交为 `8a631764` 并从该精确提交重新构建。开发检出、正式数据、桌面入口与回退版本保持不变。

## 改动

- 豆包作词先新建对话、切换并确认模式，再领取并发送提示词；失败时不会将发送前错误误报为“可能已送达”。
- 同提示词引擎的借鉴蓝本重复会被记录为诊断并纳入最近 500 条窗口，内容有效时继续评分与命名。
- 汽水生成按钮复核安全点击位置；汽水自动化改用隔离浏览器上下文，按全局后台/可见模式启动，同时保留账号登录窗口与其他标签。
- 所有浏览器自动化共用启动策略：后台 headless，可见最大化；账号专属登录窗口维持原有持久化资料。
- 调整三条与当前行为不一致的测试断言，并增加汽水自动化上下文隔离验证。

影响豆包作词、汽水创作自动化、各平台浏览器窗口策略，以及歌词蓝本重复处理。没有数据库迁移；已阻塞的旧任务不会自动恢复，需要用户重试。

## 验证

- 13 个定向 Node 测试文件：134/134 通过，涵盖歌词正文透传、蓝本最近 500 条窗口、并行重复蓝本继续评分、豆包模式校验、汽水安全点击、汽水上下文隔离、窗口模式与更新差分。
- TypeScript：`tsc --noEmit --pretty false` 通过。
- 正式 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 完成，构建源提交为 `8a631764c4753b8e4d54b14e5068670c758cd373`。
- Setup 内 3,566 个载荷文件匹配；SQLite、PowerShell 7 helper、FFmpeg/FFprobe、Sharp、Chromium 与 Android APK 布局通过隔离验证。
- preview.23→preview.24 差分包通过 Squirrel 校验，大小 2,133,584 字节。
- GitHub Release 有 8 个资产；每个资产的本地 SHA-256、远端大小与 GitHub SHA-256 digest 一致。
- GitHub API `/releases/latest` 返回 `v0.12.0-preview.24`；使用固定 GitHub 目标 IP 检查公开 Latest 302 跳转、4 个小型更新文件 HTTP 200，以及 Setup、完整包、差分包首尾 HTTP 206 字节。没有使用系统代理 DNS。
- 未启动可见客户端，也未点击安装或更新；已验证更新服务端 Latest 与资产，不代表桌面可见安装验收。

## Release 资产

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.24-8a631764c475-win-x64-Setup.exe` | 563,316,736 | `7c4beb20112df67a99e09d976f583782d1e131e599070aa83bce748f9b089704` |
| `RainfallStudio-0.12.0-preview.24-8a631764c475-win-x64-Setup.exe.sha256` | 131 | `63c4b6a6c9680dd8c69822dd26bba45fec3ff8b2948ba7c985ec1971347ee492` |
| `RainfallStudioClient-0.12.0-preview24-full.nupkg` | 564,551,030 | `036795682501924284cd17424d2d34820be6aba1ee8bbe9db867beb728af65f8` |
| `RainfallStudioClient-0.12.0-preview24-full.nupkg.sha256` | 116 | `dbde15f7a1c5c857bdcb6f94bc50886d406ca91e8118e583cf63700ceff005d5` |
| `RainfallStudioClient-0.12.0-preview24-delta.nupkg` | 2,133,584 | `d9b8d7da0c92d11c87df70fde4d0ac63d2f818bd0fb0fd08844d627ac7836459` |
| `RELEASES` | 102 | `498699d38b794a519773cedbf1aa7cc249371fbe67888e494de5b8c2e36eea76` |
| `RELEASES.sha256` | 76 | `e0cee0b74402bd19a33117b525eab603ab7044038250e290c5cbae2e13d0516f` |
| `rainfall-update-delta.json` | 842 | `4595d07d25eff07e7fa20df7f9c1dd557728759ce71b624bad276e847055167b` |

Release：[v0.12.0-preview.24](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.24)。

## 回退与未验证事项

- GitHub Latest 可切回保留的 preview.23；其安装包和增量包未删除。
- 可见桌面客户端的检查更新点击、安装和桌面入口切换未验；按照项目约定，本轮不自动覆盖桌面入口。
- 真实豆包登录、汽水真实官网 sessionStorage 恢复与真实发布流程未执行。
- Release 候选、产物、manifest、哈希与验证记录保留在源码同级构建目录，未清理已验证的旧包。
