import React, { useEffect, useRef, useState } from "react";
import { publicationCoverChunkBytes, publicationCoverMaxBytes } from "../../shared/publication-cover";
import { studioMediaUrl } from "../browser-studio";
import "../publication-cover.css";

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

const coverUrl = (assetId?: string | null) => assetId ? studioMediaUrl(`media://asset/${assetId}`) : undefined;

function CoverImage({ src, alt, fallback, lazy = false, onSize }: {
  src?: string; alt: string; fallback: React.ReactNode; lazy?: boolean;
  onSize?: (width: number, height: number) => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!src || src === failedSrc) return fallback;
  return <img src={src} alt={alt} loading={lazy ? "lazy" : undefined}
    onLoad={({currentTarget}) => onSize?.(currentTarget.naturalWidth, currentTarget.naturalHeight)} onError={() => setFailedSrc(src)} />;
}

export function PublicationCoverName({ name, assetId, children }: {
  name: string; assetId?: string | null; children?: React.ReactNode;
}) {
  return <div className="publication-cover-name">
    <span className="publication-cover-avatar" aria-hidden="true">
      <CoverImage src={coverUrl(assetId)} alt="" lazy fallback={Array.from(name.trim())[0] ?? "♪"} />
    </span>
    <div><strong>{name}</strong>{children}</div>
  </div>;
}

export function PublicationCoverPicker({ file, assetId, onChange, onRemove, disabled, onSize, hint }: {
  hint?: string;
  onSize?: (width: number, height: number) => void;
  file: File | null; assetId?: string | null; onChange: (file: File) => void; onRemove: () => void; disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const coverButton = useRef<HTMLButtonElement>(null);
  const [localPreview, setLocalPreview] = useState<{ file: File; url: string }>();
  useEffect(() => {
    if (!file) {
      setLocalPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setLocalPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const src = file ? localPreview?.file === file ? localPreview.url : undefined : coverUrl(assetId);
  const hasCover = !!(file || assetId);
  const uploadLabel = hasCover ? "更换静态封面" : "上传静态封面";
  return <div className="publication-cover-picker" role="group" aria-label="静态封面">
    <input ref={input} type="file" aria-label="静态封面" accept="image/png,image/jpeg,image/webp" hidden disabled={disabled}
      onChange={event => {
        const selected = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (selected) onChange(selected);
      }} />
    <button ref={coverButton} type="button" className="publication-cover-preview" aria-label={uploadLabel} title={uploadLabel}
      disabled={disabled} onClick={() => input.current?.click()}>
      <CoverImage key={src} src={src} alt="静态封面预览" onSize={file ? onSize : undefined}
        fallback={<span aria-hidden="true">{hasCover && src ? "预览失败" : "+"}</span>} />
    </button>
    <div className="publication-cover-actions">
      <span>静态封面</span>
      {hint && <small>{hint}</small>}
      {file && <small>{file.name}</small>}
      {hasCover && <button type="button" aria-label="删除静态封面" disabled={disabled} onClick={() => {
        onRemove();
        coverButton.current?.focus();
      }}>删除</button>}
    </div>
  </div>;
}
