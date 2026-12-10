# 妙响汽水第二首候选续跑

## 原因

第 9 次执行报告第一首下载成功，但第二首没有启动。旧代码在第一首下载后立即执行本地归档；第 10 次记录证明这个归档调用失败，因此第二轮根本没有机会导航回创作页。错误还被折叠成 `QISHUI_STUDIO_CONTROL_CHANGED`，无法看到下载归档层返回的具体代码。

## 改动

- `src/main/qishui-studio.ts`：先按“第一首下载 → 返回创作页 → 点第二首候选 → 等待编辑器入口 → 完整导出下载”顺序完成两首下载，再分别归档。这样本地归档问题不会阻断第二首官网下载；归档仍尝试保存 A/B 两首，最后报告首个失败原因。汽水导航及候选重载问题分别报告；归档 RPC 的标准错误码（如 `DOWNLOAD_ROOT_REQUIRED`、`DOWNLOAD_WRITE_FAILED`）向任务记录透传。
- `src/main/qishui-studio-page.ts`：点击候选后增加“编辑器”入口等待，最长 5 分钟；入口出现后继续复用原有歌词处理、重命名、导出设置、官网回执、作品下载流程。
- `src/shared/qishui.ts` 和 `src/renderer/components/QishuiStudioAutomation.tsx`：补充编辑器入口、下载归档错误和分阶段提示映射。未知标准错误码也直接显示，便于继续定位。
- `src/renderer/components/QishuiStudioAutomation.tsx`：补充任务执行记录中的错误说明映射。

## 影响和验证

汽水目标仍在生成后依次下载两首候选；第一首下载后先回到创作 URL，确认第二首候选已加载，点击它并等待编辑器入口，再运行完整第二首导出流程。两首下载完成后再归档。发布目标为汽水的旧单候选发行路径不变。通过本地 TypeScript 编译检查；未运行自动化测试、构建、浏览器、真实生成或账号操作。Windows EXE 尚未同步。

## 回退

逐段回退 `src/main/qishui-studio.ts` 中的候选循环/归档顺序、`src/main/qishui-studio-page.ts` 编辑器入口等待、`src/shared/qishui.ts` 和 `src/renderer/components/QishuiStudioAutomation.tsx` 的阶段与错误映射；移除此交接文件及 `handoff/PROJECT-HANDOFF.md` 对应段落。不要整文件恢复，这些文件包含此前已存在的未提交改动。
