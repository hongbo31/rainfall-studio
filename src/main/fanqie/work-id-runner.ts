import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { DateTime } from "luxon";
import type { FanqieCatalogRow } from "../../shared/fanqie-catalog";
import type { FanqieWorkIdCandidate, FanqieWorkIdIssue, FanqieWorkIdSave, FanqieWorkIdStatus } from "../../shared/fanqie-work-id-backfill";
import { fanqieBrowserFailureCode } from "./browser-errors";

type SearchPage = {
  accountKey: string;
  search: (title: string) => Promise<FanqieCatalogRow[]>;
  verify: () => Promise<void>;
};
type Options = {
  available: () => boolean;
  generation: () => number | string;
  list: (accountId: string, runId: string, check: () => void) => Promise<FanqieWorkIdCandidate[]>;
  save: (input: FanqieWorkIdSave) => Promise<"saved" | "already_saved" | "conflict">;
  withPage: (accountId: string, runId: string, check: () => void, action: (page: SearchPage) => Promise<void>) => Promise<void>;
};
type Run = {
  status: FanqieWorkIdStatus;
  generation: ReturnType<Options["generation"]>;
  candidates?: FanqieWorkIdCandidate[];
  task?: Promise<void>;
};

const lookupTitle = (title: string) => title.trim().normalize("NFC");
const idPattern = /^[1-9]\d{4,24}$/u;
const protectedPageReasons = new Set([
  "FANQIE_LOGIN_REQUIRED", "FANQIE_ACCOUNT_ID_UNVERIFIED", "FANQIE_ACCOUNT_IDENTITY_MISMATCH", "FANQIE_ACCOUNT_ALREADY_BOUND",
  "FANQIE_CATALOG_PAGE_CHANGED", "FANQIE_CATALOG_PAGE_REQUIRED", "FANQIE_CATALOG_SCOPE_CHANGED", "FANQIE_CATALOG_LAYOUT_CHANGED",
  "FANQIE_PAGE_SCOPE_CHANGED", "FANQIE_WORK_ID_RATE_LIMITED", "FANQIE_BROWSER_PAGE_CLOSED", "FANQIE_BROWSER_CONNECTION_REQUIRED",
]);
const retryableSearchReasons = new Set(["FANQIE_WORK_ID_SEARCH_TIMEOUT", "FANQIE_WORK_ID_SEARCH_FAILED"]);
const failureCode = (error: unknown) => error instanceof Error && /^[A-Z][A-Z0-9_]{1,119}$/u.test(error.message)
  ? error.message : fanqieBrowserFailureCode(error);

function creationTime(value: string) {
  const text = value.trim().replaceAll("/", "-").replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(text)) return;
  const date = DateTime.fromISO(text, { zone: "Asia/Shanghai" });
  return date.isValid ? date.toMillis() : undefined;
}

function identify(candidate: FanqieWorkIdCandidate, rows: FanqieCatalogRow[]): string | FanqieWorkIdIssue {
  const title = candidate.title;
  if (candidate.ambiguous) return { title, outcome: "needs_review", reason: "FANQIE_WORK_ID_LOCAL_TITLE_AMBIGUOUS" };
  const exact = rows.filter(row => lookupTitle(row.title) === lookupTitle(title));
  if (!exact.length) return { title, outcome: "not_found" };
  const baseline = new Set(candidate.baselineIds ?? []);
  const matches = new Map(exact.filter(row => !baseline.has(row.id) && idPattern.test(row.id)).map(row => [row.id, row]));
  const submittedAt = candidate.submittedAt && creationTime(candidate.submittedAt);
  if (submittedAt) {
    for (const [id, row] of matches) {
      const observed = creationTime(row.createdAtText);
      if (observed !== undefined && Math.abs(observed - submittedAt) > 10 * 60_000) matches.delete(id);
    }
  }
  const match = matches.size === 1 ? matches.values().next().value : undefined;
  if (match && !(submittedAt && exact.length > 1 && creationTime(match.createdAtText) === undefined)) return match.id;
  return { title, outcome: "needs_review", reason: "FANQIE_WORK_ID_MATCH_UNVERIFIED" };
}

export function createFanqieWorkIdRunner(options: Options) {
  const runs = new Map<string, Run>();
  const current = (run: Run) => options.available() && options.generation() === run.generation;

  function check(run: Run) {
    if (!current(run)) throw Error("WORKSPACE_CHANGED");
    if (run.status.stopRequested) throw Error("FANQIE_WORK_ID_STOPPED");
  }

  function note(run: Run, issue: FanqieWorkIdIssue) {
    const { status } = run;
    status.issues.push(issue);
    if (issue.outcome === "not_found") status.notFound++;
    else if (issue.outcome === "needs_review") status.needsReview++;
    else status.failed++;
  }

  async function search(run: Run, page: SearchPage, title: string) {
    try { return await page.search(title); }
    catch (error) {
      if (!retryableSearchReasons.has(failureCode(error))) throw error;
      await delay(250);
      check(run);
      return page.search(title);
    }
  }

  async function query(run: Run, page: SearchPage) {
    const { status, candidates } = run;
    if (!candidates) return;
    const memo = new Map<string, FanqieCatalogRow[]>();
    let consecutiveErrors = 0;
    while (status.checked < candidates.length) {
      check(run);
      const candidate = candidates[status.checked];
      status.currentTitle = candidate.title;
      const key = lookupTitle(candidate.title);
      if (candidate.accountKey && page.accountKey !== candidate.accountKey)
        throw Error("FANQIE_ACCOUNT_IDENTITY_MISMATCH");
      let rows: FanqieCatalogRow[];
      try {
        rows = memo.get(key) ?? await search(run, page, candidate.title);
        check(run);
        if (memo.size >= 64 && !memo.has(key)) {
          const oldest = memo.keys().next().value;
          if (oldest !== undefined) memo.delete(oldest);
        }
        memo.set(key, rows);
      } catch (error) {
        check(run);
        const reason = failureCode(error);
        if (protectedPageReasons.has(reason)) throw error;
        if (reason === "FANQIE_WORK_ID_SEARCH_TOO_BROAD") {
          note(run, { title: candidate.title, outcome: "needs_review", reason });
          status.checked++;
          consecutiveErrors = 0;
          continue;
        }
        note(run, { title: candidate.title, outcome: "failed", reason });
        status.checked++;
        if (++consecutiveErrors >= 3 && status.checked < candidates.length) throw error;
        continue;
      }
      consecutiveErrors = 0;
      const match = identify(candidate, rows);
      if (typeof match !== "string") note(run, match);
      else {
        await page.verify();
        check(run);
        const result = await options.save({ accountId: status.accountId, accountKey: page.accountKey,
          candidate, officialWorkId: match });
        if (result === "conflict") note(run, { title: candidate.title, outcome: "needs_review", reason: "FANQIE_WORK_ID_RECORD_CHANGED" });
        else status.filled++;
      }
      status.checked++;
    }
  }

  async function execute(run: Run) {
    const { status } = run;
    try {
      check(run);
      run.candidates ??= await options.list(status.accountId, status.runId, () => check(run));
      check(run);
      status.total = run.candidates.length;
      if (status.checked < status.total) {
        status.phase = "running";
        const deadline = Date.now() + 30_000;
        for (;;) {
          check(run);
          try {
            await options.withPage(status.accountId, status.runId, () => check(run), page => {
              status.reason = undefined;
              return query(run, page);
            });
            break;
          } catch (error) {
            if (failureCode(error) !== "FANQIE_BROWSER_BUSY" || Date.now() >= deadline) throw error;
            status.reason = "FANQIE_BROWSER_BUSY";
            await delay(500);
          }
        }
      }
      check(run);
      status.phase = "completed";
      status.reason = undefined;
    } catch (error) {
      const reason = failureCode(error);
      status.phase = status.stopRequested ? "stopped" : reason === "FANQIE_LOGIN_REQUIRED" ? "login_required" : "failed";
      status.reason = status.stopRequested ? undefined : reason;
    } finally {
      status.currentTitle = undefined;
      run.task = undefined;
      if (status.phase !== "login_required") run.candidates = undefined;
    }
  }

  const launch = (run: Run) => { run.task = Promise.resolve().then(() => execute(run)); };
  const read = (accountId: string) => {
    const run = runs.get(accountId);
    return run && current(run) ? run : undefined;
  };
  const snapshot = (run: Run) => ({ ...run.status, issues: [...run.status.issues] });
  return {
    status(accountId: string) {
      const run = read(accountId);
      return run ? snapshot(run) : null;
    },
    start(accountId: string) {
      if (!options.available()) throw Error("PRODUCTION_REQUIRED");
      const existing = read(accountId);
      if (existing?.task || existing?.status.phase === "login_required") return snapshot(existing);
      const run: Run = { generation: options.generation(), status: {
        accountId, runId: randomUUID(), phase: "loading", total: 0, checked: 0,
        filled: 0, notFound: 0, needsReview: 0, failed: 0, issues: [],
      } };
      runs.set(accountId, run);
      launch(run);
      return snapshot(run);
    },
    resume(accountId: string) {
      const run = read(accountId);
      if (!run) return null;
      if (!run.task && run.status.phase === "login_required") {
        run.status.phase = "loading";
        run.status.reason = undefined;
        launch(run);
      }
      return snapshot(run);
    },
    stop(accountId: string) {
      const run = read(accountId);
      if (!run) return null;
      if (run.task) run.status.stopRequested = true;
      else if (run.status.phase === "login_required") {
        run.status.phase = "stopped";
        run.status.reason = undefined;
        run.candidates = undefined;
      }
      return snapshot(run);
    },
  };
}
