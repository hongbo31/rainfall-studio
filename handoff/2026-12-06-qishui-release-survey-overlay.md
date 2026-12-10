# 汽水详情推荐问卷遮挡发行入口

## 原因

北京时间 2026-12-06 02:50，「斌斌_汽水_睡眠」在《深潭引寐》生成后无法打开《深泉静息》的「发行全曲」。用户补充的完整官网 DOM 显示，右下角问卷使用 `.athena-survey-widget` 容器，关闭控件是 `.athena-widget-close-icon` 的 `div`，不是 `button`。上一版只遍历按钮元素，识别到问卷也无法关闭它，因此没有解决实际问题。

## 改动

- 在 `src/main/qishui-studio-page.ts` 匹配问卷提示文本和 `.athena-survey-widget`，并检查目标按钮点击中心的顶层命中是否落在问卷内部。
- 只有确认问卷挡住目标按钮且问卷右上角存在唯一 `.athena-widget-close-icon` 时才点击该 `div`。等待问卷隐藏后重新计算按钮可点击点，再按原歌曲标题校验继续发行。
- 在 `tests/qishui-studio-page.test.mjs` 用官网相同结构复现遮挡问卷，并验证无覆盖时保留问卷。

## 影响与验证

只影响汽水「我的资产」歌曲详情中打开「发行全曲」的流程，Web 预览与 Windows 客户端共用 Main 自动化逻辑。用户提供的 DOM 用于确认问卷文案和入口位置；没有操作真实账号、没有发起新的生成或发行。

- `tests/qishui-studio-page.test.mjs`：36 项通过，包含实际 Athena 问卷结构、先关闭后点击，以及不遮挡时保留问卷。
- `Start-Rainfall-Browser.bat -BuildOnly`：通过，产物位于 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-3c58c919`。
- 本环境无 `npm` 命令，改用仓库本地 `node_modules/.bin/tsc.cmd --noEmit`：通过。
- 未启动可见客户端或浏览器、未重启已运行客户端。当前既有客户端要由用户下次正常启动后才会加载新代码。未更新桌面入口，待正式验收。

## 回退

撤销本轮 `src/main/qishui-studio-page.ts`、`tests/qishui-studio-page.test.mjs` 的差异，并移除此交接文档及对应交接索引、项目台账条目。无需迁移或更改作品数据。
