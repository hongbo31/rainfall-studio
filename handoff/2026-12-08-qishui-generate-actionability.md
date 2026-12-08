# 汽水生成按钮安全点击稳定性

日期：2026-12-08

## 原因

生产执行“茶山等归人”在汽水生成前报 `QISHUI_GENERATE_BUTTON_NOT_ACTIONABLE`。生产日志中同类错误至少出现两次；失败截图显示生成按钮可见，未见明显遮挡。现有逻辑先用 DOM 坐标命中测试筛选按钮内点位，再调用 Playwright `click({ trial: true })`。两种检查的判定时机不同，悬停样式、动画或页面重排会造成 DOM 检查通过而 Playwright 的可操作性/稳定性检查超时。该步骤在派发和正式点击之前，故此失败没有提交生成。原失败日志未保留 Playwright 超时诊断文本，无法从历史记录确定具体是哪一种页面变化。

## 修改

- `src/main/qishui-studio-page.ts`：命中安全点后先移动鼠标悬停，后续轮询重新测量；要求按钮边界连续两次稳定后才运行 Playwright 安全试点。试点超时仍清空坐标并重新检测，不使用 force click，不在试点失败时派发或点击。
- `src/shared/qishui.ts`：错误说明为按钮可见但页面变化期间未通过安全检查，并提示查看截图。

## 影响与验证

- 仅改变汽水生成按钮点击前的稳定性判定。通过后仍执行既有提交确认流程；浏览器与 Windows 客户端共用 Main 实现。
- `node_modules/.bin/tsc.cmd --noEmit --pretty false` 通过。
- 未运行测试套件、未启动浏览器/客户端、未生成或重放歌曲、未访问或修改生产数据库。未做官网实时验收；需在下次用户正常运行时观察该页面是否可通过安全试点。
- `pnpm run typecheck` 因 pnpm 检查到仓库策略禁止的依赖构建脚本而尝试 install 并退出；直接调用已安装的 TypeScript 编译器完成检查并通过。

## 回退

如官网结构变化导致新逻辑持续不能通过安全试点，可回退本轮 `src/main/qishui-studio-page.ts` 的悬停与稳定边界门控，以及 `src/shared/qishui.ts` 的错误文案；保留“试点失败不得正式提交”的既有安全边界。
