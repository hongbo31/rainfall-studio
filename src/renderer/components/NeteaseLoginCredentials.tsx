import React, { useEffect, useId, useRef, useState } from "react";
import { neteaseCredentials, neteaseTerms, type NeteaseCredentialStatus } from "../../shared/netease-login";
import { useStudioRequest } from "../context";

const policies = { neteaseService: "服务条款", neteasePrivacy: "隐私政策", neteaseChildren: "儿童隐私政策" };

export default function NeteaseLoginCredentials({ accountId, accountName, onClose }: {
  accountId: string; accountName: string; onClose: () => void;
}) {
  const request = useStudioRequest();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<NeteaseCredentialStatus>();
  const [error, setError] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const values = { accountId, phone, password, consent };

  async function update(action: "status" | "save" | "clear") {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const next = await request("netease.credentials." + action, action === "save" ? values : { accountId });
      setStatus(next);
      setPhone("");
      setConsent(false);
    } catch {
      setError("账号密码操作失败，请检查本机加密存储后重试。");
    } finally {
      setPassword("");
      setPending(false);
      busy.current = false;
    }
  }
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    void update("status");
  }, []);

  return <dialog ref={dialog} className="plan-confirm migu-login-dialog" aria-labelledby={title}
    onClose={onClose} onCancel={event => { if (busy.current) event.preventDefault(); }}>
    <div className="section-title">
      <h2 id={title}>网易账号密码</h2>
      <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <div className="migu-feedback">
      <strong>{accountName}</strong>
      {error && <p className="notice" role="alert">{error}</p>}
      {!status && !pending && <button type="button" onClick={() => void update("status")}>重试</button>}
      {status && <form className="migu-feedback" onSubmit={event => {
        event.preventDefault();
        if (neteaseCredentials.safeParse(values).success) void update("save");
      }}>
        <p role="status">{status.configured ? "已配置 " + (status.maskedPhone ?? "") : "未配置"}</p>
        {!status.available && <p role="alert">无法读取登录配置，请重新保存或使用专属窗口登录。</p>}
        <label>手机号<input type="tel" autoComplete="off" inputMode="numeric" required maxLength={11}
          value={phone} disabled={pending} placeholder={status.configured ? "更新时重新输入手机号" : "请输入 11 位手机号"}
          onChange={event => setPhone(event.target.value)} /></label>
        <label>密码<input type="password" autoComplete="new-password" required maxLength={256} value={password}
          disabled={pending} onChange={event => setPassword(event.target.value)} /></label>
        <div className="button-row">{Object.entries(neteaseTerms).map(([key, url]) =>
          <a key={key} href={url} target="_blank" rel="noreferrer" onClick={event => {
            if (window.location.protocol !== "app:") return;
            event.preventDefault();
            void window.rainfall.openOfficial(key).then(result => {
              if (!result.ok) setError("请在网易官网查看协议。");
            }).catch(() => setError("请在网易官网查看协议。"));
          }}>{policies[key as keyof typeof policies]}</a>)}</div>
        <label className="check"><input type="checkbox" checked={consent} disabled={pending}
          onChange={event => setConsent(event.target.checked)} />
          我已阅读并同意上述协议，授权工作坊在本机加密保存账号密码，登录失效时勾选上述协议并登录。
        </label>
        <div className="button-row">
          <button type="submit" className="primary" disabled={pending || !consent || !/^1\d{10}$/u.test(phone) || !password}>保存</button>
          {status.configured && <button type="button" disabled={pending} onClick={() => void update("clear")}>清除配置</button>}
        </div>
      </form>}
    </div>
  </dialog>;
}
