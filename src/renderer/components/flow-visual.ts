import { remoteSmsBody, type PageLine } from "../../shared/internet-remote-assist";

export const visualModes = { point: "点选元素", words: "框选文字", picture: "框选图片" };
export type VisualMode = keyof typeof visualModes;
export type Region = { x: number; y: number; w: number; h: number; aspect: number };
type Position = { x: number; y: number };
export type InspectRegion = (png: string) => Promise<PageLine[]>;

export function isVisual(mode: string): mode is VisualMode {
  return Object.hasOwn(visualModes, mode);
}

export function validRegion(raw: unknown): raw is Region {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Region;
  return [r.x, r.y, r.w, r.h, r.aspect].every(Number.isFinite) && r.w > 0 && r.h > 0 &&
    r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.000001 && r.y + r.h <= 1.000001 && r.aspect > 0 && r.aspect < 8;
}

export function boxFor(a: Position, b: Position, aspect: number, point: boolean): Region {
  // The thumbnail and the source frame always share their aspect ratio.
  if (point) {
    const w = Math.min(.2, 2 * Math.min(a.x, 1-a.x));
    const h = Math.min(.16*aspect, 2 * Math.min(a.y, 1-a.y));
    return { x: a.x-w/2, y: a.y-h/2, w, h, aspect };
  }
  return { x: Math.min(a.x,b.x), y: Math.min(a.y,b.y), w: Math.abs(a.x-b.x), h: Math.abs(a.y-b.y), aspect };
}

export function overlay(r: Region) {
  return { left: r.x*100+"%", top: r.y*100+"%", width: r.w*100+"%", height: r.h*100+"%" };
}

export function snapshot(video: HTMLVideoElement, stream: MediaStream) {
  if (!video?.isConnected || video.srcObject !== stream || !video.videoWidth || video.readyState < 2 || video.paused ||
      document.hidden || !stream.getVideoTracks().some(t => t.readyState === "live" && !t.muted)) {
    throw Error("实时画面暂不可用，请检查手机共享状态。");
  }
  const canvas = document.createElement("canvas");
  const factor = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * factor);
  canvas.height = Math.round(video.videoHeight * factor);
  canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function portion(frame: HTMLCanvasElement, r: Region, template: boolean) {
  const {width, height} = frame;
  if (!validRegion(r) || Math.abs(width/height/r.aspect - 1) > .025) throw Error("手机画面比例已改变，请重新选取。");
  if (r.w*width < 8 || r.h*height < 8) throw Error("选区过小，请重新选取。");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1100 / (width*r.w), 420 / (height*r.h));
  canvas.width = template ? 32 : Math.round(width*r.w*scale);
  canvas.height = template ? 16 : Math.round(height*r.h*scale);
  canvas.getContext("2d")!.drawImage(frame, r.x*width, r.y*height, r.w*width, r.h*height,
    0, 0, canvas.width, canvas.height);
  return canvas;
}

export function takeTemplate(frame: HTMLCanvasElement, region: Region) {
  return encodeTile(portion(frame, region, true));
}

export function encodeTile(tile: HTMLCanvasElement) {
  const pixels = tile.getContext("2d")!.getImageData(0, 0, 32, 16).data;
  let rgb = "";
  for (let i=0; i<pixels.length; i+=4) rgb += String.fromCharCode(pixels[i], pixels[i+1], pixels[i+2]);
  return btoa(rgb);
}

export function similar(template: string, candidate: string) {
  const a = atob(template), b = atob(candidate);
  if (!a.length || a.length !== b.length) return false;
  let difference = 0;
  for (let i=0; i<a.length; i++) difference += Math.abs(a.charCodeAt(i) - b.charCodeAt(i));
  return difference / a.length < 8;
}

export async function wordsIn(frame: HTMLCanvasElement, region: Region, inspect: InspectRegion) {
  const png = portion(frame, region, false).toDataURL().split(",")[1];
  if (png.length > 900_000) throw Error("请缩小文字范围。");
  const lines = await inspect(png);
  return lines.map(line => line.text.trim()).filter(text => remoteSmsBody.safeParse(text).success);
}

export function matchWords(lines: string[], expected: string) {
  const clean = (s: string) => s.replace(/\s/gu, "");
  return !!clean(expected) && (lines.some(text => clean(text) === clean(expected)) || clean(lines.join("")) === clean(expected));
}
