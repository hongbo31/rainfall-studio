import fs from "node:fs";
import * as files from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { InboxId } from "../../shared/inbox";
import { DotDeliveryStore } from "./dot-delivery-store";
import { assertInboxPath } from "./receiver";
import { inboxHash } from "./service";
import { assertDeliveryPath, directoryAsync, readAsync, json, writeJsonAsync,
  statDeliveryPath, writeFileDurably, removeOwnedFile } from "./dot-delivery-files";
import { DotDeliveryReceiptSweep } from "./dot-delivery-receipts";
import type { PlanArchiveCheckpoint } from "../download-archive";
import {
  readDeliveryPackage,
  readDeliveryReady,
  deliveryFailure,
} from "./dot-delivery-package";
const prefix = "dot-bridge-state:";
const normalized = (p: string) => path.resolve(p).toLowerCase();
const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
function existingDirectory(folder: string) {
  assertInboxPath(folder);
  if (!fs.lstatSync(folder).isDirectory())
    throw Error("BRIDGE_DIRECTORY_REQUIRED");
}
function bridgeRoots(raw: string, inboxRoot: string) {
  if (typeof raw !== "string" || !path.isAbsolute(raw) || raw.length > 4096)
    throw Error("BRIDGE_DIRECTORY_REQUIRED");
  const projectRoot = path.resolve(raw),
    dataRoot = path.dirname(path.dirname(inboxRoot));
  if (projectRoot === path.parse(projectRoot).root)
    throw Error("BRIDGE_BROAD_ROOT_REJECTED");
  if (overlaps(normalized(projectRoot), normalized(dataRoot)))
    throw Error("BRIDGE_ROOT_OVERLAP");
  const incomingRoot = path.join(projectRoot, "incoming"),
    receiptsRoot = path.join(projectRoot, "receipts");
  return { projectRoot, incomingRoot, receiptsRoot };
}

/** The native chooser establishes trust. Recheck roots on every scan before touching files. */
export function validateBridgeProject(raw: string, inboxRoot: string) {
  const { projectRoot, incomingRoot, receiptsRoot } = bridgeRoots(raw, inboxRoot);
  assertInboxPath(inboxRoot);
  for (const folder of [projectRoot, incomingRoot, receiptsRoot])
    existingDirectory(folder);
  return { projectRoot, incomingRoot, receiptsRoot };
}
type Options = {
  store: DotDeliveryStore;
  projectRoot: string;
  inboxRoot: string;
  now?: () => Date;
  checkpoint?: PlanArchiveCheckpoint;
  isCurrent?: () => boolean;
};
export class DotDeliveryBridge {
  private stopped = false;
  private running = false;
  private flushing = false;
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
  private async validatedRoots() {
    const roots = bridgeRoots(this.options.projectRoot, this.options.inboxRoot);
    await assertDeliveryPath(this.options.inboxRoot);
    for (const folder of Object.values(roots)) {
      this.check();
      await assertDeliveryPath(folder);
      if (!(await files.lstat(folder)).isDirectory()) throw Error("BRIDGE_DIRECTORY_REQUIRED");
    }
    this.check();
    return roots;
  }
  private now() {
    return this.options.now?.() ?? new Date();
  }
  private key(id: string) {
    return (
      prefix +
      inboxHash([
        this.options.store.channel.id,
        this.options.projectRoot.toLowerCase(),
        id.toLowerCase(),
      ])
    );
  }
  private state(id: string) {
    return this.options.store.repo.maybe("settings", this.key(id));
  }
  private save(id: string, values: Record<string, unknown>) {
    this.options.store.repo.save("settings", {
      ...values,
      id: this.key(id),
      channelId: this.options.store.channel.id,
      projectRoot: this.options.projectRoot,
      deliveryId: id,
      updatedAt: this.now().toISOString(),
      filePolicyVersion: 2,
    });
  }
  status(includeHistory = true) {
    return {
      projectRoot: this.options.projectRoot,
      incomingRoot: path.join(this.options.projectRoot, "incoming"),
      receiptsRoot: path.join(this.options.projectRoot, "receipts"),
      lastScanAt: this.lastScanAt,
      lastError: this.lastError,
      cloudTransportVerified: false,
      states: includeHistory ? this.options.store.repo
        .settingsByPrefix(prefix)
        .filter(
          (s) =>
            s.id.startsWith(prefix) &&
            s.channelId === this.options.store.channel.id &&
            s.projectRoot === this.options.projectRoot,
        )
        .map(({ deliveryId, state, reason, nextAttemptAt, updatedAt }) => ({
          deliveryId,
          state,
          reason,
          nextAttemptAt,
          updatedAt,
        })) : [],
      historyOmitted: !includeHistory,
    };
  }
  stop() {
    this.stopped = true;
  }
  private async stage(id: string, source: string, manifestSha256: string) {
    this.check();
    const known = this.options.store.lookup(id);
    if (known) {
      if (known.manifestSha256 !== manifestSha256)
        throw Error("DELIVERY_BRIDGE_PRIVATE_CONFLICT");
      return;
    }
    const deliveries = path.join(this.options.inboxRoot, "deliveries"),
      dest = path.join(deliveries, id);
    const alreadyStaged = async () => {
      if (!await statDeliveryPath(dest)) return false;
      await assertDeliveryPath(dest);
      const { ready: previous } = await readDeliveryReady(dest, id);
      if (previous.manifestSha256 !== manifestSha256)
        throw Error("DELIVERY_BRIDGE_PRIVATE_CONFLICT");
      return true;
    };
    if (await alreadyStaged()) return;
    const snapshot = await readDeliveryPackage(
      source,
      id,
      this.options.store.channel.workspaceRef,
      this.check,
    );
    if (snapshot.ready.manifestSha256 !== manifestSha256) throw Error("DELIVERY_SYNC_PENDING");
    this.check();
    this.options.store.validatePackage(snapshot.manifest, snapshot.textPackage);
    await directoryAsync(deliveries);
    const stagingRoot = path.join(this.options.inboxRoot, "bridge-staging");
    await directoryAsync(stagingRoot);
    this.check();
    const temporary = path.join(stagingRoot, randomUUID());
    await files.mkdir(temporary);
    const owned = await files.lstat(temporary);
    const staged: [string, fs.Stats][] = [];
    const stageFile = async (name: string, bytes: Buffer) => {
      this.check();
      const file = path.join(temporary, name);
      staged.push([file, await writeFileDurably(file, bytes, this.check)]);
    };
    // A crash leaves only an unobserved staging directory, never a half-ready private delivery.
    let promoted = false;
    try {
      await stageFile("text.json", snapshot.textBytes);
      for (const image of snapshot.images) await stageFile(image.descriptor.file, image.bytes);
      await stageFile("manifest.json", snapshot.manifestBytes);
      await stageFile("READY.json", snapshot.readyBytes);
      if (await alreadyStaged()) return;
      await assertDeliveryPath(dest);
      await assertDeliveryPath(temporary);
      const current = await files.lstat(temporary);
      if (current.dev !== owned.dev || current.ino !== owned.ino || current.birthtimeMs !== owned.birthtimeMs)
        throw Error("DELIVERY_FILE_CHANGED");
      this.check();
      // Make cancellation and the private READY promotion one local state transition.
      fs.renameSync(temporary, dest);
      promoted = true;
    } finally {
      if (!promoted) {
        await assertDeliveryPath(temporary);
        const current = await statDeliveryPath(temporary);
        if (current?.dev === owned.dev && current.ino === owned.ino && current.birthtimeMs === owned.birthtimeMs) {
          for (const [file, identity] of staged) await removeOwnedFile(file, identity);
          try { await files.rmdir(temporary); } catch { /* Preserve unfamiliar entries. */ }
        }
      }
    }
  }
  async scanOnce() {
    if (!this.active() || this.running) return;
    this.running = true;
    try {
      const { incomingRoot } = await this.validatedRoots();
      const scan = await files.opendir(incomingRoot);
      let count = 0;
      try {
        let entry;
        while (this.active() && count < 100 && (entry = await scan.read())) {
          this.check();
          if (!entry.isDirectory() || !InboxId.safeParse(entry.name).success)
            continue;
          const id = entry.name,
            old = this.state(id),
            source = path.join(incomingRoot, id);
          if (
            old?.state === "rejected" &&
            !(
              old.reason === "DELIVERY_FILE_REJECTED" &&
              (old.filePolicyVersion ?? 1) < 2
            )
          )
            continue;
          if (
            old?.nextAttemptAt &&
            Date.parse(old.nextAttemptAt) > this.now().getTime()
          )
            continue;
          if (!await statDeliveryPath(path.join(source, "READY.json"))) continue;
          // Acknowledged/staged entries must not starve later backlog; only changed heads consume a slot.
          if (old?.manifestSha256) {
            try {
              const { ready: head } = await readDeliveryReady(source, id);
              this.check();
              if (head.manifestSha256 === old.manifestSha256) {
                const dest = path.join(
                  this.options.inboxRoot,
                  "deliveries",
                  id,
                );
                if (
                  this.options.store.lookup(id) ||
                  await statDeliveryPath(path.join(dest, "READY.json"))
                )
                  continue;
              }
            } catch {}
          }
          count++;
          try {
            const { ready: head } = await readDeliveryReady(source, id);
            await this.stage(id, source, head.manifestSha256);
            await this.checkpoint(() => this.save(id, {
                state: "staged",
                manifestSha256: head.manifestSha256,
                attempts: 0,
                reason: null,
                nextAttemptAt: null,
              }));
            this.lastError = null;
          } catch (e) {
            if (!this.active()) return;
            const { reason, retryable } = deliveryFailure(e),
              attempts = (old?.attempts ?? 0) + 1;
            await this.checkpoint(() => this.save(id, {
              state: retryable ? "waiting" : "rejected",
              reason,
              attempts,
              nextAttemptAt: retryable
                ? new Date(
                    this.now().getTime() +
                      [30000, 60000, 300000, 900000][Math.min(attempts - 1, 3)],
                  ).toISOString()
                : null,
            }));
            this.lastError = reason;
          }
        }
      } finally {
        await scan.close();
      }
      if (this.active()) this.lastScanAt = this.now().toISOString();
    } catch (e) {
      if (this.active()) this.lastError = deliveryFailure(e).reason;
    } finally {
      this.running = false;
    }
  }
  async flushReceipts() {
    if (!this.active() || this.flushing) return;
    this.flushing = true;
    this.lastError = null;
    try {
      const { receiptsRoot } = await this.validatedRoots();
      for (const receipt of await this.receiptSweep.next(this.checkpoint)) {
        if (!this.active()) return;
        const id = InboxId.parse(receipt.deliveryId),
          dest = path.join(receiptsRoot, id + ".json");
        try {
          if (await statDeliveryPath(dest)) {
            const previous = json(await readAsync(dest, 1024 * 1024));
            if (inboxHash(previous) !== inboxHash(receipt))
              throw Error("DELIVERY_BRIDGE_RECEIPT_CONFLICT");
          } else await writeJsonAsync(receiptsRoot, id + ".json", receipt, { exclusive: true, check: this.check });
          this.check();
          const saved = this.state(id);
          if (saved?.state !== "rejected" && saved?.state !== "acknowledged")
            await this.checkpoint(() => {
              const current = this.state(id);
              if (current?.state !== "rejected" && current?.state !== "acknowledged") this.save(id, {
                ...current, state: "acknowledged", reason: null, nextAttemptAt: null, manifestSha256: receipt.manifestSha256,
              });
            });
        } catch (e) {
          if (!this.active()) return;
          const reason = deliveryFailure(e).reason;
          this.lastError ??= reason;
          const previous = this.state(id);
          if (previous?.state === "rejected" || (previous?.state === "receipt_waiting" &&
              previous.reason === reason && previous.manifestSha256 === receipt.manifestSha256)) continue;
          await this.checkpoint(() => {
            const saved = this.state(id);
            if (saved?.state !== "rejected") this.save(id, {
              ...saved, state: "receipt_waiting", reason, nextAttemptAt: null, manifestSha256: receipt.manifestSha256,
            });
          });
        }
      }
    } catch (e) {
      if (this.active()) this.lastError = deliveryFailure(e).reason;
    } finally {
      this.flushing = false;
    }
  }
}
