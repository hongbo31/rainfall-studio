import { randomUUID } from "node:crypto";
import { QishuiStudioCheckpointSchema, QishuiStudioSettingsSchema, QishuiStyleInputSchema,
  type QishuiStudioRun, type QishuiStyleTemplate } from "../shared/qishui";
import type { Repository } from "./database";

const settingsKey = (accountId: string) => "qishui-studio:" + accountId;
const stylesKey = (accountId: string) => "qishui-studio-styles:" + accountId;
type StoredStyles = { defaultName?: string; templates: QishuiStyleTemplate[] };

function requireAccount(repo: Repository, accountId: string) {
  const account = repo.maybe("accounts", accountId);
  if (!account || account.deleted || !["qishui", "miaoxiang"].includes(account.provider)) throw Error("QISHUI_ACCOUNT_REQUIRED");
}

export function qishuiStudioSettings(repo: Repository, accountId: string) {
  requireAccount(repo, accountId);
  const values = repo.maybe("settings", settingsKey(accountId))?.value;
  return values ? QishuiStudioSettingsSchema.parse({ ...values, accountId }) : null;
}

export function saveQishuiStudioSettings(repo: Repository, raw: unknown) {
  const { accountId, ...values } = QishuiStudioSettingsSchema.parse(raw);
  return repo.transaction(() => {
    requireAccount(repo, accountId);
    if (values.promptTemplateId && !repo.maybe("promptTemplates", values.promptTemplateId))
      throw Error("QISHUI_PROMPT_REQUIRED");
    repo.save("settings", { id: settingsKey(accountId), value: values });
    return { accountId, ...values };
  });
}

function readStyles(repo: Repository, accountId: string): StoredStyles {
  return repo.maybe("settings", stylesKey(accountId))?.value ?? { templates: [] };
}

export function listQishuiStyles(repo: Repository, accountId: string): QishuiStyleTemplate[] {
  const settings = qishuiStudioSettings(repo, accountId);
  const { defaultName, templates } = readStyles(repo, accountId);
  if (!settings) return templates;
  const name = defaultName ?? (settings.promptTemplateId && repo.maybe("promptTemplates", settings.promptTemplateId)?.name);
  return [{ id: accountId, name: name || "默认风格模版", isDefault: true, settings }, ...templates];
}

export function saveQishuiStyle(repo: Repository, raw: unknown): QishuiStyleTemplate {
  const { name, templateId, ...settings } = QishuiStyleInputSchema.parse(raw);
  const { accountId, promptTemplateId } = settings;
  return repo.transaction(() => {
    const styles = listQishuiStyles(repo, accountId);
    const previous = templateId ? styles.find(style => style.id === templateId) : undefined;
    if (templateId && !previous) throw Error("QISHUI_STYLE_REQUIRED");
    if (styles.some(style => style.id !== templateId && style.name.toLowerCase() === name.toLowerCase()))
      throw Error("QISHUI_STYLE_NAME_DUPLICATE");
    if (promptTemplateId && !repo.maybe("promptTemplates", promptTemplateId)) throw Error("QISHUI_PROMPT_REQUIRED");
    const isDefault = previous?.isDefault ?? styles.length === 0;
    const saved = { id: previous?.id ?? (isDefault ? accountId : randomUUID()), name, isDefault, settings };
    const stored = readStyles(repo, accountId);
    if (isDefault) {
      saveQishuiStudioSettings(repo, settings);
      stored.defaultName = name;
    } else {
      stored.templates = previous ? stored.templates.map(style => style.id === saved.id ? saved : style) : [...stored.templates, saved];
    }
    repo.save("settings", { id: stylesKey(accountId), value: stored });
    return saved;
  });
}

const runPrefix = "qishui-studio-run:";
const accountRunPrefix = (accountId: string) => runPrefix + accountId + ":";
const runKey = (accountId: string, requestId: string) => accountRunPrefix(accountId) + requestId;
const currentRunKey = (accountId: string) => "qishui-studio-current:" + accountId;

export function readQishuiStudioRun(repo: Repository, accountId: string, requestId?: string): QishuiStudioRun | null {
  requireAccount(repo, accountId);
  const id = requestId ?? repo.maybe("settings", currentRunKey(accountId))?.value;
  if (typeof id !== "string") return null;
  const row = repo.maybe("settings", runKey(accountId, id))?.value;
  if (!row) return null;
  const { phase, title, releaseUrl, alternateTitle } = QishuiStudioCheckpointSchema.parse(row);
  if (phase === "reviewing" || phase === "exported") return { requestId: id, title, state: "completed",
    step: phase === "reviewing" ? "in-review" : releaseUrl ? "ai-release-link-ready" : "export-complete",
    ...(releaseUrl ? { releaseUrl } : {}), ...(alternateTitle ? { alternateTitle } : {}) };
  if (phase === "exporting") return { requestId: id, title, candidateId: row.candidateId, state: "unknown",
    step: "exporting-first", reason: "QISHUI_EXPORT_RECEIPT_UNKNOWN" };
  if (phase === "generated") return { requestId: id, title, candidateId: row.candidateId,
    state: "candidate_ready", step: "candidate-ready" };
  const dispatched = phase === "releasing" || phase === "submitting";
  return { requestId: id, title, candidateId: row.candidateId, state: "unknown",
    step: phase === "generating" ? "generating" : dispatched ? "opening-release" : "waiting-review",
    reason: phase === "generating" ? "QISHUI_GENERATION_RECEIPT_UNKNOWN" : "QISHUI_RELEASE_RECEIPT_UNKNOWN" };
}

export function recordQishuiStudioCheckpoint(repo: Repository, raw: unknown) {
  const next = QishuiStudioCheckpointSchema.parse(raw);
  if (next.phase !== "generating" && (!next.title || !next.candidateId)) throw Error("QISHUI_RELEASE_SONG_MISMATCH");
  return repo.transaction(() => {
    requireAccount(repo, next.accountId);
    const id = runKey(next.accountId, next.requestId);
    const row = repo.maybe("settings", id)?.value;
    const previous = row ? QishuiStudioCheckpointSchema.parse(row) : undefined;
    if (previous?.phase === "reviewing" && next.phase === "reviewing" &&
      previous.title === next.title && previous.promptTemplateId === next.promptTemplateId) return true;
    const allowed = previous
      ? previous.phase === "generating" && (next.phase === "generated" || next.phase === "exporting") ||
        previous.phase === "exporting" && next.phase === "exported" ||
        previous.phase === "generated" && next.phase === "releasing" ||
        (previous.phase === "releasing" || previous.phase === "submitting") && next.phase === "submitting" ||
        previous.phase === "submitting" && next.phase === "reviewing" && previous.title === next.title
      : next.phase === "generating";
    const sameCandidate = !previous || !["generated", "exporting", "exported", "releasing", "submitting", "reviewing"].includes(previous.phase) ||
      previous.title === next.title && previous.candidateId === next.candidateId && previous.publication.platform === next.publication.platform;
    if (!allowed || !sameCandidate || previous && (previous.promptTemplateId !== next.promptTemplateId ||
      previous.publication.platform !== next.publication.platform))
      throw Error("QISHUI_STUDIO_CHECKPOINT_CHANGED");
    const promptEngine = previous ? previous.promptEngine : next.promptEngine ?? (next.promptTemplateId
      ? repo.maybe("promptTemplates", next.promptTemplateId)?.name : undefined);
    repo.save("settings", { id, value: { ...next, promptEngine } });
    if (next.phase === "generating") {
      repo.save("settings", { id: currentRunKey(next.accountId), value: next.requestId });
    }
    if (next.phase === "reviewing") repo.invalidatePublicationHistory();
    return true;
  });
}

export function listQishuiStudioGeneratedCandidates(repo: Repository, accountId: string) {
  requireAccount(repo, accountId);
  return repo.settingsByPrefix(accountRunPrefix(accountId), { path: "$.value.phase", values: ["generated"] })
    .flatMap(({ value }) => {
      const parsed = QishuiStudioCheckpointSchema.safeParse(value);
      if (!parsed.success || parsed.data.phase !== "generated" || parsed.data.publication.platform !== "qishui" ||
        !parsed.data.title || !parsed.data.candidateId) return [];
      return [{ requestId: parsed.data.requestId, accountId, title: parsed.data.title,
        candidateId: parsed.data.candidateId, at: parsed.data.at }];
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
