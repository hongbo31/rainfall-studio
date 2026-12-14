# 苏诺之音当前页面控件适配（2026-12-11）

## 原因与证据

2026-12-10 的两条苏诺计划在提交生成后报 `SUNO_CN_RESULT_UNCLEAR`；其中一张失败截图显示「Deep Guqin Plucks」两首作品已生成。源码要求新作品行内存在旧版 `.icon-more` 或 `aria-label="更多操作"` 才承认生成完成。当前苏诺页面脚本的更多按钮为 `button[data-testid="work-more-btn"].work-more-trigger-btn`，菜单为 `[data-testid="more-menu-mega"]`，并含「编辑管理」「下载导出」分区。因此作品存在却被旧按钮选择器排除，生成阶段无法进入改名和 WAV 下载。

## 改动

- `src/main/suno-cn-browser-page.ts`：在原有选择器上补充当前更多按钮，弹出菜单识别补充当前 mega 菜单。作品身份、原 WAV 下载、重试和归档逻辑保持既有流程。
- `tests/fixtures/suno-cn-browser.html`：补充当前按钮、菜单结构及直接触发浏览器下载的场景。
- `tests/suno-cn-browser.test.mjs`：当前界面双首生成、B 版改名、A/B WAV 下载、封面与归档流程加入回归；校正纯音乐伴随文本、风格规范化、WAV 转换失败重试的旧断言。
- `docs/project/board.md`、`handoff/PROJECT-HANDOFF.md`：记录状态与验收边界。

## 影响与验证

平台管理与计划中心共享同一 Main 页面自动化；Windows 客户端和浏览器预览均调用该逻辑，无需分别维护选择器。针对当前页面场景的无头完整流程与转换失败重试已通过；完整苏诺套件 43/43 通过，`node node_modules/typescript/bin/tsc --noEmit` 与目标文件 `git diff --check` 通过。`Start-Rainfall-Browser.ps1 -BuildOnly` 构建通过，缓存指纹 `a0efa49c`，修复版快照 `source-2b58f612` 位于 E 盘现有 browser-dev 工作区；未切换其正在运行的旧快照。平台管理的「打开 苏诺之音 页面」已在当前工作台打开官网账号窗口，页面显示 4810 积分、两首已完成的「Guqin at Dusk」及每条作品的「更多」按钮；该运行中工作台仍是旧代码，不能用其证明修复后的真实生成流程。

## 未验证与后续

尚未在正式账号上提交新的收费生成，亦未替换运行中的客户端或桌面入口。用户已明确选择「暂不重启，我自己验收」，因此本轮未使用先前授权的 10 积分。真实页面仍需由用户在修复版启动后核对创作结果、改名、两首 WAV 文件与封面落盘。现有工作台仍使用旧快照，不能据其判断修复结果；不得重提已生成的旧歌曲。当前 E 盘源码与本检出有大量其它差异，E 盘原有 BAT 直接重启不会自动包含本轮 C 检出的选择器改动；自验应使用本检出的启动脚本并显式指定已构建的 E 盘 browser-dev 工作区及原数据根，或待后续逐项合并源码后再从 E 盘入口启动。

另运行 `tests/platform-management-ui.test.mjs` 时发现既有页面卡片数断言仍期待 16，当前 UI 实际 17；暂改断言后又遇到番茄目录上传按钮名称断言失配。该测试未通过，与本轮苏诺页面选择器无直接关联，本轮未保留对其断言的修改。

曾为只读探测创建 `C:\Users\Administrator\.codex\worktrees\c44d\rainfall-studio-build\suno-profile-probe-20261211` 的隔离 Chrome profile 副本；未用其登录或提交。自动审批两次拒绝清理命令（均因策略阻止，未执行），该副本仍在，后续应在允许的清理流程中删除；不要触碰 E 盘正式账号 profile。

## 回退

只撤销本轮 `moreSelector` 和 `openMenus` 的新增选择器及 `current-ui` 测试场景；不要重置工作树中的其他改动、账号数据或已生成歌曲。
