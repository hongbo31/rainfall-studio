# 发布历史全平台基准与汽水读取优化（2026-12-02）

## 结论

发现前一版 Electron 发布历史基准只带 `platform: "fanqie"`，但数据看板默认查询全部平台。该基准会漏掉汽水、腾讯和跨源合并的成本，不能代表首页真实查询。现在基准改为无筛选请求，并在离线临时库中分别准备 1,000 条番茄、1,000 条汽水、1,000 条腾讯回执，共 3,000 条；每次都核对总数与 50 条首屏。

全平台旅程还揭示汽水回执读取对已有 `submittedTitle` 的每条记录仍点查作品表。改为仅当提交记录缺正式歌名时才加载作品，再按原逻辑用作品当前标题/别名推导版本标题。显示标题优先级和缺标题兼容语义不变。

## 文件和影响

- `scripts/performance/benchmark-electron-journey.mjs`：将历史查询改成真实默认的全平台形态，合成三平台回执；报告记录每个平台行数及查询类型，继续分开冷读和热读。
- `src/core/publication-history.ts`：增加番茄文件回执“缓存读取/记录映射”分段诊断，只输出超过 5ms 的累计阶段样本。
- `scripts/performance/compare-electron-journey.mjs`：候选必须使用当前全平台 3,000 条数据；旧 1,000 条番茄单平台报告被标为 history fixture 不可比，只跳过历史和聚合 RPC 比较，其余重叠 RPC 继续做比较，候选绝对预算仍强制。
- `tests/performance/electron-journey-gate.test.mjs`：覆盖新全平台门禁、20 次热读样本数和旧番茄基线兼容行为。
- `tests/performance/publication-history-fanqie-filesystem.test.mjs`：30 秒周期全目录重验预算放宽为 350ms；本机全套件并行运行测得 239.59ms，之前偶发 266.96ms。页面热读仍单独强制 250ms。
- `src/core/publication-history.ts`：正式汽水歌名存在时跳过无用 `works` 点查，缺标题仍保留旧回退。
- `tests/publication-history.test.mjs`：断言保留汽水作品标题回退，并验证已有提交歌名不触发 works 点查。

## 验证证据

- `node --test tests/publication-history.test.mjs`：5/5 通过。
- 完整 `tests/performance/*.test.mjs`：52 项，51 通过、1 项因 Windows 主机 symlink 策略跳过、0 失败。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过；隔离 Desktop build 成功。
- 前/后报告和比较结果位于 `../rainfall-studio-build/performance-publication-history-all-platform-20261202/`，主比较文件为 `comparison-qishui-20-samples.json`。旧 8 次样本在一次检查中达到 284.5ms、复跑 243.8ms；20 次样本门禁替代易受单次抖动影响的短样本，热读门槛仍为 250ms。
- 隐藏 Electron 全平台旅程在 1,000 条/平台、20 次热读样本上通过：优化前/后的冷读 bridge P95 528.6→454.8ms，热读 197.1→190.8ms；Main/Core 总 RPC P95 378.6/184.6→239.6/133.6ms，Core `publish.history` P95 185.4→143.8ms，queue wait 0ms。与同一夹具和样本数比较，14/14 项通过；汽水阶段 P95 85.5→41.3ms，单次 history 的 traced DB query count P95 1,037→40。
- 无头 Chromium 页面旅程使用同一隔离 Desktop Renderer，1,000 条计划与 1,000 条任务、无网络：初始总览 144.3ms，计划/任务中心 ready P95 406.3/351.6ms，计划/任务搜索 7.7/287.7ms；计划详情打开 115ms，任务展开 93.5ms，展开只发 `publicationTasks.progress` 且不触发 dashboard 重读。报告为 `../rainfall-studio-build/performance-publication-history-all-platform-20261202/renderer-journey.json`。这是 Renderer headless 测量，不是可视 Electron 桌面验收，也不读取正式用户库。
- 新阶段拆分下，热样本中的番茄缓存读取 P95 7.8ms、映射 37.2ms、Tencent 48.7ms、汽水 41.3ms、筛选排序 9.0ms。冷读/热读 bridge 门槛分别是 1,000/250ms；候选达到预算。8 次样本时 P95 等同最大值并出现抖动，故改为 20 次样本，并把样本数写入 fixture 供比较器核对。
- 对旧番茄单平台报告的比较显示 `baselineComparable=false`，但其余计划/任务 RPC 仍可比较；该真实旧报告的重叠 RPC 通过 6/6。另一次 Electron 首轮受 Main task-page 单样本高值影响，复跑恢复且不代表查询回归；保留运行报告供复核。

## 限制和未验证事项

基准使用 Windows 临时合成数据、无头 Chromium 和隐藏 Electron 窗口；不访问真实作品库、账号、官网、已安装客户端或网络。Chromium 结果能测 DOM/操作完成时间，隐藏 Electron 结果能测真实 IPC/SQLite 旅程，但均不能替代可视 Electron 桌面的帧耗时验收。冷/热 history absolute budgets 分别为 1,000ms 和 250ms；20 样本候选热读 P95 为 190.8ms。阶段事件只记录达到 5ms 的固定阶段；剩余映射和跨平台处理仍随机器负载波动。30 秒目录重验最多读取 3,000 文件元数据，其单独门槛为 350ms。性能 suite 52 项中 51 通过、1 项因 Windows symlink 主机策略跳过；`tsc` 和隔离 Desktop build 通过。未运行 GitHub Actions，未进行可视 Electron/Browser 验收。

## 回退

可单独恢复 `publication-history.ts` 中对每条汽水提交都执行 `repo.maybe("works", job.workId)` 的旧标题解析；保留基准和比较器改动，它们是观测/门禁且不写用户库。若要回退 benchmark fixture，应同时恢复比较器的 1,000 条番茄 fixture 校验及对应测试。无数据库迁移或用户数据修改。
