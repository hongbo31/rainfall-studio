# 番茄目录扫描与 Core 交互隔离（2026-12-03）

## 改动与边界

番茄目录的首次发现、续批重扫和提交前复核原先都在 Core 主线程同步遍历文件。即使计划中心、任务中心进入独立的只读队列，也要等文件扫描释放主线程才能返回。

- `src/core/fanqie-downloads.ts` 把账号、艺人、提示词和下载根配置读取与文件扫描分开，保留原扫描阶段、歌曲 ID、材料匹配顺序、冲突检查及文件身份读取。`src/core/download-archive.ts` 让扫描线程能用已保存的根目录身份重新校验路径。
- `src/core/fanqie-download-worker.ts` 在同一 Core bundle 中按需启动一个后台线程。首次打开扫描时启动，后续复用。扫描有独立的 16 个未完成请求上限，每个请求自入队起最多等待 150 秒。Core 关闭、线程异常或超时时结束对应等待，恢复后下一次请求可重新拉起线程。文件访问失败通过原日志和错误接口返回。
- `src/core/index.ts` 将番茄目录 RPC 从调度与页面读取的队列分离，仍沿用 Core trace ID 与阶段耗时。后台线程只接收本次扫描所需的配置，文件读取前后核对下载根身份。Core 回传前重新读取相关配置。配置更新或原目录被替换时丢弃旧结果，由调用方重新扫描。
- 浏览器预览和 Windows 客户端使用同一份 Core。后台线程入口和现有 Core 共用 bundle，现有构建文件清单无需增加运行文件。未改动本地回收、官网回执和签约条件。

## 验证与测量

使用实际 Windows Electron utility process 加载编译后的 Core，交替发送 1,200 首旧归档合成扫描与计划、任务页 RPC，排除同组第一轮，取其后 7 次均值。后台扫描仍会完整枚举文件，页面可以先收到响应。

| 指标 | 原先 | 后台扫描 |
| --- | ---: | ---: |
| 全量扫描期间计划中心 RPC | 253.84ms | 0.48ms |
| 全量扫描期间任务中心 RPC | 253.86ms | 0.58ms |
| 热全量扫描本身 | 253.56ms | 260.83ms |
| 首次全量扫描 | 272.00ms | 435.21ms |
| 复核 30 首期间计划／任务中心 RPC | 18.79／18.99ms | 0.84／0.97ms |

首次扫描多约 163ms，包含按需加载后台线程。ASAR 夹具也通过，文件扫描期间计划、任务页 RPC 分别为 0.48／0.60ms。上述是合成库的 Core 往返时间，测量未覆盖页面渲染和官网响应。

`tests/performance/fanqie-download-worker.test.mjs` 通过控制合成目录枚举暂停，稳定验证真实 Core RPC 在文件读取挂起时仍可返回。覆盖旧结果作废、同路径目录被替换、Core 关闭时结束待处理扫描。原实现复现页面 RPC 卡住，复核根目录身份前复现同路径替换未拦截。定向回归 6/6，TypeScript 和隔离 Desktop 构建通过。

完整性能集合 136 项中 135 通过、1 项因 Windows 文件符号链接策略跳过。番茄扩展套件 37 项失败与之前的隔离对照名单相同。下载归档扩展套件的 7 项失败均在隔离恢复旧根目录校验帮助函数时复现。

构建、测试和采样在 `../rainfall-studio-build/performance-governance-fanqie-worker`。主要报告为 `electron-baseline-final.json`、`electron-candidate-final.json`、`electron-asar-final.json`、`targeted.log`、`full-performance.log`、`fanqie-contracts.log` 及 `download-archive-control.log`。

## 交付与回退

此轮只使用合成数据库、离线测试、无窗口 Electron 和 ASAR 夹具。当前用户缺少已验证桌面指针，真实作品库、可视客户端、正式安装包和 GitHub Actions 待验收。回退时还原 Core 的扫描 RPC 接线和同步调用，移除新增线程和对应回归。无需迁移本地数据或修改下载目录。

后续 P4 排查可从 `archiveWorkDownloads` 入手。该路径仍在 Core 中同步复制 WAV、核对源文件和目标文件的哈希。先以合成 WAV 测量归档期间计划页与任务页的响应，再处理有证据的阻塞。
