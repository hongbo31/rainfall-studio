# 谱乐无 ARIA 模态弹层清理

日期：2026-12-09

## 原因与范围

启动弹窗清理原先只扫描 `dialog`、`alertdialog`、`dialog[open]` 与 `[aria-modal=true]`，因此使用普通 div + 遮罩的无 ARIA 推广弹层不会被发现。为避免普通网页内容误关，本轮只把明确的常见 modal/dialog/popup/overlay 类容器加入候选；容器还必须可见且表现为全屏固定遮罩，或具有 fixed/absolute 高层定位。容器内需有唯一明确关闭按钮，并且内容/按钮不含表单、条款、登录、付费、生成、发布、删除等保护语义才会关闭。页面普通“关闭/×”按钮不会进入候选。

## 计划失败归因

用户补充任务快照 music channel=`pule_browser`，因此修正上一版 API 分支推断：该次 `PLAN_MUSIC_FAILED` 更可能来自旧运行包/旧源码快照、运行时 browser 信息丢失，或与当前源码不同的错误映射。Main 的字面 `PLAN_MUSIC_FAILED` 谱乐浏览器分支兼容映射由并行主任务补入 `PULE_BROWSER_ACTION_FAILED`，不是弹窗处理器产生的原因码。要确认仍需读取该 run 的 stage attempt 与 browser snapshot；当前桌面指针和 run 记录不可用，本轮未连接真实服务。

## 改动与验证

- `src/main/pule-session.ts`：增加无 ARIA 的常见 modal 类候选，并要求可见、模态容器定位特征、唯一关闭按钮和被动语义白名单；危险内容继续保留。
- `src/main/plan-pule.ts`：浏览器谱乐任务将字面 `PLAN_MUSIC_FAILED` 归到 `PULE_BROWSER_ACTION_FAILED`，避免计划记录继续只显示通用失败码。
- `src/main/pule-session.ts` 保留 DOM 中可见但 `aria-hidden` 的对话框作为候选；仅当关闭按钮本身可交互且中心点 hit-test 位于最上层时才点。关闭后重扫，因此不会直接点击 `pointer-events:none` 的底层层级。
- 已知提示现在也从页面级文案“你真的要离开吗”“新用户登录即送积分”等向上寻找最近的固定/绝对定位高层容器或明显覆盖层；仍需容器有唯一明确关闭按钮，并由按钮 hit-test 验证当前可交互顶层，禁止按全局关闭按钮搜索直接点击。
- 截图形态复现曾发现两个缺陷：关闭按钮本身通常没有 z-index，多个未互相遮挡的按钮会同分并按 DOM 顺序误关底层；此外，用 `body * nth(index)` 生成的 ancestor locator 会在弹窗从 DOM 删除后移位，导致等待隐藏超时。现按弹窗容器 z-index 排序，并在点击前保留稳定 ElementHandle 等待节点脱离/隐藏；每层关闭后重扫，检测到重绘替换时也会重新扫描。
- `tests/pule-browser.test.mjs`：隔离 fixture 验证无 ARIA 被动公告可关闭、普通页面关闭符号不触发、服务条款与付费确认保留；Radix 两层 fixture 验证顶层先关、底层“新用户登录即送积分”解禁后再关、之后才会话检查；截图形态 fixture 验证前景挽留弹窗（含登录积分按钮）先关，再关 HappyWan 公告。四项定向 fixture 通过。
- 完整 `node --test tests/pule-browser.test.mjs`：74 项中 63 通过、11 失败；报告失败集中于现有 WAV 重试/归档/封面和浏览器账户等其他测试，未做基线复测，不能将这些失败归因于本次修改。`node node_modules/typescript/bin/tsc --noEmit` 和目标 `git diff --check` 通过。
- 未启动真实计划、客户端或登录账户，未提交歌曲或触发收费；没有取得官网实际模态 DOM，因此未覆盖的自定义 class 命名会被保留供人工核对。

## 回退

只回退 `src/main/pule-session.ts` 的无 ARIA 容器候选和 modal 定位判定，移除 `tests/pule-browser.test.mjs` 新增测试/export，并删除本 handoff 与项目交接条目。保留同文件和测试文件其他并行修改。
