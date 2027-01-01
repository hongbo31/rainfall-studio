# 网易云音乐专辑封面的最低尺寸

2027-01-01。旧编辑页把用户填写或上一次保存的封面边长当作本次选图的精确尺寸，导致填写 2048 后换用合格的 1024 方图仍提示错误。需求为正方形且边长不小于 1024 像素。

## 变更

- src/shared/netease-album.ts 集中提供最低边长与提示。src/renderer/components/PublicationCoverPicker.tsx、LocalArtistCreator.tsx 通过图片预览读取真实宽高。网易云静态封面自动回填只读分辨率，替换图片时清除上一张的显示尺寸，删除图片后重新允许设置生成尺寸。手动配置也检查最低边长。未配置时延用现有生成流程。上传前浏览器解码再次核对，分块和 Core 沿用实际像素数，原图保留。
- src/core/account-local-artists.ts、index.ts、plan-workflow.ts 校验模板保存、上传参数读取及计划使用旧模板时的分辨率。静态素材继续通过原校验核对真实宽高和内容，保留 4096 像素与 20 MB 的原有上限。已存模板读取时不迁移，失效小图在重选或删除后可保存。其他平台沿用各自尺寸要求。
- src/main/netease/album-publisher.ts、src/renderer/components/NeteaseInternalPublisher.tsx、src/renderer/plan-execution-labels.ts 补充尺寸提示。双端使用相同组件和校验，未改变签约、上传重试和回执处理。

## 检查

隔离目录 netease-cover-20270101-105352 下使用无头浏览器和合成 PNG。tests/netease-album-ui.test.mjs 验证从 2048 切到 1024 和 1536 方图后按真实尺寸上传、保存并回读。1023 方图、2048 × 1536 横图均在上传前停止，手填 768 也被拦截。tests/netease-scheduled-plan.test.mjs 覆盖下限及不合格旧模板。连同 tests/netease-album-publisher.test.mjs 共 18/18。tests/publication-cover.test.mjs、tests/account-artists-ui.test.mjs 10/10，覆盖通用素材保存、其他平台尺寸及共用编辑器。TypeScript 与 scripts/build-desktop.mjs 通过。

Windows Main、预加载、Core 和渲染构建完成，浏览器预览共用上述代码。未做 Windows 原生窗口和官网上传，未启动工作台、发起付费图片生成、发版或切换桌面入口。正式核验可在下次正常启动原 Start-Rainfall-Browser.bat 后选图并重开模板。回退仅撤回上述文件本轮最低尺寸、预览回填与新增测试的差异。旧版编辑时按已保存的实际尺寸填写即可，库与素材不需要迁移。
