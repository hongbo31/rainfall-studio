import React, { useEffect, useId, useRef, useState } from "react";
import { miguLoginSchemas, miguLoginTerms, type MiguLoginCredentialStatus } from "../../shared/migu-login";
import { useStudioRequest } from "../context";
import LoadingIndicator from "./LoadingIndicator";
import { miguErrorText } from "./MiguTemplateSelection";

export default function MiguLoginCredentials({ accountId, accountName, onClose }: {
  accountId: string;
  accountName: string;
  onClose: () => void;
}) {
  const request = useStudioRequest();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef(false);
  const [status, setStatus] = useState<MiguLoginCredentialStatus>();
  const [pending, setPending] = useState<"read" | "save" | "clear">();
  const [error, setError] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const fields = miguLoginSchemas["migu.credentials.save"].shape;

  const update = async (action: NonNullable<typeof pending>, perform: () => Promise<MiguLoginCredentialStatus>,
    fallback: string) => {
    if (flight.current) return;
    flight.current = true;
    setPending(action);
    setError("");
    try {
      setStatus(await perform());
    } catch (cause) {
      setError(miguErrorText(cause, fallback));
    } finally {
      flight.current = false;
      setPending(undefined);
    }
  };
  const read = () => update("read", async () => {
    setUsername("");
    setPassword("");
    const next = await request("migu.credentials.status", { accountId });
    if (next.configured && next.available) {
      const saved = await request("migu.credentials.read", { accountId });
      setUsername(saved.username);
      setPassword(saved.password);
    }
    return next;
  }, "读取登录配置失败，请重试。");
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    void read();
  }, []);

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (flight.current || !status) return;
    const input = miguLoginSchemas["migu.credentials.save"].safeParse({ accountId, username, password, consent });
    if (!input.success) return;
    void update("save", async () => {
      const result = await request("migu.credentials.save", input.data);
      return result;
    }, "保存登录配置失败，请重新输入密码后重试。");
  };
  const clear = () => {
    if (flight.current || !status?.configured) return;
    setPassword("");
    void update("clear", async () => {
      const result = await request("migu.credentials.clear", { accountId });
      setUsername("");
      setConsent(false);
      return result;
    }, "清除登录配置失败，请重试。");
  };
  const openTerms = (event: React.MouseEvent<HTMLAnchorElement>, target: string) => {
    if (window.location.protocol !== "app:") return;
    event.preventDefault();
    void window.rainfall.openOfficial(target).then(result => {
      if (!result.ok) setError("无法打开咪咕登录条款，请重试。");
    }).catch(() => setError("无法打开咪咕登录条款，请重试。"));
  };

  return <dialog ref={dialog} className="plan-confirm migu-login-dialog" aria-labelledby={titleId}
    onClose={onClose} onCancel={event => { if (flight.current && pending !== "read") event.preventDefault(); }}>
    <div className="section-title">
      <h2 id={titleId}>咪咕账号密码</h2>
      <button type="button" autoFocus disabled={pending === "save" || pending === "clear"}
        onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <div className="migu-feedback">
      <strong>{accountName}</strong>
      {pending === "read" && <p role="status"><LoadingIndicator label="正在读取登录配置…" /></p>}
      {status && <p role="status">{status.configured ? `已配置${status.maskedUsername ? ` · ${status.maskedUsername}` : ""}` : "未配置"}</p>}
      {status && !status.available && <p role="status">登录配置不可用，请重新配置或在专属窗口登录。</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {!status && error && <button type="button" onClick={() => void read()}>重试读取配置</button>}
      {status && <form className="migu-feedback" onSubmit={save}>
        <label>账号<input value={username} autoComplete="off" spellCheck={false} maxLength={320}
          disabled={!!pending} onChange={event => setUsername(event.target.value)} /></label>
        <label>密码<input type="password" value={password} autoComplete="new-password" maxLength={1024}
          disabled={!!pending} onChange={event => setPassword(event.target.value)} /></label>
        <p className="button-row">
          <a href={miguLoginTerms.service} target="_blank" rel="noreferrer"
            onClick={event => openTerms(event, "miguLoginService")}>咪咕用户服务协议</a>
          <a href={miguLoginTerms.privacy} target="_blank" rel="noreferrer"
            onClick={event => openTerms(event, "miguLoginPrivacy")}>咪咕隐私政策</a>
        </p>
        <label className="check"><input type="checkbox" checked={consent} disabled={!!pending}
          onChange={event => setConsent(event.target.checked)} />
          我同意上述条款，授权咪咕手动或计划发布前使用密码登录并勾选官网登录条款。
        </label>
        <div className="button-row">
          <button type="submit" className="primary"
            disabled={!!pending || !consent || !fields.username.safeParse(username).success || !password}>
            {pending === "save" ? "正在保存…" : "保存"}
          </button>
          {status.configured && <button type="button" disabled={!!pending} onClick={clear}>
            {pending === "clear" ? "正在清除…" : "清除配置"}
          </button>}
        </div>
      </form>}
    </div>
  </dialog>;
}
