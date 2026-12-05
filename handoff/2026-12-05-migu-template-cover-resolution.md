# 咪咕发布模板封面分辨率

2026-12-05，账号管理的咪咕发布模板增加「封面分辨率」。新增和旧模板缺省显示 1440 × 1440，沿用项目现有的方形尺寸校验，允许 512–4096 像素的整数边长。编辑保存后重新打开会显示保存的尺寸。

## 改动

- `src/renderer/components/MiguTemplates.tsx` 和 `src/shared/migu.ts` 增加输入、默认值和校验。`src/core/migu-templates.ts` 将自定义尺寸按账号和模板独立保存，与模板修订和删除同一事务提交。旧模板记录结构保留，兼容缺少尺寸字段的读取和编辑请求。
- `src/core/plan-workflow.ts` 和 `src/core/studio.ts` 在新执行时读取所选模板，冻结尺寸并传到作品配置。正常出图和本地备用封面沿用共用尺寸逻辑。接入咪咕发布节点的工作流使用与发布节点匹配的模板尺寸。历史执行快照按原字段读取。
- `src/core/index.ts` 和 `src/renderer/components/PuleBrowserGeneration.tsx` 让平台管理的苏诺之音和谱乐 AI 在选择咪咕发布时显示并读取模板尺寸。其他发布平台继续使用艺人封面配置。

## 验证与回退

- `tests/migu-creation-work.test.mjs` 和 `tests/migu-scheduled-plan.test.mjs` 共 12 项通过。模拟出图验证计划保存后更新模板，新运行读取更新尺寸，正常出图、HTTP 400 和网络超时的两种本地兜底都按所选尺寸归档两版 JPG。
- `tests/migu-renderer-ui.test.mjs` 7 项无头测试通过，覆盖新增默认值、旧模板回显、拒绝非正方形、保存并回读。`tests/pule-browser.test.mjs` 的定向用例通过，使用真实 Core Worker 和隔离账号，验证苏诺之音和谱乐 AI 选择咪咕时以模板尺寸为准，番茄仍用艺人尺寸。仓库默认 3 项测试和 TypeScript 检查通过。
- `Start-Rainfall-Browser.ps1 -BuildOnly` 编译浏览器预览与 Windows 客户端共用的 Main、Core 和界面。正式生图服务和原生窗口待验收。当前桌面入口和正式作品库未切换。
- 回退时撤回本文所列字段和尺寸传递相关差异。保留模板、工作流快照与已归档素材。如旧客户端拒读含新字段的运行快照，用新版继续查看该条记录。
