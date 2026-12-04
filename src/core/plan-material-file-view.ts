import { assetVerificationIdentity, locateAsync } from "./assets";
import { hash, type Row } from "./database";
import type { Studio } from "./studio";

type AssetEvidence = { identity: string; result?: Awaited<ReturnType<typeof locateAsync>> };
type AssetCheck = { id: string; identity: string };
type ReadyNotification = { key: string; resume: () => void };
type AssetChecks = {
  verified: Map<string, AssetEvidence>;
  checking: Set<string>;
  pending: AssetCheck[];
  notifications: Map<string, { missing: Set<string>; resume: () => void }>;
  running: number;
};
const fileChecks = new WeakMap<Studio, AssetChecks>();
const maxConcurrentChecks = 2;
const maxOutstandingChecks = 128;
const maxRememberedAssets = 1024;

function finishCheck(checks: AssetChecks, id: string) {
  checks.checking.delete(id);
  for (const [key, notification] of checks.notifications) {
    if (!notification.missing.delete(id) || notification.missing.size) continue;
    checks.notifications.delete(key);
    notification.resume();
  }
}

function runChecks(s: Studio, checks: AssetChecks) {
  while (!s.closing && checks.running < maxConcurrentChecks && checks.pending.length) {
    const { id, identity } = checks.pending.shift()!;
    if (hash(assetVerificationIdentity(s, id)) !== identity) {
      finishCheck(checks, id);
      continue;
    }
    checks.running++;
    const startedAt = performance.now();
    const remember = (result?: AssetEvidence["result"]) => {
      if (s.closing) return;
      checks.verified.delete(id);
      checks.verified.set(id, { identity, result });
      if (checks.verified.size > maxRememberedAssets) {
        const oldest = checks.verified.keys().next();
        if (!oldest.done) checks.verified.delete(oldest.value);
      }
    };
    void locateAsync(s, id).then(remember, () => remember()).finally(() => {
      checks.running--;
      finishCheck(checks, id);
      if (!s.closing) {
        s.recordCorePerformancePhase("planCenter.materialFileVerification", startedAt);
        runChecks(s, checks);
      }
    });
  }
}

/** Only for automatic material projections. Callers that claim external work still read the bytes. */
export function planMaterialFileView(s: Studio, work: Row | undefined, boundAssetIds: readonly string[] = [], notification?: ReadyNotification) {
  if (s.closing) return;
  const ids = new Set<string>(boundAssetIds);
  for (const role of ["audio_A", "audio_B", "cover"]) {
    const id = work?.assets?.[role];
    if (typeof id === "string") ids.add(id);
  }
  const checks: AssetChecks = fileChecks.get(s) ?? { verified: new Map(), checking: new Set(), pending: [], notifications: new Map(), running: 0 };
  fileChecks.set(s, checks);
  const evidenceForView = new Map<string, AssetEvidence>();
  for (const id of ids) {
    const identity = hash(assetVerificationIdentity(s, id));
    const previous = checks.verified.get(id);
    if (previous?.identity === identity) {
      checks.verified.delete(id);
      checks.verified.set(id, previous);
      evidenceForView.set(id, previous);
      continue;
    }
    if (checks.checking.has(id) || checks.checking.size >= maxOutstandingChecks) continue;
    checks.checking.add(id);
    checks.pending.push({ id, identity });
  }
  const missing = [...ids].filter(id => !evidenceForView.has(id));
  if (notification && missing.length && missing.every(id => checks.checking.has(id)) &&
      (checks.notifications.has(notification.key) || checks.notifications.size < maxOutstandingChecks)) {
    checks.notifications.set(notification.key, { missing: new Set(missing), resume: notification.resume });
  }
  runChecks(s, checks);
  if (missing.length) return;
  const view = Object.create(s) as Studio;
  view.locate = id => {
    const evidence = evidenceForView.get(id);
    if (!evidence?.result) throw Error("ASSET_MISSING_OR_CORRUPT");
    return evidence.result;
  };
  return view;
}
