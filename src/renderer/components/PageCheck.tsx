import React, { useEffect, useRef, useState } from "react";
import { remoteSmsBody, type PageLine } from "../../shared/internet-remote-assist";

type Rect = Pick<PageLine, "left" | "top" | "width" | "height">;
type Frame = { canvas: HTMLCanvasElement; originalWidth: number; originalHeight: number; image: string; width: number; height: number };

function capture(video: HTMLVideoElement) {
  if (!video.videoWidth || video.readyState < 2 || video.paused) throw Error("请等待实时画面后再试。");
  const box = { left: 0, top: 0, width: video.videoWidth, height: video.videoHeight };
  const scale = Math.min(1, 1600 / Math.max(box.width, box.height));
  const result = document.createElement("canvas");
  result.width = Math.round(box.width * scale);
  result.height = Math.round(box.height * scale);
  const ctx = result.getContext("2d")!;
  ctx.drawImage(video, box.left, box.top, box.width, box.height, 0, 0, result.width, result.height);
  return result;
}

function pixels(canvas: HTMLCanvasElement) {
  return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
}

function similarity(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) {
    difference += Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
  }
  return 100 * (1 - difference / (255 * (a.length / 4)));
}

function position(box: Rect, frame: Frame) {
  return { left: box.left * 100 / frame.width + "%", top: box.top * 100 / frame.height + "%",
    width: box.width * 100 / frame.width + "%", height: box.height * 100 / frame.height + "%" };
}

export function PageCheck({ video, label, inspect }: {
  video: React.RefObject<HTMLVideoElement | null>;
  label: string;
  inspect: (png: string) => Promise<PageLine[]>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [frame, setFrame] = useState<Frame>();
  const [area, setArea] = useState<Rect>();
  const [baseline, setBaseline] = useState<Uint8ClampedArray>();
  const [lines, setLines] = useState<PageLine[]>([]);
  const [target, setTarget] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const source = useRef<MediaStream | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const start = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (frame && !dialog.current?.open) dialog.current?.showModal();
  }, [frame]);

  async function open() {
    try {
      const live = video.current;
      if (!live) return;
      // Chromium may pause a muted preview after it scrolls out of the viewport.
      if (live.paused) await live.play();
      if (video.current !== live) return;
      const image = capture(live);
      source.current = live.srcObject instanceof MediaStream ? live.srcObject : null;
      setFrame({ canvas: image, originalWidth: live.videoWidth, originalHeight: live.videoHeight, image: image.toDataURL(), width: image.width, height: image.height });
      setNotice("");
    } catch (error) { setNotice((error as Error).message); }
  }

  function coordinate(event: React.PointerEvent, image: Frame) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.round(image.width * Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))),
      y: Math.round(image.height * Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))),
    };
  }

  async function check(waitForMatch = false) {
    if (!frame || !area || !video.current || busy) return;
    const run = new AbortController();
    setNotice("检查中…");
    pending.current = run;
    setLines([]);
    setBusy(true);
    let summary = "";
    try {
      const live = video.current;
      const deadline = Date.now() + 15_000;
      const snap = document.createElement("canvas");
      snap.width = area.width;
      snap.height = area.height;
      const ctx = snap.getContext("2d")!;
      for (;;) {
        if (run.signal.aborted) return;
        if (document.hidden || live.srcObject !== source.current || live.readyState < 2 || live.paused || source.current?.getVideoTracks()[0]?.muted) {
          throw Error("画面已暂停，请重新打开页面检查。");
        }
        if (live.videoWidth !== frame.originalWidth || live.videoHeight !== frame.originalHeight) {
          throw Error("画面尺寸已改变，请重新打开页面检查。");
        }
        const image = baseline ? live : frame.canvas;
        ctx.drawImage(image, -area.left, -area.top, frame.width, frame.height);
        const sample = pixels(snap);
        if (!baseline) {
          setBaseline(sample);
          summary = "已设为参考图";
        } else {
          const score = similarity(baseline, sample);
          summary = `原位图片相似度 ${score.toFixed(1)}%`;
          if (waitForMatch && score < 98) {
            if (Date.now() >= deadline) throw Error("等待超时");
            setNotice(summary + " · 等待达到 98%");
            await new Promise(resolve => window.setTimeout(resolve, 500));
            continue;
          }
          const updated = capture(live);
          setFrame({ ...frame, canvas: updated, image: updated.toDataURL() });
        }
        break;
      }
      const png = snap.toDataURL().split(",")[1];
      if (png.length > 900_000) throw Error("请缩小识别区域后重试。");
      const result = await inspect(png);
      if (run.signal.aborted || live.srcObject !== source.current) return;
      const safe = result.filter(item => remoteSmsBody.safeParse(item.text).success);
      setLines(safe);
      setNotice(summary + " · " + (safe.length ? `识别到 ${safe.length} 行` : "未识别到可显示文字"));
    } catch (error) {
      if (!run.signal.aborted) setNotice([summary, (error as Error).message].filter(Boolean).join(" · "));
    } finally {
      if (pending.current === run) setBusy(false);
    }
  }

  const matches = target.trim() ? lines.filter(line =>
    line.text.replace(/\s/gu, "").includes(target.replace(/\s/gu, ""))) : lines;
  return <>
    <button type="button" onClick={() => void open()}>页面检查</button>
    {!frame && notice && <span role="alert">{notice}</span>}
    {frame && <dialog className="page-check" ref={dialog} aria-label={label + " 页面检查"}
      onClose={() => { pending.current?.abort(); pending.current = null; setBusy(false); setFrame(undefined); setArea(undefined); setLines([]); setBaseline(undefined); setTarget(""); setNotice(""); }}>
      <div className="page-check-view" onPointerDown={event => {
        if (busy || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = coordinate(event, frame);
        setLines([]); setArea(undefined); setBaseline(undefined); setNotice("");
      }} onPointerCancel={() => { start.current = null; }} onPointerMove={event => {
        if (!start.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const end = coordinate(event, frame);
        const { x, y } = start.current;
        setArea({ left: Math.min(x, end.x), top: Math.min(y, end.y), width: Math.abs(end.x - x), height: Math.abs(end.y - y) });
      }} onPointerUp={() => { start.current = null; }}>
        <img src={frame.image} draggable={false} alt={label + " 静帧"} />
        {area && <><span style={position(area, frame)} />
          {matches.map((line, index) => <i key={index} style={position({
            ...line, left: line.left + area.left, top: line.top + area.top,
          }, frame)} />)}</>}
      </div>
      <div className="page-check-results">
        <h2>{label}</h2>
        <p>拖选业务区域设置参考图。再次检查时比对同一位置，并标出匹配的文字。</p>
        <label>查找文字<input value={target} onChange={event => setTarget(event.target.value)}
          placeholder="可选，如 已完成" maxLength={100} /></label>
        <button type="button" className="primary" disabled={busy || !area || area.width < 10 || area.height < 10}
          onClick={() => void check()}>{busy ? "检查中…" : baseline ? "再次检查" : "识别文字并设参考图"}</button>
        {baseline && <button type="button" disabled={busy} onClick={() => void check(true)}>等待参考图并检查（15 秒）</button>}
        <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
        <p role="status">{notice}</p>
        {target.trim() && lines.length > 0 && <p>匹配 {matches.length} 处</p>}
        {matches.map((line, index) => <div key={index}>{line.text}</div>)}
      </div>
    </dialog>}
  </>;
}
