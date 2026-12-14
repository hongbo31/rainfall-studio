# RF-038 平台管理出图故障提示

## 复现与修复

实际浏览器入口使用的 E 盘源码在地址校验失败时，会在首个图像 HTTPS 请求前返回 `HTTP_ADDRESS_REJECTED`。主进程和界面共用的 `platformImageFailure` 原先把该错误折叠为 `IMAGE_OPERATION_FAILED`。用 `198.18.0.110` 模拟系统 DNS，在「平台管理 → 图像模型 → 豆包 / 火山方舟 → 账号信息」复现了旧提示。连接检查在同一模拟下返回 `HTTP_ADDRESS_REJECTED`，出图 POST 计数为零。

`src/shared/platform-image.ts` 为图像地址、DNS、TLS 和超时提供具体提示。出图响应超时引导先核对结果，`IMAGE_DOWNLOAD_FAILED` 提示图像已生成但下载失败，并引导核对原结果。未识别异常落入通用错误。浏览器和 Windows 客户端共用这份映射。

## 验证

- `node --test tests/platform-image.test.mjs tests/platform-image-error-ui.test.mjs`，E 盘源码的隔离基线两项既有用例通过，新增单元与无头界面用例均复现通用错误。补齐共享映射后，C 盘工作树四项全部通过。无头界面核对了进行中按钮锁定、可见的地址校验与超时提示，以及第二次出图需要手动操作。单元用例覆盖 DNS、TLS、认证失败、下载失败和未知错误的固定投影。
- 上述两项测试文件与 `tests/zhipu-cover.test.mjs`、`tests/cover-inbox-ui.test.mjs` 联跑十四项通过。实际启动检出运行 `node --test --test-name-pattern 'active plan cover, archive, retry and stop avoid unrelated plan history' tests/core-performance.test.mjs` 通过，一万条已停止的合成记录下没有读取完整历史，活动计划检查 P95 为 8.71 毫秒。
- `node --test tests.mjs` 三项通过。`node node_modules/typescript/bin/tsc --noEmit` 通过。
- 在 `rainfall-studio-build/rf038-entry-qa-377d75f4` 对 E 盘源码做隔离对照。`entry-mock.test.mjs` 接入实际 Main 出图函数、凭据服务、计划封面执行器和隔离 SQLite。基线三项通过、两项候选用例跳过。叠加当时的 DNS 回退和共享提示，候选五项通过。模拟覆盖出图和只读 Key 检查、地址校验前拦截、一次模拟 POST 后超时、同一计划请求的封面导入、旧失败的费用确认重试及两次并发扫描中途停止。
- 原有 `tests/platform-management-ui.test.mjs` 在隔离基线和 C 盘工作树都先在番茄目录上传的旧「执行上传」按钮定位失败。图像入口由独立无头用例验证。

## 验收与回退

本轮完成无头 Chromium 和隔离库验证。Windows 可见窗口、真实账号出图和运行中的浏览器版本切换待验收。需要回退平台提示时，仅撤销共享提示对应的小范围修改及两项专测，保留同事在并行分支对网络传输和计划封面的改动。
