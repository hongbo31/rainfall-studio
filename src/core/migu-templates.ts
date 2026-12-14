import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MiguPublishSelectionSchema, MiguTemplateDeleteSchema, MiguTemplateInputSchema, MiguTemplateSchema, type MiguTemplate,
} from "../shared/migu";
import type { Repository } from "./database";
import { resolveDownloadArchiveRoot } from "./download-archive";
import { publicationDirectoryPart } from "./download-filenames";

const key = (accountId: string) => "migu-templates:" + accountId;
const folderKey = (value: string) => publicationDirectoryPart(value).toLocaleLowerCase("en-US");

export function requireMiguAccount(repo: Repository, accountId: string) {
  const account = repo.maybe("accounts", accountId);
  if (account?.provider !== "migu" || account.deleted || !account.name?.trim()) throw Error("MIGU_ACCOUNT_REQUIRED");
  return account;
}

function templates(repo: Repository, accountId: string) {
  return z.array(MiguTemplateSchema).parse(repo.maybe("settings", key(accountId))?.value ?? []);
}

function writeTemplates(repo: Repository, accountId: string, templates: MiguTemplate[]) {
  // The fixed proof mode is derived so earlier versions can still read settings after rollback.
  const value = templates.map(({ copyrightProofMode, ...template }) => template);
  repo.save("settings", { id: key(accountId), value });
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

export function listMiguTemplates(repo: Repository, { accountId }: { accountId: string }) {
  requireMiguAccount(repo, accountId);
  return templates(repo, accountId);
}

export function saveMiguTemplate(repo: Repository, raw: unknown) {
  const { templateId, expectedRevision, ...values } = MiguTemplateInputSchema.parse(raw);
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
