import type { DoubaoLyricOptions, DoubaoLyricRun } from "../shared/doubao-lyrics";
import type { DoubaoChat } from "./doubao-browser";
import { markBrowserStage, recordBrowserStep, withBrowserStepLog } from "./browser-step-log";

type Ticket = { owner?: DoubaoLyricRun["owner"]; requestId: string; accountId: string; mode: DoubaoLyricOptions["mode"] };
type Turn = { prompt: string; turnId: string };
type Dependencies = {
  stepLogRoot?: string;
  available(): boolean; generation(): number;
  rpc(method: string, input?: unknown): Promise<{ ok: boolean; value?: any; error?: { code: string } }>;
  beforeSubmit?: (requestId: string) => Promise<void>;
  withChat(accountId: string, mode: Ticket["mode"], signal: AbortSignal,
    run: (chat: DoubaoChat, reportFailure?: (reason: string) => Promise<void>) => Promise<void>, requestId: string,
    owner?: Ticket["owner"]): Promise<void>;
};
export class DoubaoLyricRunner {
  private readonly active = new Map<string, { ticket: Ticket; cancel: AbortController }>();
  private polling = false;
  private pendingWake = false;
  private epoch = 0;
  constructor(private readonly deps: Dependencies) {}
  close() {
    this.epoch++;
    for (const task of this.active.values()) task.cancel.abort();
  }
  stop(id: string) { this.active.get(id)?.cancel.abort(); }
  wake() {
    if (this.polling) { this.pendingWake = true; return; }
    void this.pump().catch(() => undefined);
  }
  private async call<T>(action: string, input?: unknown): Promise<T> {
    const r = await this.deps.rpc("internal.doubaoLyrics." + action, input ?? {});
    if (!r.ok) throw Error(r.error?.code ?? "DOUBAO_WORKER_FAILED");
    return r.value as T;
  }
  async pump() {
    if (!this.deps.available() || this.polling) return;
    this.polling = true;
    const generation = this.deps.generation(), epoch = this.epoch;
    try {
      const tickets = await this.call<Ticket[]>("ready");
      if (!this.deps.available() || generation !== this.deps.generation() || epoch !== this.epoch) return;
      const liveIds = new Set(tickets.map(ticket => ticket.requestId));
      const busyAccounts = new Set<string>();
      for (const { ticket, cancel } of this.active.values()) {
        if (!liveIds.has(ticket.requestId)) cancel.abort();
        busyAccounts.add(ticket.accountId);
      }
      for (const ticket of tickets) {
        if (busyAccounts.has(ticket.accountId)) continue;
        busyAccounts.add(ticket.accountId);
        const cancel = new AbortController();
        this.active.set(ticket.requestId, { ticket, cancel });
        const execute = () => this.execute(ticket, cancel.signal, generation, epoch);
        void (this.deps.stepLogRoot
          ? withBrowserStepLog(this.deps.stepLogRoot, "doubao_web", ticket.requestId, execute)
          : execute()).catch(() => false).then(settled => {
          this.active.delete(ticket.requestId);
          // A disconnected Core or an already claimed turn needs its next notification/heartbeat.
          if (settled) this.wake();
        });
      }
    } finally {
      this.polling = false;
      if (this.pendingWake) { this.pendingWake = false; this.wake(); }
    }
  }
  private async execute(ticket: Ticket, signal: AbortSignal, generation: number, epoch: number) {
    const current = () => !signal.aborted && this.deps.available() && generation === this.deps.generation() && epoch === this.epoch;
    let turnId: string | undefined;
    let settled = false;
    const { requestId } = ticket;
    try {
      markBrowserStage("doubao-chat-open");
      await this.deps.withChat(ticket.accountId, ticket.mode, signal, async (chat, reportFailure) => {
        while (current()) {
          markBrowserStage("doubao-next-turn");
          const turn = await this.call<Turn | null>("next", { requestId });
          if (!turn || !current()) return;
          turnId = turn.turnId;
          markBrowserStage("doubao-send-prompt");
          const beforeSubmit = this.deps.beforeSubmit;
          const reply = await chat.send(turn.prompt, beforeSubmit && (() => beforeSubmit(requestId)));
          if (!current()) return;
          const job = await this.call<DoubaoLyricRun>("answer", { requestId, turnId, reply });
          markBrowserStage("doubao-record-answer");
          turnId = undefined;
          if (job.state === "failed") await reportFailure?.(job.reason ?? "DOUBAO_REPLY_INVALID");
          if (job.state !== "running" && job.state !== "queued") { settled = true; return; }
        }
      }, requestId, ticket.owner);
    } catch (error) {
      if (!current()) return;
      const code = error instanceof Error ? error.message : "";
      // `turnId` is claimed before the browser fills and submits the prompt. It does
      // not prove that Doubao received it, so a generic Playwright/navigation error
      // must not be mislabeled as a platform-interrupted response.
      const reason = /^DOUBAO_[A-Z_]{1,80}$/u.test(code) || code === "MODULE_NOT_OPEN" ? code
        : turnId ? error instanceof Error && error.name === "TimeoutError"
          ? "DOUBAO_BROWSER_ACTION_TIMEOUT" : "DOUBAO_BROWSER_ACTION_FAILED"
          : "DOUBAO_BROWSER_UNAVAILABLE";
      await recordBrowserStep("stage", "error", turnId ? "doubao-send-prompt" : "doubao-chat-open", { code: reason });
      await this.call("fail", { requestId, reason, turnId });
      settled = true;
    }
    return settled;
  }
}
