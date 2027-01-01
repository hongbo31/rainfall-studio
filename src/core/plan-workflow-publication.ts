import { z } from "zod";
import { accountSupportsTarget } from "../shared/platform-accounts";
import { publicationWorkflowHandler } from "../shared/platform-directory";
import { workRecordingSinger } from "../shared/local-artist";
import { workVersionTitle } from "../shared/work-versions";
import { PlanWorkflowFanqieAccountSchema, PlanWorkflowQishuiScopeSchema, PlanWorkflowQishuiSubmittedSchema, type PlanWorkflowPublicationStatus,
  type PlanWorkflowQishuiJob } from "../shared/plan-workflow-publication";
import type { PlanCenterItem, PlanCenterList, PlanCenterRun } from "../shared/plan-center";
import { isLocalPublicationWorkflow, isQishuiStudioWorkflow, qishuiStudioNode, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { hash, type Repository, type Row } from "./database";
import { archivePublicationDownloads, type PlanArchiveCheckpoint } from "./download-archive";
import { CenterStore } from "./plan-center/storage";
import { planWorkflowPublicationIssue } from "./plan-workflow";
import { observeDispatch, prepareQueuePublications, queuePublications } from "./publication-queue";
import type { Studio } from "./studio";

const prefix = "plan-workflow-publication:";
const fanqieConnecting = "WORKFLOW_FANQIE_ACCOUNT_CONNECTING";
const terminalRuns = new Set(["completed", "failed", "stopped"]);
const fanqieAccountRequest = z.strictObject({ runId: z.uuid(), accountId: z.uuid() });
const fanqieAccountResult = fanqieAccountRequest.extend(PlanWorkflowFanqieAccountSchema.shape).or(
  fanqieAccountRequest.extend({ reason: z.string().regex(/^[A-Z0-9_]{1,120}$/u) }),
);

export function readWorkflowPublication(repo: Repository, runId: string): PlanWorkflowPublicationStatus | undefined {
  return repo.maybe("settings", prefix + runId)?.value;
}

export function listWorkflowPublications(repo: Repository): PlanWorkflowPublicationStatus[] {
  return repo.settingsByPrefix(prefix).map(row => row.value);
}

function savePublication(repo: Repository, state: PlanWorkflowPublicationStatus) {
  repo.save("settings", { id: prefix + state.runId, value: state });
}

export function handoffQishuiConversation(repo: Repository, run: PlanCenterRun, result: {
  itemId: string; title: string; conversationUrl: string;
}) {
  if (!run.snapshot.workflow?.graph?.edges.some(edge => edge.from === qishuiStudioNode && edge.to === "publish:qishui")) return;
  const saved = readWorkflowPublication(repo, run.id);
  const qishuiConversations = [...(saved?.qishuiConversations ?? []).filter(entry => entry.itemId !== result.itemId), result];
  savePublication(repo, { runId: run.id, qishui: [], ...saved, state: "action_required",
    detail: "WORKFLOW_QISHUI_CONVERSATION_READY", qishuiConversations });
}

function unboundFanqieTarget(run: PlanCenterRun) {
  if (!run.snapshot.authorization.publish || !run.snapshot.workflow?.graph ||
    isLocalPublicationWorkflow(run.snapshot.workflow.graph) || run.stopRequested || terminalRuns.has(run.state)) return;
  const target = run.snapshot.workflow.publications?.find(row => row.platform === "fanqie");
  if (target && (!target.accountKey || !target.configurationHash)) return target;
}

/** Main supplies the selected account's verified identity. Existing dispatches keep their original binding. */
export function workflowFanqieAccountAction(s: Studio, action: "list" | "record", input: unknown) {
  const store = new CenterStore(s.repo);
  const pending = (run: PlanCenterRun) => {
    const target = unboundFanqieTarget(run);
    const saved = target && readWorkflowPublication(s.repo, run.id);
    if (!target || !saved || saved.dispatch || saved.fanqieAccount || planWorkflowPublicationIssue(s.repo, run.snapshot)) return;
    return { target, saved };
  };
  if (action === "list") {
    z.strictObject({}).parse(input);
    return store.activeRunsInInsertionOrder().flatMap(run => {
      const request = pending(run);
      return request ? [{ runId: run.id, accountId: request.target.accountId }] : [];
    });
  }
  const { runId, ...result } = fanqieAccountResult.parse(input);
  return s.repo.transaction(() => {
    const run = store.get("run", runId);
    const request = run && pending(run);
    if (!request || request.target.accountId !== result.accountId) throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const { target, saved } = request;
    if ("reason" in result) {
      if (saved.state !== "action_required" || saved.detail !== result.reason) {
        savePublication(s.repo, { ...saved, state: "action_required", detail: result.reason });
      }
    } else {
      if (target.accountKey && target.accountKey !== result.accountKey) throw Error("FANQIE_BATCH_SCOPE_CHANGED");
      if (target.configurationHash && target.configurationHash !== result.configurationHash) throw Error("FANQIE_CONFIGURATION_CHANGED");
      savePublication(s.repo, { ...saved, state: "running", detail: "WORKFLOW_PUBLICATION_PENDING", fanqieAccount: result });
    }
    s.planCenterService().refreshPublication(runId);
  });
}

function qishuiJobs(s: Studio, run: PlanCenterRun, items: PlanCenterItem[], accountId: string): PlanWorkflowQishuiJob[] {
  const artist = run.snapshot.workflowSnapshot?.artist;
  if (!artist) throw Error("WORKFLOW_ARTIST_CHANGED");
  const currentArtist = s.repo.get("artists", run.snapshot.artistId);
  return items.map(item => {
    const work = s.repo.get("works", item.workId!);
    const variant = item.selectedVersion ?? (work.selectedAudioVariant === "B" ? "B" : "A");
    const performer = workRecordingSinger(work, currentArtist, variant);
    if (!performer || !work.assets?.[`audio_${variant}`]) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    return { runId: run.id, accountId, workId: work.id, variant, submitted: false,
      credits: { performer, composer: artist.composer, lyricist: artist.lyricist } };
  });
}

function publicationInputs(s: Studio, run: PlanCenterRun, items: PlanCenterItem[],
  fanqieAccount?: PlanWorkflowPublicationStatus["fanqieAccount"]) {
  const issue = planWorkflowPublicationIssue(s.repo, run.snapshot);
  if (issue) throw Error(issue);
  const targets = run.snapshot.workflow!.publications!.filter(target => target.platform !== "migu" && target.platform !== "netease").map(target =>
    target.platform === "fanqie" && target.accountId === fanqieAccount?.accountId ? { ...target, ...fanqieAccount } : target);
  const workIds = items.map(item => {
    const work = s.repo.get("works", item.workId!);
    const selected = work.selectedAudioVariant ?? "A";
    const recording = item.versions.find(version => version.version === item.selectedVersion);
    if (!recording?.assetId || selected !== item.selectedVersion ||
      work.assets?.[`audio_${selected}`] !== recording.assetId) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    return work.id as string;
  });
  const qishui = targets.find(target => publicationWorkflowHandler(target.platform) === "qishui");
  const qishuiQueue = qishui ? qishuiJobs(s, run, items, qishui.accountId) : [];
  return { step: { targets, useVersionMetadata: true as const, prepareContract: run.prepareContract }, workIds, qishuiQueue };
}

function enqueue(s: Studio, run: PlanCenterRun, items: PlanCenterItem[],
  fanqieAccount?: PlanWorkflowPublicationStatus["fanqieAccount"]): PlanWorkflowPublicationStatus {
  const { step, workIds, qishuiQueue } = publicationInputs(s, run, items, fanqieAccount);
  if (!step.targets.length) {
    // 网易云音乐由独立的主进程发布器接管，不进入统一投递队列。
    return { runId: run.id, state: "running", detail: "WORKFLOW_PUBLICATION_PENDING", qishui: qishuiQueue };
  }
  if (qishuiQueue.length) archivePublicationDownloads(s, qishuiQueue.map(({ accountId, workId }) => ({ accountId, workId })));
  const dispatch = queuePublications(s, step, workIds, run.id);
  return { runId: run.id, state: "running", detail: "WORKFLOW_PUBLICATION_PENDING", dispatch, qishui: qishuiQueue };
}

function observe(s: Studio, queued: PlanWorkflowPublicationStatus, run: PlanCenterRun): PlanWorkflowPublicationStatus {
  const publishesMigu = run.snapshot.workflow?.publications?.some(target => target.platform === "migu");
  const migu = publishesMigu ? run.miguPublication : undefined;
  if (publishesMigu && migu?.state !== "completed") {
    const state = migu?.state === "failed" ? "failed" : migu?.state === "blocked" || migu?.state === "stopped" ? "action_required" : "running";
    return { ...queued, state, detail: migu?.detail ?? "正在等待咪咕发布回执" };
  }
  const dispatch = queued.dispatch;
  if (run.snapshot.workflow?.publications?.some(target => target.platform === "netease")) {
    const result = run.neteasePublication;
    if (result?.state !== "completed") return { ...queued, state: result?.state === "failed" ? "failed" :
      result?.state === "blocked" || result?.state === "stopped" ? "action_required" : "running",
      detail: result?.detail ?? "正在等待网易云音乐本批提交回执" };
    if (!dispatch && !queued.qishui.length && !publishesMigu && result.completed > 0 && result.completed === result.total)
      return { ...queued, state: "completed", detail:result.detail };
  }
  // Linked Migu batches are delivered by Main outside the shared dispatch queue.
  if (!dispatch && !queued.qishui.length && migu?.state === "completed" && !migu.reason &&
      run.snapshot.workflow?.publications?.every(target => target.platform === "migu") &&
      (migu.publishedCount ?? 0) > 0 && migu.failedCount === 0) {
    return { ...queued, state: "completed", detail: migu.detail ?? "咪咕发布已完成" };
  }
  if (!dispatch) return { ...queued, state: "action_required", detail: "发布投递队列尚未建立" };
  let uploadedOnly = "";
  if (dispatch.tmeIds.length || dispatch.fanqieIds.length) {
    const fanqie = run.snapshot.workflow?.publications?.find(target => target.platform === "fanqie");
    const observation = observeDispatch(s, dispatch, run.prepareContract, fanqie?.fanqieBatch?.signContract === false);
    if (observation.state !== "completed") return { ...queued,
      state: observation.state,
      detail: observation.detail,
    };
    if (observation.unsignedUploads) uploadedOnly = observation.detail;
  }
  if (queued.qishui.some(item => !item.submitted)) return { ...queued, state: "action_required", detail: "WORKFLOW_QISHUI_USER_REQUIRED" };
  return { ...queued, state: "completed", detail: uploadedOnly || migu?.detail || (queued.qishui.length ? "WORKFLOW_QISHUI_USER_RECORDED" : "WORKFLOW_PUBLICATION_SUBMITTED") };
}

const publicationPreparations = new WeakMap<Studio, Set<string>>();
const maxPublicationPreparations = 2;

function launchPublicationPreparation(s: Studio, runId: string, checkpoint: PlanArchiveCheckpoint) {
  const active = publicationPreparations.get(s) ?? new Set<string>();
  if (active.has(runId) || active.size >= maxPublicationPreparations) return;
  active.add(runId);
  publicationPreparations.set(s, active);
  const store = new CenterStore(s.repo), center = s.planCenterService();
  const current = () => {
    const run = s.closing ? undefined : store.get("run", runId);
    const saved = run ? readWorkflowPublication(s.repo, runId) : undefined;
    if (!run || run.stopRequested || terminalRuns.has(run.state) || !run.snapshot.authorization.publish || saved?.dispatch) throw Error("STOP_REQUESTED");
    return { run, saved };
  };
  const readScope = () => {
    const { run, saved } = current();
    const items = store.all("item", { field: "runId", values: [runId] });
    const ready = new Set(store.all("stage", { field: "runId", values: [runId] })
      .filter(stage => stage.stage === "materials" && stage.state === "succeeded").map(stage => stage.itemId));
    if (items.length !== run.snapshot.count || !items.every(item => item.workId && ready.has(item.id)))
      throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
    const inputs = publicationInputs(s, run, items, saved?.fanqieAccount);
    const works = new Map(inputs.workIds.map(id => [id, hash(s.get("works", id))]));
    const accounts = inputs.step.targets.map(target => s.repo.maybe("accounts", target.accountId));
    return { ...inputs, works, stamp: hash([run.snapshot, inputs, [...works], accounts]) };
  };
  const guardedCheckpoint: PlanArchiveCheckpoint = step => checkpoint(() => {
    current();
    return step();
  });
  void (async () => {
    const startedAt = performance.now();
    try {
      const start = await checkpoint(readScope);
      const assertCurrent = () => {
        if (readScope().stamp !== start.stamp) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
      };
      const assertWork = (work: Row) => {
        if (hash(work) !== start.works.get(work.id)) throw Error("WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
      };
      const saveDispatch = await prepareQueuePublications(s, start.step, start.workIds, runId, guardedCheckpoint,
        assertCurrent, assertWork, start.qishuiQueue.map(({ accountId, workId }) => ({ accountId, workId })));
      await checkpoint(() => s.repo.transaction(() => {
        const { run } = current();
        const dispatch = saveDispatch();
        const queued: PlanWorkflowPublicationStatus = { runId, state: "running", detail: "WORKFLOW_PUBLICATION_PENDING", dispatch, qishui: start.qishuiQueue };
        savePublication(s.repo, observe(s, queued, run));
        center.refreshPublication(runId);
      }));
    } catch (error) {
      const detail = publicationError(error);
      if (detail === "STOP_REQUESTED" || detail === "WORKFLOW_PUBLICATION_QUEUE_CHANGED") return;
      await checkpoint(() => {
        try {
          const { saved } = current();
          savePublication(s.repo, { runId, qishui: [], ...saved, state: "action_required", detail });
          center.refreshPublication(runId);
        } catch (error) {
          if (publicationError(error) !== "STOP_REQUESTED") throw error;
        }
      });
    } finally {
      active.delete(runId);
      s.recordCorePerformancePhase("planCenter.publicationPreparation", startedAt);
    }
  })().catch(error => s.recordCorePerformance({ kind: "tick-error", label: publicationError(error), durationMs: 0 }));
}

function publicationError(error: unknown) {
  return error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message) ? error.message : "WORKFLOW_PUBLICATION_PREPARE_FAILED";
}

export function syncWorkflowPublications(s: Studio, snapshot?: Pick<PlanCenterList, "runs" | "items" | "stageAttempts">,
  checkpoint?: PlanArchiveCheckpoint) {
  if (s.mode !== "production") return;
  const store = new CenterStore(s.repo), center = s.planCenterService();
  const rows = snapshot ?? center.list();
  const ready = new Set(rows.stageAttempts.filter(step => step.stage === "materials" && step.state === "succeeded").map(step => step.itemId));
  const itemsByRun = new Map<string, PlanCenterItem[]>();
  for (const item of rows.items) {
    const items = itemsByRun.get(item.runId) ?? [];
    items.push(item);
    itemsByRun.set(item.runId, items);
  }
  for (const run of rows.runs) {
    if (run.snapshot.workflow?.graph && isQishuiStudioWorkflow(run.snapshot.workflow.graph) &&
      workflowPublicationPlatforms(run.snapshot.workflow.graph).includes("qishui")) {
      // Reconcile older runs that were already left in the generic publication
      // wait state before the embedded-release completion rule was applied.
      if ((itemsByRun.get(run.id) ?? []).some(item =>
        item.state === "waiting_publication" && item.reason === "WORKFLOW_PUBLICATION_PENDING"))
        center.refreshPublication(run.id);
      continue;
    }
    if (!run.snapshot.workflow?.graph || isLocalPublicationWorkflow(run.snapshot.workflow.graph) ||
      !run.snapshot.authorization.publish || run.stopRequested ||
      terminalRuns.has(run.state)) continue;
    const items = itemsByRun.get(run.id) ?? [];
    if (isQishuiStudioWorkflow(run.snapshot.workflow.graph) && run.snapshot.workflow.graph.nodes.includes("publish:netease")) {
      if (run.neteasePublication) {
        const result = run.neteasePublication;
        const previous = readWorkflowPublication(s.repo, run.id);
        if (!previous || previous.detail !== result.detail || previous.state !== (["blocked","stopped"].includes(result.state)
          ? "action_required" : result.state === "waiting" ? "running" : result.state)) {
          savePublication(s.repo, { runId:run.id, state:result.state === "completed" ? "completed" :
            result.state === "failed" ? "failed" : result.state === "blocked" || result.state === "stopped" ? "action_required" : "running",
            detail:result.detail, qishui:[] });
          center.refreshPublication(run.id);
        }
      }
      continue;
    }
    if (items.length !== run.snapshot.count || !items.every(item => item.workId && ready.has(item.id))) continue;
    s.repo.transaction(() => {
      if (store.get("run", run.id)?.stopRequested) return;
      const saved = readWorkflowPublication(s.repo, run.id);
      let next: PlanWorkflowPublicationStatus = saved ?? { runId: run.id, state: "running", detail: "WORKFLOW_PUBLICATION_PENDING", qishui: [] };
      try {
        if (!next.dispatch && !next.fanqieAccount && unboundFanqieTarget(run) && !planWorkflowPublicationIssue(s.repo, run.snapshot)) {
          if (!saved) savePublication(s.repo, { ...next, detail: fanqieConnecting });
          center.refreshPublication(run.id);
          return;
        }
        if (!next.dispatch && checkpoint &&
          (run.snapshot.workflow?.publications ?? []).some(target => target.platform !== "migu" && target.platform !== "netease")) {
          launchPublicationPreparation(s, run.id, checkpoint);
          return;
        }
        // A queue identity is committed with its jobs. Provider observations never enqueue it again.
        if (!next.dispatch) next = s.repo.transaction(() => enqueue(s, run, items, next.fanqieAccount));
        next = observe(s, next, run);
      } catch (error) {
        next = { ...next, state: "action_required", detail: publicationError(error) };
      }
      if (JSON.stringify(saved) !== JSON.stringify(next)) savePublication(s.repo, next);
      center.refreshPublication(run.id);
    });
  }
}

export function workflowQishuiScope(s: Studio, input: unknown, readOnly = false) {
  const { runId, accountId, workId } = PlanWorkflowQishuiScopeSchema.parse(input);
  const run = new CenterStore(s.repo).get("run", runId);
  const state = readWorkflowPublication(s.repo, runId);
  const item = state?.qishui.find(job => job.accountId === accountId && job.workId === workId);
  if (s.mode !== "production" || !run?.snapshot.authorization.publish || !state || !item ||
    !accountSupportsTarget(s.repo.maybe("accounts", accountId)?.provider, "qishui")) throw Error("WORKFLOW_QISHUI_SCOPE");
  if (!readOnly && (run.stopRequested || ["stopped", "failed"].includes(run.state) || item.submitted)) throw Error("STOP_REQUESTED");
  return item;
}

export function recordWorkflowQishuiSubmission(s: Studio, input: unknown) {
  const { runId, accountId, workId } = PlanWorkflowQishuiSubmittedSchema.parse(input);
  return s.repo.transaction(() => {
    const item = workflowQishuiScope(s, { runId, accountId, workId }, true);
    const state = readWorkflowPublication(s.repo, runId)!;
    if (item.submitted) return state;
    workflowQishuiScope(s, { runId, accountId, workId });
    const run = new CenterStore(s.repo).get("run", runId);
    if (!run) throw Error("WORKFLOW_QISHUI_SCOPE");
    const work = s.repo.maybe("works", workId);
    const submittedTitle = work?.title ? workVersionTitle({ title: work.title, alternateTitle: work.alternateTitle }, `audio_${item.variant}`) : undefined;
    const next = observe(s, { ...state, qishui: state.qishui.map(job =>
      job.accountId === accountId && job.workId === workId
        ? { ...job, submitted: true, submittedAt: s.now().toISOString(), submittedTitle } : job) }, run);
    savePublication(s.repo, next);
    s.planCenterService().refreshPublication(runId);
    return next;
  });
}
