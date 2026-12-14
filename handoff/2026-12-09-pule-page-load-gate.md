# 谱乐页面完整加载门槛

日期：2026-12-09

## 原因

谱乐浏览器流程此前通过共享导航函数等待 `domcontentloaded` 后便开始处理弹窗、账号状态和创作控件。截图显示创作页被登录样式弹窗覆盖；用户进一步要求页面完整加载后刷新浏览器页面，再开始自动化。谱乐的 SPA 账号控件还会在主文档加载完成后继续初始化，因此仅依赖 DOMContentLoaded 不足以保证页面可操作。

## 改动

- `src/main/browser-navigation.ts`：仅谱乐平台导航等待 `load`；其它平台的导航策略不变。谱乐加载超时归一为 `PULE_PAGE_LOAD_TIMEOUT`。
- `src/main/pule-session.ts`：增加共享 `waitForPulePageLoad()`，等待浏览器 `load` 事件、`document.readyState === "complete"` 以及非空渲染文档；默认最多等待 60 秒，等待前后检查停止信号。
- `src/main/pule-browser-page.ts`：进入 `/create` 并确认首次加载完成后，通过当前标签页 `page.reload({ waitUntil: "load" })` 刷新一次；刷新后再次确认就绪，然后再清理弹窗、检查登录和创作控件。页面跳转到登录路径时不刷新登录页。
- `src/main/task-music-windows.ts`：采集已登录会话前、隔离任务页检查账号前先等待完整加载，再继续等待谱乐账号控件初始化并清理启动弹窗。
- `src/main/pule-browser-page.ts`：生成入口和回执读取在关闭弹窗、检查登录或检查歌曲列表前等待页面就绪。
- `src/main/pule-page-recovery.ts`：缓存绕过重新加载后同样先等待完整加载，再检查创作表单。
- `src/renderer/plan-execution-labels.ts`：超时显示具体原因，页面未加载完成时停止自动化，不继续点击控件或生成。

## 影响与验证

只改变谱乐页面的导航与启动门槛，其他平台沿用原有 DOMContentLoaded 流程。刷新仅作用于新打开的 `/create` GET 页面，发生在表单填充和生成之前；SPA 后续的账号控件和创作表单仍按原就绪条件等待。不使用 `networkidle`，避免遥测或长连接阻塞。仅静态核对改动和调用顺序，未运行测试、真实谱乐浏览器或歌曲生成；桌面验证指针缺失，尚未在已安装客户端验收。

## 回退

移除 `/create` 首次加载后的刷新和 `PULE_PAGE_REFRESH_FAILED` 展示文案；移除 `waitForPulePageLoad()` 及所有谱乐调用，将 `navigatePlatformPage()` 的等待条件恢复为统一的 `domcontentloaded`，并移除 `PULE_PAGE_LOAD_TIMEOUT` 展示文案及本说明、项目交接条目。保留现有账号控件、登录态及创作表单水合等待。
