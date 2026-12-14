# 谱乐自动化登录快照竞态

日期：2026-12-09

## 原因

任务自动化会从已保存的账号浏览器配置复制 cookies、IndexedDB 和 `sessionStorage` 到隔离任务窗口。非活动账号配置路径先导航到谱乐首页，旧实现只等待 `DOMContentLoaded`，随后立即采集；页面侧栏/登录状态由客户端脚本恢复，可能尚未渲染，导致快照缺少页面会话状态，隔离窗口因此显示“继续你的音乐创作”登录框。附件 DOM 的登录账号控件为 `aside button[aria-haspopup="dialog"][aria-label$="更多"]`，说明账号状态应等该控件出现后再判断。

## 改动

`src/main/task-music-windows.ts` 的 `capturePuleTaskLogin()` 现在等待账号控件或明确登录路由完成初始化，按白名单关闭已知谱乐启动弹窗，然后读取账号状态、`sessionStorage` 与 storage state。若页面超过 12 秒仍未就绪，会停止并显示可读原因，不再把不完整快照交给隔离任务窗口。该原因在任务执行详情中有中文说明。真实未登录时仍保留登录态识别，不会伪造或写入认证数据。

## 验证与影响

仓库本地 `tsc --noEmit` 通过，`git diff --check` 通过。未运行测试、任务中心、真实浏览器或账号操作。当前文档要求的 `verified-desktop.json` 不存在，未能确认桌面在用版本或实际“素素_谱乐每日任务”记录；因此未打包、安装或执行该任务，也未更新桌面指针、配置和正式数据。

## 回退

回退 `capturePuleTaskLogin()` 中等待账号控件与调用 `dismissPuleStartupPopups()` 的逻辑，并删除本说明和 `PROJECT-HANDOFF.md` 顶部条目。若谱乐页面更改账号控件结构，应先更新就绪条件，再扩大等待范围。
