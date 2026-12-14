# 谱乐活动轮播关闭场景

## 证据与原因

- 用户提供的第一份附件只有 `<head>` 标签、资源链接和页面脚本，没有 `<body>`，不能用来定位活动弹窗节点。
- 第二份完整 body 包含 `section[aria-label="创作指南与活动"]` 和其中唯一 `button[aria-label="关闭"]`。此活动区域没有 dialog、modal、overlay 角色或类名，因此既有弹窗候选扫描会漏掉该关闭控件。

## 修改

- E 盘 BAT 实际源码与 C 盘谱乐共享会话逻辑均精确增加活动 section 候选，诊断归类为公告。
- 仍要求目标在该 section 内为唯一显式关闭按钮，经过可见性、命中测试后发送指针事件并验证关闭；活动卡片链接、查看规则、登录按钮和生成按钮不参与此操作。
- E 盘 `src/main/pule-browser-page.ts` 在进入创建流程前调用统一弹窗关闭器，因此活动区关闭接在既有启动弹窗扫描顺序中；C 盘同步同一会话逻辑，保持 Windows 客户端路径兼容。

## 验证与限制

- E、C 两盘 TypeScript `tsc --noEmit` 均通过；E 盘 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过，代码指纹 `303d00527b4ea0115a736c9079f65deea7403741323efbabb1bf8a4dc31dc951`，私有快照 `source-32165346`。未重启浏览器或工作台，用户选择自行验收。
- 未在真实官网重现该活动区域；第一份 HTML 无 body 结构，无法确认是否另有独立活动 dialog。
- 未构建或更新 Windows 安装版、桌面入口或数据指针；未触碰作品数据。

## 回退

删除 E/C 盘 `pule-session.ts` 对 `section[aria-label="创作指南与活动"]` 的四处识别，再移除此交接文件中的记录即可。不要回退其它弹窗逻辑。
