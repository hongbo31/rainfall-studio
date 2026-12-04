# 计划中心执行记录分页

## 改动

计划详情原来每四秒读取该计划所有执行、歌曲记录和旧版迁移内容。历史越长，SQLite 读取、JSON 校验、IPC 回包和列表渲染的开销越大。

- `src/core/database.ts`、`src/core/plan-center/storage.ts`、`src/core/plan-center-reads.ts` 和 `src/core/plan-center-integration.ts` 按计划与日期索引读取每页 20 次执行。SQLite 计算精确总数与本页歌曲完成数。时间相同按原写入顺序排序，兼容 UTC 偏移和毫秒时间，并在旧库异步建索引期间使用等价查询。
- `src/shared/plan-center.ts` 与 `src/shared/schemas.ts` 定义 `planCenter.historyPage` 和执行详情序号。旧完整历史接口仍兼容。新分页仅返回当前计划是否有可查看的迁移记录，展开后才取最新迁移中属于当前计划的记录。
- `src/renderer/pages/PlanCenter.tsx` 和 `src/renderer/use-plan-center-data.ts` 显示准确总数及页码。点开单次执行时暂停列表读取，返回后恢复原页。较早执行可直接打开，显示原序号。迁移历史随面板展开读取一次，可手动重试。
- `scripts/performance/plan-center-history.mjs`、双端旅程脚本和 Windows 性能工作流加入大历史回归。相对比较要求两边使用相同数量的计划执行。浏览器核对 HTTP，隐藏 Electron 核对 preload 和真实 Core 解码行数。

## 证据

同一计划 10,000 次执行、20,000 条歌曲记录、800 条旧版迁移记录的 Core 合成对照中，历史首屏响应从 2,208,028 降到 3,171 字节，解码从 30,002 行降到 20 行，中位耗时从 291.19 降到 9.04 毫秒。测试验证相同时间的顺序、精确总数、深页和执行序号，并用旧版 SQLite 文件验证后台索引补建之后结果一致。

10 倍实际浏览器 HTTP 和隐藏 Electron IPC 使用全新隔离库，分别在 34.2–38.2 毫秒与 30.7–34.9 毫秒完成执行记录首屏和第二页，每页均为 20 条、3,732 字节。Electron 本页 Core 最多解码 20 行，同机相对比较 31/31 通过。真实 Electron 发布历史旅程也记录到了番茄累计文件读取工作量。报告位于同级构建目录 `performance-governance-plan-history` 的 `candidate-browser-http-10x.json`、`candidate-electron-10x.json` 与 `comparison-electron-10x.json`。

无头 Chromium 专项覆盖三页、深页直接打开、返回原页和迁移内容按需读取。独立旧版对照会渲染 43 行，新版每页 20 行。扩展工作流界面套件 4/5。修正了可见性恢复后过早核对请求次数的测试。其余失败是编辑计划期间艺人名称更新，已在本轮改动前复现，见 `plan-history-ui-red.log` 和 `plan-workflow-ui-expanded-final.log`。

本机的性能门禁相关测试 171 项，170 项通过，1 项因 Windows 主机策略禁止创建文件符号链接而跳过。隔离权限用例 4/4，TypeScript、Desktop 构建和 12 段工作流 PowerShell 语法检查通过。日志为 `performance-suite-current.log`、`offline-acceptance.log`、`typecheck.log` 和 `desktop-build.log`。

## 边界与回退

最新迁移记录的存在检查在 SQLite 内查找对应计划，JSON 行内容只在用户打开时传给界面。大迁移记录展开后的详细列表仍沿用旧接口。正式库、可视安装版与 GitHub 托管性能门禁仍待验收。可成组回退 Renderer 和 Core 分页入口，既有记录格式和数据库内容可继续使用。

单次执行详情的材料校验有独立基线。使用已编译 Core 和隔离的 44 MiB WAV，10 首已绑定歌曲的详情读取校验音频 20 次，耗时 535.91–547.61 毫秒，同一进程已排队的计划列表请求等待 535.98–552.01 毫秒后才开始。材料快照和歌词视图各核验一次所选录音。证据为同目录 `run-detail-material-baseline.json`，为后续拆除同步校验和保留文件损坏检测提供基线。
