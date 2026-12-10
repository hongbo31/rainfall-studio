import * as files from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { InboxId } from "../../shared/inbox";
import { DeliveryReadySchema } from "../../shared/dot-delivery";
import { deliveryFailure, readDeliveryPackage } from "./dot-delivery-package";
import { assertDeliveryPath, directoryAsync, readAsync, json, writeJsonAsync, sha,
  statDeliveryPath, writeFileDurably, removeOwnedFile } from "./dot-delivery-files";
import { DotDeliveryStore, type DotDeliveryReceipt } from "./dot-delivery-store";
import { DotDeliveryReceiptSweep } from "./dot-delivery-receipts";
import type { PlanArchiveCheckpoint } from "../download-archive";
import { inboxHash } from "./service";

const statePrefix = "dot-delivery-state:";
type Options = {
  store: DotDeliveryStore;
  deliveriesRoot: string;
  receiptsRoot: string;
  mediaRoot: string;
  now?: () => Date;
  afterCommit?: () => void;
  checkpoint?: PlanArchiveCheckpoint;
  isCurrent?: () => boolean;
};
async function materialize(root: string, bytes: Buffer, hash: string, ext: string, check: () => void) {
  check();
  const parent = path.join(root, "sha256", hash.slice(0, 2));
  await directoryAsync(parent);
  const dest = path.join(parent, hash + "." + ext);
  if (await statDeliveryPath(dest)) {
    if (sha(await readAsync(dest, 20 * 1024 * 1024)) !== hash)
      throw Error("DELIVERY_MEDIA_CONFLICT");
    return;
  }
  const temporary = path.join(parent, randomUUID() + ".partial");
  const staged = await writeFileDurably(temporary, bytes, check);
  try {
    await assertDeliveryPath(dest);
    await assertDeliveryPath(temporary);
    if (await statDeliveryPath(dest)) {
      if (sha(await readAsync(dest, 20 * 1024 * 1024)) !== hash)
        throw Error("DELIVERY_MEDIA_CONFLICT");
    } else {
      check();
      await files.rename(temporary, dest);
    }
  } finally {
    await removeOwnedFile(temporary, staged);
  }
}

/** Fixed local polling only: no HTTP, model, account, music or publication adapter. */
export class DotDeliveryReceiver {
  private stopped = false;
  private running = false;
  lastScanAt: string | null = null;
  lastError: string | null = null;
  private receiptSweep: DotDeliveryReceiptSweep;
  constructor(readonly options: Options) {
    this.receiptSweep = new DotDeliveryReceiptSweep(options.store);
  }
  private active() { return !this.stopped && this.options.isCurrent?.() !== false; }
  private check = () => { if (!this.active()) throw Error("DELIVERY_SCAN_CANCELLED"); };
  private checkpoint: PlanArchiveCheckpoint = step => {
    const execute = () => { this.check(); return step(); };
    return this.options.checkpoint ? this.options.checkpoint(execute) : Promise.resolve().then(execute);
  };
  private now() {
    return this.options.now?.() ?? new Date();
  }
  private key(id: string) {
    return (
      statePrefix + inboxHash([this.options.store.channel.id, id.toLowerCase()])
    );
  }
  private state(id: string) {
    return this.options.store.repo.maybe("settings", this.key(id));
  }
  private saveState(id: string, value: Record<string, unknown>) {
    return this.options.store.repo.save("settings", {
      ...value,
      id: this.key(id),
      deliveryId: id,
      channelId: this.options.store.channel.id,
      updatedAt: this.now().toISOString(),
    });
  }
  status(includeHistory = true) {
    return {
      root: this.options.deliveriesRoot,
      receiptsRoot: this.options.receiptsRoot,
      lastScanAt: this.lastScanAt,
      lastError: this.lastError,
      transport: "local-files-only",
      cloudTransportVerified: false,
      states: includeHistory ? this.options.store.repo
        .settingsByPrefix(statePrefix)
        .filter(
          (r) =>
            r.id.startsWith(statePrefix) &&
            r.channelId === this.options.store.channel.id,
        )
        .map(
          ({
            deliveryId,
            state,
            reason,
            attempts,
            nextAttemptAt,
            updatedAt,
          }) => ({
            deliveryId,
            state,
            reason,
            attempts,
            nextAttemptAt,
            updatedAt,
          }),
        ) : [],
      historyOmitted: !includeHistory,
    };
  }
  stop() {
    this.stopped = true;
  }
  private async ensureReceipt(receipt: DotDeliveryReceipt) {
    this.check();
    const name = InboxId.parse(receipt.deliveryId) + ".json";
    const file = path.join(this.options.receiptsRoot, name);
    try {
      if ((await readAsync(file, 1024 * 1024)).equals(Buffer.from(JSON.stringify(receipt, null, 2)))) return;
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message;
      if (reason !== "ENOENT" && reason !== "DELIVERY_FILE_LIMIT") throw error;
    }
    await writeJsonAsync(this.options.receiptsRoot, name, receipt, { check: this.check });
  }
  private async receive(id: string, folder: string) {
    const {
      ready,
      manifest,
      textPackage,
      images: verifiedImages,
    } = await readDeliveryPackage(
      folder,
      id,
      this.options.store.channel.workspaceRef,
      this.check,
    );
    this.check();
    this.options.store.validatePackage(manifest, textPackage);
    const images = verifiedImages.map(({ descriptor, verified, bytes }) => {
      const { width, height, ...facts } = verified;
      return {
        externalItemId: descriptor.externalItemId,
        revision: descriptor.revision,
        asset: {
          id: randomUUID(),
          kind: "image" as const,
          ...facts,
          metadata: { width, height },
          createdAt: this.now().toISOString(),
          source: "dot-delivery",
          label: descriptor.file,
        },
        bytes,
      };
    });
    // Immutable media may exist without a DB row after a crash; that is safe to reuse on the next scan.
    for (const image of images)
      await materialize(
        this.options.mediaRoot,
        image.bytes,
        image.asset.sha256,
        image.asset.ext,
        this.check,
      );
    const receipt = await this.checkpoint(() => this.options.store.commit({
      manifest,
      manifestSha256: ready.manifestSha256,
      textPackage,
      images: images.map(({ bytes, ...image }) => image),
    }));
    this.options.afterCommit?.();
    await this.ensureReceipt(receipt);
    await this.checkpoint(() => this.saveState(id, {
      state: "imported",
      attempts: 0,
      reason: null,
      nextAttemptAt: null,
    }));
  }
  async scanOnce() {
    if (!this.active() || this.running) return;
    this.running = true;
    this.lastError = null;
    try {
      await directoryAsync(this.options.deliveriesRoot);
      this.check();
      await directoryAsync(this.options.receiptsRoot);
      // Commit precedes receipt: recover acknowledgements even if READY or the original package disappeared.
      for (const receipt of await this.receiptSweep.next(this.checkpoint)) {
        try {
          await this.ensureReceipt(receipt);
          this.check();
          const current = this.state(receipt.deliveryId);
          if (!current || current.state === "waiting")
            await this.checkpoint(() => {
              const saved = this.state(receipt.deliveryId);
              if (!saved || saved.state === "waiting") this.saveState(receipt.deliveryId, {
                state: "imported", attempts: 0, reason: null, nextAttemptAt: null,
              });
            });
        } catch (error) {
          if (!this.active()) return;
          this.lastError ??= deliveryFailure(error).reason;
        }
      }
      this.check();
      const scan = await files.opendir(this.options.deliveriesRoot);
      let count = 0;
      try {
        let entry;
        while (this.active() && count < 100 && (entry = await scan.read())) {
          this.check();
          if (!entry.isDirectory() || !InboxId.safeParse(entry.name).success)
            continue;
          const id = entry.name,
            folder = path.join(this.options.deliveriesRoot, id),
            old = this.state(id);
          if (old?.state === "rejected") continue;
          if (
            old?.nextAttemptAt &&
            Date.parse(old.nextAttemptAt) > this.now().getTime()
          )
            continue;
          if (!await statDeliveryPath(path.join(folder, "READY.json"))) continue;
          this.check();
          const known = this.options.store.lookup(id);
          if (old?.state === "imported" && known) {
            try {
              const head = DeliveryReadySchema.parse(
                json(await readAsync(path.join(folder, "READY.json"), 4096)),
              );
              if (
                head.deliveryId === id &&
                head.manifestSha256 === known.manifestSha256
              )
                continue;
            } catch {
              /* Re-read through the normal failure path. */
            }
          }
          count++;
          try {
            await this.receive(id, folder);
          } catch (error) {
            if (!this.active()) return;
            const { reason } = deliveryFailure(error);
            const attempts = (old?.attempts ?? 0) + 1;
            const transient =
              [
                "ENOENT",
                "EBUSY",
                "EACCES",
                "EPERM",
                "EIO",
                "ENOSPC",
                "EDQUOT",
                "EMFILE",
                "ENFILE",
                "ETIMEDOUT",
                "EAGAIN",
                "SQLITE_BUSY",
                "SQLITE_LOCKED",
                "SQLITE_FULL",
                "SQLITE_IOERR",
                "DELIVERY_SYNC_PENDING",
                "DELIVERY_FILE_CHANGED",
                "DELIVERY_IO_FAILED",
                "DELIVERY_VOLUME_FACTS_UNAVAILABLE",
              ].includes(reason) ||
              reason.startsWith("SQLITE_IOERR_") ||
              reason.startsWith("SQLITE_BUSY_");
            const waiting = transient;
            await this.checkpoint(() => this.saveState(id, {
              state: waiting ? "waiting" : "rejected",
              reason,
              attempts,
              nextAttemptAt: waiting
                ? new Date(
                    this.now().getTime() +
                      [30000, 60000, 300000, 900000][Math.min(attempts - 1, 3)],
                  ).toISOString()
                : null,
            }));
            this.lastError ??= reason;
            if (!waiting)
              await writeJsonAsync(this.options.receiptsRoot, id + ".error.json", {
                status: "rejected",
                deliveryId: id,
                reason,
                attempts,
              }, { check: this.check });
          }
        }
      } finally {
        await scan.close();
      }
      if (this.active()) this.lastScanAt = this.now().toISOString();
    } catch (error) {
      if (this.active()) this.lastError ??= deliveryFailure(error).reason;
    } finally {
      this.running = false;
    }
  }
}
