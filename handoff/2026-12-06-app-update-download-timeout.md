# 客户端下载超时延长

2026-12-06，北京时间。

## 原因

preview.19 需要下载 preview.22 的完整安装包，文件约 565 MB。本机记录显示下载明显超过 10 分钟，且一次传输曾因连接关闭而重试。旧期限先于 Squirrel 更新器的终态事件触发，造成用户看到等待超时，但更新仍在后台处理。

## 改动与影响

- `src/main/app-updater.ts`：下载阶段观察期限从 10 分钟改为 60 分钟。
- `tests/app-updater.test.mjs`：同步现有下载期限用例的时钟常量。

期限触发时仍不取消 Squirrel 操作；只有更新器终态事件才会解除 pending。若传输在期限内明确失败，仍按原生错误及时结束。此改动可减少慢速完整包传输导致的过早超时提示，但不改善网络连接中断或下载续传能力。

## 验证与交付

未运行测试、未构建、未启动客户端。源码与测试定义已同步；Windows 原生更新验收未进行。当前 `verified-desktop.json` 指针不存在，因此没有更换安装版或桌面入口。现有 preview.19 不会自动获得此源码调整，需在后续已验收版本中生效。

## 回退

将 `src/main/app-updater.ts` 的 downloading deadline 和 `tests/app-updater.test.mjs` 的 `downloadLimit` 一并恢复为 `10 * 60_000`，并从 `handoff/PROJECT-HANDOFF.md` 移除此条索引。
