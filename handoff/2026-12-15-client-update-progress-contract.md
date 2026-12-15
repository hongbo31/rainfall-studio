# Windows 客户端更新进度长期约束

## 背景

用户要求客户端更新有可见进度条，显示每次更新的已下载流量，并将其设为以后所有客户端更新都必须保留的约束。截图来自浏览器预览，其运行方式不支持原生 Electron/Squirrel 客户端更新。已安装 Windows 客户端此前已有更新进度能力，本轮强化大文件流量显示并为后续安装包增加必跑回归门禁。

## 改动与影响

- `src/renderer/components/SoftwareUpdateSettings.tsx` 将下载量、总量和速度改为自适应 B、KB、MB、GB、TB 显示，避免数百 MB 更新以几十万 KB 展示。
- `tests/app-updater-ui.test.mjs` 覆盖差分更新与完整更新的进度、已下载/总量、百分比和速度显示，并保留停滞、超时、校验完成和浏览器预览不支持的断言。
- `Build-Latest.ps1` 在 `-Installer` 正式 Windows 安装包构建中使用随包 Chrome for Testing 运行 updater 和无头 UI 回归。测试失败会中止交付构建，临时环境变量在构建结束时恢复。
- `tests/windows-update-delta-build.test.mjs` 检查上述安装构建门禁仍然存在。
- `docs/release/desktop-delivery-policy.md` 记录完整包/差分包的长期体验约束。

## 验证

- 更新 UI 回归通过，覆盖约 2.3 MB 差分流量和 550 MB 完整包流量。
- 首次运行构建门禁测试时按预期失败，加入 `Build-Latest.ps1` 检查后通过。
- 三个更新器/构建测试文件共 19 项全部通过。
- `tsc --noEmit`、PowerShell 7 脚本解析和 `git diff --check` 均通过。

## 未验证事项

- 本轮未正式打包、发布或安装 Windows 客户端。
- 未打开可见客户端或浏览器，没有进行原生窗口验收。
- 浏览器预览仍会显示不支持客户端内更新，这是既有运行方式限制。

## 回退

若需回退，仅撤销本交接列出的更新器界面、安装构建门禁、相关测试与文档变更。不得覆盖同一检出中的其他未提交修改。移除构建门禁前应先提供等效的持续集成更新体验回归。
