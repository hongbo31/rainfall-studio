import type { z } from "zod";
import { isCoverAssetRole } from "../shared/cover-handoff";
import { WorkSelectAssetSchema } from "../shared/schemas";
import { assertVersionCover } from "./assets";
import { hash } from "./database";
import type { PlanArchiveCheckpoint } from "./download-archive";
import { assertPlanCoverWork } from "./plan-cover-work";
import { commitWithVerifiedPublicationAssets } from "./publication-file-verification";
import type { Studio } from "./studio";

type Selection = z.infer<typeof WorkSelectAssetSchema>;

function readSelection(studio: Studio, { workId, assetId, role }: Selection) {
  const coverBinding = isCoverAssetRole(role) ? assertPlanCoverWork(studio, workId) : null;
  if (coverBinding && role === "cover_B") throw Error("COVER_SCOPE_MISMATCH");
  const work = studio.get("works", workId);
  const asset = studio.get("assets", assetId);
  if (!work.assetHistory?.includes(asset.id)) throw Error("ASSET_OWNERSHIP");
  const kind = isCoverAssetRole(role) ? "image" : role === "video" ? "video" : "audio";
  if (asset.kind !== kind) throw Error("ASSET_ROLE");
  if (isCoverAssetRole(role)) assertVersionCover(studio, work, role, asset.sha256);
  return {
    work,
    coverBinding,
    stamp: hash([work.revision, work.assets?.[role], coverBinding]),
  };
}

export function selectWorkAsset(studio: Studio, raw: unknown, checkpoint?: PlanArchiveCheckpoint) {
  const input = WorkSelectAssetSchema.parse(raw);
  return commitWithVerifiedPublicationAssets(studio, "work.selectAsset",
    () => readSelection(studio, input),
    (view, { work, coverBinding }) => {
      if (coverBinding) view.coverHandoff().verifiedSelectedReceipt(input.workId, input.assetId);
      else view.locate(input.assetId);
      return () => studio.save("works", {
        ...work,
        assets: { ...work.assets, [input.role]: input.assetId },
        ...(input.role === "audio_A" ? { lyricsConfirmation: null } : {}),
      });
    }, checkpoint);
}
