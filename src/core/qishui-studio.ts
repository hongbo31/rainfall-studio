import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PlanCenterItemSchema, PlanCenterRunRecordSchema, PlanCenterStageAttemptSchema } from "../shared/plan-center";
import { workflowOutputText } from "../shared/plan-workflow-fields";
import { QishuiReleaseFailureSchema, QishuiStudioCheckpointSchema, QishuiStudioSettingsSchema, QishuiStyleInputSchema, qishuiProjectIdFromUrl,
  qishuiAiArchiveSourceFailed, qishuiAiExportCanResume, qishuiAiExportReview,
  type QishuiReleaseFailure, type QishuiStudioRun, type QishuiStudioReleaseSource, type QishuiStyleTemplate } from "../shared/qishui";
import type { Repository } from "./database";
import { assertPublicationCoverAsset } from "./publication-cover";
import { assertLyricStyleSource } from "./lyric-styles";

const settingsKey = (accountId: string) => "qishui-studio:" + accountId;
const stylesKey = (accountId: string) => "qishui-studio-styles:" + accountId;
const lyricStylesKey = (accountId: string) => "qishui-template-lyric-styles:" + accountId;
type StoredStyles = { defaultName?: string; defaultCover?: QishuiStyleTemplate["cover"]; templates: QishuiStyleTemplate[] };

function lyricStyleLinks(repo: Repository, accountId: string): Record<string, string> {
  return repo.maybe("settings", lyricStylesKey(accountId))?.value ?? {};
}

function saveLyricStyleLink(repo: Repository, accountId: string, id: string, lyricStyleId?: string | null) {
  const links = lyricStyleLinks(repo, accountId);
  if (lyricStyleId) links[id] = lyricStyleId;
  else if (Object.hasOwn(links, id)) delete links[id];
  else return;
  repo.save("settings", { id: lyricStylesKey(accountId), value: links });
}

function requireAccount(repo: Repository, accountId: string) {
  const account = repo.maybe("accounts", accountId);
  if (!account || account.deleted || !["qishui", "miaoxiang"].includes(account.provider)) throw Error("QISHUI_ACCOUNT_REQUIRED");
}

export function qishuiStudioSettings(repo: Repository, accountId: string) {
  requireAccount(repo, accountId);
  const values = repo.maybe("settings", settingsKey(accountId))?.value;
  const lyricStyleId = lyricStyleLinks(repo, accountId)[accountId];
  return values ? QishuiStudioSettingsSchema.parse({ ...values, accountId,
    ...(lyricStyleId ? { promptTemplateId: null, lyricStyleId } : {}) }) : null;
}

export function saveQishuiStudioSettings(repo: Repository, raw: unknown) {
  const { accountId, ...values } = QishuiStudioSettingsSchema.parse(raw);
  return repo.transaction(() => {
    requireAccount(repo, accountId);
    assertLyricStyleSource(repo, values);
    if (values.promptTemplateId && !repo.maybe("promptTemplates", values.promptTemplateId))
      throw Error("QISHUI_PROMPT_REQUIRED");
    const { lyricStyleId, ...legacy } = values;
    const previous = repo.maybe("settings", settingsKey(accountId))?.value;
    if (lyricStyleId) legacy.promptTemplateId = previous?.promptTemplateId ?? null;
    repo.save("settings", { id: settingsKey(accountId), value: legacy });
    saveLyricStyleLink(repo, accountId, accountId, lyricStyleId);
    return { accountId, ...values };
  });
}

function readStyles(repo: Repository, accountId: string): StoredStyles {
  return repo.maybe("settings", stylesKey(accountId))?.value ?? { templates: [] };
}

export function listQishuiStyles(repo: Repository, accountId: string): QishuiStyleTemplate[] {
  const settings = qishuiStudioSettings(repo, accountId);
  const { defaultName, defaultCover, templates: stored } = readStyles(repo, accountId);
  const links = lyricStyleLinks(repo, accountId);
  const templates = stored.map(template => links[template.id] ? { ...template,
    settings: { ...template.settings, promptTemplateId: null, lyricStyleId: links[template.id] } } : template);
  if (!settings) return templates;
  const name = defaultName ?? (settings.promptTemplateId && repo.maybe("promptTemplates", settings.promptTemplateId)?.name);
  return [{ id: accountId, name: name || "默认风格模版", isDefault: true, settings,
    ...(defaultCover ? { cover: defaultCover } : {}) }, ...templates];
}

export function saveQishuiStyle(repo: Repository, raw: unknown): QishuiStyleTemplate {
  const { name, templateId, cover, ...settings } = QishuiStyleInputSchema.parse(raw);
  const { accountId, promptTemplateId } = settings;
  return repo.transaction(() => {
    const styles = listQishuiStyles(repo, accountId);
    const previous = templateId ? styles.find(style => style.id === templateId) : undefined;
    if (templateId && !previous) throw Error("QISHUI_STYLE_REQUIRED");
    if (styles.some(style => style.id !== templateId && style.name.toLowerCase() === name.toLowerCase()))
      throw Error("QISHUI_STYLE_NAME_DUPLICATE");
    if (promptTemplateId && !repo.maybe("promptTemplates", promptTemplateId)) throw Error("QISHUI_PROMPT_REQUIRED");
    assertLyricStyleSource(repo, settings);
    const isDefault = previous?.isDefault ?? styles.length === 0;
    if (cover) assertPublicationCoverAsset(repo, cover.assetId, cover.resolution);
    const savedCover = cover === null ? undefined : cover ?? previous?.cover;
    const saved = { id: previous?.id ?? (isDefault ? accountId : randomUUID()), name, isDefault, settings,
      ...(savedCover ? { cover: savedCover } : {}) };
    const stored = readStyles(repo, accountId);
    if (isDefault) {
      saveQishuiStudioSettings(repo, settings);
      stored.defaultName = name;
      stored.defaultCover = savedCover;
    } else {
      const { lyricStyleId, ...legacy } = settings;
      if (lyricStyleId) legacy.promptTemplateId = stored.templates.find(style => style.id === saved.id)?.settings.promptTemplateId ?? null;
      const persisted = { ...saved, settings: legacy };
      stored.templates = previous ? stored.templates.map(style => style.id === saved.id ? persisted : style) : [...stored.templates, persisted];
      saveLyricStyleLink(repo, accountId, saved.id, lyricStyleId);
    }
    repo.save("settings", { id: stylesKey(accountId), value: stored });
    return saved;
  });
}

const runPrefix = "qishui-studio-run:";
const accountRunPrefix = (accountId: string) => runPrefix + accountId + ":";
const runKey = (accountId: string, requestId: string) => accountRunPrefix(accountId) + requestId;
const currentRunKey = (accountId: string) => "qishui-studio-current:" + accountId;
const releaseFailurePrefix = "qishui-studio-release-failure:";

const legacyReleaseEvidence = z.array(z.strictObject({
  requestId: z.uuid(), at: z.iso.datetime(), step: z.string(), reason: z.string(), screenshotId: z.uuid().optional(),
})).max(50);

export function recordQishuiReleaseFailure(repo: Repository, raw: unknown) {
  const failure = QishuiReleaseFailureSchema.parse(raw);
  requireAccount(repo, failure.accountId);
  repo.save("settings", { id: releaseFailurePrefix + failure.requestId + ":" + failure.at, value: failure });
}

export function listQishuiReleaseFailures(repo: Repository, raw: unknown) {
  const failures: QishuiReleaseFailure[] = [];
  const recordedRequests = new Set<string>();
  const evidence = new Map(legacyReleaseEvidence.parse(raw).reverse().map(row => [row.requestId, row]));
  for (const { value } of repo.settingsByPrefix(releaseFailurePrefix)) {
    const failure = QishuiReleaseFailureSchema.safeParse(value).data;
    if (failure) {
      failures.push(failure);
      recordedRequests.add(failure.requestId);
    }
  }
  const planStages = new Map(repo.settingsByPrefix("plan-center:stage:", {
    path: "$.value.externalTaskId", values: [...evidence.keys()],
  }).flatMap(({ value }) => {
    const stage = PlanCenterStageAttemptSchema.safeParse(value).data;
    return stage?.stage === "music_submit" && stage.externalTaskId ? [[stage.externalTaskId, stage] as const] : [];
  }));
  if (evidence.size) for (const { value } of repo.settingsByPrefix(runPrefix, {
    path: "$.value.requestId", values: [...evidence.keys()],
  })) {
    const row = QishuiStudioCheckpointSchema.safeParse(value).data;
    if (!row || recordedRequests.has(row.requestId) || row.phase === "reviewing" ||
      row.publication.platform !== "qishui" || !(row.projectUrl || row.conversationUrl)) continue;
    const diagnostic = evidence.get(row.requestId);
    if (!diagnostic) continue;
    const { accountId, title, projectUrl, conversationUrl } = row;
    const stage = planStages.get(row.requestId);
    const planRun = stage && PlanCenterRunRecordSchema.safeParse(repo.maybe("settings", `plan-center:run:${stage.runId}`)?.value).data;
    const workflow = planRun?.snapshot.workflow?.accountId === accountId ? planRun.snapshot.workflow : undefined;
    const target = workflow?.qishuiStudio?.publication;
    const lyricsField = workflow?.qishuiRelease?.lyrics?.field;
    const item = stage && lyricsField && PlanCenterItemSchema.safeParse(repo.maybe("settings", `plan-center:item:${stage.itemId}`)?.value).data;
    const lyrics = item && item.runId === stage?.runId && lyricsField ? workflowOutputText(item.material, lyricsField) : undefined;
    const releaseLyrics = QishuiReleaseFailureSchema.shape.releaseLyrics.safeParse(lyrics).data;
    failures.push({ ...diagnostic, accountId, title, projectUrl, conversationUrl,
      publicationAccountId: row.publication.accountId ?? (target?.platform === "qishui" ? target.accountId : undefined),
      writingMode: workflow?.qishuiStudio?.writingMode ?? (projectUrl ? "classic" : "ai"), ...(releaseLyrics !== undefined ? { releaseLyrics } : {}) });
  }
  return failures.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
}

// The archive source error is raised before a destination file can be written.
export function requeueQishuiArchiveSourceFailure(repo: Repository, accountId: string, requestId: string, issue: unknown, progress: unknown) {
  if (!qishuiAiArchiveSourceFailed(issue, progress)) return;
  const id = runKey(accountId, requestId);
  const checkpoint = QishuiStudioCheckpointSchema.safeParse(repo.maybe("settings", id)?.value).data;
  if (!checkpoint || checkpoint.accountId !== accountId || checkpoint.requestId !== requestId || checkpoint.phase !== "exporting" ||
    checkpoint.publication.platform !== "fanqie" || !checkpoint.aiExport) return;
  const states = checkpoint.aiExport.map(entry => entry.state);
  if (JSON.stringify(states) !== JSON.stringify(progress)) return;
  const entry = checkpoint.aiExport.find(entry => entry.state === "archiving");
  if (!entry) return;
  entry.state = "downloaded";
  repo.save("settings", { id, value: { ...checkpoint, at: new Date().toISOString() } });
}

export function readQishuiStudioRun(repo: Repository, accountId: string, requestId?: string): QishuiStudioRun | null {
  requireAccount(repo, accountId);
  const id = requestId ?? repo.maybe("settings", currentRunKey(accountId))?.value;
  if (typeof id !== "string") return null;
  const row = repo.maybe("settings", runKey(accountId, id))?.value;
  if (!row) return null;
  const { phase, title, releaseUrl, projectUrl, alternateTitle, conversationUrl, candidateId, aiCandidateDurations, aiExport,
    exportVariant, exportScreenshotId, exportScreenshotReason,
    promptTemplateId } = QishuiStudioCheckpointSchema.parse(row);
  if (phase === "conversation-ready" && conversationUrl) return { requestId: id, title, state: "completed",
    step: "ai-conversation-ready", conversationUrl, candidateId, sourcePromptTemplateId: promptTemplateId,
    ...(alternateTitle ? { alternateTitle } : {}), ...(aiCandidateDurations ? { aiCandidateDurations } : {}) };
  if (phase === "reviewing" || phase === "exported") return { requestId: id, title, state: "completed",
    step: phase === "reviewing" ? "in-review" : projectUrl ? "project-link-ready" : releaseUrl ? "ai-release-link-ready" : "export-complete",
    ...(projectUrl ? { projectUrl, candidateId, sourcePromptTemplateId: promptTemplateId } : {}), ...(releaseUrl ? { releaseUrl } : {}),
    ...(alternateTitle ? { alternateTitle } : {}), ...(aiExport ? { exportProgress: [aiExport[0].state, aiExport[1].state] } : {}) };
  if (phase === "exporting") return { requestId: id, title: exportVariant === "B" ? alternateTitle ?? title : title,
    candidateId: row.candidateId, state: "unknown",
    ...(exportScreenshotId ? { screenshotId: exportScreenshotId } : { screenshotReason: exportScreenshotReason ?? "interrupted" }),
    step: aiExport ? "ai-export-review" : exportVariant === "B" ? "exporting-second" : "exporting-first", reason: aiExport ? qishuiAiExportReview : "QISHUI_EXPORT_RECEIPT_UNKNOWN",
    conversationUrl, alternateTitle, aiExport,
    ...(aiExport ? { exportProgress: [aiExport[0].state, aiExport[1].state],
      exportCanResume: qishuiAiExportCanResume(aiExport) } : {}) };
  if (phase === "generated") return { requestId: id, title, candidateId: row.candidateId,
    state: "candidate_ready", step: "candidate-ready" };
  if (phase === "classic-instrumental-ready") return { requestId: id, title, candidateId, alternateTitle,
    ...(row.alternateCandidateId ? { alternateCandidateId: row.alternateCandidateId } : {}),
    state: "completed", step: "classic-instrumental-ready", sourcePromptTemplateId: promptTemplateId };
  const dispatched = phase === "releasing" || phase === "submitting";
  return { requestId: id, title, candidateId: row.candidateId, state: "unknown",
    step: phase === "generating" ? "generating" : dispatched ? "opening-release" : "waiting-review",
    ...(projectUrl ? { projectUrl } : {}), ...(releaseUrl ? { releaseUrl } : {}),
    ...(conversationUrl ? { conversationUrl, sourcePromptTemplateId: promptTemplateId,
      ...(aiCandidateDurations ? { aiCandidateDurations } : {}),
      ...(phase === "releasing" && !row.cutoffCandidateId ? { releaseCanResume: true } : {}) } : {}),
    reason: phase === "generating" ? "QISHUI_GENERATION_RECEIPT_UNKNOWN" : "QISHUI_RELEASE_RECEIPT_UNKNOWN" };
}

export function qishuiStudioLinkedProjectIds(repo: Repository, accountId: string) {
  requireAccount(repo, accountId);
  const ids = repo.settingsByPrefix(accountRunPrefix(accountId)).flatMap(({ value }) => {
    const id = typeof value?.projectUrl === "string" && qishuiProjectIdFromUrl(value.projectUrl);
    return id ? [id] : [];
  });
  return [...new Set(ids)];
}

export function savedQishuiStudioConversationUrls(repo: Repository, accountId: string, requestIds: string[]) {
  const urls = new Map<string, string>();
  for (const { value } of repo.settingsByPrefix(accountRunPrefix(accountId), { path: "$.value.requestId", values: requestIds })) {
    const row = QishuiStudioCheckpointSchema.safeParse(value).data;
    if (row?.accountId === accountId && row.conversationUrl) urls.set(row.requestId, row.conversationUrl);
  }
  return urls;
}

export function recordQishuiStudioCheckpoint(repo: Repository, raw: unknown) {
  const next = QishuiStudioCheckpointSchema.parse(raw);
  if (next.phase !== "generating" && (!next.title || !next.candidateId && !next.manualProject))
    throw Error("QISHUI_RELEASE_SONG_MISMATCH");
  if (next.manualProject && (next.publication.platform !== "qishui" || !next.projectUrl))
    throw Error("QISHUI_PROJECT_URL_UNVERIFIED");
  if (next.phase === "classic-instrumental-ready" && next.publication.platform !== "qishui")
    throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
  if (next.phase === "conversation-ready" && (next.publication.platform !== "qishui" || !next.conversationUrl))
    throw Error("QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
  return repo.transaction(() => {
    requireAccount(repo, next.accountId);
    const id = runKey(next.accountId, next.requestId);
    const row = repo.maybe("settings", id)?.value;
    const previous = row ? QishuiStudioCheckpointSchema.parse(row) : undefined;
    if (next.projectUrl && (next.phase === "submitting" || next.manualProject && next.phase === "exported")) {
      const project = qishuiProjectIdFromUrl(next.projectUrl);
      const alreadySubmitted = repo.settingsByPrefix(runPrefix, { path: "$.value.phase", values: ["submitting", "reviewing"] })
        .some(row => row.id !== id && typeof row.value?.projectUrl === "string" && qishuiProjectIdFromUrl(row.value.projectUrl) === project);
      if (alreadySubmitted) throw Error("QISHUI_PROJECT_ALREADY_SUBMITTED");
    }
    if (previous?.phase === "reviewing" && next.phase === "reviewing" &&
      previous.title === next.title && previous.promptTemplateId === next.promptTemplateId) return true;
    // Classic exports may advance A -> B and attach one in-progress page to the same candidate.
    const exportUpdate = previous?.phase === "exporting" && next.phase === "exporting" &&
      !previous.aiExport && !next.aiExport && !!next.exportVariant &&
      JSON.stringify(previous.publication) === JSON.stringify(next.publication) &&
      previous.alternateTitle === next.alternateTitle &&
      (previous.exportVariant === "A" && next.exportVariant === "B" ||
        previous.exportVariant === next.exportVariant && !previous.exportScreenshotId &&
          !!(next.exportScreenshotId || next.exportScreenshotReason));
    // Only a recorded refusal can advance the submitted song to its bound sibling once.
    const switchAfterCutoff = previous?.phase === "submitting" && !previous.cutoffCandidateId &&
      next.phase === "releasing" && !!previous.candidateId && next.cutoffCandidateId === previous.candidateId &&
      !!previous.alternateCandidateId && next.candidateId === previous.alternateCandidateId &&
      previous.candidateId !== next.candidateId && previous.alternateTitle === next.title &&
      !previous.projectUrl && !next.projectUrl && !next.releaseUrl && !next.alternateCandidateId &&
      previous.conversationUrl === next.conversationUrl &&
      (previous.conversationUrl || previous.candidateId.split("_")[0] === next.candidateId.split("_")[0]) &&
      JSON.stringify(previous.publication) === JSON.stringify(next.publication);
    const allowed = previous
      ? previous.phase === "generating" && ["generated", "classic-instrumental-ready", "exporting", "conversation-ready"].includes(next.phase) ||
        previous.phase === "exporting" && (next.phase === "exported" ||
          exportUpdate || next.phase === "exporting" && !!previous.aiExport && !!next.aiExport) ||
        (["generated", "classic-instrumental-ready", "conversation-ready"].includes(previous.phase) ||
          previous.phase === "exported" && !!previous.projectUrl && previous.projectUrl === next.projectUrl) && next.phase === "releasing" ||
        previous.phase === "releasing" && next.phase === "releasing" && !!previous.projectUrl &&
          previous.projectUrl === next.projectUrl && !previous.releaseUrl && !!next.releaseUrl ||
        (previous.phase === "releasing" || previous.phase === "submitting") && next.phase === "submitting" ||
        previous.phase === "submitting" && next.phase === "reviewing" && previous.title === next.title
      : next.manualProject ? next.phase === "exported" : next.phase === "generating";
    const sameCandidate = !previous || previous.phase === "generating" ||
      previous.title === next.title && previous.candidateId === next.candidateId && previous.publication.platform === next.publication.platform;
    const transitions: Record<string, string[]> = {
      missing: ["missing", "requested"], requested: ["requested", "downloaded"],
      downloaded: ["downloaded", "archiving"], archiving: ["archiving", "archived"], archived: ["archived"],
    };
    const invalidExport = previous?.aiExport && (!next.aiExport || next.conversationUrl !== previous.conversationUrl ||
      JSON.stringify(previous.publication) !== JSON.stringify(next.publication) ||
      previous.aiExport.some((entry, i) => {
        const updated = next.aiExport![i];
        return updated.title !== entry.title || JSON.stringify(updated.candidate) !== JSON.stringify(entry.candidate) ||
          !transitions[entry.state].includes(updated.state) ||
          entry.artifact && JSON.stringify(updated.artifact) !== JSON.stringify(entry.artifact);
      }) || next.phase === "exported" && next.aiExport.some(entry => entry.state !== "archived"));
    if (!(switchAfterCutoff || allowed && sameCandidate && previous?.cutoffCandidateId === next.cutoffCandidateId) || invalidExport || next.aiExport &&
        (!next.conversationUrl || next.publication.platform !== "fanqie" || !["exporting", "exported"].includes(next.phase) ||
          !previous?.aiExport && (next.phase !== "exporting" || next.aiExport.some(entry => entry.state !== "missing"))) ||
        previous && (previous.promptTemplateId !== next.promptTemplateId ||
      previous.publication.platform !== next.publication.platform || previous.manualProject !== next.manualProject ||
      previous.manualProject && previous.projectUrl !== next.projectUrl))
      throw Error("QISHUI_STUDIO_CHECKPOINT_CHANGED");
    const promptEngine = previous ? previous.promptEngine : next.promptEngine ?? (next.promptTemplateId
      ? repo.maybe("promptTemplates", next.promptTemplateId)?.name : undefined);
    repo.save("settings", { id, value: { ...next, promptEngine } });
    if (next.phase === "generating" || next.manualProject && next.phase === "exported") {
      repo.save("settings", { id: currentRunKey(next.accountId), value: next.requestId });
    }
    if (next.phase === "reviewing") repo.invalidatePublicationHistory();
    return true;
  });
}

export function listQishuiStudioGeneratedCandidates(repo: Repository, accountId: string) {
  requireAccount(repo, accountId);
  return repo.settingsByPrefix(accountRunPrefix(accountId), { path: "$.value.phase", values: ["generated", "conversation-ready", "exported"] })
    .flatMap<QishuiStudioReleaseSource>(({ value }) => {
      const parsed = QishuiStudioCheckpointSchema.safeParse(value);
      if (!parsed.success || parsed.data.publication.platform !== "qishui" ||
        !parsed.data.title || !parsed.data.candidateId) return [];
      const { requestId, title, candidateId, at, phase, conversationUrl, projectUrl } = parsed.data;
      if (phase === "conversation-ready" && conversationUrl)
        return [{ requestId, accountId, title, candidateId, at, writingMode: "ai" as const, conversationUrl }];
      if (phase === "exported" && projectUrl)
        return [{ requestId, accountId, title, candidateId, at, writingMode: "classic" as const, projectUrl }];
      return phase === "generated"
        ? [{ requestId, accountId, title, candidateId, at, writingMode: "classic" as const }]
        : [];
    }).sort((left, right) => right.at.localeCompare(left.at));
}

export function qishuiStudioUploadHistory(repo: Repository, accountId?: string) {
  return repo.settingsByPrefix(accountId ? accountRunPrefix(accountId) : runPrefix,
    { path: "$.value.phase", values: ["reviewing"] }).flatMap(({ value }) => {
    const receipt = QishuiStudioCheckpointSchema.safeParse(value);
    if (!receipt.success || !receipt.data.title) return [];
    return [{ ...receipt.data, title: receipt.data.title }];
  });
}
