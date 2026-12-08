# 咪咕音频上传页和官网标签识别

2026-12-03 北京时间 21:20 至 21:22 的三次浏览器版执行均准备 10 首，完成 `checking-login` 后在 `checking-audio-drafts` 返回 `MIGU_AUDIO_TAB_UNVERIFIED`。日志未进入音频上传或提交阶段。对应诊断文件 ID 为 `fef533f0-ec68-47b3-a474-63c910e2acec`、`e73e026d-3a85-4af5-b921-34737b558362`、`b4fb19e9-540f-4dca-a657-f53a116cd795`。

咪咕官网草稿页输出带首尾空格的「音频（数量）」原始文本，而旧 Playwright `hasText` 正则要求首尾紧贴。用相同文案搭建的无头页面在旧实现下重现 `MIGU_AUDIO_TAB_UNVERIFIED`，修正边界空白后通过。官网自动化原来先访问「我上传的」以识别同名冲突，导致这三次还未打开「发布音频」页面就退出。 [咪咕草稿页脚本](https://poke.migu.cn/static/index-42589ca7.js)

`src/main/migu/portal-page.ts` 兼容音频标签首尾空白。`src/main/migu/portal.ts` 登录后先进入「发布作品 → 发布音频」，等待并核对该页面的批量控件，在发送文件前使用原有同名检查，之后逐首核对上传结果。目录可来自其他工具，官网缺少对应歌曲属于正常的预检查结果。已存在同名草稿时，预检查保留本地文件并阻止发送，避免后续按文件名附着歌词或封面时选到旧草稿。`src/main/migu/plan-directory-publisher.ts` 和 `src/renderer/components/MiguAutomation.tsx` 分别显示上传页、同名检查和上传后音频核对进度。手动及定时发布、浏览器和 Windows 客户端共用该流程，现有数据无需迁移。

`tests/fixtures/migu-portal.mjs` 和 `tests/migu-portal.test.mjs` 按官网空白文案验证上传页先打开、标签延迟渲染、无同名可继续及已有同名时不发送文件。17 项无头测试和 32 项发布、计划、界面回归通过，TypeScript 通过，原浏览器入口后台构建通过。正式账号的上传、投稿和可见 Windows 原生窗口尚未验收。

当前实例退出后重新运行同一个 `Start-Rainfall-Browser.bat` 即可加载新构建。回退时撤回本次列出的源码与夹具变更并重新构建，保留原账号设置、发布回执和本地资料。
