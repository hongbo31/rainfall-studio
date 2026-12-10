# 豆包网页版作词中断错误诊断

日期：2026-12-08

## 分析

只读检查本地生产库发现两条最近的豆包人工调试作词记录都在 `generate` 阶段失败，没有草稿、评分或结果。错误码为 `DOUBAO_REPLY_INTERRUPTED`，记录没有保存触发位置或浏览器原始异常，因此无法断定历史这两次是豆包平台停止回复、专属页状态变化，还是 Playwright 等待失败。

代码审查发现一个确定的分类缺陷：Main 在向 Core 领取 turnId 后才调用 `chat.send`；当时并未证明输入已送达豆包。runner 却把此后所有非 `DOUBAO_*` 的普通浏览器异常统一映射成“网页对话已中断”。这使页面加载、locator 等待、导航或其他自动化异常看起来像豆包服务中断，掩盖真正故障。Core 在应用重启时也将“已有 turnId 的待处理任务”安全停止并记录同一中断码；这是防止重复提交的保护。

## 修复

- `src/main/doubao-lyric-runner.ts`：turnId 只代表本地领取了工作轮次；未分类浏览器超时改记为 `DOUBAO_BROWSER_ACTION_TIMEOUT`，其他未分类浏览器异常改记为 `DOUBAO_BROWSER_ACTION_FAILED`。由页面状态检查显式抛出的豆包错误码保持原样。
- `src/shared/doubao-lyrics.ts`：新增明确的等待超时/浏览器操作错误提示；真正的本轮中断提示要求先核对原对话及是否已有回复，避免重复送达。

## 影响与验证

- 不自动重发任何提示词，不改变作词提示内容、阶段或豆包页面操作；保留重启后停止未决轮次以防重复提交的保护。
- 只读访问 `E:\WYX\wyx\rainfall-studio-browser-dev\data\production\library.sqlite`。未读取/输出账号凭据或提示词正文，未修改数据库。
- 全量 TypeScript 检查通过。未运行测试、未启动可见窗口/客户端、未向豆包提交请求。历史两条记录没有足够细的原始异常，无法事后还原其具体触发位置；新代码会从后续失败开始区分异常类别。
- 桌面已验收指针文件缺失；本轮针对由 `Start-Rainfall-Browser.bat` 启动的 E 盘浏览器源码，未更改桌面入口或安装客户端。

## 回退

回退 runner 的新错误分类和 shared reason labels 即可恢复旧有泛化提示；Core 重启后的待决任务保护保持不变。
