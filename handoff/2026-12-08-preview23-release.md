# preview.23 GitHub 发布交接

## 目标与范围

发布 Rainfall Studio `0.12.0-preview.23`，使客户端继续通过 GitHub Latest、Squirrel `RELEASES` 和增量包检查并下载更新。正式打包使用 `Build-Latest.ps1`；构建产物、缓存和发布校验文件均放在源码同级隔离构建目录。

## 源码基线与原因

- GitHub `main` 起点为 preview.22：`bbde34c4c399b9ef0360b181ef943335760c7220`；E 盘开发起点为 `7a315531d75086ac9e8c54cd607aea81d54698d2`。
- 在隔离检出合并两条历史，以当前开发工作区为功能基准；合并前后将 435 个工作区文件逐一做哈希比对。原 E 盘检出未修改。
- 合并审查发现 5 个只被自身测试引用、与当前歌词 schema 不兼容的旧蓝本/相似度模块，且没有生产调用，因此从发布候选删除。
- 两个歌词测试预期调整为当前已经采用的规范输出：风格标签在模型请求中的规范化形式为 `民谣 木吉他`；历史歌名引用读取为规范化后的 `A 曲`。歌词正文结构与符号保持原样。
- 三份 12 月 6 日至 8 日 handoff 中的本机绝对路径与 UUID 已脱敏；未发现邮箱、手机号或凭证样式内容。

## 涉及文件

- `package.json`、`package-lock.json`：版本号改为 `0.12.0-preview.23`。
- 删除 `src/core/lyric-blueprint-chart.ts`、`src/core/lyric-blueprint-import.ts`、`src/core/lyric-similarity.ts` 以及对应两份旧测试。
- 更新 `tests/lyric-writing.test.mjs`、`tests/lyric-writing-pipeline.test.mjs` 的规范化输出断言。
- 本交接、`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md`：记录候选来源、验证范围、发布与回退信息。
- 其余产品改动对应当前开发工作区已核对的 435 个文件，具体以 release commit 的差异为准。

## 影响与保护

- 客户端更新源为 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`。Release 需含 Windows x64 安装程序、Squirrel 完整包、`RELEASES`、增量包、增量索引及 SHA-256 sidecar。
- 原开发检出、当前正式数据、客户端桌面入口和回退版本保持原样；不启动可见客户端，不接触作品、音频、封面、配置或账号数据。
- 外网访问必须用经独立 DNS-over-HTTPS 核验的目标地址固定连接，禁止让域名经系统合成代理地址解析。发布前后检查远端 tag、资产摘要、下载字节范围和 Latest 指向。

## 验证结果

- TypeScript：合并后旧模块清理时通过；正式 `Build-Latest.ps1` 还会针对最终 release commit 重新编译。
- 更新器、Squirrel、差分包与网络出口边界：37/37 通过。
- 歌词、歌词流程与豆包：66/66 通过；其中歌词结构/符号和下游传输用例通过。
- 性能目录：84 个文件、333 项；聚合运行 329 通过、3 项受并行负载/测试夹具/Node 警告影响、1 项因主机符号链接策略跳过。三项失败用例单独重跑均通过（8/8、3/3、4/4）。
- 正式 EXE 与随包组件隔离验证、GitHub 资产摘要、公开下载字节、Latest 指向及发布链接：在发布后补记实际数字与结果。
- 本机可见客户端的“检查更新”交互未执行；更新器测试与公开 feed 校验不能替代安装客户端的可见验收。

## 未验证事项及回退

- 真实平台登录与上传、正式作品目录及正式数据库未参与发布测试。
- 如果最终构建、tag 一致性、任一资产或公开下载校验失败，停止提升 Latest，保留 preview.22。
- 发布后的回退方式是将 GitHub Latest 恢复为已验证的 preview.22；保留其 Release、tag、完整包和增量更新文件。候选包、日志和构建记录均保留在源码同级构建目录，不清理已有产物。
