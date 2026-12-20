import React, { useCallback, useEffect, useState } from "react";

type SessionState = {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  loginName: string;
};

const steps = [
  { key: "open", label: "打开音乐人窗口", hint: "在 Rainfall 管理的独立浏览器里打开网易音乐人后台" },
  { key: "login", label: "完成账号登录", hint: "首次使用需要在窗口里登录一次，之后会记住登录态" },
  { key: "upload", label: "进入上传页", hint: "打开网易音乐人「上传作品」页面" },
];

export default function NeteaseInternalPublisher({ accountId }: { accountId: string }) {
  const [state, setState] = useState<SessionState>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const read = useCallback(async () => {
    try {
      const result = await window.rainfall.neteaseSession("status", { accountId });
      if (!result.ok) throw Error(result.error.message);
      setState(result.value as SessionState);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取网易云状态失败。");
    }
  }, [accountId]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => { void read(); }, 5000);
    return () => clearInterval(timer);
  }, [read]);

  async function run(action: "open" | "uploadPage" | "close") {
    if (busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      const result = await window.rainfall.neteaseSession(action, { accountId });
      if (!result.ok) throw Error(result.error.message);
      if (action === "close") {
        setNotice("已关闭网易云窗口。");
      } else {
        const fallback = (result.value as { uploadFallback?: boolean }).uploadFallback;
        setNotice(action === "open" ? "已在窗口打开网易音乐人后台。" : fallback
          ? "上传直达页已失效。已打开音乐人首页，请登录后从后台进入作品发布。"
          : "已打开上传作品页面。");
      }
      await read();
    } catch (cause) {
      const code = (cause as Error).message;
      setError(code === "NETEASE_ACTION" ? "不支持的操作。" : "操作失败，请重试。");
    } finally {
      setBusy("");
    }
  }

  const loggedIn = state?.loggedIn === true;
  const stage = !state?.opened ? 0 : loggedIn ? 2 : 1;

  return <>
    <p className="muted">
      网易云音乐由 Rainfall 在内部窗口直接完成，不需要外部上传程序。登录态保存在本机独立浏览器目录中。
    </p>
    <ol className="muted" style={{ paddingLeft: 18, margin: "8px 0" }}>
      {steps.map((step, index) => <li key={step.key} style={{ opacity: index <= stage ? 1 : 0.5 }}>
        {step.label} · {step.hint}
      </li>)}
    </ol>
    <p className="muted">
      窗口状态：{state?.opened ? "已打开" : "未打开"} · {loggedIn ? "已登录" : "未登录"}
      {state?.loginName ? `（${state.loginName}）` : ""}
    </p>
    {state?.opened && state.url && <p className="muted">当前页面：<code>{state.url}</code></p>}
    <div className="row actions">
      <button type="button" className="primary" disabled={!!busy} onClick={() => void run("open")}>
        {busy === "open" ? "正在打开…" : "打开音乐人窗口"}
      </button>
      <button type="button" disabled={!!busy || !state?.opened} onClick={() => void run("uploadPage")}>
        {busy === "uploadPage" ? "正在打开…" : "进入上传页"}
      </button>
      <button type="button" disabled={!!busy || !state?.opened} onClick={() => void run("close")}>关闭窗口</button>
    </div>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
    <p className="muted">
      下一步：完成登录后，我会把「选作品 → 自动上传音频/歌词/封面 → 填表」接进这个面板。
    </p>
  </>;
}
