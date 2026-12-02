import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { defaultFanqieAccountId } from "../shared/platform-accounts";
import { publicationHistoryStatuses } from "../shared/publication-history";
import { downloadPromptFromFolder } from "./download-archive";
import type { Repository } from "./database";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
const uploadFileName = /^[a-f0-9]{64}(?:-[a-f0-9-]{36})?\.json$/u;
export const fanqieHistoryRecordSchema = z.object({
  id: z.string().regex(/^[1-9]\d{4,24}$/u),
  title: z.string().trim().min(1),
  stage: z.enum(publicationHistoryStatuses),
  createdAtText: z.string().optional(),
});
const jobSchema = z.object({
  id: fingerprint,
  accountKey: fingerprint,
  title: z.string().trim().min(1),
  officialRecord: fanqieHistoryRecordSchema,
  updatedAt: z.string(),
  uploadedAt: z.string().optional(),
  archiveObservedAt: z.string().optional(),
  input: z.object({ workId: z.string(), authors: z.object({ singer: z.string() }) }),
  download: z.object({ id: fingerprint, batchId: z.uuid(), promptEngine: z.string().optional() }).optional(),
}).refine(job => job.title === job.officialRecord.title);
const uploadDirectoryRevalidateMs = 30_000;
const uploadReceiptReadConcurrency = 128;
const batchSchema = z.object({
  id: z.uuid(),
  accountKey: fingerprint,
  tracks: z.array(z.object({ id: fingerprint, folder: z.string(), singer: z.string() })).optional(),
  items: z.array(z.object({ id: fingerprint, folder: z.string(), singer: z.string() })).optional(),
});

type FanqieProfile = Map<string, { durationMs: number; count: number }>;
type FanqieMetricReporter = (name: string, durationMs: number, count: number) => void;

function addMetric(profile: FanqieProfile | undefined, name: string, startedAt: number, count = 1) {
  if (!profile) return;
  const current = profile.get(name) ?? { durationMs: 0, count: 0 };
  current.durationMs += performance.now() - startedAt;
  current.count += count;
  profile.set(name, current);
}

async function ownedEntries(directory: string, profile?: FanqieProfile) {
  const startedAt = performance.now();
  try {
    if (path.relative(directory, await fs.promises.realpath(directory)) !== "") return [];
    return await fs.promises.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  } finally {
    addMetric(profile, "owned-directory-read-work", startedAt);
  }
}

async function mapConcurrent<T, R>(values: readonly T[], limit: number, visit: (value: T, index: number) => Promise<R>): Promise<R[]> {
  const result = new Array<R>(values.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      result[index] = await visit(values[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return result;
}

type ParsedFile<T> = { version: string; value: T | undefined };
type UploadFolderSnapshot = {
  version: string;
  verifiedAt: number;
  entries: string[];
  jobs: Array<{ accountId: string; job: z.infer<typeof jobSchema> }>;
};
class ReceiptFiles {
  private jobs = new Map<string, ParsedFile<z.infer<typeof jobSchema>>>();
  private batches = new Map<string, ParsedFile<z.infer<typeof batchSchema>>>();
  private uploadFolders = new Map<string, UploadFolderSnapshot>();
  private uploadFolderLoads = new Map<string, { version: string; promise: Promise<UploadFolderSnapshot> }>();

  private async folderVersion(directory: string, profile?: FanqieProfile) {
    const startedAt = performance.now();
    try {
      const stats = await fs.promises.lstat(directory, { bigint: true });
      if (!stats.isDirectory() || stats.isSymbolicLink() || path.relative(directory, await fs.promises.realpath(directory)) !== "") return;
      return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");
    } catch { return; }
    finally { addMetric(profile, "folder-identity-work", startedAt); }
  }

  private async uploadJobs(accountId: string, folder: string, now: number, used: Set<string>, profile?: FanqieProfile) {
    let stageStartedAt = performance.now();
    const version = await this.folderVersion(folder, profile);
    addMetric(profile, "folder-version-wall", stageStartedAt);
    if (!version) {
      this.uploadFolders.delete(folder);
      return [];
    }
    const previous = this.uploadFolders.get(folder);
    if (previous?.version === version && now - previous.verifiedAt < uploadDirectoryRevalidateMs) {
      for (const name of previous.entries) used.add(path.join(folder, name));
      return previous.jobs;
    }
    const inFlight = this.uploadFolderLoads.get(folder);
    if (inFlight?.version === version) {
      const snapshot = await inFlight.promise;
      for (const name of snapshot.entries) used.add(path.join(folder, name));
      return snapshot.jobs;
    }
    const promise = (async (): Promise<UploadFolderSnapshot> => {
      let stageStartedAt = performance.now();
      const entries = (await ownedEntries(folder, profile)).filter(entry => entry.isFile() && uploadFileName.test(entry.name)).map(entry => entry.name);
      addMetric(profile, "upload-directory-enumeration-wall", stageStartedAt);
      stageStartedAt = performance.now();
      const jobs = (await mapConcurrent(entries, uploadReceiptReadConcurrency, async name => {
        const file = path.join(folder, name);
        // The parent directory was canonicalized before enumeration and Dirent.isFile()
        // excludes symlinks. Keep lstat for file identity/version, avoiding a second
        // realpath syscall for every receipt in a large upload journal.
        const job = await this.read(file, jobSchema, this.jobs, used, true, profile);
        return job && name.slice(0, 64) === job.id ? { accountId, job } : undefined;
      })).filter((row): row is { accountId: string; job: z.infer<typeof jobSchema> } => !!row);
      addMetric(profile, "receipt-batch-wall", stageStartedAt, entries.length);
      return { version, verifiedAt: now, entries, jobs };
    })();
    const load = { version, promise };
    this.uploadFolderLoads.set(folder, load);
    try {
      const snapshot = await promise;
      this.uploadFolders.set(folder, snapshot);
      return snapshot.jobs;
    } finally {
      if (this.uploadFolderLoads.get(folder) === load) this.uploadFolderLoads.delete(folder);
    }
  }

  private async read<T>(file: string, schema: z.ZodType<T>, cache: Map<string, ParsedFile<T>>, used: Set<string>,
    verifiedRegularEntry = false, profile?: FanqieProfile) {
    try {
      let startedAt = performance.now();
      const stats = await fs.promises.lstat(file, { bigint: true });
      addMetric(profile, "file-lstat-work", startedAt);
      if (!stats.isFile()) return;
      used.add(file);
      const version = [stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");
      const previous = cache.get(file);
      if (previous?.version === version) return previous.value;
      if (!verifiedRegularEntry) {
        startedAt = performance.now();
        if (path.relative(file, await fs.promises.realpath(file)) !== "") return;
        addMetric(profile, "file-realpath-work", startedAt);
      }
      startedAt = performance.now();
      const content = await fs.promises.readFile(file, "utf8");
      addMetric(profile, "file-content-read-work", startedAt);
      startedAt = performance.now();
      const parsed = JSON.parse(content);
      addMetric(profile, "file-json-parse-work", startedAt);
      startedAt = performance.now();
      const result = schema.safeParse(parsed);
      addMetric(profile, "file-schema-validation-work", startedAt);
      const value = result.success ? result.data : undefined;
      cache.set(file, { version, value });
      return value;
    } catch {
      // The publisher may be replacing a journal, or one legacy journal may be unreadable.
      return;
    }
  }

  private async promptEngine(directory: string, accountName: string | undefined, job: z.infer<typeof jobSchema>, used: Set<string>, profile?: FanqieProfile) {
    const download = job.download;
    if (!download || !accountName || download.promptEngine) return download?.promptEngine;
    const paths = [
      path.join(directory, "download-runs", download.batchId, "batch.json"),
      path.join(directory, "download-batch.json"),
      path.join(directory, "download-history", download.batchId + ".json"),
    ];
    for (const file of paths) {
      const batch = await this.read(file, batchSchema, this.batches, used, false, profile);
      if (batch?.id !== download.batchId || batch.accountKey !== job.accountKey) continue;
      const track = (batch.tracks ?? batch.items)?.find(item => item.id === download.id && item.singer === job.input.authors.singer);
      if (track) return downloadPromptFromFolder(track.folder, accountName, track.singer);
    }
  }

  async readUploads(root: string, accountNames: ReadonlyMap<string, string>, profile?: FanqieProfile) {
    const used = new Set<string>();
    const now = Date.now();
    const fanqie = path.join(root, "production", "fanqie");
    const accounts = path.join(fanqie, "accounts");
    let stageStartedAt = performance.now();
    const accountEntries = await ownedEntries(accounts, profile);
    addMetric(profile, "account-directory-scan-wall", stageStartedAt);
    const accountIds = [defaultFanqieAccountId, ...accountEntries
      .filter(entry => entry.isDirectory() && entry.name !== defaultFanqieAccountId && z.uuid().safeParse(entry.name).success)
      .map(entry => entry.name)];
    const result: Array<{ accountId: string; job: z.infer<typeof jobSchema>; promptEngine?: string }> = [];
    for (const accountId of accountIds) {
      const directory = accountId === defaultFanqieAccountId ? fanqie : path.join(accounts, accountId);
      const uploads = path.join(directory, "uploads");
      const resolvedPromptEngines = new Map<string, string | undefined>();
      for (const folder of [uploads, path.join(uploads, "opening-history")]) {
        for (const { accountId: owner, job } of await this.uploadJobs(accountId, folder, now, used, profile)) {
          const download = job.download;
          const promptKey = download
            ? [owner, accountNames.get(owner) ?? "", download.batchId, download.id, job.input.authors.singer].join("\u0000")
            : "";
          let promptEngine: string | undefined;
          if (!promptKey) {
            stageStartedAt = performance.now();
            promptEngine = await this.promptEngine(directory, accountNames.get(owner), job, used, profile);
            addMetric(profile, "prompt-metadata-wall", stageStartedAt);
          }
          else if (resolvedPromptEngines.has(promptKey)) promptEngine = resolvedPromptEngines.get(promptKey);
          else {
            stageStartedAt = performance.now();
            promptEngine = await this.promptEngine(directory, accountNames.get(owner), job, used, profile);
            addMetric(profile, "prompt-metadata-wall", stageStartedAt);
            resolvedPromptEngines.set(promptKey, promptEngine);
          }
          result.push({ accountId: owner, job, promptEngine });
        }
      }
    }
    const activeFolders = new Set(accountIds.flatMap(accountId => {
      const directory = accountId === defaultFanqieAccountId ? fanqie : path.join(accounts, accountId);
      const uploads = path.join(directory, "uploads");
      return [uploads, path.join(uploads, "opening-history")];
    }));
    stageStartedAt = performance.now();
    for (const folder of this.uploadFolders.keys()) if (!activeFolders.has(folder)) this.uploadFolders.delete(folder);
    for (const cache of [this.jobs, this.batches]) {
      for (const file of cache.keys()) if (!used.has(file)) cache.delete(file);
    }
    addMetric(profile, "cache-prune-wall", stageStartedAt);
    return result;
  }
}

const files = new WeakMap<Repository, ReceiptFiles>();
export async function fanqieUploadHistory(repo: Repository, root: string, accountNames: ReadonlyMap<string, string>, reportMetric?: FanqieMetricReporter) {
  const profile: FanqieProfile = new Map();
  const reader = files.get(repo) ?? new ReceiptFiles();
  files.set(repo, reader);
  const rootStartedAt = performance.now();
  const resolvedRoot = await fs.promises.realpath(root);
  addMetric(profile, "root-realpath-work", rootStartedAt);
  const result = await reader.readUploads(resolvedRoot, accountNames, profile);
  for (const [name, metric] of profile) {
    reportMetric?.(name, metric.durationMs, metric.count);
  }
  return result;
}
