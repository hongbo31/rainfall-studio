import React from "react";
import { publicationCoverChunkBytes, publicationCoverMaxBytes } from "../../shared/publication-cover";

type Call = (method: string, input: unknown) => Promise<any>;

function chunkBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("封面文件读取失败。"));
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

export async function uploadPublicationCover(call: Call, file: File, resolution: number): Promise<string> {
  if (!file.size || file.size > publicationCoverMaxBytes) throw Error("封面文件大小不能超过 20 MB。");
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw Error("请选择有效的 PNG、JPEG 或 WebP 静态图片。"); }
  try {
    if (bitmap.width !== resolution || bitmap.height !== resolution)
      throw Error(`封面须为 ${resolution} × ${resolution} 像素的正方形图片。`);
  } finally { bitmap.close(); }
  const total = Math.ceil(file.size / publicationCoverChunkBytes);
  const uploadId = crypto.randomUUID();
  let assetId: string | undefined;
  for (let index = 0; index < total; index++) {
    const base64 = await chunkBase64(file.slice(index * publicationCoverChunkBytes, (index + 1) * publicationCoverChunkBytes));
    const result = await call("publicationCover.uploadChunk", { uploadId, index, total, resolution, base64 });
    assetId = result.assetId;
  }
  if (!assetId) throw Error("封面上传未完成，请重试。");
  return assetId;
}

export function PublicationCoverPicker({ file, onChange, disabled }: {
  file: File | null; onChange: (file: File | null) => void; disabled: boolean;
}) {
  return <label>静态封面<input type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled}
    onChange={event => onChange(event.target.files?.[0] ?? null)} />
    {file && <small>{file.name}</small>}
  </label>;
}
