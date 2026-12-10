# 汽水自动化通过 Playwright 操作网页（2026-12-10）

## 原因

用户要求汽水的所有操作都直接通过 Playwright 向网页发送点击，以免浏览器窗口被其他桌面窗口遮挡时，屏幕坐标点击落到遮挡窗口上。

## 改动

- 审查汽水创作台、生成、候选选择、工程导出、发行设置、候选发行和发布提交路径。
- 在 `src/main/qishui-studio-page.ts` 将基于屏幕坐标的 `page.mouse.click` / `page.mouse.move` 改为 Playwright locator 的 `click` / `hover`，需要安全点击位置的控件使用 locator 内相对位置。
- 汽水发布工作流 `src/main/qishui-flow.ts` 已使用 Playwright 页面 locator 点击，无需改动。
- 输入、下拉选项和作者选择继续通过 Playwright locator 的 `fill`、`selectOption`、`check` 或 `click` 完成。
- 页面内仍执行控件唯一性、启用状态、视觉稳定、DOM 命中和操作后状态确认；Playwright 页面目标不受 Sandboxie 等其他桌面窗口覆盖浏览器窗口的影响。
- 不关闭或操纵浏览器之外的 Windows 窗口、Sandboxie 弹窗或第三方清理软件弹窗。

## 影响范围

汽水网页自动化中的网页交互统一使用 Playwright 页面目标。非汽水平台未改动。该执行器属于 BAT 浏览器源码；C 盘 Windows 客户端检出没有此汽水创作台执行器，本轮未移植或打包客户端。

## 验证

- 静态搜索确认 `src/main/qishui-studio-page.ts`、`qishui-flow.ts`、`qishui-studio.ts`、`qishui-session.ts`、`qishui-browser-window.ts` 不含原生坐标鼠标操作。
- 未运行测试、类型检查、浏览器、真实账号操作或歌曲生成；未进行桌面原生弹窗验收。

## 回退

如需回退，只恢复 `src/main/qishui-studio-page.ts` 本轮将坐标鼠标调用替换为 locator 操作的变更，并移除此说明和项目交接中的对应条目。无需迁移或恢复用户数据。
