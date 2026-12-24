import React, { useCallback, useId, useState } from "react";
import type { LyricStyleSource } from "../../shared/lyric-styles";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

export default function LyricStyleSourceSelect({ value, onChange, required }: {
  value: LyricStyleSource; onChange: (source: { promptTemplateId: string | null; lyricStyleId: string | null }) => void; required?: boolean;
}) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const name = useId();
  const [emptySelection, setEmptySelection] = useState<"custom" | "style">("custom");
  const kind = value.lyricStyleId ? "style" : value.promptTemplateId ? "custom" : emptySelection;
  const prompts = useCenterQuery(useCallback((): Promise<PromptSummary[]> => request("promptLibrary.list"), [request]), {
    key: `lyric-style-source-prompts:${data.mode}`, interval: 0,
  });
  const readStyles = useCallback((): Promise<string[]> => request("lyricStyles.options", {}), [request]);
  const styles = useCenterQuery(kind === "style" ? readStyles : null, { key: `lyric-style-source-options:${data.mode}`, interval: 0 });
  const select = (next: "custom" | "style") => {
    if (kind === next) return;
    setEmptySelection(next);
    onChange({ promptTemplateId: null, lyricStyleId: null });
  };
  const styleId = value.lyricStyleId ?? "", promptId = value.promptTemplateId ?? "";
  const query = kind === "style" ? styles : prompts;
  return <fieldset className="lyric-style-source">
    <legend>提示词来源</legend>
    <div className="button-row">
      <label className="check"><input type="radio" name={name} checked={kind === "custom"} onChange={() => select("custom")} />自定义提示词</label>
      <label className="check"><input type="radio" name={name} checked={kind === "style"} onChange={() => select("style")} />风格模块</label>
    </div>
    {kind === "style" ? <label>风格<select required value={styleId} onChange={event =>
      onChange({ promptTemplateId: null, lyricStyleId: event.target.value || null })}>
      <option value="">选择风格</option>
      {styleId && !styles.value?.includes(styleId) && <option value={styleId}>{styleId}</option>}
      {styles.value?.map(style => <option key={style} value={style}>{style}</option>)}
    </select></label> : <label>自定义提示词<select required={required} value={promptId} onChange={event =>
      onChange({ promptTemplateId: event.target.value || null, lyricStyleId: null })}>
      <option value="">{required ? "选择自定义提示词" : "不指定"}</option>
      {promptId && !prompts.value?.some(prompt => prompt.id === promptId) && <option value={promptId}>原提示词待核对</option>}
      {prompts.value?.map(prompt => <option key={prompt.id} value={prompt.id}>{prompt.name}</option>)}
    </select></label>}
    {kind === "style" && styleId && <small>每次作词随机选取一组风格描述词和歌词分析，生成歌词与两个歌名。</small>}
    {!!query.error && <button type="button" onClick={() => void query.refresh()}>重试读取提示词来源</button>}
    {kind === "style" && styles.value?.length === 0 && <small>暂无可用风格。</small>}
  </fieldset>;
}
