# 汽水发行音频素材等待延长至十分钟

## 原因

执行记录的 `QISHUI_RELEASE_DATA_TIMEOUT` 发生在汽水发行授权流程中。页面要等当前发行页、完整版音频和抖音音频片段加载就绪；原等待上限为 5 分钟，大文件或官网缓慢加载会让已生成的歌曲进入结果待核对状态。

## 修改

- 将 `src/main/qishui-studio-page.ts` 的 `releaseDataTimeout` 从 5 分钟改为 10 分钟。
- 同步 `src/renderer/plan-execution-labels.ts` 和 `src/renderer/components/QishuiStudioAutomation.tsx` 中的超时提示。
- 只延长发行素材就绪等待；汽水候选生成、工程导出准备和下载计时保持原值。

## 验证与回退

- `node_modules/.bin/tsc.cmd --noEmit` 通过。
- 未运行测试、真实汽水官网或 Windows 客户端验收；未重放执行或改动正式数据。
- 回退上述三个源码文件中的 10 分钟常量/文案，并删除本说明及项目交接新增段落。
