import { randomUUID } from "node:crypto";
import { z } from "zod";
import { coverResolutionSchema } from "../shared/cover-handoff";
import {
  MiguBatchLimitSchema, miguBatchLimit, miguCoverResolution, MiguCreationSnapshotSchema, MiguPublishSelectionSchema, MiguTemplateDeleteSchema, MiguTemplateInputSchema,
  MiguTemplateSchema, type MiguCreationSnapshot, type MiguTemplate,
} from "../shared/migu";
import type { Repository } from "./database";
import { resolveDownloadArchiveRoot } from "./download-archive";
import { publicationDirectoryPart } from "./download-filenames";

const key = (accountId: string) => "migu-templates:" + accountId;
const batchLimitsKey = (accountId: string) => "migu-template-batch-limits:" + accountId;
const coverResolutionsKey = (accountId: string) => "migu-template-cover-resolutions:" + accountId;
const gendersKey = (accountId: string) => "migu-template-genders:" + accountId;
const batchLimitsSchema = z.record(z.uuid(), MiguBatchLimitSchema);
const coverResolutionsSchema = z.record(z.uuid(), coverResolutionSchema);
const gendersSchema = z.record(z.uuid(), z.enum(["male", "female"]));
const folderKey = (value: string) => publicationDirectoryPart(value).toLocaleLowerCase("en-US");

export function requireMiguAccount(repo: Repository, accountId: string) {
  const account = repo.maybe("accounts", accountId);
  if (account?.provider !== "migu" || account.deleted || !account.name?.trim()) throw Error("MIGU_ACCOUNT_REQUIRED");
  return account;
}

function templates(repo: Repository, accountId: string) {
  const stored = z.array(MiguTemplateSchema).parse(repo.maybe("settings", key(accountId))?.value ?? []);
  const batchLimits = batchLimitsSchema.parse(repo.maybe("settings", batchLimitsKey(accountId))?.value ?? {});
  const coverResolutions = coverResolutionsSchema.parse(repo.maybe("settings", coverResolutionsKey(accountId))?.value ?? {});
  const genders = gendersSchema.parse(repo.maybe("settings", gendersKey(accountId))?.value ?? {});
  return stored.map(template => ({ ...template, batchLimit: batchLimits[template.id] ?? template.batchLimit,
    coverResolution: coverResolutions[template.id] ?? template.coverResolution, gender: genders[template.id] ?? template.gender }));
}

function writeTemplates(repo: Repository, accountId: string, templates: MiguTemplate[]) {
  // Keep the template records readable by older clients that reject extra fields.
  const value = templates.map(({ copyrightProofMode, batchLimit, coverResolution, gender, ...template }) => template);
  repo.save("settings", { id: key(accountId), value });
  const overrides = templates.filter(template => template.batchLimit !== miguBatchLimit);
  repo.save("settings", { id: batchLimitsKey(accountId),
    value: Object.fromEntries(overrides.map(({ id, batchLimit }) => [id, batchLimit])) });
  const resolutions = templates.filter(template => template.coverResolution !== miguCoverResolution);
  repo.save("settings", { id: coverResolutionsKey(accountId),
    value: Object.fromEntries(resolutions.map(({ id, coverResolution }) => [id, coverResolution])) });
  repo.save("settings", { id: gendersKey(accountId),
    value: Object.fromEntries(templates.filter(({ gender }) => gender !== "female").map(({ id, gender }) => [id, gender])) });
}

export function findMiguTemplate(repo: Repository, accountId: string, templateId: string) {
  const account = repo.maybe("accounts", accountId);
  if (account?.provider !== "migu" || account.deleted) return;
  return templates(repo, accountId).find(template => template.accountId === accountId && template.id === templateId);
}

export function requireMiguTemplate(repo: Repository, accountId: string, templateId: string): MiguTemplate {
  requireMiguAccount(repo, accountId);
  const template = findMiguTemplate(repo, accountId, templateId);
  if (!template) throw Error("MIGU_TEMPLATE_REQUIRED");
  return template;
}

export function resolveMiguCreation(repo: Repository, selection: {
  accountId: string; templateId: string; templateRevision?: number; promptTemplateRevision?: number;
}): MiguCreationSnapshot {
  const { accountId, templateId } = selection;
  const template = requireMiguTemplate(repo, accountId, templateId);
  if (selection.templateRevision !== undefined && selection.templateRevision !== template.revision)
    throw Error("MIGU_TEMPLATE_CHANGED");
  const prompt = repo.maybe("promptTemplates", template.promptTemplateId);
  if (!prompt || typeof prompt.content !== "string" || !prompt.content.trim()) throw Error("MIGU_PROMPT_REQUIRED");
  if (selection.promptTemplateRevision !== undefined && selection.promptTemplateRevision !== prompt.revision)
    throw Error("MIGU_PROMPT_CHANGED");
  const { language, genres, instrumental, gender, aName, bName, name, revision, coverResolution } = template;
  return MiguCreationSnapshotSchema.parse({ accountId, templateId, templateName: name, templateRevision: revision,
    language, genres, instrumental, gender, aName, bName, coverResolution,
    prompt: { id: prompt.id, name: prompt.name, revision: prompt.revision, content: prompt.content } });
}

export function listMiguTemplates(repo: Repository, { accountId }: { accountId: string }) {
  requireMiguAccount(repo, accountId);
  return templates(repo, accountId);
}

export function saveMiguTemplate(repo: Repository, raw: unknown) {
  const { templateId, expectedRevision, batchLimit, coverResolution, ...values } = MiguTemplateInputSchema.parse(raw);
  const { accountId, name, aName, bName, copyrightProofPath } = values;
  if (folderKey(aName) === folderKey(bName)) throw Error("MIGU_VARIANT_NAMES_DUPLICATE");
  return repo.transaction(() => {
    requireMiguAccount(repo, accountId);
    if (!repo.maybe("promptTemplates", values.promptTemplateId)) throw Error("MIGU_PROMPT_REQUIRED");
    const all = templates(repo, accountId);
    const existing = templateId ? all.find(template => template.id === templateId) : undefined;
    if (templateId && (!existing || expectedRevision !== existing.revision)) throw Error("REVISION_CONFLICT");
    if (all.some(template => template.id !== templateId && folderKey(template.name) === folderKey(name)))
      throw Error("MIGU_TEMPLATE_NAME_DUPLICATE");
    const current: MiguTemplate = { ...values, genres: [...new Set(values.genres)], id: templateId ?? randomUUID(),
      copyrightProofPath: copyrightProofPath === undefined ? existing?.copyrightProofPath ?? null : copyrightProofPath,
      batchLimit: batchLimit ?? existing?.batchLimit ?? miguBatchLimit,
      coverResolution: coverResolution ?? existing?.coverResolution ?? miguCoverResolution,
      revision: existing ? existing.revision + 1 : 1 };
    writeTemplates(repo, accountId, existing
      ? all.map(template => template.id === current.id ? current : template) : [...all, current]);
    return current;
  });
}

export function deleteMiguTemplate(repo: Repository, raw: unknown) {
  const { accountId, templateId, expectedRevision } = MiguTemplateDeleteSchema.parse(raw);
  return repo.transaction(() => {
    requireMiguAccount(repo, accountId);
    const all = templates(repo, accountId);
    const existing = all.find(template => template.id === templateId);
    if (existing?.revision !== expectedRevision) throw Error("REVISION_CONFLICT");
    writeTemplates(repo, accountId, all.filter(template => template.id !== templateId));
    return { templateId };
  });
}

export function resolveMiguPublishScope(repo: Repository, raw: unknown, configuredDirectory = true) {
  const { accountId, templateId } = MiguPublishSelectionSchema.parse(raw);
  const account = requireMiguAccount(repo, accountId);
  const accountName: string = account.name;
  const template = requireMiguTemplate(repo, accountId, templateId);
  if (configuredDirectory && repo.all("accounts").some(row => row.provider === "migu" && !row.deleted &&
    row.id !== accountId && row.name?.trim() && folderKey(row.name) === folderKey(accountName)))
    throw Error("MIGU_ACCOUNT_FOLDER_AMBIGUOUS");
  return { accountId, accountName, template, root: configuredDirectory ? resolveDownloadArchiveRoot(repo) : null };
}
