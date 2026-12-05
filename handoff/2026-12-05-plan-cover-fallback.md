# 计划封面自动兜底

2026-12-05，任务中心的苏诺之音批次前九首完成，《林间歇》已下载音频，封面服务回传 `IMAGE_HTTP_400`，此后归档未执行。执行记录只有 HTTP 状态，无法确定服务商拒绝的是哪项参数。原执行器把图像服务异常直接记录为封面失败，计划随后跳过归档。

## 改动

- `src/main/plan-cover-image.ts` 仍优先调用工作流配置的图像模型。服务拒绝、网络超时、结果下载失败或图片无法解码时，使用作品请求 ID 生成独立的本地抽象风景 JPG，有封面分辨率时按配置尺寸，否则使用现有 3000 × 3000 默认尺寸。每次封面请求最多发送一次生图 POST。
- `src/core/cover-inbox.ts`、`src/core/cover-handoff.ts` 和 `src/shared/cover-handoff.ts` 通过已有的专属封面目录、哈希与归档校验接收备用封面，已有待导入封面优先。回执记录本地来源、原错误码及原请求结果是否未知。现有回执字段兼容沿用。
- `src/core/plan-center-integration.ts` 和 `src/renderer/plan-execution-labels.ts` 在封面阶段显示「已使用本地备用封面」和接口错误码，随后归档已下载的音频及同一作品 A、B 两版共用的封面。手动生图和配置校验沿用原流程。

## 验证与回退

- `tests/migu-creation-work.test.mjs` 通过 4 项。真实隔离 SQLite 和模拟苏诺之音验证 HTTP 400、网络超时与正常出图，A、B 两版均归档，输出尺寸符合配置，每首仅调用一次生图。
- `tests/version-covers.test.mjs` 选跑 CDN 下载失败和凭据检查 3 项。`scripts/test-plan-cover-recovery.mjs` 运行 21 项，覆盖手动出图、导入、续跑及停止后的写入保护。TypeScript 与本次改动文件的 Git 空白检查通过。
- `Start-Rainfall-Browser.ps1 -BuildOnly` 编译浏览器预览与 Windows 共用的 Main、Core 和界面。测试模拟外部服务，原生窗口与真实服务待验收。运行中的客户端、桌面入口与《林间歇》的历史执行均未切换或重跑。
- 回退本页所列改动所在的差异块和测试断言即可恢复原行为。已选为作品封面的图片由现有封面记录持有。
