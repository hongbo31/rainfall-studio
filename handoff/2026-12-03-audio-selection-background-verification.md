# A/B 录音切换与计划绑定的后台校验

作品列表切换 A/B 和计划执行详情选择、绑定原始录音，原先在 Core 写入队列内同步读取整份 WAV。单份 44 MiB WAV 即可让同一时间发出的计划列表等待约 31 毫秒，双份录音约 60 毫秒。计划操作每次还会遍历发布关联记录来检查编辑锁。

## 改动

- `src/core/publication-file-verification.ts` 公用短写检查点和流式校验。Core 入口与 Studio 直调共用实现，后台校验完成后在短事务里复核文件身份、数据库连接、作品和当前计划，再保存。工作区切换、停止计划、修改录音或出现发布锁均可拦截旧请求。计划材料确认也使用同一检查流程。
- `src/core/plan-center-assets.ts` 和 `src/core/database.ts` 按执行项索引查询发布关联和锁定阶段。专项测试加入 10,000 条无关记录并核对查询计划，旧版无 runId 的关联也可锁住该作品。
- `src/shared/plan-center.ts`、`src/shared/schemas.ts` 和作品列表、计划录音界面传入用户看到的素材标识。后台换件即使未改变作品修订号，旧请求仍会被拒绝。计划详情可试听当前录音，实际录音变更后要求重新选择，并清除对应歌词对齐和旧的材料声明。旧调用的新增字段为可选。
- 隐窗候选完成三项操作后，首次 10 倍日志缺少最后两项的 Main/Core 记录。复现确认采集器在写入已从队列取走的批次时提前结束。Electron 正常退出和安装更新前均等待采集完毕，旅程脚本在进程退出后读取最终日志，无需额外等待。

## 同机量化验证

在同版本隔离数据结构放入两份不同的 44 MiB 合成 WAV，实际编译 Core 各采五次。耗时为中位数，单位毫秒。页面指同一时间发出的计划列表请求。

| 操作 | 操作旧版 → 本轮 | 页面旧版 → 本轮 | WAV 同步打开旧版 → 本轮 |
| --- | ---: | ---: | ---: |
| 作品列表切换 A/B | 30.59 → 27.82 | 31.46 → 1.64 | 1 → 0 |
| 计划选择录音 | 59.37 → 55.64 | 60.14 → 2.03 | 2 → 0 |
| 计划绑定录音 | 59.41 → 53.94 | 59.89 → 1.95 | 2 → 0 |

本轮每份录音各做一次完整流式读取。暂停读取回归直接验证校验期间的列表和停止操作可完成，校验后的晚到旧结果无法写入。联合性能、Core 和 Renderer 回归 201 项，200 项通过，1 项因 Windows 禁止文件符号链接跳过，零失败。计划素材集成另有 8 项通过。录音更新的两端无头界面测试各验证一次，覆盖试听地址、重选和确认。TypeScript、Desktop build 和 diff check 通过。

10 倍合成库的实际 Browser HTTP 和 Windows 隐藏 Electron 门禁均通过，三个录音 RPC 各为 37.7–62.2 毫秒。Electron 的 31 项同口径对照通过，三个录音写入均留下各一条 Main 和 Core 请求记录。两端均验证两个任务可以并行启动、停止一个任务只停止其本次关联的计划。合成调度覆盖完成、失败、停止和阻塞后继续执行，交接最长约 1.012 秒，低于 3 秒。

## 范围与回退

使用同级构建目录 `rainfall-studio-build/performance-governance-audio-selection`。同机基线与候选分别见 `paired-baseline-audio-selection.json`、`paired-final-audio-selection.json`。10 倍结果为 `candidate-electron-10x.json`、`candidate-browser-http-10x.json` 和 `candidate-comparison-electron-10x.json`。联合回归见 `final-performance-suite.log`。双端门禁配置与合成数据入口见[双端门禁](2026-12-03-audio-selection-dual-gate.md)。

Windows 已安装版本仍待验收。当前用户未找到 verified-desktop 指针，本轮只读写合成库，入口和正式库未触及。GitHub Actions 与可视交互未运行。旧通用 `materials.selectVersion` 暂无界面调用，仍沿用旧暂存/保存逻辑。下轮范围为历史素材的 `work.selectAsset` 和导入路径。历史素材切换的隔离基线中位 30.11 毫秒，期间列表 30.8 毫秒，仍同步读取一份 44 MiB WAV，报告见 `work-select-asset-baseline.json`。

回退时一起撤回三个 RPC 分流、作品和计划的可选校验字段、选择/授权失效逻辑及相关门禁配置。SQLite 新索引可作为辅助索引留在库中。遥测退出修复可独立保留，测试覆盖待写入批次。
