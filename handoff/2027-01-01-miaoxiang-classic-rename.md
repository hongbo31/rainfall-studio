# 2027-01-01 妙响经典模式第一首导出改名超时

## 现场核对

浏览器工作台 06:18 这批共五项。只读核对原任务、首轨检查点、步骤、06:22:33 的脱敏 PNG 和静态 HTML。06:18:34 点击生成一次，06:21:55 两首候选已就绪。06:22:08 已进第一首编辑器，原音轨加载成功，改名框可用。提交新名字后等待 25,042 毫秒，06:22:33 报 QISHUI_EXPORT_RENAME_UNVERIFIED。此时尚未分轨或点击导出，第二首尚未处理，随后四项停止。

现场的只读名称层为 trackNameDisabledOverlay，截图只显示带省略号的目标名前缀。旧逻辑只寻找带“双击重命名”提示的名称控件。离线切换为现场结构后旧逻辑同样超时。能确定客户端漏认只读控件，现场资料不足以确认服务端持久化的完整后缀。

## 修复和原单操作

- 编辑器锁定唯一原音轨，兼容旧提示和新版名称层。提交后核对完整值。遇到截断，先读完整属性或只读框，必要时重新打开同轨读取，按 Esc 收起。编辑草稿、同前缀异名、另一轨显示目标名称及轨道被替换一律不能通过。导出弹窗另有歌名核对。
- 只读核对本次历史任务通过继续条件。原请求仍有第一首 A 检查点、原候选编号和同批两首原名。运行新版后，在任务中心打开该记录的「阶段明细」，在「提交音乐生成」点击「从原候选继续导出」。程序在原账号作品库按编号、批次、两首原名和就绪状态复核，确认唯一一对再按 A、B 导出归档。找不到符合条件的两首时，提示核对原候选并停止。其余四项保持停止，父任务保留原历史。
- 入口仅支持有第一首改名失败证据的经典模式番茄导出。已有导出或提交迹象、候选身份不明、检查点不符、存在其他执行时停止接续。重复点击和重启均受原请求的一次性状态约束。失败时沿用同一诊断编号关联 PNG 和静态 HTML，页面不可用时记录原因。

## 变更范围

- Main 与共享层：src/main/qishui-studio-page.ts、qishui-studio.ts、bootstrap.ts、browser-step-log.ts 和 src/shared/qishui.ts。
- Core：src/core/plan-qishui-studio.ts、plan-center/index.ts、plan-center-integration.ts、plan-center-reads.ts、publication-task-integration.ts。沿用已有计划阶段操作与检查点，无库表迁移。
- 界面：src/renderer/plan-execution-labels.ts、pages/PlanCenter.tsx、components/PublicationTaskProgress.tsx 和组件 QishuiStudioAutomation.tsx。
- 回归：tests 下 qishui-studio-page、qishui-classic-rename-resume、browser-step-log、plan-workflow-refactor、plan-center-history-ui、publication-scope-ui、qishui-ai-song-ui 的 .test.mjs 及 fixtures/publication-scope-ui.tsx。

## 验收和交付

隔离回放在相邻构建目录 miaoxiang-recover-0101-0948。旧控件回放复现，修后覆盖失焦、完整名称、截断、同前缀异名与换轨。模拟接续按原 A、B 依次导出归档，零次重新生成，身份不明时停下并核实两份诊断文件。编辑器、导出中断、原候选续接与步骤日志 157/157。合并当前工作区后再跑改名和续接重点 9/9。计划工作流与豆包 175/175，计划中心 38/38，无头界面 28/28。TypeScript 检查、Windows 共用 Main / preload / Core / renderer 隔离构建、浏览器构建产物服务冒烟通过。

生产库只读。原任务等待用户手动接续，官网实时候选可见性、平台实际改名和下载归档待验。现有后台进程保持运行。浏览器任务空闲后从托盘退出应用，重开同一 Start-Rainfall-Browser.bat 加载源码。Windows 原生窗口、安装包与热更新待另轮验收，桌面指针保持原版本。若需回退，停止后续步骤并在空闲时恢复上一验收构建，保留原检查点、已完成文件与任务记录，先核对两份导出回执。
