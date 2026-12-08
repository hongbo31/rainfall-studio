# preview.23 GitHub 发布交接

## 目标与范围

发布 Rainfall Studio `0.12.0-preview.23`，让已安装客户端的“检查更新”继续通过 GitHub Latest、Squirrel `RELEASES` 与增量包获取新版本。正式打包使用 `Build-Latest.ps1`，产物只写到源码同级构建目录。

## 源码基线

- GitHub `main` 的 preview.22 提交：`bbde34c4c399b9ef0360b181ef943335760c7220`。
- E 盘开发分支提交：`7a315531d75086ac9e8c54cd607aea81d54698d2`。
- 在隔离分支中合并两条历史，并以 E 盘当前工作区为本轮功能内容来源；435 个工作区路径逐一做 SHA-256 核对，后续补记候选提交。
- 修改原因：preview.22 之后的歌词流程、性能治理、平台自动化及更新体验仍位于开发工作区，需要与已发布更新器保持连续。
- 合并后的类型检查定位到 5 个仅由自身测试引用的旧歌词蓝本/相似度文件，且它们引用的共享 schema 已被开发分支替换；删除这些无生产调用的旧模块和对应测试，避免候选构建保留过期实现。

## 涉及文件

- E 盘工作区本轮变更文件及新 handoff：见本交接所对应发布提交。
- `package.json`、`package-lock.json`：版本号更新为 `0.12.0-preview.23`。
- `src/core/lyric-blueprint-chart.ts`、`src/core/lyric-blueprint-import.ts`、`src/core/lyric-similarity.ts` 及其两份直接模块测试：移除已无生产调用且与当前共享 schema 不兼容的旧实现。
- `handoff/PROJECT-HANDOFF.md`、`docs/project/board.md`：记录本轮发布及验证状态。
- 三份 12 月 6 日至 8 日 handoff 中的开发机绝对路径替换为通用本机路径描述，避免把本机目录写入公开仓库。

## 影响和保护

- 更新源仍采用 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`。安装包须同时带有完整 Squirrel 包、`RELEASES`、版本差分包及其索引，更新器使用校验后的差分，失败时回退完整 feed。
- 原 E 盘源码检出保持不变；仅在隔离构建目录组装候选。未更改 verified desktop 指针，不启动或替换当前客户端，也不触碰作品或账号数据。
- 对公共文档扫描邮箱、手机号、凭证格式和开发机绝对路径；发布前记录结果。

## 验证结果

发布前待完成：类型检查、更新器与差分包定向测试、正式 Windows x64 EXE 构建、压缩清单/哈希/随包运行时隔离校验、公开 Release Latest 与服务器资产校验。

本机可见客户端“检查更新”交互验收未执行。需要区分自动更新协议和单台客户端的可见验收结果。

## 未验证事项及回退

- 浏览器登录态、真实音乐平台上传、正式作品目录和正式数据库不属于此发布验收。
- 如差分包验证不通过，不上传该差分；保留上一版可用 Release，并仅在完整更新包校验通过后发布。
- 如候选打包或公开资产核验失败，保留已发布 preview.22，不推进 preview.23 为 Latest。构建日志、哈希和候选产物位于本机源码同级隔离构建目录。
