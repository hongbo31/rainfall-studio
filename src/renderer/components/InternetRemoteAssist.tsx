import React, { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { remoteSmsMessage, remoteSmsTextFile, smsAlertLabels, type InternetRemoteAction, type InternetRemoteDevice } from "../../shared/internet-remote-assist";
import { isBrowserStudio } from "../browser-studio";

type Session = {
  id: string;
  peer: RTCPeerConnection;
  input: RTCDataChannel;
  sms: RTCDataChannel;
  smsBodies: string[];
  smsAlerts: (keyof typeof smsAlertLabels)[];
  copyNotice: string;
  screen: MediaStream | null;
  state: "pending" | "connecting" | "connected";
  phoneStage?: "requested" | "received" | "preparing";
};
type Point = { x: number; y: number };

const phoneFailures: Record<string, string> = {
  SCREEN_SHARE_DENIED: "手机已取消屏幕共享。可重新发起连接。",
  PHONE_START_FAILED: "手机未能启动共享，请保持 App 在前台后重试。",
  SCREEN_CAPTURE_FAILED: "手机未能开始录屏，请重新发起并确认系统共享提示。",
  ICE_FAILED: "手机未能连通远控中继，请检查手机网络后重试。",
  PEER_FAILED: "手机已确认，但画面连接未建立。请重新连接。",
};

class RemoteRequestError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function request<T>(action: InternetRemoteAction, input: unknown = {}): Promise<T> {
  const result = await window.rainfall.internetRemoteAssist(action, input);
  if (!result.ok) throw new RemoteRequestError(result.error.code, result.error.message);
  return result.value as T;
}

function gather(peer: RTCPeerConnection) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      if (peer.iceGatheringState !== "complete") return;
      window.clearTimeout(timeout);
      peer.removeEventListener("icegatheringstatechange", done);
      if (peer.localDescription?.sdp.includes("a=candidate:")) resolve();
      else reject(Error("未取得远控网络地址，请检查中继服务后重试。"));
    };
    const timeout = window.setTimeout(() => {
      peer.removeEventListener("icegatheringstatechange", done);
      if (peer.localDescription?.sdp.includes("a=candidate:")) resolve();
      else reject(Error("网络连接准备超时，请重试。"));
    }, 8_000);
    peer.addEventListener("icegatheringstatechange", done);
    done();
  });
}

function point(event: React.PointerEvent<HTMLVideoElement>): Point | null {
  const video = event.currentTarget;
  const bounds = video.getBoundingClientRect();
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(bounds.width / video.videoWidth, bounds.height / video.videoHeight);
  if (!scale) return null;
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  const x = (event.clientX - bounds.left - (bounds.width - width) / 2) / width;
  const y = (event.clientY - bounds.top - (bounds.height - height) / 2) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

function qrImage(text: string) {
  const image = qrcode(0, "M");
  image.addData(text);
  image.make();
  return image.createDataURL(4, 16);
}

export default function InternetRemoteAssist() {
  const [configured, setConfigured] = useState<boolean>();
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const [devices, setDevices] = useState<InternetRemoteDevice[]>([]);
  const [selected, select] = useState("");
  const [invite, setInvite] = useState<{ invite: string; expiresAt: number }>();
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [, render] = useState(0);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const entries = useRef(new Map<string, Session>()).current;
  const controller = useRef<AbortController | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const gesture = useRef<{ id: string; pointerId: number; start: Point; width: number; height: number } | undefined>(undefined);
  const current = entries.get(selected);
  const screen = current?.screen ?? null;
  const canControl = current?.state === "connected" && current.input.readyState === "open";

  function disconnect(deviceId: string) {
    const session = entries.get(deviceId);
    if (!session) return;
    entries.delete(deviceId);
    session.copyNotice = "";
    session.smsBodies.length = 0;
    session.smsAlerts.length = 0;
    session.sms.onmessage = null;
    select(id => id === deviceId ? entries.keys().next().value ?? "" : id);
    session.peer.close();
    session.screen?.getTracks().forEach(track => track.stop());
    void request("stop", { id: session.id }).catch(() => undefined);
    render(value => value + 1);
  }

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    let timer: number;
    const sync = async () => {
      try {
        const list = await request<{ devices: InternetRemoteDevice[] }>("list");
        if (lifetime.signal.aborted) return;
        setDevices(list.devices);
        setConnectionError("");
      } catch (failure) {
        if (!lifetime.signal.aborted) setConnectionError((failure as Error).message);
      }
      if (!lifetime.signal.aborted) timer = window.setTimeout(sync, 2_500);
    };
    const close = () => {
      lifetime.abort();
      window.clearTimeout(timer);
      for (const [id] of entries) disconnect(id);
    };
    void request<{ configured: boolean; downloadUrl?: string }>("status").then(value => {
      if (lifetime.signal.aborted) return;
      setConfigured(value.configured);
      setDownloadUrl(value.downloadUrl);
      if (value.configured) void sync();
    }).catch(failure => { if (!lifetime.signal.aborted) setError(failure.message); });
    window.addEventListener("pagehide", close);
    return () => {
      close();
      window.removeEventListener("pagehide", close);
    };
  }, [entries]);

  useEffect(() => {
    gesture.current = undefined;
    if (video.current) video.current.srcObject = screen;
  }, [selected, screen]);

  async function start(deviceId: string) {
    if (entries.has(deviceId) || busy) return;
    const lifetime = controller.current;
    if (!lifetime || lifetime.signal.aborted) return;
    setBusy(true);
    setError("");
    let peer: RTCPeerConnection | undefined;
    try {
      const { iceServers, forceRelay } = await request<{ iceServers: RTCIceServer[]; forceRelay: boolean }>("ice");
      if (lifetime.signal.aborted) return;
      peer = new RTCPeerConnection({ iceServers, iceTransportPolicy: forceRelay ? "relay" : "all" });
      peer.addTransceiver("video", { direction: "recvonly" });
      const input = peer.createDataChannel("gesture", { ordered: true, maxPacketLifeTime: 750 });
      const sms = peer.createDataChannel("sms-v1", { ordered: true });
      await peer.setLocalDescription(await peer.createOffer());
      await gather(peer);
      if (lifetime.signal.aborted) return;
      const { id } = await request<{ id: string }>("start", { deviceId, sdp: peer.localDescription!.sdp });
      if (lifetime.signal.aborted) { void request("stop", { id }).catch(() => undefined); return; }
      const session: Session = { id, peer, input, sms, smsBodies: [], smsAlerts: [], copyNotice: "", screen: null, state: "pending" };
      const requestedAt = Date.now();
      let answerAt: number | undefined;
      let lastPoll = requestedAt;
      entries.set(deviceId, session);
      if (!selected || !entries.has(selected)) select(deviceId);
      render(value => value + 1);
      peer.ontrack = ({ track }) => {
        if (entries.get(deviceId) !== session) return;
        session.screen = new MediaStream([track]);
        render(value => value + 1);
      };
      peer.onconnectionstatechange = () => {
        if (entries.get(deviceId) !== session) return;
        if (session.peer.connectionState === "failed" || session.peer.connectionState === "closed") {
          disconnect(deviceId);
          if (!lifetime.signal.aborted) setError("手机连接已中断，请重新连接。");
        } else {
          session.state = session.peer.connectionState === "connected" ? "connected" : "connecting";
          render(value => value + 1);
        }
      };
      input.onopen = input.onclose = () => {
        if (entries.get(deviceId) === session) render(value => value + 1);
      };
      sms.onmessage = event => {
        if (entries.get(deviceId) !== session ||
          typeof event.data !== "string" || event.data.length > 16_000) return;
        try {
          const value = remoteSmsMessage.safeParse(JSON.parse(event.data));
          if (!value.success) return;
          if (value.data.type === "sms-body") {
            if (session.smsBodies.length >= 100) return;
            session.smsBodies.push(value.data.text);
          } else {
            if (session.smsAlerts.length >= 50) session.smsAlerts.shift();
            session.smsAlerts.push(value.data.category);
          }
          render(update => update + 1);
        } catch { /* Ignore malformed data on the SMS channel. */ }
      };
      const poll = async () => {
        if (entries.get(deviceId) !== session || lifetime.signal.aborted) return;
        try {
          const { answer, phoneStage, failure } = await request<{
            answer: RTCSessionDescriptionInit | null; phoneStage?: Session["phoneStage"]; failure?: string | null;
          }>("poll", { id });
          if (entries.get(deviceId) !== session || lifetime.signal.aborted) return;
          lastPoll = Date.now();
          if (failure) throw Error(Object.hasOwn(phoneFailures, failure) ? phoneFailures[failure] : "手机侧连接未完成，请重新连接。");
          if (phoneStage && phoneStage !== session.phoneStage) {
            session.phoneStage = phoneStage;
            render(value => value + 1);
          }
          if (answer && !session.peer.remoteDescription) {
            answerAt = Date.now();
            session.state = "connecting";
            render(value => value + 1);
            await session.peer.setRemoteDescription(answer);
          }
          if (answerAt && !session.screen && Date.now() - answerAt > 35_000) {
            throw Error("手机已确认，但 35 秒内未收到画面。请检查网络后重试。");
          }
          if (!answerAt && Date.now() - requestedAt > 90_000) throw Error("连接请求已超时，请重新发起。");
          window.setTimeout(poll, 1_500);
        } catch (failure) {
          if (entries.get(deviceId) !== session) return;
          if (failure instanceof RemoteRequestError && failure.code === "REQUEST_FAILED" && Date.now() - lastPoll < 22_000) {
            window.setTimeout(poll, 1_500);
            return;
          }
          disconnect(deviceId);
          if (!lifetime.signal.aborted) setError((failure as Error).message);
        }
      };
      void poll();
    } catch (failure) {
      if (!lifetime.signal.aborted) setError((failure as Error).message);
    } finally {
      if (entries.get(deviceId)?.peer !== peer) peer?.close();
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  async function pair() {
    try { setInvite(await request("pair")); }
    catch (failure) { setError((failure as Error).message); }
  }

  async function remove(deviceId: string) {
    try {
      await request("remove", { deviceId });
      setDevices(items => items.filter(item => item.id !== deviceId));
      select(id => id === deviceId ? "" : id);
      setRemoving(undefined);
    } catch (failure) { setError((failure as Error).message); }
  }

  async function copySms(session: Session, body: string) {
    let notice = "已复制短信正文";
    try {
      if (isBrowserStudio()) await navigator.clipboard.writeText(body);
      else await request("copySms", body);
    } catch { notice = "无法写入剪贴板，请选中文本后复制。"; }
    if (entries.get(selected) !== session) return;
    session.copyNotice = notice;
    render(value => value + 1);
  }

  function exportSms(bodies: readonly string[]) {
    const file = new Blob([remoteSmsTextFile(bodies)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "已选短信.txt";
    document.body.appendChild(link);
    try { link.click(); }
    finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  }

  function pointerDown(event: React.PointerEvent<HTMLVideoElement>) {
    if (current?.input.readyState !== "open" || current.state !== "connected" || event.button !== 0) return;
    const start = point(event);
    if (!start) return;
    gesture.current = { start, id: current.id, pointerId: event.pointerId, width: event.currentTarget.videoWidth,
      height: event.currentTarget.videoHeight };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerUp(event: React.PointerEvent<HTMLVideoElement>) {
    const previous = gesture.current;
    gesture.current = undefined;
    if (!previous || previous.id !== current?.id || previous.pointerId !== event.pointerId || current.state !== "connected" ||
      current.input.readyState !== "open" || current.input.bufferedAmount > 1024 || event.currentTarget.videoWidth !== previous.width ||
      event.currentTarget.videoHeight !== previous.height) return;
    const end = point(event);
    if (!end) return;
    const swipe = Math.hypot(end.x - previous.start.x, end.y - previous.start.y) > 0.025;
    try {
      current.input.send(JSON.stringify({ kind: swipe ? "swipe" : "tap", ...previous.start,
        endX: end.x, endY: end.y, width: previous.width, height: previous.height }));
    } catch { setError("手机连接已中断，请重新连接。"); }
  }

  const qr = invite && Date.now() < invite.expiresAt ? qrImage(invite.invite) : undefined;
  const selectedDevice = devices.find(device => device.id === selected);
  const waitingMessage = current?.state === "connecting" || current?.phoneStage === "preparing" ?
    { title: "正在建立连接", detail: "请保持手机 App 打开，等待画面出现。" } :
    current?.state === "pending" ? {
      title: "等待手机确认",
      detail: current.phoneStage === "received"
        ? "请在手机 Rainfall App 接受请求，再确认系统的屏幕共享提示。"
        : "请打开手机 Rainfall App，查看连接请求。",
    } : current?.state === "connected" ?
      { title: "等待手机画面", detail: "请确认手机仍在共享屏幕。" } : selectedDevice ?
        { title: "尚未连接手机", detail: selectedDevice.online ? "在设备列表点击「连接」。" : "请先打开手机 Rainfall App。" } :
        { title: "连接手机后显示画面", detail: devices.length ? "从设备列表选择手机并连接。" : "点击「配对手机」添加安卓设备。" };

  return <div className="remote-assist-layout">
    <section className="panel remote-assist-setup" aria-label="互联网远控设备">
      <div className="remote-assist-panel-heading">
        <h2>安卓设备</h2>
        {configured && <button type="button" className="primary" onClick={() => void pair()}>配对手机</button>}
      </div>
      {configured === false && <p role="status">公网远控服务尚未配置。</p>}
      {configured && <>
        {qr && invite && <div className="remote-assist-pairing">
          <button type="button" className="remote-assist-pairing-close" aria-label="收起配对链接"
            onClick={() => setInvite(undefined)}>×</button>
          <img className="remote-assist-qr" src={qr} alt="安卓配对二维码" />
          <label>一次性配对链接<input readOnly value={invite.invite} onFocus={event => event.currentTarget.select()} /></label>
        </div>}
        {!devices.length ? <p className="remote-assist-empty">暂无已配对设备</p> :
          <ul className="remote-assist-devices" aria-label="已配对设备">
            {devices.map(device => {
              const session = entries.get(device.id);
              const state = session?.state ?? (device.online ? "online" : "offline");
              return <li key={device.id} className="remote-assist-device" data-selected={selected === device.id}>
                <button type="button" className="remote-assist-device-name" aria-pressed={selected === device.id}
                  onClick={() => select(device.id)}>{device.name}</button>
                <small className="remote-assist-device-status" data-state={state}>
                  {{ pending: session?.phoneStage === "preparing" ? "手机已确认" : "等手机确认", connecting: "连接中",
                    connected: "已连接", online: "在线", offline: "离线" }[state]}
                </small>
                {session ? <button className="remote-assist-device-action" type="button" onClick={() => disconnect(device.id)}>
                  {session.state === "connected" ? "断开" : "取消"}
                </button> : <button className="remote-assist-device-action" type="button" disabled={!device.online || busy}
                  onClick={() => void start(device.id)}>连接</button>}
                {!session && <details className="remote-assist-device-menu">
                  <summary aria-label={`管理 ${device.name}`}>⋯</summary>
                  {removing === device.id ? <div className="remote-assist-remove-actions">
                    <button type="button" onClick={() => void remove(device.id)}>确认移除</button>
                    <button type="button" onClick={() => setRemoving(undefined)}>取消</button>
                  </div> : <button type="button" onClick={() => setRemoving(device.id)}>移除设备</button>}
                </details>}
              </li>;
            })}
          </ul>}
        {downloadUrl && <details className="remote-assist-install">
          <summary>安装安卓 App</summary>
          <img className="remote-assist-qr" src={qrImage(downloadUrl)} alt="安卓 App 下载二维码" />
          <button type="button" onClick={() => void request("download").catch(failure => setError(failure.message))}>下载安卓 App</button>
        </details>}
      </>}
      {(error || connectionError) && <p role="alert" className="remote-assist-error">{error || connectionError}</p>}
    </section>
    <section className="panel remote-assist-viewer" aria-label="互联网手机画面">
      <div className="remote-assist-panel-heading">
        <h2>{selectedDevice?.name ?? "手机画面"}</h2>
        {current?.state === "connected" && <span className="remote-assist-status-pill">{canControl ? "可操作" : "画面共享"}</span>}
      </div>
      <div className="remote-assist-stage">
        <video ref={video} autoPlay muted playsInline draggable={false} hidden={!screen} data-control-ready={canControl}
          onDragStart={event => event.preventDefault()}
          onPointerDown={pointerDown} onPointerUp={pointerUp} onPointerCancel={() => { gesture.current = undefined; }} />
        {!screen && <div role="status" className="remote-assist-stage-message">
          <span className="remote-assist-phone-icon" aria-hidden="true" />
          <strong>{waitingMessage.title}</strong>
          <span>{waitingMessage.detail}</span>
        </div>}
        {screen && !canControl && <p role="status" className="remote-assist-screen-message">正在连接操作通道</p>}
      </div>
      <div className="remote-assist-tools">
        <details className="remote-assist-message-tool">
          <summary>短信正文 {!!current?.smsBodies.length && <span>{current.smsBodies.length} 条</span>}</summary>
          <section className="remote-assist-tool-content" aria-label="短信正文">
            <p className="muted">手机上长按短信，分享给 Rainfall 并确认发送。</p>
            <button type="button" disabled={!current?.smsBodies.length} onClick={() => current && exportSms(current.smsBodies)}>批量导出 TXT</button>
            {current?.copyNotice && <p role="status">{current.copyNotice}</p>}
            {!!current?.smsBodies.length && <ol className="remote-assist-sms-list">
              {current.smsBodies.map((body, index) => <li key={index}>
                <pre>{body}</pre>
                <button type="button" aria-label={`复制第 ${index + 1} 条短信正文`} onClick={() => void copySms(current, body)}>复制正文</button>
              </li>)}
            </ol>}
          </section>
        </details>
        <details className="remote-assist-message-tool">
          <summary>短信提醒 {!!current?.smsAlerts.length && <span>{current.smsAlerts.length} 条</span>}</summary>
          <section className="remote-assist-tool-content" aria-label="短信提醒">
            {current?.smsAlerts.length ? <ul className="remote-assist-sms-list">
              {current.smsAlerts.map((item, index) => <li key={index}>{smsAlertLabels[item]}</li>)}
            </ul> : <p className="muted">可在手机 App 的「短信提醒规则」设置关键词。</p>}
          </section>
        </details>
      </div>
    </section>
  </div>;
}
