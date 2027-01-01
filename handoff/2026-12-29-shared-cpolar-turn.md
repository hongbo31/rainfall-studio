# 公网远控共用 cpolar 的可选 TCP TURN

Mate X5 已配对，当前本机及公网查询仅 STUN，forceRelay=false。现有 cpolar 子进程只运行 http。直连候选为空和无障碍授权是两件事。保留用户现用客户端、登录入口、配对会话和后台进程。本次未停用运行中的服务。

会员项目 cpolar-login-sharing.mjs、cpolar-remote-turn.mjs、prepare-shared-tunnel.mjs、test/cpolar-remote-turn.test.mjs 增加显式选择的共享配置。默认沿用已有 HTTPS 参数。开关 MEMBERSHIP_CPOLAR_TURN_CONFIG 传独立双隧道文件绝对路径，配合 MEMBERSHIP_REMOTE_PORT，复用同一登录代理，另开仅指向本机 8348 的 TURN/TCP。prepareSharedTunnel 在会员后台本机环境生成独立配置，原单通道配置保留。仅接受本地指定代理和中继，认证信息不得上传或打印。登录检查完成后根据 cpolar 日志定期发布共用配置旁的 .turn.json 动态地址，断开即清。现有随机域名不能保证重载后复用；更换后下载码和配对地址都要重新核对。

远控服务 remote-assist-service/server.mjs、shared-relay.mjs 及 server.test.mjs 增加 RAINFALL_REMOTE_CPOLAR_TURN_STATE 读动态地址。显式强制中继并与 TURN 进程共享本次密钥；通过授权的端点才可领取临时凭据。无地址、非受信提供商、非法端口、日期未来或超过 35 秒返回 TURN_UNAVAILABLE。src/main/internet-remote-assist.ts 映射中继未就绪。保留静态 TURN 和显式直连模式。turn-trial/main.go 抽出配置函数并以 main_test.go 双端测试，限制对端为同机登记分配，避免公开通用代理。

工作坊同级构建 internet-remote/qa-shared-turn 目录下有本轮离线编译中继、单独的启动候选脚本和切换前源码备份。当前联调进程数据库为内存。切换前须核对在线配对及临时域名，安排可重新扫码的时间。后续采用可持久化的试验库，先校验新服务仅回环监听，再切换后台共用配置。旧桌面会在进程启动时加载远程地址，若域名变化先在隔离候选中使用新地址，不动在用客户端。回退时恢复后台单通道配置，检查登录公告、远控信令和下载地址。不得删除用户数据和已持久化的设备库。

验证：后台 12 项、信令 6 项通过。Go 回环内双 TCP 分配双向收发 3 轮通过，TURN 离线编译成功。自动审批拒绝独立 TURN 进程与无头浏览器组合测试命令。未启用公网双隧道、未验证账号并发隧道名额、未执行 Mate X5 真机跨网连接，屏幕共享仍须手机现场确认。
