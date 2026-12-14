# 苏诺之音 WAV 菜单按弹层识别（2026-12-12）

## 原因

11:14 的失败发生在 A 版下载。截图显示“下载 WAV”，诊断 `58e7106f-8cdc-4528-a49e-087d2235ebd0` 记录到 `menu-opened`，重试 3 次，WAV 准备请求为 0。当时运行的 `source-79df3666` 根据旧列表类名判断菜单版本，先等“下载导出”。实际新版弹层的标题是“下载与分享”。用用户提供的页面 HTML 回放当时的执行器，复现了悬停旧标题超时和相同的失败码。当时的快照里 WAV 精确 XPath 命中 1 个。

## 改动

- C/E 的 `src/main/suno-cn-browser-page.ts` 分别识别歌曲列表与展开的菜单。新版弹层在当前菜单内定位并点击 WAV 或改名项，兼容菜单项名称与精确 WAV span。必要时滚动当前菜单。仅在可见菜单提供旧式子菜单入口时走悬停流程。
- E 的 `src/shared/automation-browser.ts` 记录 `legacy-submenu` 阶段，便于区分等待旧子菜单和查找 WAV。
- C/E 的 `tests/fixtures/suno-cn-browser.html` 和 `tests/suno-cn-browser.test.mjs` 增加混合布局场景。保留旧列表类名、新版弹层和菜单外的同名项，检查两首歌各自的 WAV 和归档结果，也检查整个过程只加载一次页面。

## 验证与交付

- 新增用例在改动前于 C/E 均复现 `SUNO_CN_WAV_MENU_UNAVAILABLE`。改动后 C 的苏诺套件 57/57，E 的苏诺套件 82/82。两边默认测试各 3/3，TypeScript 检查通过。
- 用新版执行器和用户提供的旧页面 HTML 离线回放接续路径。按保存的歌曲身份先点“纸页浮雾”，再点“盒中慢眠”。两个不同的模拟 WAV 分别交给 A 和 B，页面只加载一次。这项验证覆盖本地流程，真实官网的 WAV 转换及下载待验。
- E 盘通过 `Start-Rainfall-Browser.ps1 -BuildOnly` 构建 `source-92b6b5fd`。浏览器预览和 Windows 客户端使用相同 Main 逻辑。原入口重新启动后会加载修复，原生窗口与正式桌面入口按交付流程验收。
- 源码回退时按本记录撤销菜单分流、诊断枚举和对应夹具改动。运行版本回退使用上一份可用快照和原数据根。
