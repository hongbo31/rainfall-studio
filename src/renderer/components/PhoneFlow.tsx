import { FlowPicker } from "./FlowPicker";
import { overlay, isVisual, snapshot, takeTemplate, wordsIn, matchWords, similar, type VisualMode, type Region } from "./flow-visual";
import React, { useEffect, useRef, useState } from "react";
import type { PageLine } from "../../shared/internet-remote-assist";
import { RecognitionFailure, actions, directions, findTarget, modes, newStep, runSteps, sample, sendStep, validStep, type Control, type Step } from "./phone-flow";

const keyFor = (id: string) => "rainfall.phone-flow.v1." + id;
export function clearPhoneFlow(id: string) {
  try { localStorage.removeItem(keyFor(id)); } catch { /* Storage may be disabled. */ }
}

function loadSteps(id: string): Step[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyFor(id)) ?? "[]");
    if (Array.isArray(value) && value.length && value.length <= 30 && value.every(validStep)) {
      return value.map(step => ({ ...step, value: "" }));
    }
  } catch { /* Start with an editable step. */ }
  return [newStep()];
}

function TemplatePreview({ target }: { target: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!/^[a-zA-Z0-9+/]{2048}$/.test(target)) return;
    const ctx = ref.current!.getContext("2d")!;
    const tile = ctx.createImageData(32, 16);
    const bytes = atob(target);
    let j = 0;
    for (let i = 0; i < tile.data.length; i++) tile.data[i] = i % 4 === 3 ? 255 : bytes.charCodeAt(j++);
    ctx.putImageData(tile, 0, 0);
  }, [target]);
  return <canvas width={32} height={16} className="flow-template" ref={ref} aria-label="选区缩略图" />;
}

function ScreenGuide({ stream, step, progress, done, stop }: {
  stream: MediaStream; step: Step & {region: Region}; progress: string; done: () => void; stop: () => void;
}) {
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = preview.current!;
    video.srcObject = stream;
    return () => { video.srcObject = null; };
  }, [stream]);
  return <div className="flow-picker">
    <div className="flow-picker-image">
      <video ref={preview} muted autoPlay playsInline aria-label="当前步骤实时画面"/>
      <span style={overlay(step.region)} />
    </div>
    <div className="flow-picker-settings">
      <strong>{progress}</strong>
      <p>请在手机上完成标记区域的{actions[step.action]}{step.action === "swipe" ? " · " + directions[step.direction] : ""}。</p>
      <button type="button" className="primary" onClick={done}>已在手机上完成</button>
      <button type="button" onClick={stop}>停止</button>
    </div>
  </div>;
}

type Connection = { id: string; state: string; flow: RTCDataChannel; screen: MediaStream | null };

export function PhoneFlow({ deviceId, label, session, inspect }: {
  deviceId: string; label: string; session?: Connection; inspect: (png: string) => Promise<PageLine[]>;
}) {
  const [steps, setSteps] = useState(() => loadSteps(deviceId));
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [visible, setVisible] = useState<Control[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const run = useRef<AbortController | null>(null);
  const ready = session?.state === "connected" && session.flow.readyState === "open" && !!session.screen;

  const [picker, setPicker] = useState<{ index: number; image: HTMLCanvasElement; mode: VisualMode; fromScreen: boolean }>();
  const [guide, setGuide] = useState<{ step: Step & {region: Region}; done: () => void }>();
  const flowNeedsControls = steps.some(step => !isVisual(step.mode));
  const screenReady = session?.state === "connected" && !!session.screen;
  const canRun = screenReady && (!flowNeedsControls || ready);

  function liveFrame() {
    const video = dialog.current?.closest(".remote-assist-device")?.querySelector("video");
    if (!video || !session?.screen || !screenReady) throw Error("连接手机并确认共享后再选取。");
    return snapshot(video, session.screen);
  }

  async function pick(index: number, mode: VisualMode, fromScreen = false) {
    const video = dialog.current?.closest(".remote-assist-device")?.querySelector("video");
    try {
      if (video?.paused) await video.play();
      if (!video?.isConnected || video.srcObject !== session?.screen || !dialog.current?.open) return;
      setPicker({ index, image: liveFrame(), mode, fromScreen });
      setStatus("");
      dialog.current.scrollTop = 0;
    } catch (error) { setStatus((error as Error).message); }
  }

  async function checkArea(step: Step & { region: Region }) {
    const current = liveFrame();
    if (step.mode === "words") {
      const result = await wordsIn(current, step.region, inspect).catch(error => {
        throw new RecognitionFailure((error as Error).message);
      });
      return matchWords(result, step.target);
    }
    return similar(step.target, takeTemplate(current, step.region));
  }

  async function verify(index: number) {
    if (run.current) return;
    const step = steps[index];
    if (!step.region || !step.target) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setStatus("正在检查第 " + (index+1) + " 步");
    try {
      const ok = await checkArea({ ...step, region: step.region });
      controller.signal.throwIfAborted();
      setStatus(`第 ${index+1} 步 · ${ok ? "匹配成功" : "当前画面未匹配，请核对选区"}`);
    } catch (error) {
      if (!controller.signal.aborted) setStatus((error as Error).message);
    } finally {
      run.current = null;
      setBusy(false);
    }
  }

  function confirmArea(step: Step & { region: Region }, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const cancel = () => { setGuide(undefined); reject(Error("已停止")); };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      if (!dialog.current?.open) dialog.current?.showModal();
      setGuide({ step, done: () => {
        signal.removeEventListener("abort", cancel);
        setGuide(undefined);
        resolve();
      } });
    });
  }

  function stop() {
    if (!run.current) return;
    run.current.abort();
    setStatus("已停止，请核对手机最后一步");
  }

  useEffect(() => {
    if (!screenReady) stop();
    return () => { run.current?.abort(); };
  }, [session, session?.screen, screenReady]);

  useEffect(() => {
    if (!ready && flowNeedsControls) stop();
  }, [ready, flowNeedsControls]);

  useEffect(() => {
    setPicker(undefined);
    setGuide(undefined);
    setVisible([]);
    setSteps(items => items.map(item => ({ ...item, value: "" })));
    setStatus("");
  }, [session?.id]);

  function change(list: Step[]) {
    setSteps(list);
    setDirty(true);
    setStatus("");
  }
  function save() {
    try {
      localStorage.setItem(keyFor(deviceId), JSON.stringify(steps.map(item => ({ ...item, value: "" }))));
      setDirty(false);
      setStatus("流程已保存在本机");
    } catch { setStatus("保存失败，请检查本地存储空间。"); }
  }

  async function execute(templateIndex?: number | "controls") {
    if (!session || run.current || !(templateIndex === undefined ? canRun : ready)) return;
    const job = new AbortController();
    const { signal } = job;
    run.current = job;
    setBusy(true);
    const video = dialog.current?.closest(".remote-assist-device")?.querySelector("video");
    if (!video) {
      run.current = null;
      setBusy(false);
      setStatus("等待画面就绪后再运行");
      return;
    }
    const stream = session.screen;
    const guard = () => {
      signal.throwIfAborted();
      const track = stream?.getVideoTracks()[0];
      if (!video?.isConnected || video.srcObject !== stream || !track || track.readyState !== "live" ||
        track.muted || document.hidden || session.state !== "connected" || ((flowNeedsControls || templateIndex !== undefined) && session.flow.readyState !== "open")) {
        throw Error("连接或共享已中断，流程停止");
      }
    };
    const query = async () => {
      guard();
      return sendStep(session.flow, { action: "read" }, signal);
    };
    const cancel = () => job.abort();
    document.addEventListener("visibilitychange", cancel);
    if (flowNeedsControls || templateIndex !== undefined) session.flow.addEventListener("close", cancel);
    try {
      if (video.paused) await video.play();
      if (templateIndex === "controls") {
        const scene = await query();
        guard();
        setVisible(scene.controls);
        setStatus("已读取当前页面的 " + scene.controls.length + " 个控件");
      } else if (templateIndex !== undefined) {
        const item = steps[templateIndex];
        const scene = await query();
        guard();
        const found = scene.controls.find(c => c.id === item.target.trim() && (item.action === "wait" || item.action === c.action));
        if (!found) throw Error("请先用控件 ID 指定当前可见的取图目标。");
        if (found.action === "fill") throw Error("输入区域请使用控件 ID 或文字定位。");
        const target = sample(video, found);
        change(steps.map((s, i) => i === templateIndex ? { ...s, mode: "image", target } : s));
        setStatus("已取图，按可见控件的位置逐一比对");
      } else {
        await runSteps(steps, signal, {
          query, report: setStatus,
          checkArea: async step => { guard(); return checkArea(step); },
          confirmArea: async step => { guard(); await confirmArea(step, signal); guard(); },
          locate: (step, scene) => { guard(); return findTarget(step, scene, video, inspect, signal); },
          perform: async (step, control, scene) => {
            guard();
            try {
              await sendStep(session.flow, { revision: scene.revision, id: control.id, action: step.action,
                value: step.action === "fill" ? step.value : step.action === "swipe" ? step.direction : "" }, signal);
            } catch (error) { throw Error((error as Error).message + " · 已停止，请核对操作结果"); }
          },
        });
        signal.throwIfAborted();
        setStatus(`已完成 · ${steps.length} 步`);
      }
    } catch (failure) {
      setStatus(signal.aborted ? "已停止，请核对手机最后一步" : (failure as Error).message);
    } finally {
      document.removeEventListener("visibilitychange", cancel);
      session.flow.removeEventListener("close", cancel);
      run.current = null;
      setBusy(false);
    }
  }

  return <div className="phone-flow">
    <button type="button" onClick={() => dialog.current?.showModal()}>配置流程{steps.length > 1 && ` · ${steps.length} 步`}</button>
    {busy && <button type="button" onClick={stop}>停止</button>}
    {status && <small>{status}</small>}
    <dialog ref={dialog} aria-label={label + " 页面流程"} onCancel={stop} onClose={() => { setPicker(undefined); if (guide) stop(); }}>
      <div className="phone-flow-head">
        <h2>{label} · 页面流程</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{busy ? "收起" : "关闭"}</button>
      </div>
      {picker && <FlowPicker key={picker.index} frame={picker.image} initial={picker.mode}
        live={liveFrame} inspect={inspect} onCancel={() => setPicker(undefined)}
        onApply={(mode, region, target) => {
          const list = steps.slice();
          const item = list[picker.index] ?? { ...newStep(), action: "wait" };
          list[picker.index] = { ...item, mode, region, target, value: "", action: picker.fromScreen ? "wait" : item.action };
          change(list);
          setPicker(undefined);
          setStatus("已配置第 " + (picker.index + 1) + " 步");
        }} />}
      {guide && session?.screen && <ScreenGuide stream={session.screen} step={guide.step}
        done={guide.done} stop={stop} progress={status} />}
      {!picker && !guide && <>
      <div className="flow-visual-start">
        <button type="button" className="primary" disabled={busy || !screenReady || steps.length >= 30}
          onClick={() => void pick(steps.length === 1 && !steps[0].target && !steps[0].value ? 0 : steps.length, "point", true)}>从画面添加步骤</button>
        <span>自动比对选区并等待页面。点击、滑动和输入请在手机上完成。</span>
      </div>
      <details>
        <summary>Rainfall 工作区 · 控件操作</summary>
        <button type="button" disabled={busy || !ready} onClick={() => void execute("controls")}>读取当前控件</button>
      {visible.length > 0 && <p>{visible.map(c => c.label + " · " + c.id).join("　")}</p>}

        <p>输入「作品名称」→ 上滑「内容列表」→ 点击「预览草稿」→ 等待「草稿预览」。</p>
        <p>作品名称 · title　内容列表 · content　预览草稿 · preview　草稿预览 · result　返回编辑 · back</p>
        <p>文字按控件名称匹配。画面文字使用本地 OCR。等待页面时，选择新页面上特有的控件。</p>
        <button type="button" disabled={busy || dirty || steps.some(step => step.target || step.value)}
        onClick={() => change([
          { ...newStep(), action: "fill", target: "title" },
          { ...newStep(), action: "swipe", target: "content" },
          { ...newStep(), mode: "text", target: "预览草稿" },
          { ...newStep(), action: "wait", target: "result" },
        ])}>载入草稿示例</button>
      </details>
      <ol>
      {steps.map((step, index) => {
        const update = (patch: Partial<Step>) => change(steps.map((item, i) => index === i ? { ...item, ...patch } : item));
        const move = (delta: number) => {
          const list = steps.slice();
          list.splice(index, 1);
          list.splice(index + delta, 0, step);
          change(list);
        };
        return <li key={index}>
          <fieldset disabled={busy} aria-label={`第 ${index+1} 步`}>
            <legend>第 {index + 1} 步 · {isVisual(step.mode) ? (step.action === "wait" ? "自动检查" : "手机确认") : "工作区"}</legend>
            <div className="phone-flow-row">
              <label>动作<select value={step.action} onChange={e => update({ action: e.target.value as Step["action"] })}>
                {Object.entries(actions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
              </select></label>
              <label>定位方式<select value={step.mode} onChange={e => update({ mode: e.target.value as Step["mode"], target: "", region: undefined, value: "" })}>
                <optgroup label="共享画面">
                  {Object.entries(modes).filter(([key]) => isVisual(key)).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                </optgroup>
                <optgroup label="Rainfall 工作区">
                  {Object.entries(modes).filter(([key]) => !isVisual(key)).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                </optgroup>
              </select></label>
              <button type="button" disabled={!screenReady}
                onClick={() => void pick(index, isVisual(step.mode) ? step.mode : "point")}>
                {step.region ? "重新选取" : "画面选取"}
              </button>
              {isVisual(step.mode) ? <>
                {step.region && step.mode !== "words" && <TemplatePreview target={step.target} />}
                {step.region && <small>{step.mode === "words" ? step.target : "中心 " +
                  Math.round((step.region.x+step.region.w/2)*100) + "% × " +
                  Math.round((step.region.y+step.region.h/2)*100) + "%"}</small>}
                <button type="button" disabled={!screenReady || !step.region} onClick={() => void verify(index)}>试定位</button>
              </> : step.mode === "image" && step.target.length > 100 ?
                <button type="button" onClick={() => update({ target: "" })}>重新取图</button> :
                <label className="phone-flow-target">{(step.mode === "text" || step.mode === "ocr") ? "目标文字" : "控件 ID"}
                  <input value={step.target} maxLength={100} list={step.mode === "ocr" ? undefined : "flow-" + deviceId + "-" + index} onChange={event => update({ target: event.target.value })} />
                </label>}
              <datalist id={"flow-" + deviceId + "-" + index}>
                {visible.filter(c => step.action === "wait" || c.action === step.action).map(c =>
                  <option key={c.id} value={step.mode === "text" ? c.label : c.id}>{c.label}</option>)}
              </datalist>
              {step.mode === "image" && step.target.length <= 100 &&
                <button type="button" disabled={!ready} onClick={() => void execute(index)}>取图</button>}
              {step.action === "fill" && !isVisual(step.mode) && <label className="phone-flow-target">本次文本
                <input maxLength={120} autoComplete="off" value={step.value} onChange={e => update({ value: e.target.value })} /></label>}
              {step.action === "swipe" && <label>滑动方向<select value={step.direction}
                onChange={event => update({ direction: event.target.value as Step["direction"] })}>
                {Object.entries(directions).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
              </select></label>}
            </div>
            <div className="phone-flow-row">
              <label>每次等待（秒）<input type="number" min="1" max="30" value={step.seconds}
                onChange={event => update({ seconds: Number(event.target.value) })} /></label>
              <label>定位重试次数<input type="number" min="0" max="5" value={step.retries}
                onChange={event => update({ retries: Number(event.target.value) })} /></label>
              <button type="button" disabled={index === 0} onClick={() => move(-1)}>上移</button>
              <button type="button" disabled={index + 1 === steps.length} onClick={() => move(1)}>下移</button>
              <button type="button" disabled={steps.length === 1} onClick={() => change(steps.filter((_, i) => i !== index))}>移除</button>
            </div>
          </fieldset>
        </li>;
      })}
      </ol>
      <div className="phone-flow-bar">
        <button type="button" disabled={busy || steps.length >= 30} onClick={() => change([...steps, newStep()])}>＋ 添加步骤</button>
        <button type="button" disabled={busy} onClick={save}>保存流程{dirty ? " *" : ""}</button>
        {busy ? <button type="button" onClick={stop}>停止</button> :
          <button type="button" className="primary" disabled={!canRun} onClick={() => void execute()}>运行流程</button>}
        <small>本机保存目标文字和小图，本次输入不保存</small>
        <p role="status">{status || (!screenReady ? "请先连接并共享画面。" : !canRun ? "该流程含工作区步骤。其他 App 请点「画面选取」。" : "")}</p>
      </div>
      </>}
    </dialog>
  </div>;
}
