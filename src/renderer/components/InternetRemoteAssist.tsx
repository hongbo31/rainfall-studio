import { contractSmsConnection, pushContractSmsSnapshot, rememberContractSms } from "../fanqie-contract-sms";
import {
  readDesiredRemoteDevices,
  remoteAssistBroadcast,
  useRemoteControllerLeader,
  writeDesiredRemoteDevices,
} from "../remote-assist-coordinator";
import { PhoneFlow, clearPhoneFlow } from "./PhoneFlow";
import { PageCheck } from "./PageCheck";
import React, { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import {
  extractSmsCode,
  remoteSmsCsv,
  remoteSmsMessage,
  smsAlertLabels,
  type InternetRemoteAction,
  type InternetRemoteDevice,
  type RemoteSmsRecord,
} from "../../shared/internet-remote-assist";
import { isBrowserStudio } from "../browser-studio";

type Session = {
  id: string;
  peer: RTCPeerConnection;
  input: RTCDataChannel;
  flow: RTCDataChannel;
  sms: RTCDataChannel;
  smsAlerts: (keyof typeof smsAlertLabels)[];
  screen: MediaStream | null;
  state: "pending" | "connecting" | "connected";
  phoneStage?: "requested" | "received" | "preparing";
};
type Point = { x: number; y: number };

const phoneFailures: Record<string, string> = {
  SCREEN_SHARE_DENIED: "手机已取消屏幕共享。可重新发起连接。",
  PHONE_START_FAILED: "手机未能启动共享，请保持 App 在前台后重试。",
  SCREEN_CAPTURE_FAILED: "手机未能开始录屏，请重新发起并确认系统共享提示。",
  ICE_FAILED: "手机未取得画面连接地址，请检查手机网络后自动重试。",
  PEER_FAILED: "手机已确认，但画面连接未建立，正在自动重试。",
};
const fatalPhoneFailures = new Set(["SCREEN_SHARE_DENIED", "PHONE_START_FAILED", "SCREEN_CAPTURE_FAILED"]);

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
      else reject(Error("电脑未取得画面连接地址，请检查当前网络连接。"));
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

function deviceLabel(device: InternetRemoteDevice) {
  return device.number ? String(device.number).padStart(2, "0") : device.id.slice(0, 8).toUpperCase();
}

function smsIdentity(deviceId: string, text: string) {
  return `${deviceId}:${text.replace(/\s+/g, "")}`;
}

function PhoneScreen({ session, device, onSelect }: {
  session?: Session;
  device: InternetRemoteDevice;
  onSelect: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const gesture = useRef<{ id: string; pointerId: number; start: Point; width: number; height: number } | undefined>(undefined);
  const screen = session?.screen ?? null;
  const canControl = session?.state === "connected" && session.input.readyState === "open";

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.srcObject = screen;
    return () => {
      gesture.current = undefined;
      element.srcObject = null;
    };
  }, [screen]);

  function pointerDown(event: React.PointerEvent<HTMLVideoElement>) {
    onSelect();
    if (session?.input.readyState !== "open" || session.state !== "connected" || event.button !== 0) return;
    const start = point(event);
    if (!start) return;
    gesture.current = { start, id: session.id, pointerId: event.pointerId, width: event.currentTarget.videoWidth,
      height: event.currentTarget.videoHeight };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerUp(event: React.PointerEvent<HTMLVideoElement>) {
    const previous = gesture.current;
    gesture.current = undefined;
    if (!previous || previous.id !== session?.id || previous.pointerId !== event.pointerId || session.state !== "connected" ||
      session.input.readyState !== "open" || session.input.bufferedAmount > 1024 || event.currentTarget.videoWidth !== previous.width ||
      event.currentTarget.videoHeight !== previous.height) return;
    const end = point(event);
    if (!end) return;
    const swipe = Math.hypot(end.x - previous.start.x, end.y - previous.start.y) > 0.025;
    try {
      session.input.send(JSON.stringify({ kind: swipe ? "swipe" : "tap", ...previous.start,
        endX: end.x, endY: end.y, width: previous.width, height: previous.height }));
    } catch { /* The next connection state update exposes the closed channel. */ }
  }

  const message = session?.state === "connecting" || session?.phoneStage === "preparing" ? "正在建立连接" :
    session?.state === "pending" ? (session.phoneStage === "received" ? "请在手机上确认共享" : "等待手机确认") :
    session ? "等待手机画面" : device.online ? "可以连接" : "手机已离线";
  return <>
    <div className="remote-assist-stage">
      {screen ? <video ref={video} autoPlay muted playsInline draggable={false} data-control-ready={canControl}
        aria-label={`${deviceLabel(device)} 号 ${device.name} 画面`}
        onDragStart={event => event.preventDefault()}
        onPointerDown={pointerDown} onPointerUp={pointerUp} onPointerCancel={() => { gesture.current = undefined; }} />
        : <div role="status" className="remote-assist-stage-message">
          <span className="remote-assist-phone-icon" aria-hidden="true" />
          <strong>{message}</strong>
          {!session && !device.online && <span>请打开手机 Rainfall App</span>}
        </div>}
      {screen && !canControl && <p className="remote-assist-screen-message">仅查看</p>}
    </div>
    {screen && session?.state === "connected" && <PageCheck key={session.id} video={video}
      label={`${deviceLabel(device)} 号 · ${device.name}`} inspect={png => request("inspectText", { png })} />}
  </>;
}

export default function InternetRemoteAssist() {
  const [configured, setConfigured] = useState<boolean>();
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const [deviceList, setDevices] = useState<InternetRemoteDevice[]>();
  const devices = deviceList ?? [];
  const devicesRef = useRef<InternetRemoteDevice[]>([]);
  const [selected, select] = useState("");
  const [invite, setInvite] = useState<{ invite: string; expiresAt: number }>();
  const [pairing, setPairing] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const knownDevices = useRef<Set<string> | undefined>(undefined);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [copyNotice, setCopyNotice] = useState("");
  const [, render] = useState(0);
  const [removing, setRemoving] = useState<string>();
  const entries = useRef(new Map<string, Session>()).current;
  const controller = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState("");
  const [smsRecords, setSmsRecords] = useState<RemoteSmsRecord[]>([]);
  const smsSeen = useRef(new Map<string, number>());
  const isLeader = useRemoteControllerLeader();
  const desired = useRef(new Set<string>(readDesiredRemoteDevices()));
  const paused = useRef(new Set<string>());
  const reconnectTimers = useRef(new Map<string, number>());
  const reconnectAttempts = useRef(new Map<string, number>());
  const starting = useRef(new Set<string>());
  const current = entries.get(selected);

  useEffect(() => { devicesRef.current = devices; }, [devices]);

  useEffect(() => {
    if (!invite) return;
    const timer = window.setInterval(() => {
      const seconds = Math.ceil((invite.expiresAt - Date.now()) / 1000);
      if (seconds <= 0) setInvite(undefined);
      else setRemaining(seconds);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [invite]);

  useEffect(() => remoteAssistBroadcast.subscribe(message => {
    if (message.type === "sms") {
      setSmsRecords(records => records.some(record => record.id === message.record.id)
        ? records
        : [...records, message.record].slice(-500));
    } else {
      setSmsRecords([]);
    }
  }), []);

  function persistDesiredDevices() {
    writeDesiredRemoteDevices(desired.current);
  }

  function clearReconnect(deviceId: string) {
    const timer = reconnectTimers.current.get(deviceId);
    if (timer !== undefined) window.clearTimeout(timer);
    reconnectTimers.current.delete(deviceId);
  }

  function scheduleReconnect(deviceId: string, label: string, delay?: number) {
    if (!desired.current.has(deviceId) || paused.current.has(deviceId) ||
        entries.has(deviceId) || starting.current.has(deviceId)) return;
    clearReconnect(deviceId);
    const attempt = (reconnectAttempts.current.get(deviceId) ?? 0) + 1;
    reconnectAttempts.current.set(deviceId, attempt);
    const wait = delay ?? Math.min(15_000, 1_200 * 2 ** Math.min(attempt, 4));
    const timer = window.setTimeout(() => {
      reconnectTimers.current.delete(deviceId);
      if (!desired.current.has(deviceId) || paused.current.has(deviceId) ||
          entries.has(deviceId) || starting.current.has(deviceId)) return;
      const online = devicesRef.current.some(device => device.id === deviceId && device.online);
      if (!online) {
        scheduleReconnect(deviceId, label, 3_000);
        return;
      }
      void start(deviceId, label, true);
    }, wait);
    reconnectTimers.current.set(deviceId, timer);
  }

  function closeSession(deviceId: string, options: { manual?: boolean; retry?: boolean; label?: string } = {}) {
    const session = entries.get(deviceId);
    if (options.manual) {
      desired.current.delete(deviceId);
      paused.current.delete(deviceId);
      reconnectAttempts.current.delete(deviceId);
      clearReconnect(deviceId);
      persistDesiredDevices();
      setExpanded(id => id === deviceId ? "" : id);
    }
    // Remove the old entry before scheduling: the reconnect guard treats an
    // existing session as busy and would otherwise drop the backoff timer.
    if (session) entries.delete(deviceId);
    if (!options.manual && options.retry && options.label) {
      scheduleReconnect(deviceId, options.label);
    }
    if (!session) return;
    session.flow.onopen = session.flow.onclose = null;
    contractSmsConnection(session.id, false);
    session.sms.onopen = session.sms.onclose = session.sms.onmessage = null;
    try { session.flow.close(); } catch { /* already closed */ }
    try { session.sms.close(); } catch { /* already closed */ }
    session.peer.close();
    session.screen?.getTracks().forEach(track => track.stop());
    void request("stop", { id: session.id }).catch(() => undefined);
    render(value => value + 1);
  }

  function disconnect(deviceId: string) {
    closeSession(deviceId, { manual: true });
  }

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    let timer: number;
    const sync = async () => {
      try {
        const list = await request<{ devices: InternetRemoteDevice[] }>("list");
        if (lifetime.signal.aborted) return;
        const paired = new Set(list.devices.map(device => device.id));
        for (const id of entries.keys()) if (!paired.has(id)) closeSession(id, { manual: true });
        for (const timerId of reconnectTimers.current.keys()) if (!paired.has(timerId)) clearReconnect(timerId);
        select(id => paired.has(id) ? id : "");
        if (knownDevices.current && list.devices.some(device => !knownDevices.current?.has(device.id))) {
          setInvite(undefined);
        }
        knownDevices.current = paired;
        setDevices(list.devices);
        setConnectionError("");
        for (const device of list.devices) {
          if (isLeader && device.online && desired.current.has(device.id) && !entries.has(device.id) &&
              !starting.current.has(device.id) && !paused.current.has(device.id) &&
              !reconnectTimers.current.has(device.id)) {
            scheduleReconnect(device.id, `${deviceLabel(device)} · ${device.name}`, 800);
          }
        }
      } catch (failure) {
        if (!lifetime.signal.aborted) setConnectionError((failure as Error).message);
      }
      if (!lifetime.signal.aborted) timer = window.setTimeout(sync, 2_500);
    };
    const closeAll = () => {
      lifetime.abort();
      window.clearTimeout(timer);
      for (const id of reconnectTimers.current.keys()) clearReconnect(id);
      for (const [id] of entries) closeSession(id);
    };
    void request<{ configured: boolean; downloadUrl?: string }>("status").then(value => {
      if (lifetime.signal.aborted) return;
      setConfigured(value.configured);
      setDownloadUrl(value.downloadUrl);
      if (value.configured) void sync();
    }).catch(failure => { if (!lifetime.signal.aborted) setError(failure.message); });
    window.addEventListener("pagehide", closeAll);
    return () => {
      closeAll();
      window.removeEventListener("pagehide", closeAll);
    };
    // The maps and refs are stable; this effect owns the polling lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, isLeader]);

  async function start(deviceId: string, label: string, automatic = false) {
    if (!isLeader || entries.has(deviceId) || starting.current.has(deviceId)) return;
    const lifetime = controller.current;
    if (!lifetime || lifetime.signal.aborted) return;
    starting.current.add(deviceId);
    select(deviceId);
    desired.current.add(deviceId);
    paused.current.delete(deviceId);
    clearReconnect(deviceId);
    persistDesiredDevices();
    setError("");
    let peer: RTCPeerConnection | undefined;
    try {
      const { iceServers, forceRelay } = await request<{ iceServers: RTCIceServer[]; forceRelay: boolean }>("ice");
      if (lifetime.signal.aborted) return;
      peer = new RTCPeerConnection({ iceServers, iceTransportPolicy: forceRelay ? "relay" : "all" });
      peer.addTransceiver("video", { direction: "recvonly" });
      const input = peer.createDataChannel("gesture", { ordered: true, maxPacketLifeTime: 750 });
      const flow = peer.createDataChannel("flow-v1", { ordered: true, maxPacketLifeTime: 2500 });
      const sms = peer.createDataChannel("sms-v1", { ordered: true });
      await peer.setLocalDescription(await peer.createOffer());
      await gather(peer);
      if (lifetime.signal.aborted) return;
      const { id } = await request<{ id: string }>("start", { deviceId, sdp: peer.localDescription!.sdp });
      if (lifetime.signal.aborted) { void request("stop", { id }).catch(() => undefined); return; }
      const session: Session = { id, peer, input, flow, sms, smsAlerts: [], screen: null, state: "pending" };
      const requestedAt = Date.now();
      let answerAt: number | undefined;
      let lastPoll = requestedAt;
      entries.set(deviceId, session);
      render(value => value + 1);
      peer.ontrack = ({ track }) => {
        if (entries.get(deviceId) !== session) return;
        if (track.kind !== "video") return;
        session.screen = new MediaStream([track]);
        track.onended = () => {
          if (entries.get(deviceId) === session && session.screen?.getVideoTracks()[0] === track) {
            paused.current.add(deviceId);
            closeSession(deviceId);
            setError(label + " 的屏幕共享已结束，需要重新连接并在手机上确认。");
          }
        };
        render(value => value + 1);
      };
      peer.onconnectionstatechange = () => {
        if (entries.get(deviceId) !== session) return;
        if (session.peer.connectionState === "failed" || session.peer.connectionState === "closed") {
          closeSession(deviceId, { retry: true, label });
          if (!lifetime.signal.aborted) setError(label + " 网络连接中断，将在网络恢复后自动重连。");
        } else {
          session.state = session.peer.connectionState === "connected" ? "connected" : "connecting";
          if (session.state === "connected") {
            reconnectAttempts.current.set(deviceId, 0);
            setError("");
          }
          render(value => value + 1);
        }
      };
      flow.onopen = flow.onclose = input.onopen = input.onclose = () => {
        if (entries.get(deviceId) === session) render(value => value + 1);
      };
      const smsConnection = () => {
        if (entries.get(deviceId) !== session) return;
        const open = sms.readyState === "open";
        contractSmsConnection(session.id, open);
        // Arm the process-wide contract SMS router as soon as the phone link is
        // up, even before the first message or a mounted Fanqie signing panel;
        // otherwise the upload state machine waits for a snapshot that only an
        // inbound SMS would otherwise create (chicken-and-egg around “获取验证码”).
        if (open) pushContractSmsSnapshot();
      };
      sms.onopen = sms.onclose = smsConnection;
      smsConnection();
      sms.onmessage = event => {
        if (entries.get(deviceId) !== session ||
          typeof event.data !== "string" || event.data.length > 16_000) return;
        try {
          const value = remoteSmsMessage.safeParse(JSON.parse(event.data));
          if (!value.success) return;
          if (value.data.type === "sms-body") {
            const text = value.data.text;
            const key = smsIdentity(deviceId, text);
            const now = Date.now();
            const previous = smsSeen.current.get(key);
            if (previous && now - previous < 5_000) return;
            smsSeen.current.set(key, now);
            if (smsSeen.current.size > 1000) {
              for (const [seenKey, seenAt] of smsSeen.current) {
                if (now - seenAt > 60_000) smsSeen.current.delete(seenKey);
              }
            }
            const device = devicesRef.current.find(item => item.id === deviceId);
            const record: RemoteSmsRecord = {
              id: `${deviceId}:${now}:${Math.random().toString(36).slice(2, 8)}`,
              deviceId,
              deviceName: device?.name ?? label.replace(/^\d+\s*·\s*/, ""),
              text,
              code: extractSmsCode(text),
              receivedAt: now,
            };
            setSmsRecords(prev => [...prev, record].slice(-500));
            rememberContractSms(session.id, text, now, record.code);
            pushContractSmsSnapshot();
            remoteAssistBroadcast.post({type: "sms", record});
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
          if (failure) {
            const message = Object.hasOwn(phoneFailures, failure)
              ? phoneFailures[failure]
              : "手机侧连接未完成，请重新连接。";
            closeSession(deviceId, { retry: !fatalPhoneFailures.has(failure), label });
            if (fatalPhoneFailures.has(failure)) paused.current.add(deviceId);
            setError(label + " · " + message);
            return;
          }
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
            throw new Error("手机已确认，但 35 秒内未收到画面。正在自动重试。");
          }
          if (!answerAt && Date.now() - requestedAt > 90_000) throw new Error("连接请求超时，将自动重试。");
          window.setTimeout(poll, 1_500);
        } catch (failure) {
          if (entries.get(deviceId) !== session) return;
          if (failure instanceof RemoteRequestError && failure.code === "REQUEST_FAILED" && Date.now() - lastPoll < 22_000) {
            window.setTimeout(poll, 1_500);
            return;
          }
          const message = (failure as Error).message;
          closeSession(deviceId, { retry: true, label });
          if (!lifetime.signal.aborted) setError(label + " · " + message);
        }
      };
      void poll();
    } catch (failure) {
      if (entries.get(deviceId)?.peer !== peer) peer?.close();
      const retryable = !(failure instanceof RemoteRequestError &&
        ["DEVICE_BUSY", "DEVICE_NOT_FOUND", "UNAUTHORIZED"].includes(failure.code));
      if (automatic && retryable) closeSession(deviceId, { retry: true, label });
      else if (retryable) scheduleReconnect(deviceId, label, 2_000);
      if (!lifetime.signal.aborted) setError(label + " · " + (failure as Error).message);
    } finally {
      starting.current.delete(deviceId);
      render(value => value + 1);
    }
  }

  async function pair() {
    if (pairing) return;
    setPairing(true);
    setError("");
    setInvite(undefined);
    try {
      const next = await request<{ invite: string; expiresAt: number }>("pair");
      setRemaining(Math.max(0, Math.ceil((next.expiresAt - Date.now()) / 1000)));
      setInvite(next);
    } catch (failure) { setError((failure as Error).message); }
    finally { setPairing(false); }
  }

  async function remove(deviceId: string) {
    try {
      closeSession(deviceId, { manual: true });
      await request("remove", { deviceId });
      clearPhoneFlow(deviceId);
      setDevices(items => items?.filter(item => item.id !== deviceId));
      setSmsRecords(records => records.filter(record => record.deviceId !== deviceId));
      select(id => id === deviceId ? "" : id);
      setRemoving(undefined);
    } catch (failure) { setError((failure as Error).message); }
  }

  async function copyText(text: string) {
    let notice = "已复制";
    try {
      if (isBrowserStudio()) await navigator.clipboard.writeText(text);
      else await request("copySms", text);
    } catch { notice = "无法写入剪贴板，请选中文本后复制。"; }
    setCopyNotice(notice);
    window.setTimeout(() => setCopyNotice(""), 2_500);
  }

  function exportCsv() {
    const blob = new Blob([remoteSmsCsv(smsRecords)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rainfall-sms-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    try { link.click(); }
    finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  }

  const qr = React.useMemo(() => invite && qrImage(invite.invite), [invite]);
  const appQr = React.useMemo(() => downloadUrl && qrImage(downloadUrl), [downloadUrl]);
  const selectedDevice = devices.find(device => device.id === selected);

  return <div className="remote-assist-layout">
    <section className="panel remote-assist-setup" aria-label="互联网远控设备">
      <div className="remote-assist-panel-heading">
        <div>
          <h2>水母远控设备 {deviceList && !connectionError && <small>{devices.length} 台</small>}</h2>
          <p className="remote-assist-subtitle">多台设备可同时在线；网络抖动后自动重连，手动断开、移除或退出工作坊后停止。</p>
        </div>
      </div>
      {configured === false && <p role="status">公网远控服务尚未配置。</p>}
      {configured && !isLeader && <p role="status">另一个工作坊页面正在保持手机连接；短信会共享到当前页面，本页不会重复抢占设备。</p>}
      {configured && <>
        <div className="remote-assist-codes">
          {appQr && <section className="remote-assist-code" aria-label="安装安卓 App">
            <img className="remote-assist-qr" src={appQr} alt="安卓 App 下载二维码" />
            <div>
              <h3>下载水母远控 App</h3>
              <p>用手机浏览器扫码，安装或更新至最新版。覆盖安装会保留同一台设备身份。</p>
              <button type="button" onClick={() => void request("download").catch(failure => setError(failure.message))}>下载水母远控 App</button>
            </div>
          </section>}
          <section className="remote-assist-code" aria-label="手机配对">
            {qr && invite && <img className="remote-assist-qr" src={qr} alt="安卓配对二维码" />}
            <div>
              <h3>扫码配对</h3>
              <p>在水母远控里点「扫码配对」，扫此处的二维码。已配对手机升级后仍复用原设备编号。</p>
              <button type="button" className="primary" disabled={pairing} onClick={() => void pair()}>
                {pairing ? "生成中…" : qr ? "刷新配对码" : "配对手机"}
              </button>
              {qr && invite && <>
                <small>仅限一次 · {remaining} 秒后失效</small>
                <details>
                  <summary>一次性配对链接</summary>
                  <input aria-label="一次性配对链接" readOnly value={invite.invite} onFocus={event => event.currentTarget.select()} />
                </details>
              </>}
            </div>
          </section>
        </div>
        {!devices.length ? <p className="remote-assist-empty" role="status">
          {connectionError ? "设备列表读取失败，正在自动重试" : deviceList ? "暂无已配对设备" : "正在读取设备列表…"}
        </p> :
          <ul className="remote-assist-devices" aria-label="已配对设备">
            {devices.map(device => {
              const session = entries.get(device.id);
              const reconnecting = !session && desired.current.has(device.id) && device.online;
              const state = session?.state ?? (reconnecting ? "connecting" : device.online ? "online" : "offline");
              const number = deviceLabel(device);
              const label = `${number} 号 · ${device.name}`;
              const statusText = {
                pending: session?.phoneStage === "preparing" ? "手机已确认" : "等待确认",
                connecting: reconnecting ? "自动重连中" : "连接中",
                connected: "已连接",
                online: "在线",
                offline: "离线",
              }[state];
              return <li key={device.id} className="remote-assist-device" data-device-id={device.id}
                data-selected={selected === device.id} data-expanded={expanded === device.id}>
                <div className="remote-assist-card-head">
                  <button type="button" className="remote-assist-device-name" aria-pressed={selected === device.id}
                    aria-label={label} title={`${label} · ${device.id}`} onClick={() => select(device.id)}>
                    <strong>{number}</strong>
                    <span>{device.name}</span>
                  </button>
                  {!session && <details className="remote-assist-device-menu">
                    <summary aria-label={`管理 ${label}`}>⋯</summary>
                    {removing === device.id ? <div className="remote-assist-remove-actions">
                      <button type="button" onClick={() => void remove(device.id)}>确认移除</button>
                      <button type="button" onClick={() => setRemoving(undefined)}>取消</button>
                    </div> : <button type="button" onClick={() => setRemoving(device.id)}>移除设备</button>}
                  </details>}
                </div>
                <PhoneScreen session={session} device={device} onSelect={() => select(device.id)} />
                <PhoneFlow deviceId={device.id} label={label} session={session}
                  inspect={png => request("inspectText", { png })} />
                <div className="remote-assist-card-foot">
                  <small className="remote-assist-device-status" data-state={state}>{statusText}</small>
                  {session && <button type="button" onClick={() => {
                    select(device.id);
                    setExpanded(id => id === device.id ? "" : device.id);
                  }}>{expanded === device.id ? "缩小" : "放大"}</button>}
                  {session ? <button type="button" className="remote-assist-danger-button" onClick={() => disconnect(device.id)}>
                    {session.state === "connected" ? "断开" : "取消"}
                  </button> : <button type="button" className="primary" disabled={!device.online || !isLeader}
                    title={!isLeader ? "另一个工作坊页面正在保持连接" : undefined}
                    onClick={() => void start(device.id, label)}>
                    {desired.current.has(device.id) && device.online ? "立即重连" : "连接"}
                  </button>}
                </div>
              </li>;
            })}
          </ul>}
      </>}
      {(error || connectionError) && <p role="alert" className="remote-assist-error">
        {error || connectionError}
        {connectionError && devices.length > 0 && " 当前显示上次结果，正在自动重试。"}
      </p>}
    </section>

    <section className="panel remote-sms-panel" aria-label="全部设备短信正文">
      <div className="remote-sms-heading">
        <div>
          <h2>短信同步 <small>{smsRecords.length} 条</small></h2>
          <p className="remote-assist-subtitle">汇总所有已连接设备的新短信；自动识别 4 位或 6 位验证码，重复广播/通知/收件箱事件只保留一次。</p>
        </div>
        <div className="remote-sms-actions">
          {copyNotice && <span role="status">{copyNotice}</span>}
          <button type="button" disabled={!smsRecords.length} onClick={exportCsv}>导出 CSV</button>
          <button type="button" disabled={!smsRecords.length} onClick={() => {
            setSmsRecords([]);
            remoteAssistBroadcast.post({type: "sms-cleared"});
          }}>清空列表</button>
        </div>
      </div>
      {smsRecords.length ? <div className="remote-sms-table-wrap">
        <table className="remote-sms-table">
          <thead>
            <tr><th scope="col">设备名称</th><th scope="col">短信正文</th><th scope="col">验证码</th><th scope="col">操作</th></tr>
          </thead>
          <tbody>
            {[...smsRecords].reverse().map(record => <tr key={record.id}>
              <td data-label="设备名称"><span className="remote-sms-device">{record.deviceName}</span></td>
              <td data-label="短信正文" className="remote-sms-body">{record.text}</td>
              <td data-label="验证码">{record.code
                ? <button type="button" className="remote-sms-code" title="点击复制验证码"
                  onClick={() => void copyText(record.code)}>{record.code}</button>
                : <span className="remote-sms-no-code">—</span>}</td>
              <td data-label="操作"><button type="button" onClick={() => void copyText(record.text)}>复制正文</button></td>
            </tr>)}
          </tbody>
        </table>
      </div> : <div className="remote-sms-empty">
        连接手机并收到新短信后，正文会自动汇总到这里；不会读取连接前的历史短信。
      </div>}
    </section>

    {selectedDevice && <section className="panel remote-assist-viewer" aria-label="当前设备诊断与提醒">
      <h2>{deviceLabel(selectedDevice)} · {selectedDevice.name}</h2>
      <div className="remote-assist-tools">
        <details className="remote-assist-message-tool" open>
          <summary>连接诊断 {current?.state === "connected" && <span>已连接</span>}</summary>
          <section className="remote-assist-tool-content" aria-label="连接诊断">
            {selectedDevice.smsStatus
              ? <p className="muted" data-testid="phone-sms-status">手机诊断：{selectedDevice.smsStatus}</p>
              : <p className="muted">手机上线并建立短信通道后显示接收计数。</p>}
          </section>
        </details>
        <details className="remote-assist-message-tool">
          <summary>短信提醒 {!!current?.smsAlerts.length && <span>{current.smsAlerts.length} 条</span>}</summary>
          <section className="remote-assist-tool-content" aria-label="短信提醒">
            {current?.smsAlerts.length ? <ul className="remote-assist-sms-list">
              {current.smsAlerts.map((item, index) => <li key={index}>{smsAlertLabels[item]}</li>)}
            </ul> : <p className="muted">可在手机 App 的「短信提醒规则」设置关键词；验证码仍会进入上方统一短信表。</p>}
          </section>
        </details>
      </div>
    </section>}
  </div>;
}
