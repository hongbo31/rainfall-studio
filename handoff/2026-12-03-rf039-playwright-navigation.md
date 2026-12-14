# RF-039 网页导航与谱乐 WAV 域名故障

2026-12-03 北京时间。改动在 c44d 工作树，E 盘实际启动源码基线为 `45c31c5`。

## 改动

- `src/main/browser-navigation.ts` 共用 Chromium DNS、代理和证书错误分类。在指定的官方 HTTPS 入口，瞬态 DNS 或代理错误可以在原页面重试一次。两次导航共用原超时预算，重试前核对任务范围和页面。证书错误和代理配置错误返回对应提示。
- `src/main/browser-accounts.ts` 接入已配置账号的官方登录入口。`src/main/pule-browser-page.ts` 和 `suno-cn-browser-page.ts` 接入谱乐和苏诺之音的初始创作页面，谱乐读取原回执也使用同一保护。登录会话、Chromium 代理和证书策略继续由现有浏览器管理。
- `src/main/fanqie/{browser-errors,catalog-session,directory-run,native-upload}.ts` 共用错误分类，并接入登录探查、账号和作品目录的文档读取、目录任务及单曲上传的初始首页。番茄艺人头像的 `HTTP_ADDRESS_REJECTED`、`HTTP_DNS_FAILED`、`HTTP_TLS_FAILED` 和 `HTTP_CONNECT_TIMEOUT` 显示图像服务诊断。
- `src/main/pule-wav-transfer.ts` 在现有失败出口识别绑定原曲、属于原页面或其下载页的公共媒体 GET DNS 失败。它沿用原歌曲和 A/B 版本的下载预算。准备请求、媒体授权、来源匹配、WAV 校验和落盘流程继续通过原路径。`src/renderer/plan-execution-labels.ts` 和 `components/PuleBrowserGeneration.tsx` 显示对应错误。

## 验证范围

| 入口 | 验证 |
| --- | --- |
| 通用账号登录 | 无头 Chromium 拦截首次 DNS 错误，同一页面第二次只发 GET。离线夹具验证证书错误、代理配置错误、工作区变化和页面跳转停止重试。 |
| 谱乐原曲 WAV | 无头 Chromium 拦截已绑定 URL 的 GET DNS 失败，返回 `PULE_WAV_DNS_FAILED`。同一页上另一 URL 的失败保留原超时。每次夹具只有一次准备 POST 和一次媒体 GET。另用内存夹具验证只能继续原 B 版下载。原回执页面只读巡检用例通过。 |
| 番茄账号与目录 | 离线验证 Chromium 分类与头像提示。对实际 E 基线的作品查询做无头路由拦截，前两次 DNS 失败后第三次 GET 成功，持续失败也只发三次 GET 并返回 `FANQIE_CATALOG_LOOKUP_FAILED`。作品查询、下载和签约的业务范围检查按原路径执行。 |
| 谱乐和苏诺创作页面、番茄上传前导航 | 已核对接入点均在业务操作前。现有完整生成或发布夹具中的异常见下文。 |
| TME CDP、汽水后续目录、系统浏览器打开外链、苏诺国际版手动登录 | 静态审计。TME 本地和远端浏览器继续使用各自会话，系统浏览器与后续业务页面沿用原入口。 |

`node --test tests/browser-navigation-network.test.mjs` 12 项通过，`tsc --noEmit` 通过。E 基线补丁通过 `git -c core.whitespace=cr-at-eol apply --check --whitespace=error-all`，保留 E 基线的番茄窗口复用和苏诺下载处理。

扩大旧测试时，C 工作树的谱乐 B 版与苏诺两个生成夹具在下载前报 `PULE_OUTPUT_UNAVAILABLE`，番茄两个夹具分别报艺人目录无法识别和查询 JSON 解析失败。未打补丁的实际 E 基线中，同名谱乐 B 版用例等候完成超时，苏诺两个用例缺少预期提交，番茄两项复现相同错误。未完成真实登录、发布或桌面验收。

## 回退

撤销本条相关源文件中的精确补丁，移除新增导航模块和定向测试。项目数据格式沿用现有设计。
