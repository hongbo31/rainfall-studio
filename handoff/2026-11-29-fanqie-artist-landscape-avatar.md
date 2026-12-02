# 番茄艺人创建的风景头像（2026-11-29）

## 需求与结果

用户要求在「账号管理 → 艺人信息 → 艺人创建」中，性别没有选择男或女时为艺人生成风景图。现由 `profile.gender` 单独决定头像类型：`male` / `female` 继续生成对应人物头像；未设置、`other` 或其他值均生成风景头像。默认演唱音色不决定人物性别，因此即使 `defaults.voice` 有女声默认值，未设置性别也走风景分支。

## 改动范围

- `src/shared/fanqie-artist.ts`：共享头像类型与性别映射函数。
- `src/core/fanqie-artist.ts`：解析艺人创建请求并传递头像类型；性别未选不再阻止流程。
- `src/renderer/components/LocalArtistCreator.tsx`：创建确认框展示男性、女性或风景头像类型，风景头像可以继续确认。
- `src/main/fanqie/artist-creation.ts`：风景图提示词要求风景为主体，不出现人物或人物剪影，主体居中并适合方形与圆形裁切，无文字、标志和水印。现有图像模型选择、生成、上传及官网提交回读流程保持原有步骤。
- `tests/fanqie-artist-creation.test.mjs`：更新现有回归样例的头像类型字段，以及未设置/其他性别应走风景类型的预期；没有新增测试用例。

浏览器界面和 Windows 客户端共用 Renderer、Core 与 Main 逻辑，故两端采用同一性别判断和生图提示。

## 验证

- 目标文件定向 TypeScript 检查通过：`tsc.cmd --ignoreConfig --noEmit --pretty false --target ES2023 --module ESNext --moduleResolution Bundler --strict --esModuleInterop --jsx react-jsx --lib ES2023,DOM --skipLibCheck --types node src/shared/fanqie-artist.ts src/core/fanqie-artist.ts src/main/fanqie/artist-creation.ts src/renderer/components/LocalArtistCreator.tsx`。
- `git diff --check` 无 whitespace 错误；Git 提示工作区 LF 行尾在后续操作时可能转为 CRLF。
- 现有测试字段和预期已同步，但按本轮执行约束未运行自动化测试。全仓 TypeScript 检查在其他文件及缺失依赖处有诊断；本次四个目标文件无诊断。
- 未打开浏览器或 Windows 原生客户端、未调用真实图像 API、未登录番茄账号或实际创建艺人；客户端未打包或更新。

## 后续验收与回退

后续可在隔离账号分别核对男、女、未设置、其他四种性别，检查生成预览和圆形头像裁切后再做真实官网创建。现有已存艺人和作品数据不需迁移。

若需回退，仅恢复本页列出的四个源码文件中的头像类型判断、调用和提示改动；保留其他工作区编辑。没有新增数据库字段、迁移或依赖。
