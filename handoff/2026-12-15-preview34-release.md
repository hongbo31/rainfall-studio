# Windows preview.34 发布记录

## 发布内容

以 GitHub Latest `v0.12.0-preview.33` 为更新基线，发布本地最新源码 `0.12.0-preview.34`。源码包含本地提交 `0934c91f6e309d485fa42c48722ab97fdaef4747` 的苏诺原 WAV 恢复、下载诊断、妙响工程清理调整，以及修复的苏诺测试夹具。

- 苏诺下载原 WAV 时若浏览器操作中断或重试弹窗被拦，在同账号浏览器上下文打开新标签并恢复会话，按已登记作品身份接续缺失的 A/B WAV，不重新生成歌曲。新增重试页、菜单和传输阶段日志，并显示具体失败版本。
- 妙响工程清理根据官网工程列表条目和项目 ID 定位「新项目」及「未命名工程」，逐项确认并核对删除结果，保留已有发行链接保护的工程，并处理列表加载期间新增的项目。
- 计划执行详情展示苏诺原 WAV 浏览器步骤，方便诊断操作停滞阶段。
- 更新源提供 preview.33 → preview.34 差分包和完整更新包。客户端可通过「配置中心 → 客户端更新 → 检查更新」获取新版。

## 文件与影响

- `package.json`、`package-lock.json`：升至 `0.12.0-preview.34`。
- `.github/workflows/publish-preview34.yml`：基于公开 preview.33 更新包构建、核验并发布安装包及更新资产。
- `src/main/suno-cn-browser-page.ts`、`src/main/plan-pule.ts`、`src/main/qishui-studio-page.ts`、`src/renderer/pages/PlanCenter.tsx`、`src/renderer/plan-execution-labels.ts`：下载恢复、工程清理及步骤诊断。
- `tests/suno-cn-browser.test.mjs`：修复既有页面测试循环引用未定义变量。

浏览器预览和 Windows 客户端共用本次 Main 源码。未迁移作品或账号数据，也未改动本机桌面入口或数据根。

## 构建、发布与验证

TypeScript、苏诺原 WAV 恢复 18 项测试及妙响工程清理 2 项测试通过。全量 `tests/plan-workflow-refactor.test.mjs` 有 33 项失败，未据此声称全套回归通过；详细错误和本次构建、Release 资产校验结果在打包发布后补录。未在可见客户端实际点击检查更新，真实官网写入未执行。

## 回退

保留 preview.33 和当前桌面入口。若 preview.34 更新或执行异常，可暂停使用新版本并回退至已验证的 preview.33；代码修复另发新版本，不改写已发布资产。
