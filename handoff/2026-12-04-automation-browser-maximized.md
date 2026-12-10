# 自动化浏览器窗口打开时最大化

2026-12-04，北京时间。苏诺截图中的页面宽度较小，下载菜单与 WAV 弹窗发生重叠。账号浏览器原先使用 Chromium 保存的原生尺寸，另开的独立窗口也没有统一的最大化处理。后台 Chromium 原先没有明确指定页面宽高。

## 变化和范围

- `src/main/browser-window.ts` 为可见 Chromium 提供启动参数和原生最大化控制。自动化打开的首页、新窗口和弹窗按原生窗口状态最大化，手动打开既有工作页也会恢复到最大化。保留系统任务栏和浏览器工具栏。后台 Chromium 的页面尺寸为 1920×1080。
- `src/main/browser-accounts.ts` 将尺寸策略接入专属账号浏览器、直启制作及任务中心的隔离浏览器，并为 Suno 的 Windows 独立登录浏览器加上最大化启动参数。`src/main/task-music-windows.ts`、`src/main/suno-cn-browser-page.ts`、`src/main/fanqie/directory-page.ts` 和 `src/main/fanqie/catalog-session.ts` 覆盖任务页、苏诺续取页和番茄独立工作窗口。咪咕、谱乐沿用共用入口。
- `src/main/qishui-browser-window.ts` 保留汽水后台最小化，切回可见时最大化原窗口。用户自行打开或由系统接管的通用链接沿用浏览器自己的窗口设置。

## 验证与回退

- `tests/browser-window-layout.test.mjs` 验证首页、后续窗口、最小化保持和显式恢复。使用实际无头 Chromium 验证初始页及新增页均为 1920×1080。`tests/automation-browser-global-qishui.test.mjs` 在旧实现复现汽水只恢复普通尺寸，现已验证恢复并最大化。另核对番茄账号、音乐任务窗口和苏诺续取隔离的回归，合计 19 项通过。
- TypeScript、Windows 后台构建及原 BAT 隔离构建通过。BAT 副本的七个修改文件哈希与源码一致，Main、Core、preload、renderer 产物均已核对。浏览器版下次用原 BAT 启动时生效。构建与日志在同级 `rainfall-studio-build/browser-maximized-20261204/`。原生可见窗口及官网截图场景待验收。当前缺少 Windows 正式桌面验收指针，桌面入口保留。
- 回退时撤回本轮启动参数、视口设置和窗口尺寸处理，账号、执行记录及作品数据无需迁移。
