# 作品历史素材选择与本地导入

作品详情从历史选择录音时，Core 原本在写入队列里同步核对整份文件，界面随后刷新整个工作区。普通音频、封面和权利材料导入也在 Core 写队列同步执行格式检查、复制、摘要和写盘。

- `src/core/work-asset-selection.ts`、`src/core/index.ts`、`src/core/studio.ts` 将历史素材的 SHA 校验移到后台。短事务重新核对作品、素材所属和文件身份，保留已有的计划专属封面回执规则。录音变更时清除相关旧确认，原素材仍可从历史选取。
- `src/core/managed-asset-import.ts` 和 `src/core/assets.ts` 在有界的独立队列中复制并检查暂存素材。短事务复核作品槽和文件身份。内容冲突、同槽晚到写入及关闭期间的请求可拒绝，正常关闭等待暂存清理。旧计划自动完成时所需的录音和封面也在写入前核验。
- `src/renderer/pages/Track.tsx` 只刷新当前作品，历史查询按稳定的加载函数读取。由于先前每次历史回包会创建新函数，页面可反复读取同一批历史。歌词预览使用作品详情当前的录音范围，切换后清除旧的预览确认。

## 同机测量

各组使用隔离库及 44 MiB 合成 WAV，各取五次中位数，单位毫秒。页面指与操作同时发起的 Core 计划列表。

| 操作 | 操作本身 | 同期页面 |
| --- | ---: | ---: |
| 从历史选择录音 | 30.11 → 26.98 | 30.80 → 1.61 |
| 导入新的 WAV | 159.37 → 159.03 | 159.58 → 1.23 |

10 倍合成库的 Browser HTTP 和隐藏 Electron 均实测历史录音选择，桥接分别为 34.3、34.9 毫秒，三项错误范围均拒绝。两端的持久化读回和旧歌词确认清除均通过，Electron 同机相对比较 31 项通过。导入通过编译后的 Core RPC 和既有宿主选择入口的调用链核对。已覆盖相同内容作为授权附件复用、空间不足时的已有素材复用、无硬链接时的同卷回退，以及人工确认前不预读伴随素材。正式文件选择窗口和安装版仍待验证，其他文件系统上的挂载行为仅做故障注入。

联合性能、Core 和 Renderer 回归 228 项，227 项通过，1 项受 Windows 文件符号链接策略限制跳过。日志为 `verified-suite.log`。同一联合测试里的任务首计划派发用时 2.3 毫秒，四种结局接续最长 1.012 秒。隔离 Core/Desktop 构建、TypeScript、差异检查和离线调用范围 8 项验证通过。旧版封面独立套件有 4 个创作或计划阶段断言，在改动前后均复现。

## 验证边界与回退

正式库及桌面入口受保护。Windows 当前用户仍无已验证桌面数据指针，测试使用同级构建目录，未触发托管 GitHub Actions。实际历史选择、浏览器和 Electron 报告在 `../rainfall-studio-build/performance-governance-work-assets`，包括 `work-select-asset-verified.json`、`verified-electron-10x.json`、`verified-browser-http-10x.json`、`verified-comparison-electron-10x.json`。导入实测、兼容性与数据写入边界见[后台导入交接](2026-12-03-managed-asset-import-background.md)。双端隔离权限和回归构成见[双端历史选择门禁](2026-12-03-work-asset-selection-dual-gate.md)。可独立恢复历史选择的同步实现与桥接测试，或将选中文件重新接回旧导入入口，已保存的素材结构兼容旧版。

待优化的试听路径见构建目录 `media-range-resolution-baseline.json`。桌面和浏览器均先由 `internal.locate` 同步读取完整文件才响应 Range 请求。一份 44 MiB WAV 发起一次定位，排队的快照修订中位 27.23 毫秒，四次定位中位 108.46 毫秒，共重复读取四次整份文件。
