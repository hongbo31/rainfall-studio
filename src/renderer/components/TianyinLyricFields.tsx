import { defaultTianyinLyricOptions, tianyinPromptLimit, tianyinWriter, tianyinWriters, type TianyinLyricOptions } from "../../shared/tianyin-lyrics";

export function TianyinLyricFields({ value, change }: {
  value: TianyinLyricOptions; change: (next: TianyinLyricOptions) => void;
}) {
  const writer = tianyinWriter(value.writer);
  return <div className="form-grid">
    <label>作词人<select aria-label="作词人" required value={value.writer}
      onChange={event => change({ ...value, writer: event.target.value })}>
      {tianyinWriters.map(row => <option key={row.name} value={row.name}>{row.name} · {row.style}</option>)}
    </select></label>
    <p className="muted" role="status">作词风格：{writer.style}（歌曲风格：{writer.musicStyle}）</p>
    <label>作词文案<textarea aria-label="作词文案" required maxLength={tianyinPromptLimit}
      rows={6} placeholder="描述主题、情绪、故事或指定韵脚，天音会按所选作词人的风格生成歌词"
      value={value.prompt} onChange={event => change({ ...value, prompt: event.target.value })} /></label>
    <p className="muted">网易天音只产出歌词：歌名自动取「计划名称-序号」，风格描述用所选作词人的曲风。</p>
  </div>;
}

export { defaultTianyinLyricOptions };