import { workflowLyricFields } from "../../shared/plan-workflow-fields";
import { defaultTianyinLyricOptions, tianyinPromptLimit, tianyinWriter, tianyinWriters, TianyinUpstreamFieldSchema, type TianyinLyricOptions } from "../../shared/tianyin-lyrics";
import type { PlatformAccount } from "../../shared/platform-accounts";

export function TianyinLyricFields({ value, change, accounts, legacyAccount, engineName, upstream, instrumental }: {
  value: TianyinLyricOptions; change: (next: TianyinLyricOptions) => void; accounts: PlatformAccount[];
  legacyAccount?: PlatformAccount;
  engineName?: string; upstream?: string; instrumental: boolean;
}) {
  const writer = tianyinWriter(value.writer);
  const source = value.promptSource ?? { kind: "custom" };
  const defaultField = instrumental ? "style" : "lyrics";
  return <div className="form-grid">
    <label>网易天音账号<select required value={value.accountId ?? ""}
      onChange={event => change({ ...value, accountId: event.target.value || undefined })}>
      <option value="">{accounts.length ? "选择网易天音账号" : "暂无网易天音账号"}</option>
      {legacyAccount && <option value={legacyAccount.id}>{legacyAccount.name} · 旧版网易云音乐关联</option>}
      {value.accountId && value.accountId !== legacyAccount?.id && !accounts.some(account => account.id === value.accountId) &&
        <option value={value.accountId} disabled>原账号不可用</option>}
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>
    <label>作词人<select aria-label="作词人" required value={value.writer}
      onChange={event => change({ ...value, writer: event.target.value })}>
      {tianyinWriters.map(row => <option key={row.name} value={row.name}>{row.name} · {row.style}</option>)}
    </select></label>
    <p className="muted" role="status">作词风格：{writer.style}（歌曲风格：{writer.musicStyle}）</p>
    <label>作词文案来源<select value={source.kind} onChange={event => {
      const kind = event.target.value;
      change({ ...value, promptSource: kind === "upstream" ? { kind, field: defaultField }
        : { kind: kind === "engine" ? "engine" : "custom" } });
    }}>
      {upstream ? <option value="upstream">{upstream}返回结果</option> : <option value="engine">发布平台提示词引擎</option>}
      <option value="custom">自定义作词文案</option>
    </select></label>
    {source.kind === "engine" && <p role="status">{engineName || "请为发布平台风格模板关联提示词引擎"}</p>}
    {source.kind === "upstream" && <label>上游返回字段<select value={source.field}
      onChange={event => change({ ...value, promptSource: { kind: "upstream", field: TianyinUpstreamFieldSchema.parse(event.target.value) } })}>
      {TianyinUpstreamFieldSchema.options.map(field => <option key={field} value={field}>{workflowLyricFields[field]}</option>)}
    </select></label>}
    {source.kind === "custom" && <label>作词文案<textarea aria-label="作词文案" required maxLength={tianyinPromptLimit}
      rows={6} placeholder="描述主题、情绪、故事或指定韵脚"
      value={value.prompt} onChange={event => change({ ...value, prompt: event.target.value })} /></label>}
  </div>;
}

export { defaultTianyinLyricOptions };
