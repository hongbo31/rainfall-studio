# preview.48 到 preview.49 静默更新复验

取正式 preview.48 的完整包和 preview.49 预发布对应的差分包。用独立 Windows 桌面、安装目录和数据根。在旧客户端内将更新请求指向 preview.49 预发布资产，更新检测、差分校验、解包和重启仍使用真实 Electron 与 Squirrel。Windows 监视器从下载前记录原生窗口。只在测试进程模拟系统空闲，测试账号和作词服务走本机回执。现用客户端、任务、作品库和固定入口保持原样。

## 发布门禁

- 已发布的 preview.49 在 Squirrel 解包回调期间进入常规启动。旧 preview.48 收到第二实例通知，唤醒了此前隐藏的窗口。此窗口在重启前出现，单独检查新版启动时的窗口状态会漏掉。
- 在完整包复验中，preview.48 的作词任务通过真实 Core、Main 和本机回执服务运行。下载就绪并模拟系统空闲后，旧进程在途等待约 27.6 秒，随后收到创作及命名回执，任务落为 `complete`。20.7 秒后旧进程正常退出，新进程自动进入 preview.49。复查同一库中的任务仍为完成，且新 Main 与安装载荷哈希一致。安装回调已将旧窗口唤醒，旧版重启时也丢失后台参数，新工作台仍出现了可见窗口。
- 后台模式关闭时，原版 preview.48 空闲后用仅含 `--rainfall-data-root` 的参数启动正式 preview.49。观察到旧客户端正常退出、原工作区路径延续、新程序与正式安装载荷哈希一致，同时新窗口变为可见。
- 正式 GitHub Latest 和更新清单继续提供 preview.48。已发布的 preview.49 安装器保留为手动预发布，隔离复验临时挂载的差分资产已撤下并核对公开清单。发布后的旧客户端使用当时打包的重启逻辑，当前本地修复还需要覆盖旧版的前台迁移路径，才能开放正式升级。
- 一次隔离全量包验证中，Squirrel 的自更新替换了测试包装器，重写了桌面和开始菜单的两个通用测试快捷方式。已依据本轮之前的安装日志恢复和核对这两个快捷方式的目标及工作目录，并复查固定入口和现有工作区。

## 本地修复和验证

- `src/main/desktop-entry.ts` 单独处理 Squirrel 生命周期。Squirrel 已处理的参数不再加载 `src/main/bootstrap.ts`，从而跳过工作区锁、Core 启动及第二实例通知。`scripts/build-desktop.mjs` 的 Main 构建入口使用该文件。
- 以已发布 preview.49 源码为基线构建独立候选，复验更新回调和旧版本回调。原版回调唤醒隐藏的 preview.48，修复后两个回调均退出，旧窗口保持隐藏。候选正常进入 Windows 隐藏工作台及浏览器无头工作台。TypeScript 和更新相关 22 项回归通过。
- 回退源码时恢复 Main 构建入口与原 Squirrel 初始化位置。数据格式和原库未涉及迁移。源码修复留在本地候选，正式源和已发布安装包未换版。

证据见 [进行中任务及重启记录](E:/WYX/wyx/rainfall-studio-build/preview48-to49-20261222022333/bg/result.json)、[升级后任务回读](E:/WYX/wyx/rainfall-studio-build/preview48-to49-20261222022333/bg/completed-job-readback.json)、[关闭后台的原生升级记录](E:/WYX/wyx/rainfall-studio-build/preview48-to49-20261222022333/foreground/result.json)、[安装回调修复记录](E:/WYX/wyx/rainfall-studio-build/preview48-to49-20261222022333/hook/result.json) 和 [正式更新源核对](E:/WYX/wyx/rainfall-studio-build/preview48-to49-20261222022333/final-channel.json)。
