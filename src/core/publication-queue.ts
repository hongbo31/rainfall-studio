import { randomUUID } from "node:crypto";
import type { PublicationDispatch } from "../shared/publication-tasks";
import type { PlanWorkflowPublicationTarget } from "../shared/plan-center";
import { pendingFanqieContractId } from "../shared/fanqie-catalog";
import { publicationWorkflowHandler } from "../shared/platform-directory";
import { assetVerificationIdentity, locateAsync } from "./assets";
import { hash, type Row } from "./database";
import { archivePublicationDownloads, archivePublicationDownloadsAsync, type PlanArchiveCheckpoint } from "./download-archive";
import { fanqieWorkAssetIds, resolveFanqieWork, type FanqieWorkSelection } from "./fanqie-work";
import { planFanqieBatchSettled } from "./plan-fanqie";
import { publicationOwnerActive } from "./publication-tasks";
import { prepareSimplePublicationBatchAsync, publishSimple, saveSimplePublication } from "./simple-publication";
import type { Studio } from "./studio";
import { unifiedPublicationService } from "./unified-publication-integration";

export function observeDispatch(s: Studio, dispatch: PublicationDispatch, prepareContract?: boolean, continueAfterContract = false) {
  const qq = dispatch.tmeIds.length ? unifiedPublicationService(s).listByIds(dispatch.tmeIds) : [];
  const fanqie = s.repo.settingsByIds(dispatch.fanqieIds.map(id => "plan-fanqie:" + id)).map(row => row.value);
  if (qq.length !== dispatch.tmeIds.length || fanqie.length !== dispatch.fanqieIds.length) {
    return { state: "failed" as const, detail: "PUBLICATION_QUEUE_RECORD_MISSING" };
  }
  if (qq.some(job => job.state === "rejected") || fanqie.some(job => job.record?.stage === "rejected")) {
    return { state: "failed" as const, detail: "平台审核未通过" };
  }
  const tmeAction = qq.find(job => ["awaiting_authorization", "awaiting_confirmation", "reconcile_required", "blocked", "needs_configuration", "needs_materials"].includes(job.state));
  if (tmeAction) return { state: "action_required" as const, detail: [tmeAction.title, tmeAction.summary, tmeAction.reason].filter(Boolean).join(" · ") };
  const uploadedWithoutContract = (job: { state: string; record?: { stage?: string } }) =>
    prepareContract === false && job.state === "uploaded" && job.record?.stage === "contract_pending";
  const acceptDraft = prepareContract === undefined && continueAfterContract;
  const generatedBatches = new Set<string>();
  if (acceptDraft) {
    const batchIds = [...new Set<string>(fanqie.filter(job => pendingFanqieContractId(job.record)).map(job => job.runId))];
    const byBatch = new Map<string, typeof fanqie>();
    for (const { value: job } of s.repo.planFanqieRows("runId", batchIds)) {
      const members = byBatch.get(job.runId) ?? [];
      members.push(job);
      byBatch.set(job.runId, members);
    }
    for (const [batchId, members] of byBatch) {
      if (planFanqieBatchSettled(members, true)) generatedBatches.add(batchId);
    }
  }
  const hasGeneratedContract = (job: typeof fanqie[number]) => job.state === "uploaded" &&
    generatedBatches.has(job.runId) && !!pendingFanqieContractId(job.record);
  const fanqieAction = fanqie.find(job => ["blocked", "unknown"].includes(job.state) ||
    job.state === "uploaded" && !uploadedWithoutContract(job) && !hasGeneratedContract(job) &&
      !["reviewing", "published"].includes(job.record?.stage));
  if (fanqieAction) {
    const title = s.repo.maybe("works", fanqieAction.workId)?.title ?? "番茄音乐";
    return { state: "action_required" as const, detail: title + " · " +
      (fanqieAction.reason ?? (fanqieAction.record?.stage === "contract_pending"
        ? acceptDraft ? "待核对番茄合同生成结果" : "待签署番茄合同"
        : "待核对平台收件")) };
  }
  const submitted = qq.filter(job => ["reviewing", "published"].includes(job.state)).length +
    fanqie.filter(job => ["uploaded", "existing"].includes(job.state) && ["reviewing", "published"].includes(job.record?.stage)).length;
  const total = qq.length + fanqie.length;
  const unsignedUploads = fanqie.filter(uploadedWithoutContract).length;
  const generatedContracts = fanqie.filter(hasGeneratedContract).length;
  if (total && submitted + unsignedUploads + generatedContracts === total) return {
    state: "completed" as const, unsignedUploads: unsignedUploads + generatedContracts,
    detail: [
      unsignedUploads ? `番茄已上传 ${unsignedUploads} 项并跳过签约` : "",
      generatedContracts ? `番茄已生成待签合同，涉及 ${generatedContracts} 首` : "",
      submitted ? `平台已接收 ${submitted} 项投稿` : "",
    ].filter(Boolean).join(" · "),
  };
  return { state: "running" as const, detail: `正在上传及发布 · 平台已接收 ${submitted}/${total}` };
}

type PublicationQueueStep = { targets: readonly PlanWorkflowPublicationTarget[]; useVersionMetadata?: true; prepareContract?: boolean };

function readFanqieSelection(s: Studio, step: PublicationQueueStep, workIds: string[]) {
  const fanqie = step.targets.find(target => publicationWorkflowHandler(target.platform) === "fanqie");
  if (!fanqie) return;
  if (!fanqie.accountKey || !fanqie.configurationHash) throw Error("WORKFLOW_FANQIE_ACCOUNT_REQUIRED");
  const previous = s.repo.planFanqieRows("workId", workIds).map(row => row.value);
  const reused: string[] = [];
  const selections: FanqieWorkSelection[] = [];
  for (const workId of workIds) {
    const work = s.repo.get("works", workId);
    const variant = work.selectedAudioVariant === "B" ? "B" : "A";
    const existing = previous.find(job => job.workId === workId && job.variant === variant &&
      job.accountKey === fanqie.accountKey && (["dispatching", "uploaded", "existing", "unknown"].includes(job.state) ||
        job.state === "ready" && (!!job.publicationRunId && publicationOwnerActive(s.repo, job.publicationRunId))));
    if (existing) reused.push(existing.id);
    else selections.push({ workId, variant, useVersionMetadata: step.useVersionMetadata });
  }
  return { fanqie, reused, selections };
}

function fanqieSources(s: Studio, selections: FanqieWorkSelection[]) {
  return selections.map(selection => ({ ...selection, fingerprint: resolveFanqieWork(s, selection).fingerprint }));
}

function saveFanqieDispatch(s: Studio, step: PublicationQueueStep, ownerId: string,
  selection: ReturnType<typeof readFanqieSelection>, sources: ReturnType<typeof fanqieSources>) {
  if (!selection) return [];
  const { fanqie, reused } = selection;
  const fanqieIds = [...reused];
  const limit = Math.min(fanqie.fanqieBatch?.limit ?? 20, 20);
  const continueAfterContract = step.prepareContract === undefined && fanqie.fanqieBatch?.signContract === false;
  let previousBatchId: string | undefined;
  for (let offset = 0; offset < sources.length; offset += limit) {
    const batchId = randomUUID(), items = sources.slice(offset, offset + limit);
    items.forEach((source, index) => {
      const id = batchId + ":" + source.workId;
      fanqieIds.push(id);
      s.repo.save("settings", { id: "plan-fanqie:" + id, value: {
        id, runId: batchId, publicationRunId: ownerId, ...source, batchSize: items.length, ordinal: index + 1,
        accountId: fanqie.accountId, accountKey: fanqie.accountKey, configurationHash: fanqie.configurationHash,
        prepareContract: step.prepareContract,
        ...(previousBatchId ? { previousBatchId } : {}),
        ...(continueAfterContract ? { continueAfterContract: true } : {}),
        state: "ready", createdAt: s.now().toISOString(),
      } });
    });
    if (fanqie.fanqieBatch) previousBatchId = batchId;
  }
  return fanqieIds;
}

function tmeSelection(step: PublicationQueueStep, workIds: string[]) {
  const tme = step.targets.filter(target => publicationWorkflowHandler(target.platform) === "tme");
  return tme.length ? {
    workIds, targets: tme.map(target => target.platform),
    accountOverrides: Object.fromEntries(tme.map(target => [target.platform, target.accountId])),
  } : undefined;
}

export function queuePublications(s: Studio, step: PublicationQueueStep, workIds: string[], ownerId: string): PublicationDispatch {
  const fanqie = readFanqieSelection(s, step, workIds), sources = fanqie ? fanqieSources(s, fanqie.selections) : [];
  if (fanqie) archivePublicationDownloads(s, sources.map(source => ({ workId: source.workId, accountId: fanqie.fanqie.accountId })));
  const fanqieIds = saveFanqieDispatch(s, step, ownerId, fanqie, sources);
  const tme = tmeSelection(step, workIds);
  const tmeIds = tme ? publishSimple(s, tme, true, ownerId).pipeline.map(job => job.id as string) : [];
  return { tmeIds: [...new Set(tmeIds)], fanqieIds };
}

export async function prepareQueuePublications(
  s: Studio, step: PublicationQueueStep, workIds: string[], ownerId: string, checkpoint: PlanArchiveCheckpoint,
  assertCurrent: () => void, assertWork: (work: Row) => void, extraDownloads: { workId: string; accountId: string }[],
) {
  const stamp = (id: string) => hash(assetVerificationIdentity(s, id));
  const { fanqie, assetStamps } = await checkpoint(() => {
    assertCurrent();
    const fanqie = readFanqieSelection(s, step, workIds);
    const ids = new Set(fanqie?.selections.flatMap(selection => {
      const { audioId, coverId } = fanqieWorkAssetIds(s.get("works", selection.workId), selection);
      return [audioId, coverId].filter((id): id is string => !!id);
    }));
    return { fanqie, assetStamps: new Map([...ids].map(id => [id, stamp(id)])) };
  });
  const view = Object.create(s) as Studio;
  const evidence = new Map<string, Awaited<ReturnType<typeof locateAsync>>>();
  for (const id of assetStamps.keys()) evidence.set(id, await locateAsync(s, id));
  view.locate = id => {
    const verified = evidence.get(id);
    if (!verified) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    return verified;
  };
  const expectedSelection = hash(fanqie ?? null);
  const recheckFanqie = () => {
    assertCurrent();
    if (!fanqie) return [];
    if (hash(readFanqieSelection(s, step, workIds) ?? null) !== expectedSelection) throw Error("WORKFLOW_PUBLICATION_QUEUE_CHANGED");
    if ([...assetStamps].some(([id, before]) => stamp(id) !== before)) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    return fanqieSources(view, fanqie.selections);
  };
  const sources = await checkpoint(recheckFanqie);
  const expectedSources = hash(sources);
  const verify = () => {
    const current = recheckFanqie();
    if (hash(current) !== expectedSources) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    return current;
  };
  const downloads = fanqie
    ? [...extraDownloads, ...sources.map(source => ({ workId: source.workId, accountId: fanqie.fanqie.accountId }))]
    : extraDownloads;
  const tme = tmeSelection(step, workIds);
  const prepareTme = tme ? await prepareSimplePublicationBatchAsync(s, [tme], checkpoint, {
    assertCurrent, additionalArchive: { selections: downloads, verify },
  }) : undefined;
  const assertArchive = !tme && downloads.length
    ? await archivePublicationDownloadsAsync(s, downloads, checkpoint, { beforeArchive: verify, work: assertWork })
    : undefined;
  return (): PublicationDispatch => {
    assertArchive?.();
    const currentFanqie = verify();
    const tmeBatch = prepareTme?.();
    const fanqieIds = saveFanqieDispatch(s, step, ownerId, fanqie, currentFanqie);
    const tmeIds = tmeBatch ? saveSimplePublication(s, tmeBatch[0], true, ownerId).pipeline.map(job => job.id as string) : [];
    return { tmeIds: [...new Set(tmeIds)], fanqieIds };
  };
}

