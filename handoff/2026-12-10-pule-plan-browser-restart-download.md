# 谱乐计划浏览器恢复与完成后下载

## 原因

2026-12-10 的执行记录把“下载歌曲”和后续智谱计划都归为“任务浏览器无法启动”。旧 BAT 源码在 TaskMusicWindows.launchWindow 中把登录快照、账号预检等所有普通异常包成 WORKFLOW_MUSIC_WINDOW_UNAVAILABLE，导致准备阶段的真实 PULE_* 错误被隐藏。计划任务在并发关闭/启动时也缺少统一的浏览器生命周期串行化。

谱乐页面本来会在导航至创作页并等待加载后刷新。刷新后，下载阶段旧流程仍要求先找到并切换“自定义模式”标签；该标签与已生成歌曲下载无关，失败会阻断从已保存回执恢复下载。

## 修改与影响

- src/main/task-music-windows.ts：串行化任务浏览器的打开与关闭；通用启动失败只在歌曲生成/页面自动化回调开始前安全重试一次。保留 PULE_*、停止请求和 Suno 模式冲突的原始错误码；启动取消后清理已打开窗口。重试细节写入谱乐自动化诊断。
- src/main/plan-pule.ts：下载恢复不再依赖创作模式标签；浏览器短暂启动错误有诊断记录。
- src/main/pule-browser-page.ts：页面加载、刷新及弹窗/session 检查完成后，下载阶段直接按回执中已保存的两个 song ID 和标题定位歌曲，然后继续已有的 WAV 下载与归档校验。音乐提交阶段仍切换自定义模式；歌曲 ID、标题和下载范围校验不变。
- 同步更新 C 盘共享源码与 E 盘 BAT 实际源码；未触碰配置、作品库或桌面入口。

## 验证

- C 盘与 E 盘源码各自通过 node node_modules/typescript/bin/tsc --noEmit。
- 两处相关源码通过 git diff --check。
- E 盘执行 scripts/Start-Rainfall-Browser.ps1 -BuildOnly 成功，生成私有构建快照：E:/WYX/wyx/rainfall-studio-browser-dev/runtime/win32-x64-24.14.0-8f938c343c227724/source-0692f588。已核对快照中的三份源码与 E 盘工作源码字节一致，打包 main bundle 含浏览器重试诊断标记。
- 未运行测试、未启动计划或浏览器、未重启工作台，未进行真实账号下载或桌面验收；由用户自行验收。

## 回退

如需回退，只回退上述三个源码文件中本轮对应的改动，并删除本说明及两处 handoff/PROJECT-HANDOFF.md 中对应条目。不要重置整个工作树或清理构建快照；其中保留着其他未提交改动。
