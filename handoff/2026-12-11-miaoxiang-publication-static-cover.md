# 妙响导出到咪咕、番茄的静态封面配置（2026-12-11）

## 原因与范围

妙响导出到咪咕、番茄时原流程总依赖图像 API 生成封面。账号管理现可在咪咕发布模板、番茄艺人配置中选择“是否生成封面”。选“否”时上传与“封面分辨率”精确一致的静态正方形图片；选“是”时沿用既有图像生成。旧配置缺少该字段时按“是”处理。

## 实现

- `src/shared/migu.ts`、`src/core/migu-templates.ts`：咪咕模板增加 `generateCover` 与 `coverAssetId`，新字段写入独立设置记录，保持旧模板记录兼容。禁用生成时校验封面资产和分辨率。
- `src/shared/schemas.ts`、`src/renderer/components/LocalArtistCreator.tsx`：番茄艺人默认配置增加同样字段；在账号管理选择静态封面，保存前校验是否上传。没有配置该字段的旧艺人继续生成封面。
- `src/shared/publication-cover.ts`、`src/core/publication-cover.ts`、`src/core/studio.ts`、`src/renderer/components/PublicationCoverPicker.tsx`：浏览器和 Windows 客户端共用文件选择与分块 RPC。Core 校验图片为静态 PNG/JPEG/WebP、单张正方形、边长与配置一致，按媒体资产库现有机制保存，以便本地库备份和迁移。
- `src/core/download-archive.ts`、`src/core/index.ts`：新增内部方法 `internal.qishui.studio.saveStaticCover`。图像生成开启时返回空数组；关闭时从已校验的封面资产制作 JPEG，归档到当前妙响导出歌曲的咪咕或番茄 A/B 目录。音频归档后可无条件调用。结果按请求、歌曲、版本和资产去重。
- `src/renderer/components/MiguTemplates.tsx`：咪咕模板新增静态封面上传控件及“是否生成封面”选择，变更分辨率后清除旧封面引用。
- `tests/publication-cover.test.mjs`、`tests/migu-renderer-ui.test.mjs`、`tests/account-artists-ui.test.mjs`：新增分块导入、旧配置默认值、静态封面归档与两端表单行为的无头回归。

## 验证与限制

- `node --test tests/publication-cover.test.mjs`：2/2 通过，包含真实临时目录下的咪咕 A 版 JPEG 归档与重复调用去重。
- `node --test tests/migu-renderer-ui.test.mjs`：7/7 通过。
- `node --test tests/account-artists-ui.test.mjs`：2/2 通过。
- `node node_modules/typescript/bin/tsc --noEmit`：曾全仓通过；最后一次复跑时，并行开发中的 `src/shared/qishui.ts:194` 出现 `QishuiAiPublishUrlSchema` 声明顺序错误（TS2448/TS2454），封面模块无类型错误，已通知对应负责人。
- 未操作真实账号、作品或可见窗口。妙响实际官网导出与番茄静态封面的真实发布仍待使用方验收；本轮只验证 Core 归档和无头表单。
- 与当前任务无关的旧 `migu-publication`/`migu-creation-work` 合跑中 5 项失败，分别为作词证据前置条件和既有官网错误文案断言；没有据此改动这些流程。

## 接续与回退

Main 的妙响导出回调应在音频归档后调用 `internal.qishui.studio.saveStaticCover`，传入 `{accountId, requestId, title?, target, variant?}`。生成封面配置为“是”时该调用无副作用。若要回退，移除本轮新增 UI、分块 RPC 与静态归档入口；保留媒体资产和既有设置记录，重新启用图像生成配置即可继续旧流程。不能删除当前在用库中的已上传封面资产。
