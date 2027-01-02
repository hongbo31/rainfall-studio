import { doubaoNamePrompt, doubaoRewritePrompt, doubaoScorePrompt, readDoubaoGeneration, readDoubaoNames, readDoubaoRewrite, readDoubaoScore } from "./doubao-turns";
import { randomUUID } from "node:crypto";
import { doubaoLyricSchemas, type DoubaoLyricStart, type DoubaoLyricRun } from "../shared/doubao-lyrics";
import type { LyricBlueprintCount } from "../shared/lyric-blueprints";
import { recordDoubaoTitles, recentEngineTitles } from "./doubao-lyrics-history";
import {
  lyricGenerationMessages, lyricNamingMessages, lyricReviewMessages,
  readLyricGeneration, readLyricNames, readLyricReview, type LyricCompositionMode, type LyricNamePair, type LyricPipelineDraft,
} from "./lyric-pipeline";
import { requestedLyricReferenceCount } from "./lyric-blueprints";
import { LyricReferenceHistory } from "./lyric-reference-history";
import { retainUniqueLyricTitles } from "./lyric-title-repair";
import type { Repository } from "./database";

type Owner = NonNullable<DoubaoLyricRun["owner"]> & { templateContent?: string; styleReferenceId?: string; kind?: LyricCompositionMode; theme?: string; guidance?: string };
type Job = DoubaoLyricRun & {
  workflow?: "compose-review-name";
  separateTurns?: boolean;
  template: string;
  styleReferenceId?: string;
  kind?: LyricCompositionMode;
  theme?: string;
  guidance?: string;
  requiredCount?: LyricBlueprintCount;
  draft?: LyricPipelineDraft & { blueprints?: string[] };
  referenceTitles?: string[];
  turnId?: string;
  corrections: number;
  correction?: string;
  retained?: Partial<LyricNamePair>;
};
const activePrefix = "doubao-lyrics:active:";
const jobKey = (id: string) => "doubao-lyrics:job:" + id;
const latestKey = (id: string) => "doubao-lyrics:latest:" + id;
const live = (job: DoubaoLyricRun) => job.state === "queued" || job.state === "running";

function reviewOutcome(settings: DoubaoLyricRun["reviewSettings"], round: number, score: number): Pick<DoubaoLyricRun, "phase" | "targetMet"> {
  if (!settings) return { phase: "title" };
  const targetMet = score >= settings.targetScore;
  if (targetMet || round >= settings.maxRounds) return { phase: "title", targetMet };
  return { phase: "review", targetMet: undefined };
}

function publicRun(job: Job): DoubaoLyricRun {
  const { workflow, separateTurns, template, styleReferenceId, draft, referenceTitles, turnId, corrections, correction, kind, theme, guidance, requiredCount, retained, ...run } = job;
  return run;
}

export class DoubaoLyrics {
  private readonly references: LyricReferenceHistory;

  constructor(readonly repo: Repository, private readonly onChange?: () => void) {
    this.references = new LyricReferenceHistory(repo);
  }
  private get(id: string): Job {
    const job = this.repo.maybe("settings", jobKey(id))?.job as Job | undefined;
    if (!job) throw Error("DOUBAO_RUN_MISSING");
    return job;
  }
  private save(job: Job) {
    this.repo.save("settings", { id: jobKey(job.requestId), job });
    if (!live(job)) this.repo.db.prepare("DELETE FROM settings WHERE id = ?").run(activePrefix + job.requestId);
    return publicRun(job);
  }

  private saveReview(job: Job, review: NonNullable<LyricPipelineDraft["review"]>, lyrics: string,
    outcome: Pick<DoubaoLyricRun, "phase" | "targetMet">) {
    const current = { ...review, round: job.round + 1, lyrics };
    const reviews = [...(job.reviews ?? []), current];
    // Keep iterating on the latest draft. Only choose a winner when naming after an unmet cap.
    const selected = outcome.targetMet === false
      ? reviews.reduce((best, entry) => entry.score >= best.score ? entry : best)
      : current;
    const { round, lyrics: selectedLyrics, ...assessment } = selected;
    return this.save({ ...job, ...outcome, round: current.round, score: selected.score,
      selectedRound: outcome.targetMet === false ? round : undefined,
      draft: { ...job.draft!, lyrics: selectedLyrics, review: assessment },
      reviews, turnId: undefined, corrections: 0, correction: undefined });
  }

  private recentTitles(job: Job) {
    const recent = recentEngineTitles(this.repo, "template:" + job.promptTemplateId, job.promptTemplateId, job.template);
    return [...new Set([...recent, ...(job.referenceTitles ?? [])])];
  }

  start(raw: DoubaoLyricStart, owner?: Owner) {
    const { reviewPolicy: _savedPolicy, reviewSettings: _savedSettings, ...input } = doubaoLyricSchemas["doubaoLyrics.start"].parse(raw);
    return this.create(input, owner);
  }

  startReviewed(raw: DoubaoLyricStart, owner?: Owner) {
    const input = doubaoLyricSchemas["doubaoLyrics.startReviewed"].parse(raw);
    return this.create({ ...input, ...input.reviewSettings }, owner);
  }

  private create(input: DoubaoLyricStart, owner?: Owner) {
    return this.repo.transaction(() => {
      const existing = this.repo.maybe("settings", jobKey(input.requestId))?.job as Job | undefined;
      if (existing) {
        if (existing.accountId !== input.accountId || existing.promptTemplateId !== input.promptTemplateId || existing.promptText !== input.promptText || existing.styleGuidance !== input.styleGuidance ||
            existing.mode !== input.mode || existing.maxRounds !== input.maxRounds || existing.targetScore !== input.targetScore ||
            !!existing.reviewSettings !== !!input.reviewSettings ||
            existing.owner?.attemptId !== owner?.attemptId || existing.owner?.runId !== owner?.runId || existing.owner?.itemId !== owner?.itemId)
          throw Error("DOUBAO_REQUEST_CONFLICT");
        return publicRun(existing);
      }
      const account = this.repo.maybe("accounts", input.accountId);
      if (!account || account.provider !== "doubao_web" || account.deleted) throw Error("DOUBAO_ACCOUNT_REQUIRED");
      const template = (owner ? owner.templateContent : input.promptText) ?? this.repo.maybe("promptTemplates", input.promptTemplateId)?.content;
      if (typeof template !== "string" || !template.trim()) throw Error("DOUBAO_ENGINE_REQUIRED");
      const job: Job = { ...input, workflow: "compose-review-name", separateTurns: true, template, kind: owner?.kind, theme: owner?.theme,
        guidance: owner ? owner.guidance : input.styleGuidance,
        ...(owner?.styleReferenceId && { styleReferenceId: owner.styleReferenceId }),
        requiredCount: owner?.styleReferenceId ? 0 : requestedLyricReferenceCount(this.repo, input.promptTemplateId, template), reviews: [],
        ...(owner && { owner: { runId: owner.runId, itemId: owner.itemId, attemptId: owner.attemptId } }),
        state: "queued", phase: "generate", round: 0, corrections: 0 };
      this.repo.save("settings", { id: activePrefix + job.requestId, accountId: job.accountId, requestId: job.requestId, mode: job.mode });
      if (!owner) this.repo.save("settings", { id: latestKey(job.accountId), requestId: job.requestId });
      if (this.onChange) setImmediate(this.onChange);
      return this.save(job);
    });
  }
  status(input: { accountId: string; requestId?: string }) {
    const id = input.requestId ?? this.repo.maybe("settings", latestKey(input.accountId))?.requestId;
    if (!id) return null;
    const job = this.repo.maybe("settings", jobKey(id))?.job as Job | undefined;
    if (!job) return null;
    if (job.accountId !== input.accountId) throw Error("DOUBAO_RUN_MISSING");
    return publicRun(job);
  }
  ready() {
    return this.repo.settingsByPrefix(activePrefix).map(row => {
      const requestId = String(row.requestId);
      return { accountId: String(row.accountId), requestId, mode: row.mode as DoubaoLyricStart["mode"],
        ...this.dispatchContext(requestId) };
    });
  }
  dispatchContext(id: string) {
    const job = this.repo.maybe("settings", jobKey(id))?.job as Job | undefined;
    return job && live(job) ? { owner: job.owner } : undefined;
  }
  recover() {
    for (const row of this.ready()) {
      const job = this.get(row.requestId);
      if (job.turnId) this.fail(job.requestId, "DOUBAO_REPLY_INTERRUPTED", job.turnId);
      else if (job.workflow !== "compose-review-name") {
        const upgraded = this.upgrade(job);
        if (upgraded) this.save(upgraded);
        else this.fail(job.requestId, "DOUBAO_WORKFLOW_REPLACED");
      }
    }
  }

  private upgrade(job: Job): Job | undefined {
    if (job.workflow === "compose-review-name") return job;
    if (job.turnId || typeof job.template !== "string" || !job.template.trim()) return;
    const next: Job = { ...job, workflow: "compose-review-name", corrections: 0, correction: undefined };
    if (job.phase === "generate") {
      return { ...next, requiredCount: job.styleReferenceId ? 0 : requestedLyricReferenceCount(this.repo, job.promptTemplateId, job.template) };
    }

    const previousDraft = job.draft;
    if (!previousDraft || !job.kind) return;
    const generated = readLyricGeneration(JSON.stringify({
      kind: job.kind, style: previousDraft.style, lyrics: previousDraft.lyrics, language: previousDraft.language,
      referenceTitles: job.referenceTitles ?? previousDraft.blueprints ?? [], referenceTheme: previousDraft.referenceTheme,
    }), job.kind);
    if (!generated) return;
    const previousReview = job.reviews?.at(-1);
    const savedReview = previousReview && previousReview.lyrics === generated.draft.lyrics
      ? readLyricReview(JSON.stringify(previousReview)) : null;
    const review = savedReview?.review;
    return {
      ...next, referenceTitles: generated.referenceTitles,
      draft: review ? { ...generated.draft, review } : generated.draft,
      ...(generated.kind === "vocal" && review
        ? reviewOutcome(job.reviewSettings, job.round, review.score)
        : { phase: generated.kind === "vocal" ? "review" : "title", targetMet: undefined }),
    };
  }

  private messages(job: Job) {
    const feedback = job.correction;
    if (job.phase === "generate") return lyricGenerationMessages({
      template: job.template, kind: job.kind, referenceCount: job.requiredCount,
      excludedReferences: job.requiredCount === 0 ? [] : this.references.recent(job.promptTemplateId),
      context: job.theme ? { theme: job.theme } : undefined, guidance: job.guidance, feedback,
    });
    if (job.separateTurns) {
      const draft = job.draft!;
      const prompt = job.phase === "review" ? doubaoScorePrompt(draft)
        : job.phase === "rewrite" ? doubaoRewritePrompt(draft, job.reviews!.at(-1)!.analysis)
        : doubaoNamePrompt(draft, this.recentTitles(job), job.retained ?? {});
      return [{ role: "user" as const, content: feedback ? prompt + "\n\n本轮更正：" + feedback : prompt }];
    }
    if (job.phase === "review") return lyricReviewMessages(job.draft!, {
      template: job.template, theme: job.theme, referenceTitles: job.referenceTitles, guidance: job.guidance, feedback,
    });
    const excludedTitles = this.recentTitles(job);
    const { retained } = retainUniqueLyricTitles(job.retained ?? {}, excludedTitles);
    return lyricNamingMessages(job.draft!, { excludedTitles, ...(job.styleReferenceId && { template: job.template }), retained, language: job.draft?.language, feedback });
  }

  next(id: string) {
    return this.repo.transaction(() => {
      const saved = this.get(id);
      if (!live(saved) || saved.turnId) return null;
      const job = this.upgrade(saved);
      if (!job) {
        this.save({ ...saved, state: "failed", reason: "DOUBAO_WORKFLOW_REPLACED" });
        return null;
      }
      const messages = this.messages(job);
      const prompt = (job.phase === "generate" ? [...messages].reverse() : messages)
        .map(message => message.content).join("\n\n");
      const turnId = randomUUID();
      this.save({ ...job, state: "running", turnId });
      return { prompt, turnId, phase: job.phase, accountId: job.accountId, mode: job.mode };
    });
  }
  answer(id: string, raw: string, turnId: string) {
    return this.repo.transaction(() => {
      const job = this.get(id);
      if (!live(job) || !job.turnId || job.turnId !== turnId) return publicRun(job);
      if (job.workflow !== "compose-review-name") return this.fail(id, "DOUBAO_REPLY_INTERRUPTED", turnId);
      let correction = "回复格式或字段不符合要求，请按指定 JSON 完整返回。";
      if (job.phase === "generate") {
        const reply = readDoubaoGeneration(raw, job.kind, job.requiredCount, job.template);
        if (reply && this.references.accept(job.promptTemplateId, job.requestId, reply.referenceTitles)) {
          return this.save({ ...job, kind: reply.kind, draft: reply.draft, referenceTitles: reply.referenceTitles,
            turnId: undefined, phase: reply.kind === "vocal" ? "review" : "title", corrections: 0, correction: undefined });
        }
        if (reply) correction = "请从排除清单以外重新选择借鉴歌曲，确保名称不重复。";
      } else if (job.phase === "review" && job.separateTurns) {
        const review = readDoubaoScore(raw);
        if (review) {
          const targetMet = review.score >= job.targetScore;
          // The first assessment is for the original. Each subsequent assessment follows one rewrite.
          const finish = targetMet || job.round >= job.maxRounds;
          return this.saveReview(job, review, job.draft!.lyrics!, {
            phase: finish ? "title" : "rewrite", targetMet: finish ? targetMet : undefined,
          });
        }
        correction = "请只返回【需要优化内容】和[评分]：0～100 的整数，不要附带修改稿。";
      } else if (job.phase === "rewrite") {
        const lyrics = readDoubaoRewrite(raw);
        if (lyrics) {
          return this.save({ ...job, draft: { ...job.draft!, lyrics },
            phase: "review", targetMet: undefined,
            turnId: undefined, corrections: 0, correction: undefined });
        }
        correction = "请仅返回完整的成品歌词，不要附加评分、诊断或改动说明。";
      } else if (job.phase === "review") {
        const result = readLyricReview(raw);
        if (result) {
          const { lyrics, review } = result;
          return this.saveReview(job, review, lyrics, reviewOutcome(job.reviewSettings, job.round + 1, review.score));
        }
      } else {
        const excludedTitles = this.recentTitles(job);
        const accepted = retainUniqueLyricTitles(job.retained ?? {}, excludedTitles).retained;
        const proposed = job.separateTurns ? readDoubaoNames(raw) : readLyricNames(raw);
        const { retained } = retainUniqueLyricTitles({ ...proposed, ...accepted }, excludedTitles);
        if (retained.title && retained.alternateTitle) {
          const pair = { title: retained.title, alternateTitle: retained.alternateTitle };
          recordDoubaoTitles(this.repo, job.promptTemplateId, pair);
          return this.save({ ...job, state: "completed", turnId: undefined, result: {
            ...pair, style: job.draft!.style,
            ...(job.draft!.lyrics === undefined ? {} : { lyrics: job.draft!.lyrics }),
            ...(job.referenceTitles?.length ? { blueprints: job.referenceTitles } : {}),
          } });
        }
        job.retained = retained;
        correction = "请避开重复名称，只调整缺少的名称，按歌名1｜标签，歌名2｜标签返回两组不同的名称。";
      }
      if (job.corrections >= 2) return this.fail(id, "DOUBAO_REPLY_INVALID", turnId);
      return this.save({ ...job, turnId: undefined, corrections: job.corrections + 1, correction });
    });
  }
  fail(id: string, reason: string, turnId?: string) {
    return this.repo.transaction(() => {
      const job = this.get(id);
      if (!live(job) || (turnId && job.turnId !== turnId)) return publicRun(job);
      return this.save({ ...job, state: "failed", turnId: undefined, reason });
    });
  }
  stop(input: { accountId: string; requestId: string }) {
    return this.repo.transaction(() => {
      const job = this.get(input.requestId);
      if (job.accountId !== input.accountId) throw Error("DOUBAO_RUN_MISSING");
      if (!live(job)) return publicRun(job);
      if (this.onChange) setImmediate(this.onChange);
      return this.save({ ...job, state: "stopped", turnId: undefined });
    });
  }
}
