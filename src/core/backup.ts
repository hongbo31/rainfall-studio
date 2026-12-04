import fs from "node:fs";
import { ZipArchive } from "archiver";
export { backup } from "./backup-export";
export { restore } from "./restore-workspace";
export async function zip(
  destination: string,
  files: { name: string; file?: string; text?: string }[],
) {
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(destination);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    out.on("close", resolve);
    out.on("error", reject);
    archive.on("error", reject);
    archive.pipe(out);
    for (const f of files) {
      if (f.file) archive.file(f.file, { name: f.name });
      else archive.append(f.text || "", { name: f.name });
    }
    archive.finalize().catch(reject);
  });
}
