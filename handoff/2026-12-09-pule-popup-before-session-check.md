# 谱乐启动弹窗与登录态检查顺序

日期：2026-12-09

## 原因

页面 DOM 中 HappyWan 公告由 `role="dialog"` 暴露，关闭按钮为 `aria-label="关闭"`。登录样式的“继续你的音乐创作”对话框也会叠在公告上方；旧流程仅在已判定为已登录后才关闭它，因此遮住账号状态时可能把已登录页面误当成未登录。另一个回执读取路径直接检查登录态，没有调用推广弹窗清理逻辑。

## 改动

- 将谱乐已知启动弹窗的识别、顶层排序、关闭和重新扫描集中到 `src/main/pule-session.ts`。
- `runPuleBrowser()` 在首轮登录态检查前清理已知遮挡弹窗；若确认需要登录，之后保留交互登录对话框供用户操作。
- `readPuleBrowserReceipt()` 也先清理弹窗，再读取账号状态；此入口只读回执，不会提交生成或触发计费。
- 只关闭命中文案/标题的白名单对话框，用户协议、其他未知对话框不会被自动关闭。

## 验证与影响

目标 DOM 静态确认 HappyWan 对话框和关闭按钮名称。仓库本地 TypeScript 编译器 `tsc --noEmit` 通过；未运行测试、浏览器、构建或真实账号流程。变更只涉及 C 盘当前 Rainfall Studio 检出中的谱乐主进程流程；未读取或修改正式数据、桌面入口、账号状态或 E 盘检出。

## 回退

回退 `src/main/pule-session.ts` 中 `dismissPuleStartupPopups()` 及 `src/main/pule-browser-page.ts` 对该 helper 的调用，并移除本说明和 `PROJECT-HANDOFF.md` 顶部条目。若官网更换弹窗文案或关闭按钮，先用新的 DOM 更新白名单，再继续自动登录态检查。
