import fs from "node:fs";
import path from "node:path";
import { DateTime } from "luxon";
import { FanqieWorkIdCandidateSchema, FanqieWorkIdSaveSchema, type FanqieWorkIdCandidate, type FanqieWorkIdSave } from "../shared/fanqie-work-id-backfill";
import { fanqieOriginalWorkIdSchema } from "../shared/fanqie-downloads";
import { defaultFanqieAccountId, PlatformAccountIdSchema } from "../shared/platform-accounts";
import { publicationHistoryStatuses, type PublicationHistoryStatus } from "../shared/publication-history";
import { productionDefaultTimezone } from "../shared/production-schedule";
import { workVersionTitle } from "../shared/work-versions";
import { hash, type Repository, type Row } from "./database";
import { fanqieHistoryRecordSchema, fanqieUploadHistory, rereadFanqieHistoryUpload, type FanqieHistoryUpload } from "./fanqie-publication-history";
import type { Studio } from "./studio";

const prefix = "fanqie-work-id:";
const claimPrefix = "fanqie-work-id-claim:";
const knownLifetimeMs = 2_000;
const text = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
const accountKeyOf = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value) ? value : undefined;
const officialId = (value: unknown) => fanqieOriginalWorkIdSchema.safeParse(value).data;
const sameTitle = (title: string) => title.normalize("NFKC");
const statusOf = (value: unknown) => publicationHistoryStatuses.find(status => status === value);
const iso = (value: unknown) => {
  const source = text(value);
  if (source && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/u.test(source)) {
    return DateTime.fromISO(source.replace(" ", "T"), { zone: productionDefaultTimezone }).toISO() ?? undefined;
  }
};

type Source = {
  key: string; title: string; accountId: string; status: PublicationHistoryStatus; fingerprint: string;
  accountKey?: string; officialWorkId?: string; submittedAt?: string; baselineIds?: string[];
};
type Stored = { accountKey: string; fingerprint: string; officialWorkId: string };
type AvailableSource = { source: Source; upload?: FanqieHistoryUpload };
type Catalog = { sources: Map<string, AvailableSource>; knownIds: Set<string>; ambiguous: Set<string>; loadedAt: number; revision: number };
const catalogs = new WeakMap<Studio, Map<string, Catalog>>();

function makeSource(data: Omit<Source, "fingerprint">, evidence: unknown): Source {
  const { status: _status, ...identity } = data;
  return { ...data, fingerprint: hash([identity, evidence]) };
}

export function fanqieFileWorkIdSource(upload: FanqieHistoryUpload): Source | undefined {
  const { job, accountId } = upload;
  const validated = fanqieHistoryRecordSchema.safeParse(job.officialRecord).data;
  const known = officialId(job.officialRecord?.id) ?? officialId(upload.archivedWorkId);
  const submittedAt = iso(job.officialRecord?.createdAtText) ?? iso(job.archiveObservedAt);
  const state = statusOf(job.officialRecord?.stage);
  if (!validated && (job.phase === "uploading" || !known && !upload.archived && !submittedAt && !state)) return;
  const baseline = job.baselineIds ? [...new Set(job.baselineIds.flatMap(id => officialId(id) ?? []))] : [];
  return makeSource({ key: `upload:${job.id}`, title: job.title, accountId, status: state ?? "submitted",
    accountKey: job.accountKey, officialWorkId: known, baselineIds: baseline.length ? baseline : undefined, submittedAt },
  [job.download?.batchId, job.download?.id, job.input.workId]);
}

export function fanqiePlanWorkIdSource(row: Row): Source | undefined {
  const job = row.value;
  if (!job || !["uploaded", "unknown"].includes(job.state)) return;
  const validated = fanqieHistoryRecordSchema.safeParse(job.record).data;
  const title = validated?.title ?? text(job.record?.title) ?? text(job.submittedTitle);
  // A run-level error or successful batch alone does not identify the individual recording.
  if (!title || !validated && (job.state !== "uploaded" || !job.accountId || !statusOf(job.record?.stage) && !iso(job.uploadedAt))) return;
  return makeSource({ key: `plan:${row.id}`, title, accountId: job.accountId ?? defaultFanqieAccountId,
    status: statusOf(job.record?.stage) ?? "submitted", officialWorkId: validated?.id,
    accountKey: accountKeyOf(job.accountKey), submittedAt: iso(job.record?.createdAtText) }, [job.workId, job.variant, job.runId]);
}

export function fanqieUserWorkIdSource(unit: Row, work: Row | undefined, destination: Row): Source | undefined {
  const receipt = unit.receipt;
  if (unit.remoteOutcome !== "submitted" || receipt?.source !== "user_report" ||
    text(receipt.remoteId)?.startsWith("sim:") || destination.target !== "fanqie") return;
  const resolvedAccount = destination.accountId ?? unit.accountId;
  const title = text(work?.title);
  if (!title || !text(resolvedAccount)) return;
  const recording = unit.recordingSlot === "audio_B" ? "audio_B" : "audio_A";
  const status = unit.publication === "live" ? "published" : unit.publication === "taken_down" || unit.review === "removed"
    ? "withdrawn" : unit.review === "rejected" ? "rejected" : unit.review === "pending" ? "reviewing" : "submitted";
  return makeSource({ key: `unit:${unit.id}`, title: workVersionTitle({ title, alternateTitle: text(work?.alternateTitle) }, recording),
    accountId: resolvedAccount, status, officialWorkId: officialId(receipt.remoteId) }, [unit.workId, recording, receipt.remoteId, receipt.acceptedAt]);
}

const mappedKey = (accountId: string, key: string) => prefix + accountId + ":" + key;
const claimedKey = (accountId: string, workId: string) => claimPrefix + accountId + ":" + workId;

export function readFanqieWorkIdMappings(repo: Repository, accountId?: string) {
  return new Map<string, Stored>(repo.settingsByPrefix(accountId ? prefix + accountId + ":" : prefix).map(row => [row.id, row.value]));
}

export function resolvedFanqieWorkId(source: Source, mappings: ReadonlyMap<string, Stored>) {
  const mapped = mappings.get(mappedKey(source.accountId, source.key));
  if (source.officialWorkId) return source.officialWorkId;
  if (mapped?.fingerprint === source.fingerprint && (!source.accountKey || source.accountKey === mapped.accountKey))
    return officialId(mapped.officialWorkId);
}

function requireFanqieAccount(studio: Studio, accountId: string) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  PlatformAccountIdSchema.parse({ accountId });
  const account = studio.repo.maybe("accounts", accountId);
  if (account?.provider !== "fanqie") throw Error("FANQIE_ACCOUNT_REQUIRED");
  return account;
}

function ownedJson(file: string): Row | undefined {
  try {
    if (!fs.lstatSync(file).isFile() || path.relative(file, fs.realpathSync(file)) !== "") return;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch { /* Missing or replaced identity record. */ }
}

function pinnedAccountKey(root: string, accountId: string) {
  const directory = path.join(fs.realpathSync(root), "production", "fanqie");
  const pin = accountKeyOf(ownedJson(path.join(directory, "account-pins.json"))?.[accountId]);
  if (pin || accountId !== defaultFanqieAccountId) return pin;
  const keys = ["profile.json", "catalog.json"].map(name => accountKeyOf(ownedJson(path.join(directory, name))?.accountKey)).filter(Boolean);
  if (new Set(keys).size === 1) return keys[0];
}

async function loadCatalog(studio: Studio, accountId: string, refresh = false) {
  const account = requireFanqieAccount(studio, accountId);
  const repo = studio.repo;
  let cache = catalogs.get(studio);
  if (!cache) catalogs.set(studio, cache = new Map());
  const cached = cache.get(accountId);
  const revision = repo.publicationHistoryRevision;
  if (!refresh && cached?.revision === revision && Date.now() - cached.loadedAt < knownLifetimeMs) return cached;
  const uploads = await fanqieUploadHistory(repo, studio.root, new Map([[accountId, account.name]]), undefined, accountId);
  const sources = new Map<string, AvailableSource>();
  const knownIds = new Set<string>();
  const ambiguous = new Set<string>();
  const add = (source?: Source, upload?: FanqieHistoryUpload) => {
    if (!source || source.accountId !== accountId) return;
    if (source.officialWorkId) knownIds.add(source.officialWorkId);
    const previous = sources.get(source.key);
    if (previous && previous.source.fingerprint !== source.fingerprint) {
      if (previous.source.officialWorkId || source.officialWorkId) {
        if (previous.source.officialWorkId) return;
      } else ambiguous.add(source.key);
    }
    sources.set(source.key, { source, upload });
  };
  for (const upload of uploads) add(fanqieFileWorkIdSource(upload), upload);
  for (const row of repo.planFanqieHistoryRows(accountId)) add(fanqiePlanWorkIdSource(row));
  for (const unit of repo.submittedUserReportUnits(accountId)) {
    for (const destination of unit.destinations ?? []) {
      if (destination.target === "fanqie" && (destination.accountId ?? unit.accountId) === accountId)
        add(fanqieUserWorkIdSource(unit, unit.snapshot ?? repo.maybe("works", unit.workId), destination));
    }
  }
  const mappings = readFanqieWorkIdMappings(repo, accountId);
  const byTitle = new Map<string, Source[]>();
  for (const { source } of sources.values()) {
    const known = resolvedFanqieWorkId(source, mappings);
    if (known) { knownIds.add(known); continue; }
    const title = sameTitle(source.title);
    const group = byTitle.get(title) ?? [];
    group.push(source);
    byTitle.set(title, group);
  }
  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    // Only independently comparable evidence can split two local claims of one title.
    const timed = group.map(source => ({ key: source.key, time: Date.parse(source.submittedAt ?? "") }));
    if (timed.some(({ time }) => !Number.isFinite(time))) {
      for (const source of group) ambiguous.add(source.key);
      continue;
    }
    timed.sort((left, right) => left.time - right.time);
    for (let index = 1; index < timed.length; index++) {
      if (timed[index].time - timed[index - 1].time > 15 * 60_000) continue;
      ambiguous.add(timed[index].key);
      ambiguous.add(timed[index - 1].key);
    }
  }
  const snapshot = { sources, knownIds, ambiguous, loadedAt: Date.now(), revision };
  cache.set(accountId, snapshot);
  return snapshot;
}

export async function listFanqieWorkIdCandidates(studio: Studio, accountId: string): Promise<FanqieWorkIdCandidate[]> {
  const snapshot = await loadCatalog(studio, accountId, true);
  const mappings = readFanqieWorkIdMappings(studio.repo, accountId);
  return [...snapshot.sources.values()].flatMap(({ source }) => {
    if (resolvedFanqieWorkId(source, mappings)) return [];
    const { key, title, fingerprint, accountKey, baselineIds, submittedAt } = source;
    const candidate = FanqieWorkIdCandidateSchema.safeParse({ key, title, fingerprint, accountKey, baselineIds, submittedAt,
      ...(snapshot.ambiguous.has(key) ? { ambiguous: true } : {}) });
    return candidate.success ? [candidate.data] : [];
  });
}

function readDbSource(repo: Repository, accountId: string, key: string) {
  if (key.startsWith("plan:")) {
    const row = repo.maybe("settings", key.slice("plan:".length));
    if (row) return fanqiePlanWorkIdSource(row);
  } else if (key.startsWith("unit:")) {
    const unit = repo.maybe("units", key.slice("unit:".length));
    const destination = unit?.destinations?.find((row: Row) => row.target === "fanqie" && (row.accountId ?? unit.accountId) === accountId);
    if (unit && destination) return fanqieUserWorkIdSource(unit, unit.snapshot ?? repo.maybe("works", unit.workId), destination);
  }
}

async function trySave(studio: Studio, { accountId, accountKey, candidate, officialWorkId }: FanqieWorkIdSave) {
  const snapshot = await loadCatalog(studio, accountId);
  const available = snapshot.sources.get(candidate.key);
  const upload = available?.upload && await rereadFanqieHistoryUpload(studio.repo, studio.root, available.upload);
  const repo = studio.repo;
  const result = repo.transaction(() => {
    requireFanqieAccount(studio, accountId);
    if (repo.publicationHistoryRevision !== snapshot.revision) return "retry";
    if (pinnedAccountKey(studio.root, accountId) !== accountKey) return "conflict";
    const actual = available?.upload ? upload && fanqieFileWorkIdSource(upload) : readDbSource(repo, accountId, candidate.key);
    if (!actual || actual.accountId !== accountId || actual.fingerprint !== candidate.fingerprint ||
      actual.accountKey && actual.accountKey !== accountKey || actual.baselineIds?.includes(officialWorkId)) return "conflict";
    const id = mappedKey(accountId, candidate.key);
    const existing = repo.maybe("settings", id)?.value as Stored | undefined;
    if (existing) return existing.accountKey === accountKey && existing.fingerprint === actual.fingerprint &&
      existing.officialWorkId === officialWorkId ? "already_saved" : "conflict";
    if (!available || actual.officialWorkId || snapshot.ambiguous.has(actual.key) || snapshot.knownIds.has(officialWorkId)) return "conflict";
    const claim = claimedKey(accountId, officialWorkId);
    if (repo.maybe("settings", claim)) return "conflict";
    repo.save("settings", { id, value: { officialWorkId, accountKey, fingerprint: actual.fingerprint, observedAt: studio.now().toISOString() } });
    repo.save("settings", { id: claim, value: actual.key });
    repo.invalidatePublicationHistory();
    return "saved";
  });
  if (result === "saved") {
    snapshot.revision = repo.publicationHistoryRevision;
    snapshot.knownIds.add(officialWorkId);
  }
  return result;
}

export async function saveFanqieWorkId(studio: Studio, raw: FanqieWorkIdSave): Promise<"saved" | "already_saved" | "conflict"> {
  const input = FanqieWorkIdSaveSchema.parse(raw);
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await trySave(studio, input);
    if (result !== "retry") return result;
  }
  return "conflict";
}
