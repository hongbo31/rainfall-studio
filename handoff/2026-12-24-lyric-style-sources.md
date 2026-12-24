# 提示词管理作词风格与模板来源（2026-12-24）

按确认的首版范围，将分析 ZIP 放在「配置中心 → 提示词管理 → 风格模块」。原提示词归入同页的「自定义提示词」，沿用原 ID、正文、版本及蓝本设置。附件保持在原位置，工程和发布包不内置该资料。

- `src/core/lyric-styles.ts`、`src/shared/lyric-styles.ts`、`src/shared/schemas.ts`、`src/core/studio.ts` 提供本地分片导入、搜索和预览。支持 UTF-8 与旧中文编码条目，只处理配对的歌词分析、音乐描述及汇总元数据。作词要求由固定的叙事、结构和语言规则组成。原歌词、原 Hook、分析正文及缓存不进入作词请求。汇总缺项或同名不唯一时保留原参考并在预览提示核对。重复导入合并稳定 ID，失败保留既有风格。
- `src/renderer/components/PromptLibrary.tsx`、`LyricStyleLibrary.tsx`、`LyricStyleSourceSelect.tsx` 提供导入、曲风／年龄／情绪筛选、参考歌曲搜索和来源单选。平台管理的豆包手动作词可预览并编辑本次补充要求，旧引擎继续生效。网易天音把选中的作词规则追加到现有文案并校验 3,000 字符。`DoubaoLyricAutomation.tsx`、`TianyinLyricAutomation.tsx`、`src/shared/doubao-lyrics.ts`、`src/core/doubao-lyrics.ts` 实现表单和手动执行。浏览、导入和填入均不提交生成。
- `LocalArtistCreator.tsx`、`MiguTemplates.tsx`、`QishuiStudioSettings.tsx` 接入同一个双来源单选和风格下拉框。旧模板在读取时自动归为自定义提示词，保留原关联和版本，不要求用户逐条重选。`src/core/account-local-artists.ts`、`src/core/migu-templates.ts`、`src/core/qishui-studio.ts` 校验来源互斥和风格存在。咪咕、汽水新关联单独保存，旧模板记录保持可读。对从自定义提示词切换的模板，旧客户端回退时仍能读到原提示词；新增且仅关联风格的模板在旧客户端仍需另选提示词。`src/shared/migu.ts`、`src/shared/qishui.ts` 同步类型。计划兼容检查只处理自定义提示词为空的情况，风格模块未接入计划中心。

原 ZIP 隔离导入 **1,349 组分析、53 个风格与年龄组合分类**。`tests/lyric-styles.test.mjs` 覆盖原包、损坏 ZIP、旧模板读取及切换、提示词来源互斥、实际配置页和豆包／天音表单，4/4 通过。账号编辑器回归 11/11，提示词与既有流程回归 19/19，TypeScript 和共享 Windows／浏览器构建通过。无头验收记录的生成请求为 0。[隔离日志](E:/WYX/wyx/rainfall-studio-build/lyric-style-sources-20261224-001106)

生产资料库、现用客户端及桌面入口未更新，未操作真实官网或进行 Windows 原生窗口验收。回退时按上述文件范围撤回本轮差异。新版设置项可保留，旧代码直接读取原模板记录。
