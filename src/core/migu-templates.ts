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
import { assertPublicationCoverAsset } from "./publication-cover";
import { assertLyricStyleSource, resolveLyricEngine } from "./lyric-styles";

const key = (accountId: string) => "migu-templates:" + accountId;
const batchLimitsKey = (accountId: string) => "migu-template-batch-limits:" + accountId;
const coverResolutionsKey = (accountId: string) => "migu-template-cover-resolutions:" + accountId;
const gendersKey = (accountId: string) => "migu-template-genders:" + accountId;
const coversKey = (accountId: string) => "migu-template-static-covers:" + accountId;
const lyricStylesKey = (accountId: string) => "migu-template-lyric-styles:" + accountId;
const batchLimitsSchema = z.record(z.uuid(), MiguBatchLimitSchema);
const coverResolutionsSchema = z.record(z.uuid(), coverResolutionSchema);
const gendersSchema = z.record(z.uuid(), z.enum(["male", "female"]));
const coversSchema = z.record(z.uuid(), z.strictObject({ generateCover: z.boolean(), coverAssetId: z.uuid().nullable() }));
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
  const covers = coversSchema.parse(repo.maybe("settings", coversKey(accountId))?.value ?? {});
  const lyricStyles: Record<string, string> = repo.maybe("settings", lyricStylesKey(accountId))?.value ?? {};
  return stored.map(template => ({ ...template, batchLimit: batchLimits[template.id] ?? template.batchLimit,
    coverResolution: coverResolutions[template.id] ?? template.coverResolution, gender: genders[template.id] ?? template.gender,
    generateCover: covers[template.id]?.generateCover ?? template.generateCover,
    coverAssetId: covers[template.id]?.coverAssetId ?? template.coverAssetId,
    ...(lyricStyles[template.id] ? { promptTemplateId: null, lyricStyleId: lyricStyles[template.id] } : {}) }));
}

function writeTemplates(repo: Repository, accountId: string, templates: MiguTemplate[]) {
  // Keep the template records readable by older clients that reject extra fields.
  const previous: MiguTemplate[] = repo.maybe("settings", key(accountId))?.value ?? [];
  const previousIds = new Map(previous.map(template => [template.id, template.promptTemplateId]));
  const value = templates.map(({ copyrightProofMode, batchLimit, coverResolution, gender, generateCover, coverAssetId, lyricStyleId, ...template }) =>
    lyricStyleId ? { ...template, promptTemplateId: previousIds.get(template.id) ?? template.id } : template);
  repo.save("settings", { id: key(accountId), value });
  repo.save("settings", { id: lyricStylesKey(accountId), value: Object.fromEntries(templates
    .filter(template => template.lyricStyleId).map(template => [template.id, template.lyricStyleId])) });
  const overrides = templates.filter(template => template.batchLimit !== miguBatchLimit);
  repo.save("settings", { id: batchLimitsKey(accountId),
    value: Object.fromEntries(overrides.map(({ id, batchLimit }) => [id, batchLimit])) });
  const resolutions = templates.filter(template => template.coverResolution !== miguCoverResolution);
  repo.save("settings", { id: coverResolutionsKey(accountId),
    value: Object.fromEntries(resolutions.map(({ id, coverResolution }) => [id, coverResolution])) });
  repo.save("settings", { id: gendersKey(accountId),
    value: Object.fromEntries(templates.filter(({ gender }) => gender !== "female").map(({ id, gender }) => [id, gender])) });
  repo.save("settings", { id: coversKey(accountId),
    value: Object.fromEntries(templates.filter(({ generateCover, coverAssetId }) => !generateCover || coverAssetId)
      .map(({ id, generateCover, coverAssetId }) => [id, { generateCover, coverAssetId }])) });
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
  const prompt = resolveLyricEngine(repo, template);
  if (!prompt || typeof prompt.content !== "string" || !prompt.content.trim()) throw Error("MIGU_PROMPT_REQUIRED");
  if (selection.promptTemplateRevision !== undefined && selection.promptTemplateRevision !== prompt.revision)
    throw Error("MIGU_PROMPT_CHANGED");
  const { language, genres, instrumental, gender, aName, bName, name, revision, coverResolution } = template;
  return MiguCreationSnapshotSchema.parse({ accountId, templateId, templateName: name, templateRevision: revision,
    language, genres, instrumental, gender, aName, bName, coverResolution,
    prompt: { id: prompt.id, ...(prompt.lyricStyleId && { lyricStyleId: prompt.lyricStyleId }), name: prompt.name, revision: prompt.revision, content: prompt.content } });
}

export function listMiguTemplates(repo: Repository, { accountId }: { accountId: string }) {
  requireMiguAccount(repo, accountId);
  return templates(repo, accountId);
}

export function saveMiguTemplate(repo: Repository, raw: unknown) {
  const { templateId, expectedRevision, batchLimit, coverResolution, generateCover, coverAssetId, ...values } = MiguTemplateInputSchema.parse(raw);
  const { accountId, name, aName, bName, copyrightProofPath } = values;
  if (folderKey(aName) === folderKey(bName)) throw Error("MIGU_VARIANT_NAMES_DUPLICATE");
  return repo.transaction(() => {
    requireMiguAccount(repo, accountId);
    assertLyricStyleSource(repo, values);
    if (values.promptTemplateId && !repo.maybe("promptTemplates", values.promptTemplateId)) throw Error("MIGU_PROMPT_REQUIRED");
    const all = templates(repo, accountId);
    const existing = templateId ? all.find(template => template.id === templateId) : undefined;
    if (templateId && (!existing || expectedRevision !== existing.revision)) throw Error("REVISION_CONFLICT");
    if (all.some(template => template.id !== templateId && folderKey(template.name) === folderKey(name)))
      throw Error("MIGU_TEMPLATE_NAME_DUPLICATE");
    const current: MiguTemplate = { ...values, genres: [...new Set(values.genres)], id: templateId ?? randomUUID(),
      copyrightProofPath: copyrightProofPath === undefined ? existing?.copyrightProofPath ?? null : copyrightProofPath,
      batchLimit: batchLimit ?? existing?.batchLimit ?? miguBatchLimit,
      coverResolution: coverResolution ?? existing?.coverResolution ?? miguCoverResolution,
      generateCover: generateCover ?? existing?.generateCover ?? true,
      coverAssetId: coverAssetId === undefined ? existing?.coverAssetId ?? null : coverAssetId,
      revision: existing ? existing.revision + 1 : 1 };
    if (!current.generateCover) assertPublicationCoverAsset(repo, current.coverAssetId, current.coverResolution);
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
