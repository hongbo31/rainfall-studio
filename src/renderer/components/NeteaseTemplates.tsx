import React from "react";
import { neteaseOptions, neteaseTemplateNameLimit, neteaseTemplateSchema, type NeteaseTemplate } from "../../shared/netease-album";

const tagFields = [
  ["genres", "曲风标签", 2],
  ["moods", "情绪标签", 3],
  ["scenes", "场景标签", 3],
] as const;

export default function NeteaseTemplates({ value, onChange }: {
  value: NeteaseTemplate; onChange: (template: NeteaseTemplate) => void;
}) {
  const folders = (["name", "aName", "bName"] as const).map(key => {
    const label = { name: "模板名称", aName: "A名称", bName: "B名称" }[key];
    const field = neteaseTemplateSchema.shape[key];
    return <label key={key}>{label}<input required maxLength={key === "name" ? neteaseTemplateNameLimit : field.maxLength ?? undefined} value={value[key]}
      aria-invalid={!!value[key] && !field.safeParse(value[key]).success}
      onChange={event => onChange({ ...value, [key]: event.target.value })} /></label>;
  });
  const select = (key: Exclude<keyof typeof neteaseOptions, "genres" | "moods" | "scenes">, label: string) =>
    <label>{label}<select required value={value[key] ?? ""} onChange={event => {
      const next = { ...value, [key]: event.target.value };
      if (key === "songVersion" && value.songVersion === value.albumVersion) next.albumVersion = next.songVersion;
      if (key === "ai" && next.ai === "否") delete next.aiTool;
      if (!next.aiTool || next.aiTool !== "其他") delete next.otherAiTool;
      onChange(next);
    }}>
      {key === "aiTool" && <option value="" disabled>请选择 AI 工具</option>}
      {neteaseOptions[key].map(option => <option key={option} value={option}>{option}</option>)}
    </select></label>;
  return <>
    {folders}
    <label>专辑<input required maxLength={100} value={value.album} onChange={event => onChange({ ...value, album: event.target.value })} /></label>
    {select("albumType", "专辑类型")}
    {select("songType", "歌曲类型")}
    {select("songVersion", "歌曲版本")}
    {select("albumVersion", "专辑版本")}
    {select("language", "语种")}
    {select("ai", "是否为 AI 作品")}
    {value.ai === "是" && <>
      {select("aiTool", "AI 工具")}
      {value.aiTool === "其他" && <label>其他 AI 工具名称<input required maxLength={100}
        value={value.otherAiTool ?? ""} onChange={event => onChange({ ...value, otherAiTool: event.target.value })} /></label>}
    </>}
    {tagFields.map(([key, label, limit]) => {
      const selected: readonly string[] = value[key];
      return <fieldset key={key} className="netease-tags" aria-label={label}>
        <legend>{label}<small className="muted">{key !== "genres" && "选填 · "}{selected.length}/{limit}</small></legend>
        <div>
          {neteaseOptions[key].map(option => {
            const checked = selected.includes(option);
            return <label key={option} className="check">
              <input type="checkbox" checked={checked} disabled={!checked && selected.length >= limit}
                onChange={() => onChange({ ...value, [key]: checked ? selected.filter(x => x !== option) : [...selected, option] })} />
              {option}
            </label>;
          })}
        </div>
      </fieldset>;
    })}
    <label className="artist-prompt-field">风格描述
      <textarea required rows={3} maxLength={2000} placeholder="用于站内笔记的 AI 润色" value={value.description}
        onChange={event => onChange({ ...value, description: event.target.value })} />
    </label>
    {select("authorization", "版权授权类型")}
    {select("verification", "是否输入验证码")}
    <small className="muted artist-prompt-field">
      {value.verification === "是" ? "官网支持时可在手机授权读取验证码，也可本人输入后回填。" : "本人在官网输入验证码，最长等待 24 小时。"}
      协议阅读与签约由本人在官网确认。
    </small>
  </>;
}
