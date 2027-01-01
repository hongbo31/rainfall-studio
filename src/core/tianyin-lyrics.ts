import { randomUUID } from "node:crypto";
import { tianyinPromptLimit, tianyinWriter } from "../shared/tianyin-lyrics";
import type { Repository } from "./database";

export type TianyinLyricOwner = { runId: string; itemId: string; attemptId: string };
export type TianyinLyricJob = {
  requestId: string;
  accountId?: string;
  writer: string;
  prompt: string;
  title: string;
  alternateTitle: string;
  style: string;
  owner?: TianyinLyricOwner;
  state: "queued" | "running" | "completed" | "failed" | "stopped";
  reason?: string;
  /** 已认领但还没回报的浏览器轮次；runner 用它识别中断。 */
  turnId?: string;
  result?: { title?: string; lyrics: string };
  createdAt?: string;
  updatedAt?: string;
};
const activePrefix = "tianyin-lyrics:active:";
const jobKey = (id: string) => "tianyin-lyrics:job:" + id;
const live = (job: TianyinLyricJob) => job.state === "queued" || job.state === "running";

function clean(value: unknown, field: string, limit: number) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw Error("TIANYIN_" + field + "_REQUIRED");
  if (text.length > limit) throw Error("TIANYIN_" + field + "_INVALID");
  return text;
}

export class TianyinLyrics {
  constructor(readonly repo: Repository, private readonly onChange?: () => void) {}

  private get(id: string): TianyinLyricJob {
    const job = this.repo.maybe("settings", jobKey(id))?.job as TianyinLyricJob | undefined;
    if (!job) throw Error("TIANYIN_RUN_MISSING");
    return job;
  }
  private save(job: TianyinLyricJob) {
    job.updatedAt = new Date().toISOString();
    this.repo.save("settings", { id: jobKey(job.requestId), job });
    if (!live(job)) this.repo.db.prepare("DELETE FROM settings WHERE id = ?").run(activePrefix + job.requestId);
    return job;
  }

  start(input: { accountId?: string; requestId?: string; writer?: unknown; prompt?: unknown; title?: unknown; alternateTitle?: unknown; style?: unknown }, owner?: TianyinLyricOwner) {
    const accountId = this.requireAccount(input.accountId, !!owner);
    const writer = tianyinWriter(clean(input.writer, "WRITER", 20)).name;
    const prompt = clean(input.prompt, "PROMPT", tianyinPromptLimit);
    const title = clean(input.title, "TITLE", 200);
    const alternateTitle = clean(input.alternateTitle, "TITLE", 200);
    const style = clean(input.style, "STYLE", 200);
    const requestId = typeof input.requestId === "string" && input.requestId.trim() ? input.requestId.trim() : randomUUID();
    return this.repo.transaction(() => {
      const existing = this.repo.maybe("settings", jobKey(requestId))?.job as TianyinLyricJob | undefined;
      if (existing) {
        if (existing.accountId !== accountId || existing.writer !== writer || existing.prompt !== prompt || existing.owner?.attemptId !== owner?.attemptId ||
            existing.owner?.runId !== owner?.runId || existing.owner?.itemId !== owner?.itemId)
          throw Error("TIANYIN_REQUEST_CONFLICT");
        return existing;
      }
      const job: TianyinLyricJob = {
        requestId, accountId, writer, prompt, title, alternateTitle, style,
        ...(owner ? { owner } : {}),
        state: "queued",
        createdAt: new Date().toISOString(),
      };
      this.repo.save("settings", { id: activePrefix + requestId, requestId });
      if (this.onChange) setImmediate(this.onChange);
      return this.save(job);
    });
  }

  status(input: { requestId?: string }) {
    if (!input.requestId) return null;
    return this.repo.maybe("settings", jobKey(input.requestId))?.job as TianyinLyricJob | undefined ?? null;
  }
  ready() {
    return this.repo.settingsByPrefix(activePrefix).map(row => ({ requestId: String(row.requestId) }));
  }
  dispatchContext(id: string) {
    const job = this.status({ requestId: id });
    return job && live(job) ? { owner: job.owner } : undefined;
  }

  private requireAccount(accountId: string | undefined, allowLegacy: boolean) {
    const account = accountId && this.repo.maybe("accounts", accountId);
    if (!accountId || !account || account.deleted ||
        (account.provider !== "netease_tianyin" && !(allowLegacy && account.provider === "netease")))
      throw Error("TIANYIN_ACCOUNT_REQUIRED");
    return accountId;
  }
  /** 浏览器轮到它时领取一次，返回词人与文案；同一任务不会并发领取。 */
  next(requestId: string) {
    return this.repo.transaction(() => {
      const job = this.get(requestId);
      if (!live(job) || job.turnId) return null;
      const accountId = this.requireAccount(job.accountId, true);
      const turnId = randomUUID();
      this.save({ ...job, state: "running", turnId });
      return { requestId, turnId, accountId, writer: job.writer, prompt: job.prompt, owner: job.owner };
    });
  }
  answer(requestId: string, rawLyrics: string, turnId: string, rawTitle: string) {
    return this.repo.transaction(() => {
      const job = this.get(requestId);
      if (!live(job) || !job.turnId || job.turnId !== turnId) return job;
      const lyrics = (rawLyrics ?? "").trim();
      if (lyrics.length < 8) return this.save({ ...job, state: "failed", turnId: undefined, reason: "TIANYIN_RESULT_EMPTY" });
      const title = rawTitle.trim();
      if (!title || title.length > 200) return this.save({ ...job, state: "failed", turnId: undefined, reason: "TIANYIN_RESULT_TITLE_MISSING" });
      if (this.onChange) setImmediate(this.onChange);
      return this.save({ ...job, state: "completed", turnId: undefined, result: { title, lyrics } });
    });
  }
  fail(requestId: string, reason: string, turnId?: string) {
    return this.repo.transaction(() => {
      const job = this.get(requestId);
      if (!live(job) || (turnId && job.turnId !== turnId)) return job;
      return this.save({ ...job, state: "failed", turnId: undefined, reason });
    });
  }
  stop(requestId: string) {
    return this.repo.transaction(() => {
      const job = this.get(requestId);
      if (!live(job)) return job;
      return this.save({ ...job, state: "stopped", turnId: undefined });
    });
  }
  recover() {
    for (const { requestId } of this.ready()) {
      let job: TianyinLyricJob;
      try { job = this.get(requestId); } catch { continue; }
      if (live(job) && job.turnId) this.fail(requestId, "TIANYIN_REPLY_INTERRUPTED", job.turnId);
    }
  }
}
