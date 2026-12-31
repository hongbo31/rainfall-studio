import { AsyncLocalStorage } from "node:async_hooks";
import type { Page } from "playwright-core";
import { captureAutomationFailure } from "../automation-diagnostics";

// One operation can consult several temporary official tabs. The first failed tab owns the evidence.
type Evidence = { root: string; captured: boolean };
const operations = new AsyncLocalStorage<Evidence>();

export async function captureTmePageFailure(page: Page | undefined, step: string, error: unknown) {
  const evidence = operations.getStore();
  if (!evidence || evidence.captured || !page) return;
  evidence.captured = true;
  const code = error instanceof Error && /^[A-Z0-9_]{1,96}$/u.test(error.message) ? error.message : undefined;
  await captureAutomationFailure(evidence.root, "tme", step, page, code, undefined, error, undefined, "layout")
    .catch(() => {});
}

export function withTmePage<T>(root: string | undefined, step: string, page: Page | undefined,
  operation: () => Promise<T>): Promise<T> {
  if (!root || !page || operations.getStore()) return operation();
  return operations.run({ root, captured: false }, async () => {
    try {
      const result = await operation();
      // Some write failures are deliberately returned as unknown to prevent sending twice.
      if (result && typeof result === "object" && "status" in result &&
        (result.status === "unknown" || result.status === "blocked")) {
        const code = "reason" in result && typeof result.reason === "string" ? result.reason : "TME_OUTCOME_UNKNOWN";
        await captureTmePageFailure(page, step, Error(code));
      }
      return result;
    } catch (error) {
      await captureTmePageFailure(page, step, error);
      throw error;
    }
  });
}
