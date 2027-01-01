# 番茄音乐授权合同独立补签

上传后验证失败时，账号可能已有待签合同。平台管理的番茄操作窗口新增「授权合同」入口，先扫描当前页面，再由用户启动逐份打开。手工处理验证码及合同签署。签约页完成标志只用于本次队列，原上传批次仍需核对官网回执。

- src/main/fanqie/contract-queue.ts 读取待签约行，按编号保存本页快照。重新打开前核对账号、地址、合同编号、状态和唯一入口。只跟进本轮列表页打开的签约窗口。签约链接尚未生成时关闭该弹窗并跳过。本人核对和签署后，验证窗口与签署完成页标志同时满足流程要求时才推进下一份。窗口提前关闭、账号变化、编号重复或无法重新定位时停止。识别到验证错误后暂停，用户在官网核对后可重新扫描。
- src/main/fanqie/catalog-session.ts、upload-broker.ts 复用当前账号的浏览器会话和忙碌检查。directory-signature.ts 与 directory-run.ts 共用现有的验证错误分类。src/shared/contracts.ts、fanqie-downloads.ts 增加队列接口和状态。src/renderer/components/PublicationAutomationDialog.tsx、FanqieContracts.tsx 提供选择、统计、进度和停止按钮。
- tests/fanqie-contract-queue.test.mjs 的 4 项无头测试与原流程 10 项签约回归通过。类型检查和涉及文件的空白检查通过。浏览器渲染与 Windows 主进程逻辑在模拟页面验证。真实账号、实际网站分页、Windows 可见客户端与实际合同签署待验收。

上线前由本人核对官网待签约列表和签约窗口，完成一份后核对官网状态。回退时移除独立入口和队列相关改动，将验证错误映射和类型守卫移回 directory-run.ts，保留原上传签约及同文件其他修改。

## 官网隔离核对

本次运行从工作坊源码隔离加载上传服务和账号会话，以后台浏览器打开授权合同。首次扫描读取到本页 4 份，点击前原定位器命中 4 个操作且未核对到唯一编号，流程安全停止。src/main/fanqie/contract-queue.ts 改按可见表格行、精确编号、待签约状态和唯一签约入口共同定位。tests/fanqie-contract-queue.test.mjs 补上多层标签结构。

类型检查和 4 项无头测试通过。官网再次核对 4 份，首份验证页出现数据安全验证和获取验证码，按要求停在此处。真实跳过 0 份，链接未生成的自动关闭与继续仅有模拟页证据。真实签署、短信验证后推进以及 Windows 可见窗口待本人核对。需要回退时恢复 openContract 的行定位及对应测试夹具。
