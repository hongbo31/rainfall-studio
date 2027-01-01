# 网易云音乐普通专辑上传回退

2026-12-29 按用户要求，将上一轮普通专辑功能回退到内部上传入口。上一轮实站验收止于账号登录检查，未上传作品。下方为已撤回功能的历史记录。

回退覆盖下列模板、表单、目录调度、主进程调用和专用测试。共享代码按功能块撤回。Core、共享校验及主进程启动文件已与专辑开发前的登录验收构建源码比对一致。保留账号密码配置、登录异常提示和独立窗口复用。未变更生产库、官网作品、运行中的服务和桌面入口。

类型检查及隔离构建通过。使用测试库分别通过浏览器版 HTTP 和 Windows 隐藏 Electron 进入账号管理与平台管理，核对「支持内部上传」及执行窗口的发布账号控件。未做可见客户端、官网签约或安装版验收。

恢复用的代码补丁保存在同级构建目录 `netease-rollback-check-tQoH9h/restore-netease-ordinary-album.patch`。在项目根目录用 `git apply --check -p1` 检查通过，确需恢复时可检查后用 `git apply -p1` 加上同一补丁路径。该目录遵循验收目录保留周期。

回退后运行 `tests/netease-password-login.test.mjs`、`tests/netease-platform-pages.test.mjs`、`tests/platform-management-ui.test.mjs`，11/11 通过。覆盖登录态复用、验证提示、网易云上传入口回落、网易天音页面及平台管理执行弹窗。

## 回退前记录

2026-12-29。用户要求从普通专辑直达页分批上传本地歌曲。工作树已有普通专辑处理和发布窗口，原 AI 声明只传是或否。本轮补齐 AI 工具的维护、主进程校验、逐首填写及回读。未提交的同目录其他业务变更应独立保留。

## 操作与范围

- 在账号管理选择网易云音乐账号，新增或编辑风格模板。专辑版本和歌曲版本单独选择。曲风选 1–2 个，情绪、场景分别可选至多 3 个。AI 作品要选择工具，其他需填名称。改选否时清空工具信息。旧模板缺少工具时需由本人补全。
- 在平台管理点网易云音乐的执行，选账号、风格模板和本机目录，先预检再开始上传。只读所选目录下的 MP3、WAV 和同名 TXT。纯音乐跳过歌词。每批最多 50 首。重名、已有未清草稿、官网收益页曲目不匹配都停止核对。
- 复用同名专辑，只有新建时才使用模板封面。缺封面时需在预检中授权调用默认图像模型，封面明确失败共尝试至多 3 次。逐首关联表单和歌词，等待滚动歌词识别、保存。活动在有可选项时随机选 1–6 个，已有选择时保留。站内笔记先用风格描述，失败后轮用本批可用歌词，无歌词时复用描述，总共最多 10 次。
- 到授权页核对所选授权类型后，逐份阅读、滚动、确认协议并点击签约授权由本人完成。验证码选否时在官网输入，选是时仅在官网协议已确认、类型匹配、输入框可用且为空时尝试 WebOTP，需浏览器、手机及短信支持。也可本人输入验证码回填。每批最多等 24 小时，请留着工作坊和官网窗口，直到收到成功回执。关闭窗口或超时先核对官网。等待期间可从发布进度打开窗口、核对回执或停止。
- 本地按账号、专辑和歌名摘要记录已确认成功的批次，预检时排除这些作品。缺少本地回执时，人工核对官网历史，避免重投已送审作品。

## 文件与检查

模板和界面涉及 `src/shared/netease-album.ts`、`src/shared/schemas.ts`、`src/core/index.ts`、`src/renderer/components/{LocalArtistCreator,NeteaseTemplates,NeteaseInternalPublisher,PublicationAutomationDialog}.tsx`、`src/renderer/pages/PlatformManagement.tsx`、`account-style.css` 和 `netease-album.css`。两端共用 `src/main/bootstrap.ts`、`browser-accounts.ts` 与 `src/main/netease/album-{materials,publisher,controls,selection,songs,page}.ts`。

类型检查、隔离构建通过。运行 `node --test tests/netease-album-page.test.mjs tests/netease-album-publisher.test.mjs tests/netease-album-ui.test.mjs` 共 16/16。覆盖旧模板、标签限额、内置与自定义工具延迟出现、乱序回填、复用和新建、失败重试、80 首拆成 50+30、停止、重复回执和验证码条件。依据上传、收益、授权三个页面片段重建 `tests/fixtures/netease-album-pages.mjs`，专辑选择弹窗、滚动歌词弹窗、AI 工具展开与成功页为模拟结构。

使用同级构建目录登记的 `netease-album-acceptance-FKW8u8` 构建，隐藏 Electron 与本地 HTTP 无头 Chromium 分别用隔离库进入账号管理，确认离线模式阻止发布接口。表单交互另用模拟通信验证。未在真实账号上传、使用付费图像模型、读取真实手机短信或签约。官网实际展开控件、提交回执、原生可见界面和安装包待验。正式数据、当前入口和回退包均保留。

回退时先停止正在进行的批次，核对官网草稿及提交历史。按上述文件撤回普通专辑入口和对应调用，保留已保存的模板、回执、封面和账号登录数据。共享文件按改动块回退，避免覆盖网易登录及其他并行变更。
