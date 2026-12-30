import { encodeTile, isVisual, validRegion, visualModes, similar, type Region } from "./flow-visual";
import type { PageLine } from "../../shared/internet-remote-assist";

export const actions = { click: "点击", swipe: "滑动", fill: "输入文本", wait: "等待页面" };
export const modes = { id: "控件 ID", text: "文字", ocr: "画面文字", image: "图片", ...visualModes };
export const directions = { up: "向上", down: "向下" };
type Action = keyof typeof actions;
type Mode = keyof typeof modes;
export type Step = {
  action: Action; mode: Mode; target: string; value: string; direction: keyof typeof directions;
  retries: number; seconds: number; region?: Region;
};
export type Control = {
  id: string; label: string; action: Action; x: number; y: number; w: number; h: number;
};
export type Scene = { revision: string; controls: Control[] };
type Inspect = (png: string) => Promise<PageLine[]>;
export function newStep(): Step {
  return { action: "click", mode: "id", target: "", value: "", direction: "up", retries: 2, seconds: 5 };
}
function validTarget(step: Step) {
  if (typeof step.target !== "string") return false;
  if (step.mode === "point" || step.mode === "picture" || (step.mode === "image" && step.target.length > 100)) {
    return /^[A-Za-z0-9+/]{2048}$/.test(step.target);
  }
  return step.target.length <= 100;
}

export function validStep(raw: unknown): raw is Step {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Step;
  return typeof s.action === "string" && typeof s.mode === "string" && typeof s.direction === "string" && Object.hasOwn(actions, s.action) && Object.hasOwn(modes, s.mode) && Object.hasOwn(directions, s.direction)
    && (isVisual(s.mode) ? validRegion(s.region) : s.region === undefined)
    && validTarget(s)
    && typeof s.value === "string" && s.value.length <= 120
    && Number.isInteger(s.retries) && s.retries >= 0 && s.retries <= 5
    && Number.isInteger(s.seconds) && s.seconds >= 1 && s.seconds <= 30;
}

function checkScene(scene: Scene) {
  if (!scene || typeof scene.revision !== "string" || !scene.revision || !Array.isArray(scene.controls) ||
    scene.controls.length > 24 || new Set(scene.controls.map(item => item.id)).size !== scene.controls.length ||
    scene.controls.some(item => !/^[a-z][a-z0-9_.-]{0,60}$/i.test(item.id) || typeof item.label !== "string" ||
      !Object.hasOwn(actions, item.action) || ![item.x, item.y, item.w, item.h].every(Number.isFinite) ||
      item.w <= 0 || item.h <= 0 || item.x < 0 || item.y < 0 || item.x + item.w > 1.001 || item.y + item.h > 1.001)) {
    throw Error("手机返回的页面控件无效。");
  }
  return scene;
}

export function sendStep(channel: RTCDataChannel, payload: object, signal: AbortSignal) {
  signal.throwIfAborted();
  const key = crypto.randomUUID();
  return new Promise<Scene>((resolve, reject) => {
    const done = (reason?: string, result?: Scene) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      channel.removeEventListener("close", stop);
      channel.removeEventListener("message", receive);
      if (reason || !result) reject(Error(reason ?? "操作未确认"));
      else resolve(result);
    };
    const stop = () => done("已停止或连接中断");
    const receive = (event: MessageEvent) => {
      if (typeof event.data !== "string" || event.data.length > 16000) return;
      try {
        const reply = JSON.parse(event.data);
        if (reply.key !== key) return;
        if (reply.error) return done("手机未授权、目标页面已变化或操作被拒绝，请在手机上核对。");
        done(undefined, checkScene(reply));
      } catch { done("页面回执无效"); }
    };
    const timer = window.setTimeout(() => done("等待手机回执超时，请核对当前页面"), 4500);
    channel.addEventListener("message", receive);
    channel.addEventListener("close", stop);
    signal.addEventListener("abort", stop);
    try { channel.send(JSON.stringify({ ...payload, key })); }
    catch { stop(); }
  });
}

function crop(video: HTMLVideoElement, control: Control, small: boolean) {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || video.paused || video.readyState < 2) throw Error("手机画面暂不可用");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1100 / (w * control.w), 420 / (h * control.h));
  canvas.width = small ? 32 : Math.max(1, Math.floor(w * control.w * scale));
  canvas.height = small ? 16 : Math.max(1, Math.floor(h * control.h * scale));
  canvas.getContext("2d")!.drawImage(video, control.x*w, control.y*h, control.w*w, control.h*h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Compare compact templates against registered controls, including when the layout moves.
export function sample(video: HTMLVideoElement, control: Control) {
  return encodeTile(crop(video, control, true));
}

export class RecognitionFailure extends Error {}

export async function findTarget(step: Step, scene: Scene, video: HTMLVideoElement, inspect: Inspect, signal: AbortSignal) {
  const matches: Control[] = [];
  if ((step.mode === "image" || step.mode === "ocr") && video.readyState < 2) return undefined;
  const clean = (s: string) => s.replace(/\s/gu, "");
  for (const c of scene.controls) {
    signal.throwIfAborted();
    if (step.action !== "wait" && step.action !== c.action) continue;
    if (step.mode === "id" && c.id === step.target.trim()) matches.push(c);
    if (step.mode === "image" && c.action !== "fill" && similar(step.target, sample(video, c))) matches.push(c);
    if (step.mode === "text" || step.mode === "ocr") {
      if (step.mode === "text" && c.label) {
        if (clean(c.label) === clean(step.target)) matches.push(c);
      } else if (c.action !== "fill") {
        const png = crop(video, c, false).toDataURL().split(",")[1];
        if (png.length > 900_000) throw Error("文字区域过大");
        const text = await inspect(png).catch(error => {
          throw new RecognitionFailure((error as Error).message);
        });
        signal.throwIfAborted();
        if (text.some(line => clean(line.text) === clean(step.target))) matches.push(c);
      }
    }
  }
  if (matches.length > 1) throw Error("匹配到多个控件，请改用控件 ID");
  return matches[0];
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(Error("已停止")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, 400);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

export async function runSteps(steps: Step[], signal: AbortSignal, io: {
  checkArea?: (step: Step & { region: Region }) => Promise<boolean>;
  confirmArea?: (step: Step & { region: Region }) => Promise<void>;
  query: () => Promise<Scene>;
  locate: (step: Step, scene: Scene) => Promise<Control | undefined>;
  perform: (step: Step, target: Control, scene: Scene) => Promise<void>;
  report: (message: string) => void;
}) {
  if (!steps.length || steps.length > 30 || !steps.every(s => validStep(s) && s.target.trim() && (!["image", "point", "picture"].includes(s.mode) || s.target.length === 2048) &&
    (s.action !== "fill" || isVisual(s.mode) || s.value.trim()))) throw Error("请补齐每一步的目标和输入文本");
  for (const [index, step] of steps.entries()) {
    const label = `第 ${index + 1}/${steps.length} 步 · ${actions[step.action]}`;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      io.report(label + (attempt ? ` · 重试 ${attempt}/${step.retries}` : ""));
      const deadline = Date.now() + step.seconds * 1000;
      let target: Control | undefined;
      let scene: Scene | undefined;
      let matched = false;
      do {
        signal.throwIfAborted();
        try {
          if (isVisual(step.mode)) {
            if (!io.checkArea || !step.region) throw Error("请重新选择画面区域");
            matched = await io.checkArea({ ...step, region: step.region });
          } else {
            scene = await io.query();
            signal.throwIfAborted();
            target = await io.locate(step, scene);
          }
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof RecognitionFailure)) throw error;
          if (attempt >= step.retries) throw Error(label + " · " + (error as Error).message);
          await pause(signal);
          break;
        }
        signal.throwIfAborted();
        if (Date.now() >= deadline) { target = undefined; matched = false; break; }
        if (target || matched) break;
        await pause(signal);
      } while (Date.now() < deadline);
      if (matched && step.region) {
        if (step.action !== "wait") {
          if (!io.confirmArea) throw Error("请在手机上手动完成此步");
          await io.confirmArea({ ...step, region: step.region });
          signal.throwIfAborted();
        }
        break;
      }
      if (target && scene) {
        // Only location can be retried. A lost action acknowledgement is ambiguous.
        if (step.action !== "wait") {
          try { await io.perform(step, target, scene); }
          catch (error) { throw Error(label + " · " + (error as Error).message); }
        }
        break;
      }
      if (attempt >= step.retries) throw Error(label + " · 定位超时，请核对目标");
    }
  }
}