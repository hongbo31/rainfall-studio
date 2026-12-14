import { defaultTianyinLyricOptions, tianyinPromptLimit, tianyinWriter, tianyinWriters, type TianyinLyricOptions } from "../../shared/tianyin-lyrics";
import type { PlatformAccount } from "../../shared/platform-accounts";

export function TianyinLyricFields({ value, change, accounts }: {
  value: TianyinLyricOptions; change: (next: TianyinLyricOptions) => void; accounts: PlatformAccount[];
}) {
  const writer = tianyinWriter(value.writer);
  return <div className="form-grid">
    <label>网易天音账号<select required value={value.accountId ?? ""}
      onChange={event => change({ ...value, accountId: event.target.value || undefined })}>
      <option value="">{accounts.length ? "选择网易云音乐账号" : "暂无网易云音乐账号"}</option>
      {value.accountId && !accounts.some(account => account.id === value.accountId) && <option value={value.accountId} disabled>原账号不可用</option>}
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>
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
