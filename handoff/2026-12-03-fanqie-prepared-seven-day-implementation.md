# 番茄上传预备素材七天清理实现（2026-12-03）

## 原因与改动

番茄上传每次把音频转成独立 WAV，并在 `prepared/fanqie/<UUID>` 保存封面、歌词；原逻辑从未清理这些衍生副本。实际浏览器数据根的该目录约 197.27 GiB。正式作品库和配置的下载目录不是清理目标。

- `src/main/fanqie/materials.ts`、`prepared-retention.ts`：新预备目录写清单（UUID、创建时间、文件名、源音频摘要）；同一进程、同一数据根内相同且校验通过的 WAV 使用硬链接复用，仍为每个任务保留独立路径。失败的本次准备立即撤销本次目录。
- `src/main/fanqie/upload-broker.ts`、`account-sessions.ts`、`bootstrap.ts`、`prepared-retention-schedule.ts`：Main 在 Core 就绪后的下一个事件循环立即启动清理，此后按北京时间每天 00:00 再运行；30 秒轻量墙钟心跳在电脑睡眠跨零点或系统时钟调整后补跑且不重复。每轮按最多 50 个目录一批扫描。先建立多账号的活动与历史任务引用快照，任务记录不可读则整轮跳过；拒绝活动上传、链接、路径越界、异常文件及记录版本变化。删除前将 `preparedExpiredAt` 写入相关任务 JSON；提交失败不删文件。最后再检查租约、活动状态与文件清单。只删启动时解析出的数据根下 `prepared/fanqie/<UUID>` 的预备副本，保留作品原件、任务、回执、诊断与配置；运行代码没有开发机盘符或用户名。
- `directory-run.ts`、`shared/fanqie-downloads.ts`、`catalog-session.ts`：到期的确认前结果未知任务，只有在完整官网作品目录核对后，才允许从原始歌曲重新准备；确认上传后的未知结果仍禁止自动重投。界面提供中文过期原因。
- `scripts/audit-fanqie-prepared.mjs`：显式传绝对数据根的只读年龄/目录安全盘点，不做删除，也不把年龄候选称为可删除量。

## 影响与验证

浏览器入口与 Windows 客户端共用 Main/材料代码。新文件按清单创建时间计算 7×24 小时；旧目录按内部文件最新修改时间保守判断。运行中的上传可使到期副本延后清理；这是避免浏览器读取竞态的保护。`logicalBytesRemoved` 是按路径计算的逻辑大小，硬链接共用的实际磁盘回收应以卷空闲空间前后值衡量。

- 隔离保留、恢复与启动测试 14/14，通过启动立即调度、北京时间零点、跨零点排队、模拟睡眠错过零点后的补跑和去重、7 天边界、链接/意外文件、活动租约、日志提交失败、中断重试、准备中并发租约、部分删除后重扫、确认前/后未知结果。测试使用系统临时目录，不依赖 E 盘。
- TypeScript `tsc --noEmit`、后台 Desktop build 通过；番茄 broker 新增快照/过期用例通过。`node scripts/test-fanqie.mjs` 的完整既有集合仍有 2 条在本轮首次 RED 前就存在的失败：`fresh duplicate and incomplete catalog...`、`configured publication recovers a closed editor...`；另有旧 Core fixture 缺 `settingsByPrefix` 的失败，不能称整套全绿。
- 对 `E:\WYX\wyx\rainfall-studio-browser-dev\data` 运行只读审计：4,135 目录、2,509 个年龄候选、1,626 个未到期、0 个异常目录；两账号 3,914 条任务 JSON 可读。**没有在 E 数据根执行删除、重启正在使用的浏览器入口或切换桌面指针。** 年龄候选尚未换算成核准删除量。

## 未验证与后续

本轮已把清理代码精确接入实际 E 仓 BAT 源码，保留 E 较新的其他功能，并在 E 仓完成同样的 12 项专项测试、TypeScript 与后台构建。当前运行的 E 浏览器进程仍持有旧源码快照，未中断、未删除真实预备数据。正常退出后重新启动同一个 BAT，首轮清理会在 Core 就绪后立即开始；正式库首轮删除量、任务回执与卷空闲空间待启动后核对。已安装的旧 EXE 仍需新版交付与验收，后台构建不代表可见原生窗口已验收。同进程 WAV 复用不跨重启；7 天清理仍独立生效。`E:\WYX\wyx\rainfall-studio-build` 的构建产物与正式媒体库不受此清理器管理。[E 实际入口交接](</E:/WYX/wyx/rainfall-studio/handoff/2026-12-03-fanqie-prepared-retention-live-source.md>)。

回退：停止调用 `scheduleFanqiePreparedRetention`，并撤除材料层的清单/复用接入；保留已写的任务 JSON 与 `preparedExpiredAt`。已经清掉的衍生副本不能按字节回滚，可从仍存在的正式原件重新准备，官网结果未知时仍先对账。
