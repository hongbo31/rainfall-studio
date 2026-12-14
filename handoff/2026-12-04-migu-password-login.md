# 咪咕账号密码与发布前自动登录

2026-12-04，北京时间。依据[评审方案](2026-12-04-migu-password-login-proposal.md)实施。后续扩大了执行入口，见[咪咕发布计划自动登录](2026-12-04-migu-plan-password-login.md)。

## 操作与影响范围

- 在「账号管理 → 咪咕音乐」选账号，点击「账号密码」，确认官网登录条款并保存。当前本地库按账号 ID 加密保存。重新打开只显示脱敏账号。修改时重新输入，撤销时选择「清除配置」。删除该平台账号也撤销配置。
- 在「平台管理 → 咪咕音乐」扫描并确认本批后点「开始发布」。可用会话直接复用。官网明确未登录时，应用在当前任务页核对表单并提交一次密码登录，登录成功后核对达人 ID。首次核对可以在当前批次确认达人 ID 后继续，等待时间为两分钟。也可在账号管理用「核对发布后台」先确认。
- 错密、验证码、新条款、账号不符或结果待核对时，停在上传前并保留歌曲、歌词和封面。处理入口打开本次账号的专属窗口。发布协议和签约由用户处理。
- 停止、修改、清除或删除账号可终止尚在登录核对的手动批次。首份音频交给官网后，密码配置变更作用于后续批次，当前批次继续核对达人 ID 与发布回执。计划中心和任务中心使用各自的专属会话。
- 浏览器版与 Windows 客户端共用账号、会话和窗口配置逻辑。数据与凭据路径从运行时数据根定位。

## 改动位置

- `src/shared/migu-login.ts`、`src/shared/migu.ts` 定义授权、配置状态、身份核对及登录错误。
- `src/main/bootstrap.ts`、`src/main/migu/login-controls.ts` 接入两端可信入口并核对账号归属和工作区。
- `src/main/migu/login-credentials.ts` 复用 `CredentialVault` 和 Windows 系统加密，以原子替换保存。密文位于数据根的 `credentials/migu-login`，独立于作品数据库和会话文件。
- `src/main/migu/` 下的 `password-login.ts`、`portal.ts`、`portal-page.ts` 与 `publication.ts` 连接官网登录、身份确认、素材核对和发布。使用附件实际通行证表单的 `sourceid=220029`，配置与登录校验指向同一套官方条款。[咪咕官网登录表单](https://passport.migu.cn/login?sourceid=220029)
- `src/main/automation-diagnostics.ts` 在 BAT 源码的两条采集路径中保护登录阶段，只记录错误码、时间和截图不可用原因。
- `src/renderer/pages/PlatformAccounts.tsx`、`src/renderer/components/MiguLoginCredentials.tsx`、`src/renderer/components/MiguAutomation.tsx` 和 `src/renderer/migu.css` 接入配置、身份核对与失败处理。另见[官网登录实现](2026-12-04-migu-password-login-portal.md)和[账户界面实现](2026-12-04-migu-password-login-ui.md)。

## 验证

- BAT 源码的隔离候选通过 110 项回归，C 工作树通过 91 项，两处 TypeScript 及后台构建通过。包括配置隔离、已有会话、首次身份核对、撤销、停止、计划、发布和窗口设置。
- 修正前模拟官网可复现首次音频交接后撤销配置导致批次误报。修正后上传前撤销的批次无文件交接，上传后撤销的既有批次仍收到预期回执。独立复测覆盖两条登录诊断采集路径及脱敏。
- 实际 Browser Main 与隐藏 Windows IPC 在同一隔离库中验证两账号加密写入、重启读回、跨端改密、删除和清除。第二个数据根与原库隔离。检查了浏览器 RPC 的会话令牌及来源校验，运行过程零可见窗口。
- 隔离数据根导出真实 ZIP 作品备份，内容为 SQLite 与清单。测试账号、密码和密文在 ZIP 与 62 个后台编译文件中的命中均为零。
- 真实咪咕账号登录、登录后回跳、正式发布与可见 Windows 窗口待验收。本次交付为源码，旧版已安装 EXE 需后续打包发布。

## 回退

单账号可清除登录配置，再用该账号的专属窗口登录。源码回退可用同级构建目录 `rainfall-studio-build/migu-password-login-20261204/source-before-migu-password-login` 的清单和备份，按交付文件恢复。保留数据根、浏览器会话、身份绑定与发布防重记录。
