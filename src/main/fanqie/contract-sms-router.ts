import {z} from "zod";
import {ContractSmsInbox} from "./contract-signing";

// Remote SMS enters through the shared remote-assist channel, independently of
// which Fanqie account panel or route is currently mounted. The signing broker reads
// the same process-wide inbox; the active signing state machine still enforces
// its own request window and baseline.
export const contractSmsCodeSchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/u),
  receivedAt: z.number().int().positive(),
});

export const contractSmsSnapshotSchema = z.strictObject({
  hasSms: z.boolean(),
  observedAt: z.number().int().positive(),
  codes: z.array(contractSmsCodeSchema).max(20),
});

class ContractSmsRouter {
  private readonly inbox = new ContractSmsInbox();

  update(input: unknown) {
    const snapshot = contractSmsSnapshotSchema.parse(input);
    this.inbox.update(snapshot);
    return snapshot;
  }

  latest() {
    return this.inbox.latest();
  }
}

export const contractSmsRouter = new ContractSmsRouter();
