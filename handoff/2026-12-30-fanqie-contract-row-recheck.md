# 番茄独立授权合同 · 已扫描五份，打开首份失败

## 现场和复现

2026-12-30，截图来自平台管理中番茄音乐的授权合同入口，已有本页五份待处理，完成和跳过都是零。只读核对 verified-desktop.json、当前预览进程及其独立快照。20:54:59 启动的预览副本使用旧 XPath，扫描读整行显示文本，打开时却要求状态和动作各自是单个文本节点。运行中的 upload-broker 尚未给独立合同队列传失败回调。按 browserDataRoot 核对账号目录下的 download-runs 及 diagnostics/automation，未找到本次合同定位错误的逐步日志。因此无法仅凭旧记录确定当时的真实 DOM。

以该快照中的 contract-queue.ts 和隔离页面对照。五份合同、待签约文字分布在多个子标签、复核时行顺序反转，旧代码能扫描但打开时报 FANQIE_EXISTING_CONTRACT_UNVERIFIED。当前检出已有按表格行定位的修订。本轮在其基础上要求目标编号也在行内可见，避免另一行隐藏副本导致多匹配。按合同编号查找同一可见行上的待签约状态及唯一签约入口，点击前复查行内编号、账号范围和页面。拒绝用列表序号替代合同编号。

## 界面与排查

在包含修复的预览中选择原发布账号，进入授权合同，重新扫描待签约合同，核对编号后逐份打开。待签项消失、重复、行不唯一、入口不唯一时暂停。界面标明当前编号并给出重新扫描操作，重新扫描会清除旧进度。验证、审阅和签署由本人完成。授权队列的本轮状态不能作为上传回执。

src/main/fanqie/contract-queue.ts 定位与校验，src/shared/fanqie-downloads.ts 定义提示，src/renderer/components/FanqieContracts.tsx 展示具体失败，src/main/fanqie/upload-broker.ts 区分 contract:list、contract:list-changed、contract:locate-row、contract:locate-action 和原验证窗口步骤。使用既有脱敏执行日志和官网页面证据，合同号只显示在操作面板。原目录上传按作品核合同的规则与错误提示独立保留。

## 验证与回退

最终联合运行 node --test tests/fanqie-contract-queue.test.mjs tests/fanqie-authorization.test.mjs，34 项通过，0 失败和 0 跳过。复现场景回归使用替代编号，记录中省略个人合同编号。

同级构建目录 contract-queue-20261230-234125 隔离检出使用模拟官网和无头 Chromium。tests/fanqie-contract-queue.test.mjs、tests/fanqie-authorization.test.mjs 覆盖五份多层标签、乱序、隐藏副本、重复编号、重复入口、列表变化、账号切换、暂停与重扫、本人签署边界及已有授权。TypeScript 和 Windows Main、preload、Core、共用渲染构建通过。正式账号、官网真实结构及 Windows 可见窗口待本人验收。保留原桌面入口和运行中的预览，未重启或签署、上传、重发。

回退只撤销以上四个源文件和合同队列测试中本轮差异。保留此前表格行修正、账号校验、失败取证和所有执行记录。遇到官网布局变化时，从最近执行失败中取对应合同定位阶段的脱敏资料继续核对。
