# 全平台统一浏览器启动策略

日期：2026-12-08

## 改动原因

用户希望以后新增浏览器自动化平台时自动沿用谱乐 AI 的启动方式。原来谱乐 AI 任务使用隔离 Chromium 窗口：后台模式以 headless 启动，可见模式以最大化窗口启动；汽水任务仍借用账号持久化窗口并在启动后最小化，其他页面也各自拼接 Chromium 参数，容易产生闪现、抢焦点和平台行为不一致。

## 改动

- 新增 `src/main/automation-browser-launch.ts`，集中定义浏览器可执行文件选择、后台/可见启动参数、窗口大小、下载能力和可见窗口观察逻辑。
- `src/main/browser-accounts.ts` 的持久化账号浏览器与隔离自动化窗口共用同一套启动参数；平台自动化按配置中心的全局窗口模式启动。
- 汽水自动化任务改为复制账号浏览器的 cookies、origin 存储和可用的 sessionStorage 到隔离窗口，再按全局模式以后台 headless 或可见最大化方式运行。账号管理的专属登录窗口继续使用持久化资料并保持可见。
- 移除汽水后台 `--start-minimized` 的平台特例和自动化过程里的二次窗口切换。需要用户查看运行页时，显式打开一个可见的汽水工作窗口。
- 新增平台应调用共享 `launchAutomationBrowser(provider, storageState, mode)`，`mode` 使用 `AutomationBrowserMode`，不再自行决定 headless、最小化或最大化参数。

## 影响范围

覆盖谱乐 AI、苏诺任务、咪咕、豆包网页版、汽水自动化和使用统一账号浏览器启动器的其它平台。后台统一 headless；可见统一最大化并观察后续弹窗；手动账号登录仍可见且使用持久化资料。汽水任务的浏览器上下文由账号登录资料复制而来，登录源资料保持不变。

## 验证

- `node_modules/.bin/tsc.cmd --noEmit --pretty false`：通过。
- preview.24 隔离候选的更新器、歌词/豆包、汽水创作和浏览器窗口 13 文件定向回归 134/134 通过；新增无头集成用例核验汽水自动化隔离上下文、复用同模式任务页并保留账号窗口及其他标签。
- 未启动可见浏览器或客户端，也未进行真实账号登录/发布流程；汽水 cookies/sessionStorage 在官网实际环境中的恢复、可见窗口首次绘制及弹窗行为仍待真实账号验收。

## 回退

移除共享启动器并恢复 `browser-accounts.ts` 中原始启动参数；恢复汽水自动化对持久化账号上下文的调用。历史记录 `handoff/2026-12-08-qishui-window-start-mode.md` 记载的 `--start-minimized` 方案已被本交接 supersede，回退时不要与新策略并用。
