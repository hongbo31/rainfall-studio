# 苏诺之音下载完成保护

## 原因

自动化的正常成功路径会等待 Playwright `Download.saveAs` 完成，再归档并关闭浏览器。此前 WAV 校验只检查 RIFF/WAVE 头和大于 44 字节，未核对容器声明长度及 `fmt `/`data` 音频块；服务端或传输返回截断 WAV 时可能被误判为完整。下载失败会沿任务窗口异常收尾立即关闭窗口，不便保留现场。直接苏诺下载的落盘等待上限为 5 分钟。

用户截图可见一首时长约 3:33 的作品对应约 2,740 KB WAV，且多个文件大小相同，这值得检查，但仅凭截图不能确认截断。当前执行环境访问不到附件所指的 G: 盘原文件，所以未读取该 WAV 的 RIFF 声明长度或实际数据块。

## 修改

- `src/main/pule-browser.ts`：RIFF、RF64、BW64 文件核对声明容器长度、数据块边界、格式块和非空音频块；头部声明比落盘文件长时返回 `PULE_WAV_INCOMPLETE`。直接苏诺 WAV 落盘上限改为 10 分钟。苏诺下载进入传输后若保存或完整性校验失败，保留浏览器窗口；成功保存并记录 WAV 后不因后续封面/歌词失败而误判音频仍在下载。
- `src/main/pule-wav-transfer.ts`：浏览器内联 WAV 读取 Content-Length，并核对读取字节数与声明一致。
- `src/main/plan-pule.ts`、`src/main/task-music-windows.ts`、`src/main/browser-accounts.ts`、`src/main/bootstrap.ts`：计划型苏诺 WAV 阶段出错时保留任务窗口；成功校验 WAV 后按原流程完成归档并关闭。主动停止/工作区取消仍通过 abort 取消并关闭。
- `src/renderer/components/PuleBrowserGeneration.tsx`、`src/renderer/plan-execution-labels.ts`：展示 WAV 长度不完整与格式无效的具体提示。

## 影响与验证

- 完整下载仍由 `Download.saveAs` 完成事件、WAV 容器边界校验和归档完成共同决定；成功前不会提前关闭苏诺任务窗口。
- 截断/无有效音频块时不会作为成功素材归档，并保留苏诺窗口供核对。
- 静态审阅下载、校验、归档和关窗的 await 顺序。未运行测试、TypeScript 检查、构建、真实网站下载或 Windows 原生验收；用户附件文件当前不可读，所以尚不能确定第 29 次显示的 2,740 KB WAV 是否 RIFF 长度不符，也不能确认服务端是否生成了本身时长较短但结构有效的文件。
- 需要后续用一份真实完整 WAV 和一份人为截断 WAV 验证解析边界，并在隔离账号验收成功关窗及下载失败保窗行为；正式桌面入口未更新。

## 回退

只回退本记录列出的下载校验、窗口保留与提示改动，并删除本文件及 `handoff/PROJECT-HANDOFF.md` 中对应条目；保留这些文件中原有的其他修改。主动停止仍会关闭窗口。
