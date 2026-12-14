import fs from "node:fs";
import { z } from "zod";
import type { ConfiguredDownloadKind } from "../shared/download-archive";
import { lyricResultText, lyricResultVersion } from "../shared/lyric-writing";
import { safeWorkFilenameStem } from "../shared/work-analysis";
import { exportCover } from "./assets";
import { resolveNamedDownloadFolder, resolveWorkDownloadFolder, saveConfiguredDownload } from "./download-archive";
import { exportConfiguredMaterials } from "./configured-materials-export";
import type { ConfiguredExportControl } from "./configured-export-files";
import type { Studio } from "./studio";
import { exportConfiguredWorkAudio } from "./configured-audio-export";
import { exportWorkCertificate, workCertificateExportInfo } from "./work-certificate";

const lyricSelection = z.strictObject({ jobId: z.uuid(), versionId: z.uuid() });
const workSelection = z.strictObject({ workId: z.uuid() });
const coverSelection = workSelection.extend({ size: z.number().optional(), noText: z.boolean().optional() });
const coverTaskSelection = workSelection.extend({
  brief: z.string().optional(), editedText: z.string().max(200_000).optional(),
});

export function downloadArtifact(s: Studio, kind: ConfiguredDownloadKind, input: unknown,
  control?: ConfiguredExportControl) {
  switch (kind) {
    case "workAudio": return exportConfiguredWorkAudio(s, input, control);
    case "workCertificate": {
      const { filename } = workCertificateExportInfo(s, input);
      return saveConfiguredDownload(s.repo, filename, file => exportWorkCertificate(s, input, file), resolveWorkDownloadFolder(s.repo, z.object({ workId: z.uuid() }).parse(input).workId));
    }
    case "lyricResult": {
      const { jobId, versionId } = lyricSelection.parse(input);
      const job = s.lyricWritingService().read(jobId);
      const result = lyricResultVersion(job);
      const exportable = job.pipelineVersion === 1
        ? job.state === "complete" && job.resultVersionId === versionId
        : job.state === "complete" || job.state === "rejected";
      const rejectedDuplicate = job.state === "rejected" && (
        job.reason === "LYRIC_CROSS_SONG_DUPLICATE" ||
        job.reason === "LYRIC_CROSS_SONG_DUPLICATE_RETRIES_EXHAUSTED" ||
        job.reason === "LYRIC_CROSS_SONG_DUPLICATE_BUDGET_INSUFFICIENT" ||
        (job.similarityIssue?.confidence === "high" && job.similarityIssue.resolved !== true)
      );
      if (!result || result.id !== versionId || !exportable || rejectedDuplicate)
        throw Error("LYRIC_DOWNLOAD_CHANGED");
      const filename = safeWorkFilenameStem(result.title) + ".txt";
      const singerFolder = resolveNamedDownloadFolder(s.repo, job.musicianName, job.templateName);
      return saveConfiguredDownload(s.repo, filename, file => {
        fs.writeFileSync(file, "\uFEFF" + lyricResultText(result), { flag: "wx" });
        return {};
      }, singerFolder ? [...singerFolder, "作词原稿"] : ["作词原稿"]);
    }
    case "cover": {
      const selection = coverSelection.parse(input);
      const work = s.get("works", selection.workId);
      const filename = safeWorkFilenameStem(work.title) + ".png";
      return saveConfiguredDownload(s.repo, filename, file => exportCover(s, work.id, file, selection), resolveWorkDownloadFolder(s.repo, work.id));
    }
    case "coverTask": {
      const { workId, brief = "", editedText } = coverTaskSelection.parse(input);
      const filename = safeWorkFilenameStem(s.get("works", workId).title) + " - 封面任务.txt";
      return saveConfiguredDownload(s.repo, filename, async file => {
        const task = await s.call("cover.task", { workId, brief });
        const text = editedText || task.text;
        fs.writeFileSync(file, text, { flag: "wx" });
        s.save("works", { ...s.get("works", workId), coverTaskText: text, coverBrief: brief });
        return {};
      }, resolveWorkDownloadFolder(s.repo, workId));
    }
    case "coverRequest": {
      const { requestId } = z.strictObject({ requestId: z.uuid() }).parse(input);
      const request = s.coverHandoff().exportRequest(requestId);
      const filename = safeWorkFilenameStem(request.context.title) + " - 封面请求.json";
      return saveConfiguredDownload(s.repo, filename, file => {
        fs.writeFileSync(file, JSON.stringify(request, null, 2), { flag: "wx" });
        return {};
      }, resolveWorkDownloadFolder(s.repo, request.workId, request.variant ? "B" : "A"));
    }
    case "materials": {
      const { batchId } = z.strictObject({ batchId: z.uuid() }).parse(input);
      return exportConfiguredMaterials(s, batchId, control);
    }
  }
}
