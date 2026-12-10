# 汽水每日生成次数上限

## 现象与原因

用户提供的汽水官网 DOM 和截图显示，点击「生成歌曲」后，官网在 toast 中提示「今日生成次数已达上限， 明日0点左右重置」。旧流程只等待作品列表出现本次生成批次，未检查官网错误 toast，因而继续等待，最终报候选生成超时，限额原因没有返回工作坊。

## 改动

- 在 `src/main/qishui-studio-page.ts` 的候选等待循环检查汽水 toast 文案。命中每日限额后立即抛出 `QISHUI_GENERATION_DAILY_LIMIT`，终止当前轮次，不继续等待歌曲卡片。
- 在 `src/renderer/plan-execution-labels.ts` 将该错误码映射为官网原文「今日生成次数已达上限， 明日0点左右重置」，使计划中心/工作坊显示该提示。
- 在 `tests/qishui-studio-page.test.mjs` 模拟官网点击后返回限额提示，确认自动化立即失败退出且没有虚构新作品。

## 影响与验证

仅影响汽水生成歌曲后的限额错误识别，Web 预览和 Windows 客户端共用自动化逻辑。已调用生成按钮后才可识别服务端限额，无法阻止官网弹出自身提示，也不会自动重试或继续后续歌曲。

- `tests/qishui-studio-page.test.mjs`：37 项通过。
- `node_modules/.bin/tsc.cmd --noEmit`：通过。
- `Start-Rainfall-Browser.bat -BuildOnly`：通过，产物位于 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-94b9ccb1`。
- 未操作真实账号或提交真实生成请求；未启动、重启可见客户端或更新桌面入口。既有客户端下次正常启动后才会加载新版本。

## 回退

撤销本轮 `src/main/qishui-studio-page.ts`、`src/renderer/plan-execution-labels.ts` 和 `tests/qishui-studio-page.test.mjs` 的对应改动，并移除本交接文档及交接索引、项目台账条目。无需迁移数据。
