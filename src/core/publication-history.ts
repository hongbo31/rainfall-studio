import { DateTime } from "luxon";
import { performance } from "node:perf_hooks";
import { productionDefaultTimezone as zone } from "../shared/production-schedule";
import { PlatformTargetSchema, publicationPlatforms, type PlatformTarget } from "../shared/platform-config";
import { workRecordingSinger } from "../shared/local-artist";
import { TmeAiSubmissionReceiptSchema } from "../shared/tme-ai-submission";
import { workVersionTitle } from "../shared/work-versions";
import type { PublicationHistoryExport, PublicationHistoryExportQuery, PublicationHistoryPage, PublicationHistoryQuery, PublicationHistoryRow } from "../shared/publication-history";
import { defaultFanqieAccountId } from "../shared/platform-accounts";
import { hash, type Row } from "./database";
import { workArchivePromptEngine } from "./download-archive";
import { externalTmeReceipts } from "./external-tme-receipt";
import { fanqieHistoryRecordSchema, fanqieUploadHistory } from "./fanqie-publication-history";
import type { Studio } from "./studio";

const pageSize = 50;
const label = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const normalized = (value: unknown) => label(value)?.normalize("NFKC").toLowerCase() ?? "";
type Timestamp = { day: string; time: string | null; order: number; source: "official" | "recorded" };
type PromptRef = { workId?: string; runId?: string; accountId?: string; singer?: string };
type Entry = Omit<PublicationHistoryRow, "day" | "time" | "timeSource"> & {
  uploaded: Timestamp | undefined;
  observed: number;
  promptRef?: PromptRef;
  promptRefs?: PromptRef[];
  normalizedTitle: string;
  normalizedSinger: string;
};

const timestampCacheLimit = 512;
const timestampCache = new Map<string, Timestamp | null>();
const timezoneOffsetCacheLimit = 2_048;
const timezoneOffsetCache = new Map<number, number | null>();
const historyResultCacheTtlMs = 10_000;
const historyResultCacheLimit = 8;
const historyResultCache = new WeakMap<Studio, Map<string, {
  expiresAt: number;
  publicationHistoryRevision: number;
  page: PublicationHistoryPage;
}>>();
const qishuiSourceCacheLimit = 50_000;
const qishuiSourceCache = new WeakMap<Studio, {
  expiresAt: number;
  publicationHistoryRevision: number;
  jobs: Array<{ runId: string; job: Row }>;
}>();
const isoTimestampPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/u;
const timestampFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function timestampParts(order: number) {
  return Object.fromEntries(timestampFormatter.formatToParts(order).map(part => [part.type, part.value]));
}

function wallClockMillis(parts: Record<string, string>) {
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const hour = Number(parts.hour), minute = Number(parts.minute), second = Number(parts.second);
  if (![year, month, day, hour, minute, second].every(Number.isInteger) || year < 1 ||
    month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 ||
    minute < 0 || minute > 59 || second < 0 || second > 59) return;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function timezoneOffsetForMinute(minuteStart: number): number | undefined {
  const cached = timezoneOffsetCache.get(minuteStart);
  if (cached !== undefined) {
    timezoneOffsetCache.delete(minuteStart);
    timezoneOffsetCache.set(minuteStart, cached);
    return cached ?? undefined;
  }
  const start = wallClockMillis(timestampParts(minuteStart));
  const end = wallClockMillis(timestampParts(minuteStart + 59_000));
  const next = wallClockMillis(timestampParts(minuteStart + 60_000));
  // A timezone transition inside the minute is uncommon; leave it on the exact formatter path.
  const offset = start !== undefined && end !== undefined && next !== undefined &&
    end - start === 59_000 && next - start === 60_000
    ? start - minuteStart
    : null;
  if (timezoneOffsetCache.size >= timezoneOffsetCacheLimit) {
    const oldest = timezoneOffsetCache.keys().next().value;
    if (oldest !== undefined) timezoneOffsetCache.delete(oldest);
  }
  timezoneOffsetCache.set(minuteStart, offset);
  return offset ?? undefined;
}

function timestampFromMillis(order: number, source: Timestamp["source"]): Timestamp | undefined {
  if (!Number.isFinite(order)) return;
  const minuteStart = Math.floor(order / 60_000) * 60_000;
  const offset = timezoneOffsetForMinute(minuteStart);
  const localOrder = offset === undefined ? Number.NaN : order + offset;
  const date = Number.isFinite(localOrder) && Math.abs(localOrder) <= 8.64e15 ? new Date(localOrder) : undefined;
  if (date && !Number.isNaN(date.getTime())) {
    const year = date.getUTCFullYear();
    if (year >= 1) {
      const pad = (value: number) => String(value).padStart(2, "0");
      return {
        day: `${String(year).padStart(4, "0")}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
        time: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`,
        order,
        source,
      };
    }
  }
  const parts = timestampParts(order);
  if (!parts.year || !parts.month || !parts.day || !parts.hour || !parts.minute || !parts.second) return;
  const year = Number(parts.year);
  if (!Number.isInteger(year) || year < 1) return;
  return {
    day: `${String(year).padStart(4, "0")}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
    order,
    source,
  };
}

function fastIsoTimestamp(text: string, source: Timestamp["source"]): Timestamp | null | undefined {
  const match = isoTimestampPattern.exec(text);
  if (!match) return;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = "0"] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  // Keep uncommon ISO forms on Luxon's compatibility path.
  if (year === 0 || (hour === 24 && minute === 0 && second === 0)) return;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > monthDays[month - 1] ||
    hour > 23 || minute > 59 || second > 59) return null;
  const order = Date.parse(text);
  return Number.isFinite(order) ? timestampFromMillis(order, source) ?? null : null;
}

function parseTimestamp(text: string, source: Timestamp["source"]): Timestamp | undefined {
  const calendar = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(text);
  let date: DateTime;
  if (calendar) {
    const [, year, month, day, hour, minute, second] = calendar;
    date = DateTime.fromObject({
      year: Number(year), month: Number(month), day: Number(day),
      hour: Number(hour ?? 0), minute: Number(minute ?? 0), second: Number(second ?? 0),
    }, { zone });
  } else if (/^\d{10}(?:\d{3})?$/u.test(text)) {
    return timestampFromMillis(Number(text) * (text.length === 10 ? 1000 : 1), source);
  } else if (/^\d{4}-\d{2}-\d{2}T/u.test(text)) {
    const fast = fastIsoTimestamp(text, source);
    if (fast !== undefined) return fast ?? undefined;
    date = DateTime.fromISO(text, { zone });
  } else return;
  if (!date.isValid) return;
  return { day: date.toISODate()!, time: calendar && !calendar[4] ? null : date.toFormat("HH:mm:ss"), order: date.toMillis(), source };
}

function timestamp(raw: unknown, source: Timestamp["source"]): Timestamp | undefined {
  const text = label(raw);
  if (!text) return;
  const key = `${source}\u0000${text}`;
  const cached = timestampCache.get(key);
  if (cached !== undefined) {
    timestampCache.delete(key);
    timestampCache.set(key, cached);
    return cached ?? undefined;
  }
  const parsed = parseTimestamp(text, source) ?? null;
  if (timestampCache.size >= timestampCacheLimit) {
    const oldest = timestampCache.keys().next().value;
    if (oldest !== undefined) timestampCache.delete(oldest);
  }
  timestampCache.set(key, parsed);
  return parsed ?? undefined;
}

function mergeEntry(rows: Map<string, Entry>, entry: Entry) {
  const previous = rows.get(entry.id);
  if (!previous) {
    rows.set(entry.id, entry);
    return;
  }
  const incomingIsCurrent = entry.source === previous.source ? entry.observed >= previous.observed : entry.source === "platform";
  const [latest, other] = incomingIsCurrent ? [entry, previous] : [previous, entry];
  const a = latest.uploaded, b = other.uploaded;
  const useEarlier = b && (a?.source === b.source ? b.order < a.order : b.source === "official");
  const uploaded = !a || useEarlier ? b : a;
  const promptEngine = latest.promptEngine ?? other.promptEngine;
  const singer = latest.singer ?? other.singer;
  const title = latest.title ?? other.title;
  const promptRefs = promptEngine ? undefined : [
    ...(latest.promptRefs ?? (latest.promptRef ? [latest.promptRef] : [])),
    ...(other.promptRefs ?? (other.promptRef ? [other.promptRef] : [])),
  ];
  rows.set(entry.id, {
    ...latest, uploaded, title, singer, normalizedTitle: normalized(title), normalizedSinger: normalized(singer),
    promptEngine, promptRef: undefined, promptRefs,
    accountName: latest.accountName ?? other.accountName,
    destinations: [...new Set([...(latest.destinations ?? []), ...(other.destinations ?? [])])],
  });
}

function publicationOrder(a: Entry, b: Entry) {
  return (b.uploaded?.order ?? 0) - (a.uploaded?.order ?? 0) || b.observed - a.observed || a.id.localeCompare(b.id);
}

function retainLatest(heap: Entry[], value: Entry, limit: number) {
  if (limit <= 0) return;
  if (heap.length < limit) {
    let index = heap.push(value) - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (publicationOrder(heap[parent], heap[index]) >= 0) break;
      [heap[parent], heap[index]] = [heap[index], heap[parent]];
      index = parent;
    }
    return;
  }
  if (publicationOrder(value, heap[0]) >= 0) return;
  heap[0] = value;
  let index = 0;
  while (true) {
    const left = index * 2 + 1, right = left + 1;
    let worse = index;
    if (left < heap.length && publicationOrder(heap[left], heap[worse]) > 0) worse = left;
    if (right < heap.length && publicationOrder(heap[right], heap[worse]) > 0) worse = right;
    if (worse === index) return;
    [heap[index], heap[worse]] = [heap[worse], heap[index]];
    index = worse;
  }
}

async function readPublicationHistoryFresh(studio: Studio, query: PublicationHistoryQuery, reuseAutomaticSources = false,
  allRows = false): Promise<PublicationHistoryPage> {
  const today = DateTime.fromJSDate(studio.now(), { zone }).toISODate()!;
  if (studio.mode !== "production") return { today, pageSize, total: 0, rows: [] };
  const { repo } = studio;
  const beginPhase = () => performance.now();
  const endPhase = (name: string, startedAt: number) => studio.recordCorePerformancePhase(`publish.history.${name}`, startedAt);
  let phaseStarted = beginPhase();
  const accounts = repo.all("accounts");
  const accountNames = new Map(accounts.flatMap(row => label(row.name) ? [[String(row.id), label(row.name)!]] : []));
  endPhase("accounts", phaseStarted);
  const accountName = (id: string | undefined) => id ? accountNames.get(id) : undefined;
  const resolvePromptEngines = (entries: Entry[]) => {
    const pending = entries.filter(row => !row.promptEngine && (row.promptRefs?.length || row.promptRef));
    if (!pending.length) return;
    const refsFor = (row: Entry) => row.promptRefs ?? (row.promptRef ? [row.promptRef] : []);
    const templates = repo.planCenterPromptTemplates(
      pending.flatMap(row => refsFor(row).flatMap(ref => ref.workId ? [ref.workId] : [])),
      pending.flatMap(row => refsFor(row).flatMap(ref => ref.runId ? [ref.runId] : [])),
    );
    const byRun = new Map<string, string>();
    const byWork = new Map<string, Set<string>>();
    for (const template of templates) {
      const name = label(template.name);
      if (!name) continue;
      if (template.runId && !byRun.has(template.runId)) byRun.set(template.runId, name);
      if (template.workId) {
        const names = byWork.get(template.workId) ?? new Set<string>();
        names.add(name);
        byWork.set(template.workId, names);
      }
    }
    for (const row of pending) {
      for (const ref of refsFor(row)) {
        const names = ref.workId ? byWork.get(ref.workId) : undefined;
        const recorded = (ref.runId ? byRun.get(ref.runId) : undefined) ?? (names?.size === 1 ? [...names][0] : undefined);
        const account = accountName(ref.accountId);
        const resolved = recorded ?? (ref.workId && ref.accountId && account && ref.singer
          ? workArchivePromptEngine(repo, ref.workId, ref.accountId, account, ref.singer) : undefined);
        if (resolved) { row.promptEngine = resolved; break; }
      }
    }
  };
  const rows = new Map<string, Entry>();
  const record = (platform: Entry["platform"], remoteId: string,
    details: Omit<Entry, "id" | "platform" | "observed" | "normalizedTitle" | "normalizedSinger">, observedAt?: unknown) => {
    const title = details.title;
    const singer = details.singer;
    mergeEntry(rows, { ...details, normalizedTitle: normalized(title), normalizedSinger: normalized(singer),
      platform, id: hash([platform, remoteId]), observed: timestamp(observedAt, "recorded")?.order ?? 0 });
  };

  if (!query.platform || ["tme", "qqmusic", "kugou"].includes(query.platform)) {
    phaseStarted = beginPhase();
    const tencentStartedAt = phaseStarted;
    const tmeAccountsBySubject = new Map<string, Row[]>();
    for (const account of accounts) {
      if (account.provider !== "tme" || typeof account.remoteSubject !== "string") continue;
      const matches = tmeAccountsBySubject.get(account.remoteSubject) ?? [];
      matches.push(account);
      tmeAccountsBySubject.set(account.remoteSubject, matches);
    }
    endPhase("tencent.account-index", phaseStarted);
    const tencentDestinations = (targets: unknown): PlatformTarget[] => Array.isArray(targets)
      ? targets.filter(target => target === "qqmusic" || target === "kugou") : [];
    const tencentAccount = (subject: string | undefined, accountId?: string) => {
      if (!subject) return;
      const matches = tmeAccountsBySubject.get(subject) ?? [];
      return accountName(matches.find(account => account.id === accountId)?.id ?? (matches.length === 1 ? matches[0].id : undefined));
    };
    phaseStarted = beginPhase();
    const clientSubmissionRows = repo.clientTmeSubmissionRows();
    endPhase("tencent.client-submission-read", phaseStarted);
    phaseStarted = beginPhase();
    const submissions = clientSubmissionRows.flatMap(({ value: job }) => {
      const result = TmeAiSubmissionReceiptSchema.safeParse(job.receipt);
      return !result.success || result.data.remoteId === result.data.albumId ? [] : [{ job, receipt: result.data }];
    });
    endPhase("tencent.client-submission-validate", phaseStarted);
    phaseStarted = beginPhase();
    const linkedBySubmission = new Map<string, { accountId: unknown; destinations: PlatformTarget[] }>();
    for (const row of repo.unifiedPublicationRowsForSubmissions(submissions.map(({ job }) => ({ submissionJobId: job.id, workId: job.workId })))) {
      const task = row.value;
      const key = `${task.submissionJobId}\u0000${task.workId}`;
      const link = linkedBySubmission.get(key);
      if (link) link.destinations.push(...tencentDestinations(task.targets));
      else linkedBySubmission.set(key, { accountId: task.accountId, destinations: tencentDestinations(task.targets) });
    }
    endPhase("tencent.client-link-read", phaseStarted);
    phaseStarted = beginPhase();
    for (const { job, receipt } of submissions) {
      const linked = linkedBySubmission.get(`${job.id}\u0000${job.workId}`);
      record("tme", receipt.remoteId, {
        title: receipt.title, singer: receipt.artistName, status: receipt.status, source: "platform",
        accountName: tencentAccount(receipt.subjectHash, linked?.accountId as string | undefined),
        promptRef: { workId: job.workId, accountId: linked?.accountId as string | undefined, singer: receipt.artistName },
        destinations: linked?.destinations ?? [],
        uploaded: timestamp(receipt.submittedAt, receipt.submittedAtSource === "dispatch-intent" ? "recorded" : "official"),
      }, receipt.observedAt);
    }
    endPhase("tencent.client-receipt-map", phaseStarted);
    phaseStarted = beginPhase();
    const externalReceipts = [...externalTmeReceipts(repo)];
    endPhase("tencent.external-receipt-read", phaseStarted);
    phaseStarted = beginPhase();
    for (const receipt of externalReceipts) {
      if (receipt.externalSongRecordId === receipt.albumId) continue;
      const channels = normalized(receipt.platformStatusText).replace(/\s+/gu, "");
      record("tme", receipt.externalSongRecordId, {
        title: receipt.title, singer: receipt.artistName, status: receipt.state, source: "platform",
        accountName: tencentAccount(receipt.subjectHash), promptRef: { workId: receipt.workId },
        destinations: [
          ...(channels.includes("qq音乐") ? ["qqmusic" as const] : []),
          ...(channels.includes("酷狗音乐") ? ["kugou" as const] : []),
        ],
        uploaded: timestamp(receipt.submittedAt, receipt.submittedAtSource === "official" ? "official" : "recorded"),
      }, receipt.observedAt);
    }
    endPhase("tencent.external-receipt-map", phaseStarted);
    endPhase("tencent", tencentStartedAt);
  }

  if (!query.platform || query.platform === "qishui") {
    phaseStarted = beginPhase();
    const qishuiStartedAt = phaseStarted;
    const publicationHistoryRevision = repo.publicationHistoryRevision;
    const cachedQishui = qishuiSourceCache.get(studio);
    const reuseQishui = reuseAutomaticSources && cachedQishui &&
      cachedQishui.publicationHistoryRevision === publicationHistoryRevision && cachedQishui.expiresAt > performance.now();
    const qishuiJobs = reuseQishui ? cachedQishui.jobs : repo.submittedWorkflowQishuiJobs();
    if (!reuseQishui && repo.publicationHistoryRevision === publicationHistoryRevision) {
      if (qishuiJobs.length <= qishuiSourceCacheLimit) {
        qishuiSourceCache.set(studio, {
          expiresAt: performance.now() + historyResultCacheTtlMs,
          publicationHistoryRevision,
          jobs: qishuiJobs,
        });
      } else {
        qishuiSourceCache.delete(studio);
      }
    }
    endPhase("qishui.submitted-job-read", phaseStarted);
    phaseStarted = beginPhase();
    for (const { runId, job } of qishuiJobs) {
      const submittedTitle = label(job.submittedTitle);
      const work = submittedTitle ? undefined : repo.maybe("works", job.workId);
      const title = submittedTitle ?? (work?.title
        ? workVersionTitle({ title: work.title, alternateTitle: work.alternateTitle }, job.variant === "B" ? "audio_B" : "audio_A") : undefined);
      if (!title) continue;
      record("qishui", job.accountId + ":" + job.workId + ":" + job.variant, {
        title,
        singer: label(job.credits?.performer), accountName: accountName(job.accountId), status: "submitted", source: "user",
        promptRef: { workId: job.workId, runId, accountId: job.accountId, singer: label(job.credits?.performer) },
        uploaded: timestamp(job.submittedAt, "recorded"),
      }, job.submittedAt);
    }
    endPhase("qishui.receipt-map", phaseStarted);
    endPhase("qishui", qishuiStartedAt);
  }

  if (!query.platform || query.platform === "fanqie") {
    phaseStarted = beginPhase();
    const uploads = await fanqieUploadHistory(repo, studio.root, accountNames, (name, durationMs, count) => {
      studio.recordCorePerformancePhase(`publish.history.fanqie.${name}`, performance.now() - durationMs, count);
    });
    let mappingMs = 0;
    for (const upload of uploads) {
      const mappingStartedAt = beginPhase();
      const { accountId, job, promptEngine: directoryPrompt } = upload;
      const receipt = job.officialRecord;
      const singer = label(job.input.authors.singer);
      record("fanqie", receipt.id, {
        title: receipt.title, status: receipt.stage, source: "platform", singer, accountName: accountName(accountId),
        promptEngine: label(directoryPrompt), promptRef: { workId: job.input.workId, accountId, singer },
        uploaded: timestamp(receipt.createdAtText, "official") ??
          timestamp(job.uploadedAt ?? job.archiveObservedAt ?? job.updatedAt, "recorded"),
      }, job.updatedAt);
      mappingMs += performance.now() - mappingStartedAt;
    }
    const sourceReadMs = performance.now() - phaseStarted - mappingMs;
    endPhase("fanqie-files", phaseStarted);
    endPhase("fanqie-files-read", performance.now() - sourceReadMs);
    endPhase("fanqie-files-map", performance.now() - mappingMs);
    phaseStarted = beginPhase();
    for (const { value: job } of repo.planFanqieHistoryRows()) {
      // A batch error can coexist with a verified receipt for an individual song.
      const result = fanqieHistoryRecordSchema.safeParse(job.record);
      if (!result.success) continue;
      const receipt = result.data;
      const accountId = job.accountId ?? defaultFanqieAccountId;
      const work = repo.maybe("works", job.workId);
      const artist = work && repo.maybe("artists", work.artistId);
      const singer = label(job.singer) ?? (work && workRecordingSinger(work, artist as Parameters<typeof workRecordingSinger>[1], job.variant));
      record("fanqie", receipt.id, {
        title: receipt.title, status: receipt.stage, source: "platform", accountName: accountName(accountId), singer,
        promptRef: { workId: job.workId, runId: job.runId, accountId, singer },
        uploaded: timestamp(receipt.createdAtText, "official") ?? timestamp(job.uploadedAt ?? job.updatedAt, "recorded"),
      }, job.updatedAt);
    }
    endPhase("fanqie-plan-receipts", phaseStarted);
  }

  // Older individually recorded results are still part of the upload history.
  phaseStarted = beginPhase();
  for (const unit of repo.submittedUserReportUnits()) {
    const receipt = unit.receipt;
    if (unit.remoteOutcome !== "submitted" || receipt?.source !== "user_report" ||
      !label(receipt.remoteId) || receipt.remoteId.startsWith("sim:")) continue;
    const work = unit.snapshot ?? repo.maybe("works", unit.workId);
    const artist = work && repo.maybe("artists", work.artistId);
    const title = label(work?.title);
    if (!title) continue;
    for (const destination of unit.destinations ?? []) {
      const platform = PlatformTargetSchema.safeParse(destination.target);
      if (!platform.success) continue;
      const status = unit.publication === "live" ? "published" : unit.publication === "taken_down" || unit.review === "removed"
        ? "withdrawn" : unit.review === "rejected" ? "rejected" : unit.review === "pending" ? "reviewing" : "submitted";
      const channel = accounts.some(account => account.id === unit.accountId && account.provider === "tme") ? "tme" : platform.data;
      const remoteId = channel === "tme" || channel === "fanqie" ? receipt.remoteId : unit.accountId + ":" + receipt.remoteId;
      const singer = workRecordingSinger(work, artist as Parameters<typeof workRecordingSinger>[1], unit.recordingSlot === "audio_B" ? "B" : "A");
      record(channel, remoteId, {
        title, status, source: "user", accountName: accountName(unit.accountId), singer,
        promptRef: { workId: unit.workId, accountId: unit.accountId, singer },
        ...(channel === "tme" ? { destinations: [platform.data] } : {}),
        uploaded: timestamp(receipt.acceptedAt, "recorded"),
      }, unit.statusObservedAt ?? receipt.acceptedAt);
    }
  }
  endPhase("user-reports", phaseStarted);

  phaseStarted = beginPhase();
  const { day, fromDay, toDay, platform, status, page = 1 } = query;
  const singer = normalized(query.singer), engine = normalized(query.promptEngine), title = normalized(query.title);
  const matchesOtherFilters = (row: Entry) =>
    (day ? row.uploaded?.day === day : (!fromDay || !!row.uploaded?.day && row.uploaded.day >= fromDay) &&
      (!toDay || !!row.uploaded?.day && row.uploaded.day <= toDay)) &&
    (!platform || row.platform === platform ||
      row.destinations?.some(destination => destination === platform)) &&
    (!status || row.status === status) &&
    row.normalizedSinger.includes(singer) && row.normalizedTitle.includes(title);
  let total: number;
  let pageRows: Entry[];
  if (engine || allRows) {
    const candidates = [...rows.values()].filter(matchesOtherFilters);
    resolvePromptEngines(candidates);
    const selected = candidates.filter(row => normalized(row.promptEngine).includes(engine));
    total = selected.length;
    pageRows = selected.sort(publicationOrder).slice(allRows ? 0 : (page - 1) * pageSize,
      allRows ? selected.length : page * pageSize);
  } else {
    total = 0;
    const limit = Math.min(page * pageSize, rows.size);
    const latest: Entry[] = [];
    for (const row of rows.values()) {
      if (!matchesOtherFilters(row)) continue;
      total++;
      retainLatest(latest, row, limit);
    }
    pageRows = latest.sort(publicationOrder).slice((page - 1) * pageSize, page * pageSize);
    resolvePromptEngines(pageRows);
  }
  const result: PublicationHistoryPage = {
    today, total, pageSize: allRows ? total : pageSize,
    rows: pageRows.map(({ uploaded, observed: _observed, promptRef: _promptRef, promptRefs: _promptRefs,
      normalizedTitle: _normalizedTitle, normalizedSinger: _normalizedSinger, ...row }) => ({
      ...row, day: uploaded?.day ?? null, time: uploaded?.time ?? null, timeSource: uploaded?.source ?? "unknown",
    })),
  };
  endPhase("filter-sort-page", phaseStarted);
  return result;
}

export async function readPublicationHistory(studio: Studio, query: PublicationHistoryQuery): Promise<PublicationHistoryPage> {
  const { fresh = true, ...criteria } = query;
  if (studio.mode !== "production") return readPublicationHistoryFresh(studio, criteria);

  const today = DateTime.fromJSDate(studio.now(), { zone }).toISODate()!;
  const key = JSON.stringify([today, criteria]);
  let cache = historyResultCache.get(studio);
  if (!cache) {
    cache = new Map();
    historyResultCache.set(studio, cache);
  }
  const publicationHistoryRevision = studio.repo.publicationHistoryRevision;
  const cached = cache.get(key);
  if (!fresh && cached && cached.publicationHistoryRevision === publicationHistoryRevision && cached.expiresAt > performance.now()) {
    cache.delete(key);
    cache.set(key, cached);
    return cached.page;
  }
  if (cached) cache.delete(key);

  const page = await readPublicationHistoryFresh(studio, criteria, !fresh);
  if (studio.repo.publicationHistoryRevision === publicationHistoryRevision) {
    cache.set(key, { expiresAt: performance.now() + historyResultCacheTtlMs, publicationHistoryRevision, page });
    while (cache.size > historyResultCacheLimit) cache.delete(cache.keys().next().value!);
  }
  return page;
}

const platformName = new Map<string, string>([
  ...publicationPlatforms.map(platform => [platform.id, platform.label] as const), ["tme", "腾讯音乐娱乐"] as const,
]);
const statusName: Record<PublicationHistoryRow["status"], string> = {
  contract_pending: "待授权", submitted: "已投稿", reviewing: "审核中",
  published: "已上架", rejected: "审核未通过", withdrawn: "已下架",
};
function csvCell(value: string | undefined) {
  const raw = value ?? "";
  const safe = /^[\s\uFEFF]*[=+\-@]/u.test(raw) ? "'" + raw : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function exportPublicationHistory(studio: Studio,
  query: PublicationHistoryExportQuery): Promise<PublicationHistoryExport> {
  const { scope, ...filters } = query;
  const criteria = scope === "all" ? {} : filters;
  // Export uses the same filters and ordering as the list, but deliberately selects every page in one source read.
  const result = await readPublicationHistoryFresh(studio, { ...criteria, page: 1 }, false, true);
  const columns = ["歌名", "发布平台", "目标平台", "歌手", "提示词引擎", "发布账号", "状态",
    "来源", "上传时间（北京时间）", "时间依据", "记录ID"];
  const lines = [columns.map(csvCell).join(",")];
  for (const row of result.rows) lines.push([
    row.title, platformName.get(row.platform) ?? row.platform,
    row.destinations?.map(target => platformName.get(target) ?? target).join("、"), row.singer,
    row.promptEngine, row.accountName, statusName[row.status], row.source === "platform" ? "平台回执" : "用户记录",
    row.day ? row.day + (row.time ? " " + row.time : "") : undefined,
    row.timeSource === "official" ? "官网时间" : row.timeSource === "recorded" ? "记录时间" : "时间待核对",
    row.id,
  ].map(csvCell).join(","));
  return { csv: "\uFEFF" + lines.join("\r\n") + "\r\n", total: result.total,
    filename: `Rainfall-上传记录-${scope === "all" ? "全部" : "筛选"}-${result.today}.csv` };
}
