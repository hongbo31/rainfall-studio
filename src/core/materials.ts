import type { Studio } from "./studio";
import { hash } from "./database";
import {publicationPayload} from './publication-payload';
import { safeWorkFilenameStem } from "../shared/work-analysis";
import { workVersionTitle } from "../shared/work-versions";
export function materialEntries(studio: Studio, batchId: string, exportedAt = studio.now()) {
  const batch = studio.get("batches", batchId),
    units = studio.repo.rowsForBatch("units", batchId);
  if (!units.length) throw Error("BATCH_EMPTY");
  const files: { name: string; file?: string; text?: string }[] = [
    {
      name: "README.txt",
      text:
        "Rainfall Studio 人工投稿材料包。冻结的批次版本；未上传或发布任何作品。平台规格、权益、身份及AI标识仍需在官方后台核验。批次：" +
        batch.id,
    },
  ];
  const seen = new Map<string, { prefix: string; assetFiles: Record<string, string> }>();
  const manifestUnits: Record<string, unknown>[] = [];
  for (const u of units) {
    const w = u.snapshot,
      digest = hash(w);
    let saved = seen.get(digest);
    if (!saved) {
      const prefix = w.id + "-" + digest.slice(0, 8);
      const assetFiles: Record<string, string> = {};
      saved = { prefix, assetFiles };
      seen.set(digest, saved);
      const payload = u.payload ?? publicationPayload(studio, w);
      files.push(
        { name: prefix + "/metadata.json", text: JSON.stringify(w, null, 2) },
        { name: prefix + "/lyrics-original.txt", text: w.lyrics },
        { name: prefix + "/lyrics.txt", text: payload.lyrics.plainText },
        { name: prefix + "/publication-payload.json", text: JSON.stringify(payload, null, 2) },
      );
      for (const [role, id] of Object.entries(w.assets)) {
        const a = studio.get("assets", id as string);
        let name = role + "." + a.ext;
        if (role === "cover" || role === "cover_B") {
          const version = role === "cover_B" || (!w.assets.audio_A && w.assets.audio_B && !w.assets.cover_B) ? "B" : "A";
          const title = workVersionTitle({ title: w.title, alternateTitle: w.alternateTitle }, `audio_${version}`);
          name = `${version}/${safeWorkFilenameStem(title)}.${a.ext}`;
        }
        assetFiles[role] = name;
        files.push({
          name: prefix + "/" + name,
          file: studio.locate(a.id).file,
        });
      }
    }
    manifestUnits.push({
      unitId: u.id,
      workId: u.workId,
      recordingSlot: u.recordingSlot || 'audio_A',
      revision: w.revision,
      accountId: u.accountId,
      bindingId: u.bindingId,
      destinations: u.destinations,
      snapshotDigest: digest,
      dataPrefix: saved.prefix,
      assetFiles: saved.assetFiles,
    });
  }
  files.push({
    name: "manifest.json",
    text: JSON.stringify(
      {
        formatVersion: 2,
        batchId: batch.id,
        mode: batch.mode,
        snapshotHash: batch.snapshotHash,
        units: manifestUnits,
        exportedAt: exportedAt.toISOString(),
      },
      null,
      2,
    ),
  });
  return files;
}
