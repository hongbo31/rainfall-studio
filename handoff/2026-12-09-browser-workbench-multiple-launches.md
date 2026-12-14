# BAT 重复启动打开多个工作台（2026-12-09）

## 原因

`Start-Rainfall-Browser.ps1` 每次启动 Electron 都附带 `--rainfall-browser-fresh`。这个参数绕过 Electron 单实例转发；第二个进程随后尝试取得同一数据根的独占工作区租约，被拒绝后退出。新浏览器页因此没有连接到正在持有工作区的主进程，显示“请使用启动文件重新打开浏览器工作台”。

主进程已有 `second-instance` 处理，可在同一工作区宿主中再次打开浏览器工作台。问题在于 BAT 启动器绕过了该机制。

## 改动

- `scripts/Start-Rainfall-Browser.ps1` 不再传 `--rainfall-browser-fresh`，重复 BAT 启动交给已运行的 Electron 宿主。
- `src/main/bootstrap.ts` 在宿主尚未取得工作区租约或完成 handler 注册时，暂存重复打开请求；启动完成后逐个打开，避免快速连续启动时事件被丢弃。
- 多个浏览器工作台共用一个 Electron 宿主及一个工作区租约，不会创建并发数据库写入者。

## 影响和验证

- 只影响浏览器工作台的重复启动入口和启动中的第二实例转发；单次启动、桌面窗口、数据格式和数据根不变。
- 已静态核对 BAT 参数、Electron 单实例锁、工作区租约和重复启动事件路径。
- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- PowerShell 7 Parser AST 检查 `scripts/Start-Rainfall-Browser.ps1`：通过。
- `git -c core.whitespace=cr-at-eol diff --check`：通过（Main 源文件使用 CRLF）。
- 按开发约定未启动可见客户端、浏览器或终端窗口，也未操作桌面，因此多标签行为尚未做原生可见验收；没有写入作品库或更新桌面入口。

## 回退

若需回退，只恢复 `Start-Rainfall-Browser.ps1` 启动参数中的 `--rainfall-browser-fresh`，并撤销 `bootstrap.ts` 的待处理请求计数与 `second-instance` 分支改动。不要清理运行快照、正式作品或数据目录。
