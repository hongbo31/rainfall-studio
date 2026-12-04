# 咪咕每批上传上限

截图中的本地扫描固定准备 10 首，咪咕官网显示剩余发布额度 2 首，批次因此被拒绝。账号管理的咪咕发布模板现可保存「每批上传上限」。平台管理的目录发布默认读取该值，用户可在扫描前临时选择「本次上传上限」。范围为 1 至 10 首。计划中心显示模板上限，任务每次启动一个对应批次。目录只剩更少的合格歌曲时，按扫描到的数量发布。

`src/shared/migu.ts` 对模板保存、手动扫描和手动启动校验首数。`src/core/migu-templates.ts` 在同一事务中保存模板与账号内的模板上限配置，原模板记录格式兼容旧版。历史模板和新建模板默认 10 首。`src/main/migu/materials.ts` 和 `src/main/migu/publication.ts` 让扫描、手动启动、计划预览与运行共用批次选择逻辑。手动发布用批次标识绑定已确认的上限和歌曲清单。执行日志记录上限和本批实际首数。官网额度检查与待核对批次保护继续执行。

浏览器版和 Windows 客户端共用 `src/renderer/components/MiguTemplates.tsx`、`MiguTemplateSelection.tsx`、`MiguAutomation.tsx` 和 `PlanWorkflowForm.tsx`。切换手动上限会清除旧预览及确认。实测使用模拟官网回执和无头浏览器。`tests/migu-publication.test.mjs`、`tests/migu-scheduled-plan.test.mjs`、`tests/migu-renderer-ui.test.mjs` 增加了上限、旧模板、重新确认和批外素材保留的覆盖。咪咕相关套件共 38 项通过，TypeScript 通过，浏览器入口的后台构建通过并生成 Main、preload、Core 和界面。真实官网发布和可见 Windows 客户端尚待验收。本轮构建使用现有浏览器入口，当前 Windows 用户无已验收桌面指针。

需回退时可沿用上一版入口和真实数据目录。旧版读取原有模板记录及作品，按原来的 10 首选批。恢复新版后可继续读取本轮保存的模板上限。
