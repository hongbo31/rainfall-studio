import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { miguBatchLimit } from "../shared/migu";
import type { Repository } from "./database";

const prefix = "migu-upload-history:";
const title = z.string().trim().min(1);
const receiptSchema = z.strictObject({
  accountId: z.uuid(), startedAt: z.iso.datetime(), uploadedAt: z.iso.datetime(),
  titles: z.array(title).min(1).max(miguBatchLimit),
});
type Receipt = z.infer<typeof receiptSchema>;
const journalStatus = z.object({
  startedAt: z.iso.datetime(), finishedAt: z.iso.datetime().optional(),
  publishedTitles: z.array(title).max(miguBatchLimit), failedTitles: z.array(title).max(miguBatchLimit).optional(),
});
const filePattern = /^([0-9a-f-]{36})\.(plan-)?status\.json$/iu;
const batchKey = ({ accountId, startedAt }: Receipt) => `${accountId}:${startedAt}`;

export function recordMiguUploadHistory(repo: Repository, input: unknown) {
  const receipt = receiptSchema.parse(input);
  if (repo.maybe("accounts", receipt.accountId)?.provider !== "migu") throw Error("MIGU_ACCOUNT_REQUIRED");
  repo.append("settings", { id: prefix + batchKey(receipt), value: receipt });
}

async function readJournal(file: string): Promise<unknown> {
  try {
    if (path.relative(file, await fs.realpath(file)) !== "") return;
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch { /* A retained journal may be replaced or removed during a scan. */ }
}

export async function miguUploadHistory(repo: Repository, root: string, knownAccounts: Set<string>, accountId?: string) {
  const stored = repo.settingsByPrefix(prefix, accountId ? { path: "$.value.accountId", values: [accountId] } : undefined);
  const receipts = new Map<string, Receipt>();
  for (const { value } of stored) {
    const receipt = receiptSchema.safeParse(value);
    if (receipt.success) receipts.set(batchKey(receipt.data), receipt.data);
  }
  if (!knownAccounts.size || accountId && !knownAccounts.has(accountId)) return [...receipts.values()];
  const directory = path.join(root, "production", "migu-publication");
  let files;
  try {
    if (path.relative(directory, await fs.realpath(directory)) !== "") return [...receipts.values()];
    files = await fs.readdir(directory, { withFileTypes: true });
  } catch { return [...receipts.values()]; }
  for (const file of files) {
    const match = file.isFile() && filePattern.exec(file.name);
    if (!match || !match[2] && (!knownAccounts.has(match[1]) || accountId && match[1] !== accountId)) continue;
    const value = await readJournal(path.join(directory, file.name));
    const legacy = match[2]
      ? z.object({ accountId: z.uuid(), status: journalStatus }).safeParse(value).data
      : { accountId: match[1], status: journalStatus.safeParse(value).data };
    if (!legacy?.status || !knownAccounts.has(legacy.accountId) || accountId && legacy.accountId !== accountId) continue;
    const { startedAt, finishedAt, publishedTitles, failedTitles } = legacy.status;
    const titles = publishedTitles.filter(title => !failedTitles?.includes(title));
    if (!titles.length) continue;
    const receipt = { accountId: legacy.accountId, startedAt, uploadedAt: finishedAt ?? startedAt, titles };
    const key = batchKey(receipt);
    if (!receipts.has(key)) receipts.set(key, receipt);
  }
  return [...receipts.values()];
}
