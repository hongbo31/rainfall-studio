# 谱乐任务窗口登录态验证修复

日期：2026-12-09

## 原因

任务自动化会把账号浏览器的 Cookie、IndexedDB、本地存储和选定谱乐页的 sessionStorage 复制到隔离任务窗口。快照采集逻辑在没有发现 signed_in 标签页时仍会退回第一张标签页，可能将未登录或状态不明的会话交给任务窗口。登录状态识别又要求可见账号控件恰好一个；响应式布局重复渲染控件时会落入“未验证”，并被登录弹窗作为未登录证据。任务窗口原先未在执行前验证复制后的会话。

## 改动

- src/main/pule-session.ts：允许重复账号控件；只要存在明确的已登录账号标记，就认定页面已登录。多个控件均明确为登录入口时才判未登录。
- src/main/task-music-windows.ts：快照必须从已确认登录的谱乐标签页采集；没有谱乐页、确认未登录和状态不明分别返回独立原因。新隔离窗口复制状态后先打开谱乐、清理启动弹窗、等待账号控件初始化并确认登录，验证通过才交给生成流程。
- TaskMusicWindows 保留 PULE_* 错误码，不再把它们包装成不透明的通用窗口启动错误。
- src/renderer/plan-execution-labels.ts：为缺页、源状态不明、未登录、会话恢复失败和任务页未验证增加可操作中文原因。

## 验证与限制

- node node_modules/typescript/bin/tsc --noEmit 通过。
- 未运行测试、桌面浏览器、真实账号或生成任务；未访问或修改生产账号数据。
- 当前 %LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json 缺失，因此修复只在源码中，尚未更新桌面客户端。

## 回退

回退 pule-session.ts 的多控件判定、task-music-windows.ts 的快照来源检查及隔离窗口会话预检、plan-execution-labels.ts 的新文案和 PROJECT-HANDOFF.md 本条；不要回退与本问题无关的弹窗清理和谱乐生成逻辑。
