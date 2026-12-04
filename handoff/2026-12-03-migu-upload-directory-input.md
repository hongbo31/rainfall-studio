# 咪咕上传目录支持粘贴路径

用户再次报告系统选择器不可见，要求用输入框粘贴目录。`src/renderer/components/MiguAutomation.tsx` 现把默认目录显示在可编辑输入框。更改路径会清空当前预览和发布确认，点击「扫描上传目录」后才读取材料。

`src/shared/migu.ts` 和 `src/main/bootstrap.ts` 在咪咕预览及发布入口接受可选目录，并移除旧的咪咕目录选择器。`src/main/migu/publication.ts` 规范化复制的路径，核对账号、模板及实际本机目录。相对、UNC、设备、非目录、符号链接和应用数据目录继续受范围检查。默认模板目录仍按 A/B 子目录扫描，手填自选目录则直接扫描该目录。目录及本批文件参与发布校验，同一账号、模板的另一条预览不会替换这次发布的路径。输入保留在当前面板，重开面板会显示默认配置。

`tests/migu-renderer-ui.test.mjs` 和 `tests/migu-publication.test.mjs` 新用例分别复现没有输入框以及旧入口拒绝目录字段。修复后共 18 项通过，覆盖粘贴带双引号的路径、预览作废、目录范围校验、默认 A/B、同一预览绑定实际发布及其他目录文件保留。TypeScript 检查通过，`Start-Rainfall-Browser.ps1 -BuildOnly` 完成 Main、preload、Core 和 Renderer 构建并缓存。未重启现有实例、未操作真实咪咕账号或更新已安装桌面入口。浏览器入口与桌面客户端共用页面与本地处理逻辑。

回退时撤销本记录列出的源文件与测试中的对应改动，并移除索引条目。无需迁移数据。浏览器入口原文件名 `Start-Rainfall-Browser.bat` 可继续使用。
