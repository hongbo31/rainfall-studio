import React, { useCallback, useEffect, useState } from "react";
import { useStudioRequest } from "../context";
import type { AppUpdateFailure, AppUpdateStatus } from "../../shared/app-update";
import { isRendererQueryCancelled } from "../query-scheduler";

const stateLabels: Record<AppUpdateStatus["state"], string> = {
  unsupported: "此运行方式不支持客户端内更新。Windows 安装版支持自动更新。",
  "not-configured": "此安装包尚未配置更新源。",
  initializing: "安装初始化中，请稍后再检查。",
  idle: "点击检查更新，获取可用版本。",
  checking: "正在检查更新…",
  downloading: "正在下载新版，下载完成后可重启安装。",
  downloaded: "新版已下载，可重启安装。",
  "up-to-date": "当前已是最新版本。",
  error: "检查更新失败，请稍后重试。",
};

const failureLabels: Record<AppUpdateFailure, string> = {
  "check-failed": "检查更新失败。",
  "check-timeout": "检查更新等待超时。",
  "download-failed": "新版下载未完成。",
  "download-timeout": "新版下载等待超时。",
};

const kilobytes = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const formatKB = (bytes: number) => kilobytes.format(bytes / 1024);

export default function SoftwareUpdateSettings() {
  const request = useStudioRequest();
  const [status, setStatus] = useState<AppUpdateStatus>();
  const [message, setMessage] = useState("");
  const [installing, setInstalling] = useState(false);

  const refresh = useCallback(async (automatic = false) => {
    try {
      const value = await request("appUpdate.status", {}, automatic ? "automatic" : "interactive") as AppUpdateStatus;
      setStatus(value);
      setMessage("");
    } catch (error) {
      if (!isRendererQueryCancelled(error)) setMessage("暂时无法读取更新状态。请重开配置中心后重试。");
    }
  }, [request]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const inProgress = status?.pending || status?.state === "checking" ||
      status?.state === "downloading" || status?.state === "initializing";
    if (!inProgress && (!status?.automatic || status.state === "downloaded")) return;
    const timer = window.setInterval(() => void refresh(true), inProgress ? 1200 : 5000);
    return () => window.clearInterval(timer);
  }, [refresh, status?.state, status?.pending, status?.automatic]);

  const check = async () => {
    setMessage("");
    try {
      setStatus(await request("appUpdate.check") as AppUpdateStatus);
    } catch {
      setMessage("检查更新失败，请稍后重试。");
    }
  };

  const install = async () => {
    setInstalling(true);
    setMessage("");
    try {
      await request("appUpdate.install");
    } catch {
      setInstalling(false);
      setMessage("更新安装未能启动，请先保存工作后重试。");
    }
  };

  const canCheck = !!status?.supported && !status.pending &&
    !["not-configured", "initializing", "checking", "downloading", "downloaded"].includes(status.state);
  const download = status?.download;
  const showProgress = !!download || status?.state === "downloading" ||
    status?.failure === "download-timeout" && status.pending;
  const receivingDone = !!download && download.receivedBytes === download.totalBytes;
  const statusMessage = status?.failure ? failureLabels[status.failure] +
    (status.pending ? "更新程序仍在处理，请稍候。" : "请检查网络或系统代理后重试。") :
    receivingDone ? "更新包接收完成，正在校验并准备安装。" :
    download?.kind === "delta" ? "正在下载差分更新包…" :
    status?.automatic && status.state === "idle" ? "已启用自动检查更新。" :
    status?.automatic && status.state === "downloading" ? "正在下载新版，完成后将在下次启动时自动应用。" :
    status?.automatic && status.state === "downloaded" ? "新版已下载，下次启动时自动应用。" :
    status ? stateLabels[status.state] : "正在读取更新状态…";

  return (
    <section className="panel software-update-settings" aria-labelledby="software-update-title">
      <h2 id="software-update-title">客户端更新</h2>
      <p>当前版本：{status?.currentVersion ?? "读取中…"}</p>
      <p role="status" aria-live="polite">
        {message || statusMessage}
        {status?.releaseName && status.state === "downloaded" ? ` · ${status.releaseName}` : ""}
      </p>
      {showProgress && <div className="software-update-progress">
        <progress aria-label="客户端下载进度" value={download?.receivedBytes} max={download?.totalBytes} />
        <div className="software-update-metrics">
          {download ? <>
            <span>已下载 {formatKB(download.receivedBytes)} KB / {formatKB(download.totalBytes)} KB</span>
            <span>{(download.receivedBytes / download.totalBytes * 100).toFixed(1)}%</span>
            {!receivingDone && <span>{formatKB(download.bytesPerSecond)} KB/s</span>}
            {!receivingDone && download.idleSeconds >= 10 && <span>{download.idleSeconds} 秒未收到新数据</span>}
          </> : <span>等待下载数据…</span>}
        </div>
      </div>}
      <div className="button-row">
        <button type="button" onClick={() => void check()} disabled={!canCheck || installing}>
          {status?.state === "checking" ? "正在检查…" : "检查更新"}
        </button>
        {status?.state === "downloaded" && (
          <button type="button" className="primary" onClick={() => void install()} disabled={installing}>
            {installing ? "正在重启…" : "重启并更新"}
          </button>
        )}
      </div>
    </section>
  );
}
