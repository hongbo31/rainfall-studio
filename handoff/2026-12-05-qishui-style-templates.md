# 汽水音乐风格模版

2026-12-05，按照用户提供的计划新建和账号管理界面，把汽水音乐的「提示词引擎」改为「风格模版」。账号页只列模版名称和操作。通过「新增模版」或行内「编辑」打开右侧编辑窗。汽水账号移除艺人管理入口。

## 数据与执行

- `src/shared/qishui.ts`、`src/core/qishui-studio.ts`、`src/core/studio.ts` 和 `src/main/bootstrap.ts` 新增按账号读取和保存模版。原账号设置作为默认模版，默认名称来自已有提示词，未配置时显示「默认风格模版」。未设置过账号的第一份模版成为默认。新增的模版按名字独立保存，原账号默认用法继续适用于手动创作。
- `src/shared/plan-center.ts`、`src/core/plan-qishui-studio.ts` 和 `src/renderer/components/PlanWorkflowForm.tsx` 支持计划选择账号模版。开始运行时冻结提示词、创作类型、发行范围和人声。已有计划的兼容规则见下方，历史执行沿用已保存的快照。
- `src/renderer/components/QishuiStudioSettings.tsx`、`src/renderer/use-qishui-styles.ts`、`src/renderer/pages/PlatformAccounts.tsx`、`src/renderer/components/LocalArtistCreator.tsx` 和账号样式拆分模版与艺人界面。所选模版名与操作结果在 `src/renderer/plan-execution-labels.ts` 使用汽水音乐的界面名称。隐藏入口的改动不删除已有艺人资料。

## 验证与回退

- 账号管理无头用例 1 项，覆盖名称列表、右侧弹窗、新增和编辑保存、账号隔离及艺人入口移除。
- 计划编辑和通用画布 3 项。汽水 Core 和计划执行 10 项，覆盖旧配置、首份默认模版、跨账号拒绝、现有计划提示词、运行快照和上游输出。汽水官网模拟与发布确认 3 项。仓库默认测试 3 项。
- TypeScript 与 `Start-Rainfall-Browser.ps1 -BuildOnly` 通过。浏览器和 Windows 共用模版读写、界面及计划执行代码。真实汽水账号、可见原生窗口和安装更新待验收。
- 回退时撤回本次模版、抽屉和计划绑定改动。保留 `qishui-studio:` 账号默认和新增的 `qishui-studio-styles:` 数据。回退前可将指定了命名模版的计划切回账号默认后保存。含新版模版字段的历史运行仍用新版查看。

## 计划按发布账号读取模版

`PlanWorkflowForm.tsx` 统一用账号的模版接口读取默认项和自定义项，移除汽水下拉框中的全局提示词库选项。选择模版后，以该条目的提示词、创作类型、人声和发行范围加载预览及执行参数。切换账号后采用新账号默认项。

`src/shared/qishui.ts` 与 `plan-qishui-studio.ts` 共用选择规则。旧计划首先按已有模版 ID 匹配。仅存提示词 ID 时，优先匹配本账号默认模版，其次匹配本账号中唯一引用该提示词的模版。无法匹配时提示在本账号重新选择。保存时记录账号模版 ID 或默认选择，旧记录的执行快照继续可读。

23 项定向测试覆盖双账号隔离、模版预览、切换、旧计划迁移、保存、执行快照和汽水流程。TypeScript、双端共用后台构建及原 BAT 的 `BuildOnly` 通过。真实账号与 Windows 原生窗口待验收，桌面入口保留。回退本节代码可恢复旧选择方式，已有账号模版无需迁移。
