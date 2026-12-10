# 妙响汽水母带风格选项定位修正

## 原因

第 2 次执行随附的汽水 DOM 显示母带风格选项位于 `role="radiogroup" aria-label="母带风格选择"` 内，三个选项的角色是 `radio`，可访问名称分别为“标准风格”“强劲风格”“温暖风格”。旧代码按普通 `button` 角色和不带“风格”的名称查找，因而找不到已经显示的控件。

## 改动

- `src/main/qishui-studio-page.ts`：按可见母带风格区域、单选组、所选 `radio` 选项分层定位，点击后继续核验 `aria-checked` / 选中状态。
- `src/shared/qishui.ts`：区分母带风格区域缺失、单选组缺失、指定选项缺失、选择状态未确认；保留旧错误码的人类可读解释。

## 影响与安全边界

新执行可识别官网当前实际单选控件。选择失败仍停止导出，不会盲点其他风格。第 2 次执行已提交汽水生成请求，历史结果保持待核对，没有自动重生成或重新提交。

## 验证

- 按用户附带 DOM 核对 radio 角色、radiogroup 标签、选项 accessible name 和 `aria-checked`。
- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- 未运行自动化测试、打包或官网浏览器自动化。

## 回退

回退 `src/main/qishui-studio-page.ts` 中母带风格单选组定位和 `src/shared/qishui.ts` 中新增错误映射；同步撤销此交接记录。
