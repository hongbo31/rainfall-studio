# 苏诺之音可见 WAV 项未点击（2026-12-12）

## 现象和证据

- 09:41 的计划运行 `2ba343c9-8a25-42fc-a8a4-ac84cdf166f8` 报 `SUNO_CN_WAV_MENU_UNAVAILABLE`。诊断 `7bbf71b6-cf99-4b34-8396-a8ef10bab0b3` 记录 A 版、菜单重试 3 次、WAV 准备请求 0、最后阶段 `menu-opened`；没有 `action-found` 或点击记录。
- 持久化的歌曲身份将 A 映射为“纸页浮雾”，B 为“盒中慢眠”。失败截图中“纸页浮雾”位于第二行，第二行“更多”及其“下载 WAV”菜单项可见。因此这次打开第二行是按歌曲身份执行，不能以屏幕行号判断为点错歌曲。
- 用户提供的稍后页面 HTML 中，菜单项有 `role="menuitem"`、可访问名称“下载 WAV”，内部也有精确文字 `span`。静态 HTML 用 Playwright 查询两者均命中 1 个。该 HTML 与失败瞬间并非同一时刻，不能据此断定失败瞬间是哪一个条件返回了 0。旧日志阶段较粗，`menu-opened` 之后仍可能卡在展开状态复核或定位计数。

## 改动

- `src/main/suno-cn-browser-page.ts`：在已展开的菜单内优先点击可访问的“下载 WAV”菜单项；该项不唯一时再用精确 `span` XPath。若菜单已可见但按钮的 `aria-expanded` 尚未更新，且没有其他歌曲处于展开状态，也继续处理当前菜单。保留歌曲身份和菜单范围核对，不会点菜单外的同名文字。E 盘另记录 `open-check-failed`、`action-search` / `action-missing`，下次失败可区分展开复核、动作查找和点击。
- `src/shared/automation-browser.ts`：E 盘接受新的细分菜单诊断阶段。
- `tests/fixtures/suno-cn-browser.html`：嵌套菜单场景加入视觉文字相同、但标签前后存在空格的情况。旧精确 XPath 对此命中 0，菜单项可访问定位命中 1；另加菜单可见但展开属性延迟的场景。回归同时断言双首均下载归档。
- 同步修改 C 检出和 E 盘浏览器预览源码；两者共享 Main 流程，Windows 客户端复用该逻辑。

## 验证和边界

- C/E 各 12 项苏诺菜单相关无头测试通过；两端 `tsc --noEmit` 通过。E 盘 `Start-Rainfall-Browser.ps1 -BuildOnly` 成功，最终候选快照为 `source-b37c7eee`，编译产物包含新定位与诊断阶段。
- 现有客户端仍运行 `source-d0043b7d`。未重启客户端、未提交新歌曲、未消耗积分；正式账号下两首真实 WAV 下载和归档尚待用户用新版验收。失败现场没有保存单次定位计数，当前不能把精确原因断言成文字空格、菜单样式或展开状态之一。
- 若候选回归，可仅回退本轮 `src/main/suno-cn-browser-page.ts` 的菜单定位和 E 盘诊断枚举，保留歌曲库、账号数据与原有运行包；检查新诊断的 `menuStage` 后再处理下一处失败条件。
