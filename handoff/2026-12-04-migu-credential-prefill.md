# 咪咕账号密码表单回填（2026-12-04）

## 原因

账号密码以加密形式按咪咕账号存储。账号管理弹窗打开时只调用 `migu.credentials.status`，该接口刻意只返回配置状态和脱敏账号；账号与密码输入框又各自从空字符串初始化，因此已有配置不会显示在表单中。

## 改动

- `src/shared/migu-login.ts`：增加账号范围校验的 `migu.credentials.read` 操作和只含账号/密码的表单数据类型。
- `src/main/migu/login-controls.ts`：读取前仍校验工作区和平台账号，只向已选咪咕账号的专属弹窗返回解密凭据；已有脱敏状态接口保持不变。
- `src/renderer/components/MiguLoginCredentials.tsx`：打开时先读取状态，再对已配置且可用的账号读取并回填账号和密码。密码仍使用 `type=password`。保存成功后保留表单值；清除配置仍清空输入和授权勾选。

## 影响与兼容

浏览器预览和 Windows 客户端共用此 Renderer 与 Main 登录逻辑，不涉及数据库迁移或存储格式变化。凭据仅在用户显式打开该账号弹窗时解密并放入 Renderer 内存；关闭弹窗后组件卸载。状态列表仍只显示脱敏账号。

## 验证与限制

- 未新增或运行测试、构建，也未打开客户端或读取真实账号凭据。
- 当前 `verified-desktop.json` 不存在，本轮不访问正式数据根或更新桌面入口。需在可见客户端打开两个不同咪咕账号验证各自表单隔离、保存后回显、清除后清空。

## 回退

移除 `migu.credentials.read` schema 和 `MiguLoginControls.action` 分支，并恢复弹窗仅读取脱敏状态、保存后清空输入的行为；无数据迁移或账号库变更。
