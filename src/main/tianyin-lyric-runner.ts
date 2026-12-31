type Ticket = { requestId: string };
type Result = { title: string; lyrics: string };
type Turn = { owner?: { runId: string; attemptId: string }; requestId: string; turnId: string; accountId: string; writer: string; prompt: string };
type Dependencies = {
  available(): boolean;
  rpc(method: string, input?: unknown): Promise<{ ok: boolean; value?: any; error?: { code: string } }>;
  generate(input: Omit<Turn, "turnId">, accept: (result: Result) => Promise<void>): Promise<void>;
};

/** 网易天音计划作词执行器：Core 排队 → 这里驱动受控浏览器完成 → 回报歌词。 */
export class TianyinLyricRunner {
  private readonly active = new Set<string>();
  private polling = false;
  private pendingWake = false;
  private epoch = 0;
  constructor(private readonly deps: Dependencies) {}
  close() { this.epoch++; }
  wake() {
    if (this.polling) { this.pendingWake = true; return; }
    void this.pump().catch(() => undefined);
  }
  private async call<T>(action: string, input?: unknown): Promise<T> {
    const r = await this.deps.rpc("internal.tianyinLyrics." + action, input ?? {});
    if (!r.ok) throw Error(r.error?.code ?? "TIANYIN_WORKER_FAILED");
    return r.value as T;
  }
  async pump() {
    if (!this.deps.available() || this.polling) return;
    this.polling = true;
    const epoch = this.epoch;
    try {
      const tickets = await this.call<Ticket[]>("ready");
      for (const ticket of tickets) {
        if (!this.deps.available() || epoch !== this.epoch) return;
        if (this.active.has(ticket.requestId)) continue;
        this.active.add(ticket.requestId);
        try { await this.execute(ticket); } finally { this.active.delete(ticket.requestId); }
      }
    } finally {
      this.polling = false;
      if (this.pendingWake) { this.pendingWake = false; this.wake(); }
    }
  }
  private async execute(ticket: Ticket) {
    let turnId: string | undefined;
    let answered = false;
    try {
      const turn = await this.call<Turn | null>("next", { requestId: ticket.requestId });
      if (!turn) return;
      turnId = turn.turnId;
      // Core can reject a returned title or lyric. Check it while the result tab is still available.
      const { requestId, accountId, writer, prompt, owner } = turn;
      await this.deps.generate({ requestId, accountId, writer, prompt, owner }, async result => {
        const job = await this.call<{ state: string; reason?: string }>("answer", { requestId, turnId, ...result });
        answered = true;
        if (job?.state === "failed") throw Error(job.reason ?? "TIANYIN_BROWSER_ACTION_FAILED");
      });
    } catch (error) {
      if (answered) return;
      const code = error instanceof Error ? error.message : "";
      const reason = /^TIANYIN_[A-Z_]{1,80}$/u.test(code) || code === "MODULE_NOT_OPEN" ? code
        : turnId ? "TIANYIN_BROWSER_ACTION_FAILED" : "TIANYIN_BROWSER_UNAVAILABLE";
      await this.call("fail", { requestId: ticket.requestId, reason, turnId }).catch(() => undefined);
    }
  }
}
