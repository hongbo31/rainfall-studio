# 计划与任务读取兼容及会员后台接入（2026-12-17）

## 原因

实际浏览器入口使用 E 盘 `rainfall-studio` 的 preview.31，运行快照为 `source-643dd96d`。该快照用较早的 schema 读取较新版本保存的 `library.sqlite`。2 个计划的「AI 作词 → 网易天音 → 妙响」连线、网易天音 `promptSource` 和空手填文案无法通过校验，另外一些运行快照带有该版本未知的 `workflowSnapshot.styleTemplateName`。只读核对当时的 42 个计划和 1,545 条运行快照，分别有 2 和 48 条被拒绝。计划列表及任务关联计划经同一严格记录解析抛出错误，Core 返回了界面上的 `OPERATION_FAILED`。

## 改动

- 恢复同一产品源码中已支持的网易天音图形、文案来源、独立平台账号和上游字段处理，保留旧计划和执行快照的风格模板名称。主要入口为 `src/shared/plan-{center,workflow-graph,workflow-fields}.ts`、`src/shared/tianyin-lyrics.ts`、`src/core/plan-tianyin-lyrics.ts` 和对应编辑器。历史记录按原格式读取，运行仍等待本轮上游和天音的结果后进入妙响。
- 将会员客户端接入补到实际浏览器预览和 Windows 共用源码。`src/main/membership.ts` 通过独立服务处理工作台登录、手机账号、设备会话、会员、订单、佣金和提现。Main 校验账号状态后继续把计划、任务、平台账号、作品和素材等请求交给既有本地 Core。业务记录继续落在原 `library.sqlite`，音频、封面和凭据沿用本地存放路径。
- 浏览器的同一 BAT 默认连接本机 `http://127.0.0.1:8118`，可用 `RAINFALL_MEMBERSHIP_URL` 指定其他服务。正式 Windows 构建通过 `RAINFALL_MEMBERSHIP_RELEASE_URL` 设置 HTTPS 会员服务域名。登录使用独立后台登记的会员手机号和密码，试用或会员在有效期内可进入工作台。

## 验证

- 同一真实浏览器数据目录只读复核通过，42 个计划、1,549 条运行快照、3,790 个执行项及 6,400 条阶段记录通过新版校验。两次核对之间运行中的工作台继续写入新增执行记录。
- 计划与任务分页、带风格模板快照、天音账号范围和四种文案来源等 10 个定向用例通过，TypeScript 和标准测试通过。另一个旧用例 `the plan dashboard returns summaries and loads execution evidence only for the requested run` 的等待态断言在改动前 `2395b9c` 的隔离基线和修复后的源码中均失败。
- 浏览器工作台和隐藏 Windows 客户端通过隔离会员验收，覆盖登录、两中心读取、确认本地查询词未出现在会员请求、套餐与模拟支付、钱包及另一设备登录后撤销旧设备。现有本机会员服务 `/health` 返回正常，微信扫码和真实支付渠道待配置。
- `Start-Rainfall-Browser.bat -BuildOnly` 生成 `source-c2695098`。使用原入口手动重开即可加载新源码，运行中的旧窗口继续用原快照。可见 Windows 原生窗口与正式桌面切换待验收。

## 回退

优先保留本地 `library.sqlite`、素材目录和独立会员后台的 `data` 目录。需要回退程序时选用能够读取已保存天音字段和风格模板快照的候选。本机开发或测试可以通过环境变量选择隔离会员服务。
