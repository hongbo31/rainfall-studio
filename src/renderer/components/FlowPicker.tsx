import React, { useEffect, useRef, useState } from "react";
import { remoteSmsBody } from "../../shared/internet-remote-assist";
import { boxFor, overlay, takeTemplate, visualModes, wordsIn, type InspectRegion, type Region, type VisualMode } from "./flow-visual";

export function FlowPicker({ frame, initial, onApply, onCancel, inspect, live }: {
  frame: HTMLCanvasElement; initial: VisualMode; inspect: InspectRegion;
  onApply: (mode: VisualMode, area: Region, target: string) => void;
  live: () => HTMLCanvasElement; onCancel: () => void;
}) {
  const [image, setImage] = useState(frame);
  const [mode, setMode] = useState(initial);
  const [region, setRegion] = useState<Region>();
  const [target, setTarget] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const origin = useRef<{x: number; y: number; id: number} | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    const canvas = preview.current!;
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    return () => { job.current?.abort(); };
  }, [image]);

  function clear(next: VisualMode) {
    job.current?.abort();
    origin.current = null;
    setMode(next);
    setBusy(false);
    setRegion(undefined);
    setNotice("");
    setTarget("");
  }

  function point(event: React.PointerEvent) {
    const r = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) };
  }

  function box(event: React.PointerEvent) {
    const start = origin.current!;
    return boxFor(start, point(event), image.width / image.height, mode === "point");
  }

  async function finish(event: React.PointerEvent) {
    if (!origin.current || origin.current.id !== event.pointerId) return;
    const selected = box(event);
    origin.current = null;
    if (selected.w * image.width < 8 || selected.h * image.height < 8) {
      setRegion(undefined);
      setNotice("请扩大选区或向画面内侧点选。");
      return;
    }
    setRegion(selected);
    try {
      if (mode !== "words") {
        setTarget(takeTemplate(image, selected));
        return;
      }
      const task = new AbortController();
      job.current = task;
      setBusy(true);
      const lines = await wordsIn(image, selected, inspect);
      if (task.signal.aborted) return;
      const phrase = lines.join(" ");
      if (phrase.length <= 100 && remoteSmsBody.safeParse(phrase).success) setTarget(phrase);
      else setNotice("请缩小选区，或直接填写目标文字。");
    } catch (error) {
      if (preview.current && !job.current?.signal.aborted) setNotice((error as Error).message);
    } finally {
      if (preview.current && !job.current?.signal.aborted) setBusy(false);
    }
  }

  const usable = region && target.trim() && !busy && (mode !== "words" || remoteSmsBody.safeParse(target).success);
  return <div className="flow-picker">
    <div className="flow-picker-image" onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || busy) return;
      clear(mode);
      event.currentTarget.setPointerCapture(event.pointerId);
      origin.current = { ...point(event), id: event.pointerId };
      setRegion(box(event));
    }} onPointerMove={event => {
      if (origin.current?.id === event.pointerId) setRegion(box(event));
    }} onPointerUp={event => void finish(event)} onPointerCancel={() => clear(mode)}>
      <canvas ref={preview} aria-label="手机画面静帧" />
      {region && <span style={overlay(region)}>{mode === "point" && <i/>}</span>}
    </div>
    <div className="flow-picker-settings">
      <div className="flow-picker-modes">
        {(Object.keys(visualModes) as VisualMode[]).map(item =>
          <button key={item} type="button" aria-pressed={mode === item} onClick={() => clear(item)}>{visualModes[item]}</button>)}
      </div>
      <p>{mode === "point" ? "点一下目标，记录位置和周围图案。" : mode === "words" ? "拖框选取目标文字，识别后可校对。" : "拖框选取图标或按钮，运行时比对同一位置。"}</p>
      {mode === "words" && region && <label>匹配文字<input value={target} disabled={busy} maxLength={100}
        onChange={event => setTarget(event.target.value)} /></label>}
      {region && <small>中心位置 {Math.round(100*(region.x + region.w/2))}% × {Math.round(100*(region.y + region.h/2))}%</small>}
      <p role="status">{busy ? "识别中…" : notice}</p>
      <button type="button" onClick={() => {
        try { const fresh = live(); clear(mode); setImage(fresh); }
        catch (error) { setNotice((error as Error).message); }
      }}>刷新画面</button>
      <div className="flow-picker-confirm">
        <button type="button" onClick={onCancel}>取消选取</button>
        <button type="button" className="primary" disabled={!usable}
          onClick={() => region && onApply(mode, region, target)}>使用选区</button>
      </div>
    </div>
  </div>;
}
