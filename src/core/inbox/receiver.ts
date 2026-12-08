import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { InboxId, InboxPackageSchema } from "../../shared/inbox";
import { InboxService } from "./service";
import {
  archiveInboxPackage, assertPackageCurrent, openInboxDirectory, quarantineInboxEntry,
  readInboxPackage, writeInboxJson,
} from "./receiver-files";
export { assertInboxPath } from "./receiver-files";

type Checkpoint = <T>(step: () => T) => Promise<T>;
type Directory = Awaited<ReturnType<typeof openInboxDirectory>>;
const incomingLimit = 100;
const receiptPageSize = 128;
const cancellation = new Set(["INBOX_SCAN_CANCELLED", "WORKSPACE_CHANGED"]);
function errorCode(error: unknown, fallback: string) {
  return error instanceof Error && /^[A-Z][A-Z0-9_]+$/u.test(error.message) ? error.message : fallback;
}

export class InboxReceiver {
  private stopped = false;
  private running = false;
  private receiptSweep?: { after: number; through: number };
  lastError: string | null = null;
  lastScanAt: string | null = null;

  constructor(
    readonly service: InboxService,
    readonly root: string,
    private readonly checkpoint: Checkpoint = async step => step(),
  ) {}

  stop() { this.stopped = true; }

  private readonly assertCurrent = () => {
    if (this.stopped) throw Error("INBOX_SCAN_CANCELLED");
  };

  private async repairReceiptPage(receipts: Directory) {
    const repo = this.service.repo;
    const { sweep, rows } = await this.checkpoint(() => {
      this.assertCurrent();
      const sweep = this.receiptSweep ?? { after: 0, through: repo.inboxReceiptScanEndRowId() };
      return { sweep, rows: repo.inboxReceiptRowsForChannel(this.service.channel.id, sweep.after, sweep.through, receiptPageSize) };
    });
    for (const row of rows) {
      this.assertCurrent();
      try {
        await writeInboxJson(receipts, InboxId.parse(row.receipt.batchId) + ".json", row.receipt, this.assertCurrent);
      } catch (error) {
        const code = errorCode(error, "INBOX_IO_FAILED");
        if (this.stopped || cancellation.has(code)) throw error;
        this.lastError = code;
      }
      this.receiptSweep = { after: row.rowId, through: sweep.through };
    }
    if (rows.length < receiptPageSize || this.receiptSweep?.after === sweep.through) this.receiptSweep = undefined;
  }

  private async receiveFile(incoming: Directory, file: string, name: string,
    processed: Directory, rejected: Directory, receipts: Directory) {
    let source;
    try {
      source = await readInboxPackage(incoming, file);
    } catch (error) {
      this.assertCurrent();
      const code = errorCode(error, "INBOX_IO_FAILED");
      this.lastError = code;
      if (code === "INBOX_FILE_REJECTED" || code === "INBOX_LINK_REJECTED") {
        const id = randomUUID();
        if (quarantineInboxEntry(incoming, file, rejected, id, this.assertCurrent))
          await writeInboxJson(rejected, id + ".error.json", { status: "rejected", code }, this.assertCurrent);
      }
      return;
    }

    const digest = createHash("sha256").update(source.bytes).digest("hex");
    let receipt;
    try {
      const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(source.bytes));
      const envelope = InboxPackageSchema.parse(raw);
      if (name !== envelope.batchId + ".json") throw Error("INBOX_FILENAME_MISMATCH");
      receipt = await this.checkpoint(() => {
        this.assertCurrent();
        assertPackageCurrent(incoming, file, source);
        return this.service.importPackage(raw);
      });
    } catch (error) {
      const code = errorCode(error, "INBOX_SCHEMA_REJECTED");
      if (this.stopped || cancellation.has(code)) throw error;
      if (/^SQLITE_[A-Z0-9_]+$/u.test((error as NodeJS.ErrnoException)?.code ?? "")) {
        this.lastError = (error as NodeJS.ErrnoException).code!;
        return;
      }
      this.lastError = code;
      // A producer may still be replacing the incoming file. Retry the new inode on a later scan.
      if (code === "INBOX_FILE_CHANGED" || code === "INBOX_DIRECTORY_CHANGED") return;
      assertPackageCurrent(incoming, file, source);
      // Conflict diagnostics are digest-addressed and cannot overwrite a successful receipt.
      await writeInboxJson(rejected, digest + ".error.json", { status: "rejected", fileHash: digest, code }, this.assertCurrent);
      await archiveInboxPackage(incoming, file, rejected, digest, source, this.assertCurrent);
      return;
    }

    // If export is interrupted after the database commits, leave the input intact.
    // The next scan reads the already-committed receipt and keeps the original IDs.
    await writeInboxJson(receipts, InboxId.parse(receipt.batchId) + ".json", receipt, this.assertCurrent);
    await archiveInboxPackage(incoming, file, processed, digest, source, this.assertCurrent);
  }

  async scanOnce() {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      await openInboxDirectory(this.root);
      const folders = [];
      for (const name of ["incoming", "processed", "rejected", "receipts"]) {
        this.assertCurrent();
        folders.push(await openInboxDirectory(path.join(this.root, name)));
      }
      const [incoming, processed, rejected, receipts] = folders;
      this.assertCurrent();
      const directory = await fs.promises.opendir(incoming.path);
      try {
        let count = 0;
        while (!this.stopped && count < incomingLimit) {
          const entry = await directory.read();
          if (!entry) break;
          if (!entry.name.endsWith(".json") || entry.isDirectory()) continue;
          count++;
          try {
            await this.receiveFile(incoming, path.join(incoming.path, entry.name), entry.name, processed, rejected, receipts);
          } catch (error) {
            const code = errorCode(error, "INBOX_IO_FAILED");
            if (this.stopped || cancellation.has(code)) throw error;
            this.lastError = code;
          }
        }
      } finally { await directory.close(); }
      this.assertCurrent();
      await this.repairReceiptPage(receipts);
      this.lastScanAt = new Date().toISOString();
    } catch (error) {
      const code = errorCode(error, "INBOX_IO_FAILED");
      if (!this.stopped && !cancellation.has(code)) this.lastError = code;
    } finally { this.running = false; }
  }
}
