# 咪咕、番茄风格模板名称统一

2026-12-14

咪咕音乐的「发布模板」和番茄音乐账号下的「艺人信息」统一显示为「风格模板」。

- 账号管理同步更新模板列表、新增、编辑、保存、关联和复制文案。番茄的模板继续包含原有的歌手、创作类型、提示词和封面字段。咪咕和番茄沿用既有的模板 ID、账号关联和计划配置。
- 计划中心同步更新模板选择、详情、已关联模板的状态及相关节点。AI 作词、发布目标配置、妙响、谱乐和封面入口按所选平台显示模板名称。各平台实际的歌手字段及番茄官网的艺人创建操作沿用原有名称。

## 涉及文件

- 账号与模板管理见 `src/renderer/pages/PlatformAccounts.tsx` 及 `src/renderer/components/` 中的 `LocalArtistCreator.tsx`、`MiguTemplates.tsx`、`MiguTemplateSelection.tsx`。
- 关联入口见 `PlanWorkflowForm.tsx`、`QishuiStudioAutomation.tsx`、`PuleBrowserGeneration.tsx`、`ImageGenerationDialog.tsx`、`LyricInspirationArtist.tsx` 和 `src/renderer/pages/LyricWriting.tsx`。涉及的本地提示同步更新于 `src/shared/migu.ts`、`src/shared/qishui.ts`、`src/shared/fanqie-downloads.ts` 及 `src/main/fanqie/catalog-session.ts`。
- 两份检出以各自已有入口为准。两端沿用共享 Renderer，数据库无需迁移。

## 验证与回退

- C/E TypeScript 检查通过。E 的 Main、preload、Core、Renderer 后台构建通过，候选为 `source-ef1c6558`。
- C 定向测试报告 16 项通过，E 定向测试报告 30 项通过。已用无头浏览器检查番茄模板编辑及关联、咪咕模板编辑和账户切换、计划模板选择及旧计划回显、作词与妙响入口。未做可见 Windows 客户端或实际平台发布验收。当前 Windows 桌面入口保留在原版本。
- 扩展测试也遇到配置中心、发布平台目录和完整计划用例的断言失败，以及 E 作词整页夹具启动和咪咕密码字段断言失败。本次交付依据定向回归，扩展用例仍需复核。
- 需要回退时继续使用现有桌面入口。源码回退以本记录所列文案和测试定位为范围，保留现有模板及账号数据。
