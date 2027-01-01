# 工作坊实际入口的远控同步

通过运行进程确认常用的 Start-Rainfall-Browser.bat 读取另一检出的独立源码快照。旧版同时有设备列表和单画面空面板。隔离候选的更改、安卓 APK 及 HTTPS 部署均不会自动改写该快照。旧远控试用地址 HEAD 返回 404，新共用入口返回 200。

变更范围为工作坊入口的 InternetRemoteAssist 组件、remote-assist.css、PhoneFlow/FlowPicker/PageCheck 及其定位模块、shared 和 main 下的 internet-remote-assist.ts、page-recognition.ts、page-text.cs。增量合入 build-desktop.mjs、package-tme-candidate.mjs 及 Start-Rainfall-Browser.ps1 的 OCR 构建、清单和缓存校验。保留主入口的其他开发改动、登录限制、桌面指针和现有会话。新卡片按设备号标识，同名设备可并排使用，未配对时收起画面区。

当前用户原本地试用配置 internet-remote-trial.json 已原位备份为同目录的 .previous-时间 文件，试用入口已切换到此次隔离测试服务。配置随新进程加载。临时入口可能随 cpolar 重连而改变，内存配对随试验服务退出清空。原试用配置可由同目录备份恢复，文件中包含私密配置，不应发布。

已执行常用入口后台仅构建，核对独立快照、主进程和 Windows OCR 组件。隔离无头浏览器使用入口源码和测试工作区，验证同名双机并排、独立编号、点按滑动及单台断开；用实际试用配置从公网列设备、检查下载二维码对应地址的 HEAD 和生成配对邀请通过。APK 1.4.0 公网完整下载见共用入口记录。未替用户启动或重启现有客户端，未做 Windows 可见窗口、正式安装版或 vivo 真机验收。回退入口前先比对工作区差异，旧文件副本存放在 internet-remote 的本轮验证目录 entry-wall-before 下。
