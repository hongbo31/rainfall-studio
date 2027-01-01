# 网易云音乐模板与歌曲署名

2027-01-01。网易云普通专辑模板沿用其他平台的艺人校验，词、曲、歌手任一为空都会拦截。原上传链只传递专辑参数，逐首表单缺少署名处理。

## 范围

- src/renderer/components/ArtistProfileFields.tsx、LocalArtistCreator.tsx 与 src/shared/local-artist.ts、schemas.ts 仅对有网易云专辑配置且关联账号的模板开放词作者、曲作者、歌手、编曲人选填。支持清空、复制、重新编辑和去除首尾空格。其他平台仍须通过原艺人字段校验。使用原有 profile JSON，新增 arranger 可缺省，旧模板已保存的署名会参与上传，留空时沿用官网。
- src/core/account-local-artists.ts 和 src/core/index.ts 核对账号归属，按本次模板读取署名。src/shared/netease-album.ts 定义上传字段。src/main/netease/album-materials.ts 按 B 目录标记版本；仅配置一位歌手时两版用默认值，双歌手时 B 目录优先用 B 版歌手。模板名称和 A/B 目录名仍用于归档。
- src/main/netease/album-publisher.ts、album-page.ts、album-songs.ts、album-credits.ts 共用于平台管理与计划的普通专辑入口。核对本首歌名后，按非空字段处理本人勾选、精确候选和选中结果。原本未勾选则保持。四项留空直接跳过各自控件。无法唯一核对、同名冲突或选后被重置则停止，保留待核对批次。继续沿用原版账号、范围、协议确认、回执和清理保护。
- 失败沿用网易云留证，脱敏布局 PNG 和静态 HTML 由同一个诊断 ID 关联。失败提示只标记角色，不写真实人名。

## 隔离验收

同级 build 下独立检出。tests/netease-album-page.test.mjs 与 tests/fixtures/netease-album-pages.mjs 模拟官网表单、按歌名倒序、两版歌手不同、混合署名、全空、已解除本人、异步候选、回显不符和重名中止。重名测试另核对同一诊断有两种文件。歌曲表单 19/19。
tests/netease-album-ui.test.mjs、tests/netease-album-publisher.test.mjs、tests/netease-scheduled-plan.test.mjs 共 18/18，覆盖编辑回读、跨平台校验、分批 A/B、计划及失败留证。tests/account-artists-ui.test.mjs 4/4。TypeScript 全量检查及 scripts/build-desktop.mjs 通过。

浏览器预览与 Windows 共用表单、Core、主进程。无头验收使用合成表单和本地数据，未连接网易云正式账号上传，真实候选布局和原生窗口待验。未切换运行中的预览、安装包或桌面指针。预览下次通过原 Start-Rainfall-Browser.bat 载入。正式验收可在下一次正常上传时逐项核对，协议由本人确认。

## 回退

停用指定署名只需清空对应值。若需回退上传动作，撤回上述 main/netease 模块中本轮传参、版本判定和署名调用，保留可读空值的模板校验。恢复旧版严格校验前需备份并补齐模板，避免空署名模板无法编辑。无数据库迁移，保留历史作品、账号、任务及上传记录。
