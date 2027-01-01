import { execFile } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import type { PageLine } from "../shared/internet-remote-assist";

const image = z.strictObject({ png: z.string().max(900_000).regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/) });

// Only a user-selected still region is sent through stdin. No input file or shell arguments.
export async function readPageText(input: unknown): Promise<PageLine[]> {
  const { png } = image.parse(input);
  if (process.platform !== "win32") throw Error("OCR_UNAVAILABLE");
  return new Promise((resolve, reject) => {
    const child = execFile(path.join(__dirname, "page-text.exe"), [],
      { timeout: 12_000, windowsHide: true, maxBuffer: 128_000, encoding: "utf8" },
      (error, output) => {
        if (error) return reject(error);
        const lines: PageLine[] = [];
        for (const line of output.split(/\r?\n/)) {
          const [left, top, width, height, ...words] = line.split("\t");
          if (words.length && Number(width) > 0 && Number(height) > 0) {
            lines.push({ left: Number(left), top: Number(top), width: Number(width), height: Number(height), text: words.join(" ") });
          }
        }
        resolve(lines);
      });
    child.stdin?.on("error", reject);
    child.stdin?.end(png);
  });
}
