# 咪咕官网音频入口识别

2026-12-03 20:56（北京时间），浏览器版日志 `migu-run-fd60304c-2901-405c-99b5-2c87fb5eba09.jsonl` 记录 `preparing` 已准备 10 首，随后在 `checking-login` 下返回 `MIGU_PORTAL_FAILED`，详情为「找不到咪咕音频列表」，`submitting` 为 `false`。该旧阶段同时涵盖登录和打开草稿页。按源码调用顺序，失败点位于「我上传的」页面标题识别之后、首个音频上传文件控件之前。本批已确认提交 0 首、已清理 0 个本地文件。

咪咕创作者平台公开脚本按账号等级渲染「音频」标签和批量音频草稿区，可能在账号信息加载前仅显示「视频」。旧执行日志未记录当时可见的标签，因此无法确认这次遇到的是加载延迟还是当前账号缺少音频入口。 [官网页面脚本](https://poke.migu.cn/static/index-42589ca7.js)

`src/main/migu/portal-page.ts` 将音频标签限定在可见的「我上传的」页面，最多等待 15 秒，复核账号身份，并复用已选中的音频标签。等待结束后，仅显示「视频」时返回 `MIGU_AUDIO_TAB_UNAVAILABLE`，无法唯一确认入口时返回 `MIGU_AUDIO_TAB_UNVERIFIED`。草稿分页、同名查重和逐首匹配继续由已有逻辑处理。

`src/main/migu/portal.ts` 分别记录 `checking-audio-drafts` 和 `checking-uploaded-audio`。`src/shared/migu.ts` 和 `src/renderer/components/MiguAutomation.tsx` 提供提示与「管理咪咕账号」入口，`src/main/migu/plan-directory-publisher.ts` 同步计划阶段。改动共用浏览器和 Windows 客户端实现，未涉及数据库迁移。官网始终只显示「视频」时，从账号管理打开对应账号，核对「作品管理 → 我上传的」是否有「音频」，以及该账号的音频发布权限。

`tests/fixtures/migu-portal.mjs` 和 `tests/migu-portal.test.mjs` 覆盖已选中、延迟出现和仅显示视频三种情况。咪咕无头 17 项、发布与计划及界面 32 项、TypeScript 检查均通过。后者使用同级构建目录的长路径作为 `TMP`／`TEMP`，避开原 Windows 临时目录短路径在计划测试中的路径校验失败。`Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过。真实账号的音频权限、真实投稿和 Windows 原生窗口尚未验收。

当前运行实例继续使用启动时的构建，退出后从同一 `Start-Rainfall-Browser.bat` 重新进入会加载新构建。需要回退时撤回本条记录涉及的代码变更并重新构建，同时保留执行日志、配置和本地材料。
