import type { PlanArchiveCheckpoint } from "../download-archive";
import type { DotDeliveryStore } from "./dot-delivery-store";

const pageSize = 128;

/** Keep new receipts ahead of historical repair, and release Core between bounded pages. */
export class DotDeliveryReceiptSweep {
  private freshCursor: number | undefined;
  private historyCursor = 0;
  private historyEnd = 0;

  constructor(private readonly store: DotDeliveryStore) {}

  async next(checkpoint: PlanArchiveCheckpoint) {
    return checkpoint(() => {
      const upper = this.store.receiptScanEndRowId();
      if (this.freshCursor === undefined || this.freshCursor > upper) {
        this.freshCursor = upper;
        this.historyCursor = 0;
        this.historyEnd = upper;
      }
      const fresh = this.store.receiptPage(this.freshCursor, upper, pageSize);
      this.freshCursor = fresh.nextRowId;
      if (this.historyCursor >= this.historyEnd) {
        this.historyCursor = 0;
        this.historyEnd = this.freshCursor;
      }
      const history = this.store.receiptPage(this.historyCursor, this.historyEnd, pageSize);
      this.historyCursor = history.nextRowId;
      const distinct = new Map([...fresh.receipts, ...history.receipts].map(receipt => [receipt.deliveryId, receipt]));
      return [...distinct.values()];
    });
  }
}
