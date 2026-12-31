import { connectBrowserStudio, isBrowserStudio, studioMediaUrl } from "./browser-studio";
import { workVersionTitle, type WorkVersion, type WorkVersionSlot } from "../shared/work-versions";
import { isConfiguredDownloadKind } from "../shared/download-archive";
import React, { Suspense, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createRoot } from "react-dom/client";
import "./ui-system.css";
import "./plan-center.css";
import "./loading-indicator.css";
import "./themes.css";
import "./account-style.css";
import "./components/LyricStyleLibrary.css";
import { initializeTheme } from "./theme";
import ThemeToggle from "./components/ThemeToggle";
import HelpHint from "./components/HelpHint";
import MembershipWorkspace, { MembershipAvatar, MembershipButton, useMembershipEntitlements } from "./components/Membership";
import { Context, Badge } from "./context";
import { createSelectionWriter } from "./publish-selection";
import { createSnapshotRefresh, shouldPollWorkspaceSnapshot } from "./snapshot-refresh";
import type { PublishSelection } from "../shared/platform-config";
import type LyricWriting from "./pages/LyricWriting";
import { emptyCreationEditor, type CreationEditor } from "./creation-editor";
import RemoteAssist from "./pages/RemoteAssist";
import Overview from "./pages/Overview";
const BrowserPublishWorkbench = React.lazy(() => import("./pages/BrowserPublishWorkbench"));
import { installPerformanceObserver, recordPageCommit, recordRendererQuery } from "./performance-observer";
import { isRendererQueryDispatch, isRendererReadMethod, rendererQueryRpcKey, scheduleRendererQuery } from "./query-scheduler";
import { useCenterQuery } from "./use-center-query";
import { membershipPolicyIssue, pendingMembershipPolicy, readMembershipPolicy } from "./membership-policy-view";
import { useContractSmsPush } from "./use-contract-sms-push";
import { readDesiredRemoteDevices } from "./remote-assist-coordinator";
initializeTheme();
const MemoRemoteAssist = React.memo(RemoteAssist);
const MemoPlanCenter = React.memo(React.lazy(() => import("./pages/PlanCenter")));
const MemoChatCreation = React.memo(React.lazy(() => import("./pages/ChatCreation")));
const MemoLyricWriting = React.memo(React.lazy(() => import("./pages/LyricWriting")));
const MemoPlatformManagement = React.memo(React.lazy(() => import("./pages/PlatformManagement")));
const MemoOverview = React.memo(Overview);
const MemoTrack = React.memo(React.lazy(() => import("./pages/Track")));
const MemoPublishCenter = React.memo(React.lazy(() => import("./pages/PublishCenter")));
const MemoPublicationPreparation = React.memo(React.lazy(() => import("./pages/PublicationPreparation")));
const MemoInsights = React.memo(React.lazy(() => import("./pages/Insights")));
const MemoConfigurationCenter = React.memo(React.lazy(() => import("./pages/ConfigurationCenter")));
const MemoPlatformAccounts = React.memo(React.lazy(() => import("./pages/PlatformAccounts")));
const pages = [
  ["chat", "♫", "创作中心"],
  ["lyric-writing", "✦", "AI作词"],
  ["platform-management", "◇", "平台管理"],
  ["plans", "◷", "计划中心"],
  ["publish", "▤", "任务中心"],
  ["overview", "◫", "总览"],
  ["insights", "▥", "数据看板"],
  ["remote-assist", "▣", "远控"],
  ["platform-accounts", "◎", "账号管理"],
  ["accounts", "⚙", "配置中心"],
];
function policyPage(page: string) {
  if (page === "publish-preparation") return "publish";
  if (page === "track") return "overview";
  return page;
}

function App() {
  const checkMembershipPolicy = useMembershipEntitlements();
  const [data, setData] = useState<any>(null),
    [runtime, setRuntime] = useState<any>({}),
    [page, setPage] = useState("overview"),
    [remoteMounted, setRemoteMounted] = useState(false),
    [remoteSmsEnabled] = useState(() => readDesiredRemoteDevices().length > 0),
    [id, setId] = useState(""),
    [creationEditors, setCreationEditors] = useState<Record<string, CreationEditor>>({}),
    [publishSelection, setSelectionState] = useState<PublishSelection>({
      workIds: [],
      targets: [],
      accountOverrides: {},
    }),
    [configurationCategory, setConfigurationCategory] = useState<"models" | "inbox" | "automation" | "prompts">("models"),
    [toast, setToast] = useState(""),
    [audio, setAudio] = useState<any>(null),
    [fatal, setFatal] = useState(""),
    [switching, setSwitching] = useState(false);
  const policyQuery = useCenterQuery(checkMembershipPolicy ? readMembershipPolicy : null, { keepErrorUntilSuccess: true });
  const refreshPolicy = policyQuery.refresh;
  const membershipPolicy = checkMembershipPolicy
    ? !policyQuery.error && policyQuery.value || pendingMembershipPolicy : undefined;
  const player = useRef<HTMLAudioElement>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const pageChangeStartedAt = useRef<{ page: string; startedAt: number } | null>(null);
  const selectionRef = useRef(publishSelection);
  const selectionMode = useRef<string | null>(null);
  const selectionWriter = useRef(
    createSelectionWriter(async (selection) => {
      const result = await window.rainfall.call(
        "publish.selection.save",
        selection,
      );
      if (!result.ok) throw Error(result.error.message);
    }),
  );
  const notify = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(""), 5000);
  }, []);
  const setPublishSelection = useCallback((selection: PublishSelection) => {
    selectionRef.current = selection;
    setSelectionState(selection);
    return selectionWriter.current.enqueue(selection);
  }, []);
  const selected = publishSelection.workIds;
  const setSelected = useCallback((workIds: string[]) => {
    void setPublishSelection({ ...selectionRef.current, workIds }).catch(
      (error: Error) => notify(error.message),
    );
  }, [notify, setPublishSelection]);
  const snapshotReader = useRef<ReturnType<typeof createSnapshotRefresh<any>> | null>(null);
  if (!snapshotReader.current) snapshotReader.current = createSnapshotRefresh(async () => {
    const startedAt = performance.now();
    try {
      const result = await window.rainfall.call("snapshot.workspace");
      if (!result.ok) throw Error(result.error.message);
      return result.value;
    } finally {
      recordRendererQuery("snapshot", performance.now() - startedAt);
    }
  }, setData, async () => {
    const startedAt = performance.now();
    try {
      const result = await window.rainfall.call("snapshot.revision");
      if (!result.ok) throw Error(result.error.message);
      return result.value;
    } finally {
      recordRendererQuery("snapshot-revision", performance.now() - startedAt);
    }
  }, (snapshot) => snapshot?.revisionToken);
  const refresh = useCallback(() => scheduleRendererQuery("workspace.snapshot", () => snapshotReader.current!.refresh())
    .promise, []);
  useEffect(() => {
    if (!data || selectionMode.current === data.mode) return;
    selectionMode.current = data.mode;
    const selection = data.publishSelection ?? {
      workIds: [],
      targets: [],
      accountOverrides: {},
    };
    selectionRef.current = selection;
    setSelectionState(selection);
  }, [data]);
  useEffect(() => {
    window.rainfall.call("runtime").then((r) => r.ok && setRuntime(r.value));
    void refresh().catch((e) => setFatal(e.message));
    const unhandled = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      notify(e.reason?.message || "操作未完成");
    };
    window.addEventListener("unhandledrejection", unhandled);
    return () => window.removeEventListener("unhandledrejection", unhandled);
  }, []);
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState !== "hidden" && shouldPollWorkspaceSnapshot(pageRef.current))
        void scheduleRendererQuery("workspace.snapshot", () => snapshotReader.current!.poll(), true).promise.catch(() => {});
    };
    if (shouldPollWorkspaceSnapshot(page)) poll();
    const t = setInterval(poll, 1500);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [page]);
  // Keep the main-process contract SMS router armed even after a refresh lands
  // directly on a Fanqie route. Actual codes still arrive over the shared remote
  // session; this heartbeat only removes the renderer-panel mount dependency.
  useContractSmsPush(remoteSmsEnabled);
  const call = useCallback(async (method: string, input: any = {}, {
    refreshSnapshot = "background", queryPriority = "interactive",
  }: { refreshSnapshot?: boolean | "background"; queryPriority?: "interactive" | "automatic" } = {}) => {
    const invoke = async () => {
    const r = await window.rainfall.call(method, input);
    if (!r.ok) {
      if (refreshSnapshot) notify(r.error.message);
      throw Object.assign(Error(r.error.message),{code:r.error.code,activeRunId:r.error.activeRunId});
    }
    if (method === "snapshot" || method === "snapshot.workspace") snapshotReader.current!.accept(r.value);
    else if (refreshSnapshot === true) await refresh();
    else if (refreshSnapshot === "background" && shouldPollWorkspaceSnapshot(pageRef.current))
      void scheduleRendererQuery("workspace.snapshot", () => snapshotReader.current!.poll(), true).promise.catch(() => undefined);
    if (checkMembershipPolicy && (method === "account.save" || method === "account.delete")) void refreshPolicy();
    return r.value;
    };
    if (!isRendererQueryDispatch() && isRendererReadMethod(method)) {
      const queryKey = method === "snapshot" || method === "snapshot.workspace" ? "workspace.snapshot"
        : rendererQueryRpcKey(data?.mode ?? "starting", method, input);
      return scheduleRendererQuery(queryKey, invoke,
        queryPriority === "automatic").promise;
    }
    return invoke();
  }, [checkMembershipPolicy, data?.mode, notify, refresh, refreshPolicy]);
  const native = useCallback(async (p: Promise<any>, success: string) => {
    const r = await p;
    if (!r.ok) {
      const coverError = r.error.code === "COVER_VERSION_DUPLICATE_IMAGE" ? "A、B 两版需要使用不同的封面。" :
        r.error.code === "COVER_VERSION_AUDIO_REQUIRED" ? "请先导入 B 版音频。" : null;
      notify(coverError ?? r.error.message);
      return;
    }
    if (r.value === null) return;
    await refresh();
    notify(r.value.notice || success);
  }, [notify, refresh]);
  const importAsset = useCallback((role: string, workId?: string, requestId?: string) =>
    native(
      window.rainfall.pickImport(role, workId, requestId),
      "本地文件已导入",
    ), [native]);
  const exportArtifact = useCallback((kind: string, input: any = {}) =>
    native(window.rainfall.exportFile(kind, input), isConfiguredDownloadKind(kind) ? "文件已保存到下载目录" : "文件已保存到所选位置"), [native]);
  const go = useCallback((p: string, workId?: string) => {
    const issue = membershipPolicyIssue(membershipPolicy, "modules", policyPage(p));
    if (issue) { notify(issue); return; }
    if (p === "remote-assist") setRemoteMounted(true);
    if (p !== pageRef.current) pageChangeStartedAt.current = { page: p, startedAt: performance.now() };
    setPage(p);
    if (p === "accounts") {
      setConfigurationCategory(workId === "inbox" || workId === "automation" || workId === "prompts" ? workId : "models");
    } else if (p === "platform-accounts" || p === "plans") setId(workId ?? "");
    else if (workId) setId(workId);
    window.scrollTo(0, 0);
  }, [membershipPolicy, notify]);
  const play = useCallback((w: WorkVersion, slot: WorkVersionSlot = "audio_A") => {
    const asset = w.assets?.[slot];
    if (!asset) {
      notify("这首作品还没有导入该音频版本");
      return;
    }
    setAudio({ id: asset, title: workVersionTitle(w, slot), slot });
  }, [notify]);
  const updateCreation = useCallback((fields: Partial<CreationEditor>) => setCreationEditors(editors => ({
    ...editors, [data?.mode ?? "production"]: { ...(editors[data?.mode ?? "production"] ?? emptyCreationEditor), ...fields },
  })), [data?.mode]);
  const onPageCommitted = useCallback((committedPage: string) => {
    const transition = pageChangeStartedAt.current;
    if (!transition || transition.page !== committedPage) return;
    pageChangeStartedAt.current = null;
    recordPageCommit(performance.now() - transition.startedAt);
  }, []);
  const transferLyric = useCallback<React.ComponentProps<typeof LyricWriting>["onTransfer"]>((draft) => {
    const { title, alternateTitle, style, lyrics } = draft;
    updateCreation(lyrics === undefined
      ? { title, alternateTitle, style, lyrics: "", songType: "instrumental", musicConsent: "" }
      : { title, alternateTitle, style, lyrics, songType: "vocal", musicConsent: "" });
    go("chat");
  }, [go, updateCreation]);
  useEffect(() => {
    if (audio && player.current) {
      player.current.load();
      void player.current
        .play()
        .catch(() => notify("音频未能播放，请检查素材或点击播放。"));
    }
  }, [audio]);
  const flushPublishSelection = useCallback(() => selectionWriter.current.flush(), []);
  const context = useMemo(() => ({
    data,
    runtime,
    membershipPolicy,
    call,
    refresh,
    notify,
    go,
    play,
    selected,
    setSelected,
    publishSelection,
    setPublishSelection,
    flushPublishSelection,
    importAsset,
    exportArtifact,
  }), [data, runtime, membershipPolicy, call, refresh, notify, go, play, selected, setSelected, publishSelection, setPublishSelection, flushPublishSelection, importAsset, exportArtifact]);
  if (!data)
    return (
      <div className="boot">
        <div className="brand">◒ Rainfall Studio</div>
        <p>{fatal || "正在打开本地作品库…"}</p>
      </div>
    );
  const title = pages.find((x) => x[0] === page)?.[2] || (page === "publish-preparation" ? "发布材料" : "作品详情");
  const pageIssue = membershipPolicy?.policy && membershipPolicyIssue(membershipPolicy, "modules", policyPage(page));
  return (
    <Context.Provider value={context}>
      {runtime.previewFixture&&<div className="plan-fixture-ribbon">离线交互演示 · 全部账号与数据为隔离测试样本</div>}
      {runtime.offlineAcceptance&&<div className="plan-fixture-ribbon">离线验收 · 临时数据库 / 测试音频 · 外网与自动执行已禁用</div>}
      {switching && (
        <div className="mode-screen" role="status">
          <h2>正在切换独立工作区…</h2>
          <p>当前任务正在安全保存，请稍候。</p>
        </div>
      )}
      <aside className="studio-sidebar">
        <div className="brand">
          ◒{" "}
          <b>
            工作坊<span>STUDIO</span>
          </b>
        </div>
        <div className="workspace">个人创作空间</div>
        <nav>
          {pages.map(([key, icon, name]) => (
            <button
              key={key}
              className={page === key ? "active" : ""}
              aria-disabled={membershipPolicyIssue(membershipPolicy, "modules", key) ? true : undefined}
              onClick={() => go(key)}
            >
              <span aria-hidden="true">{icon}</span>
              {name}
            </button>
          ))}
        </nav>
        <div className="studio-sidebar-account">
          <MembershipAvatar />
        </div>
      </aside>
      <main className="studio-main">
        <header>
          <div>
            工作空间 <span>/</span>
            <b>{title}</b>
          </div>
          <div className="header-right">
            <ThemeToggle />
            <Badge>
              {data.mode === "simulation"
                ? "模拟演练 · 不进行真实投稿"
                : "本地作品库"}
            </Badge>
            <select
              aria-label="工作区模式"
              value={data.mode}
              onChange={async (e) => {
                const nextMode = e.currentTarget.value as 'production' | 'simulation';
                setSwitching(true);
                try {
                  await selectionWriter.current.flush();
                } catch {}
                const r = await window.rainfall.setMode(nextMode);
                if (!r.ok) {
                  setSwitching(false);
                  notify(r.error.message);
                  return;
                }
                setAudio(null);
                selectionMode.current = null;
                selectionRef.current = {
                  workIds: [],
                  targets: [],
                  accountOverrides: {},
                };
                setSelectionState(selectionRef.current);
                setId("");
                setPage("overview");
                const info = await window.rainfall.call("runtime");
                if (info.ok) setRuntime(info.value);
                await refresh();
                setSwitching(false);
              }}
            >
              <option value="production">真实本地库</option>
              <option value="simulation">隔离模拟演练</option>
            </select>
            {!isBrowserStudio() && <button onClick={() => {
              void window.rainfall.openOfficial("browserStudio").then(result => {
                if (!result.ok) notify(result.error.message);
              }).catch(() => notify("无法打开浏览器工作台"));
            }}>浏览器工作台</button>}
            <MembershipButton />
          </div>
        </header>
        <div id="content">
          {!membershipPolicyIssue(membershipPolicy, "modules", "remote-assist") && (remoteMounted || remoteSmsEnabled) &&
            <div className="remote-assist-route" hidden={page !== "remote-assist"}>
              <MemoRemoteAssist key={data.mode} />
            </div>}
          <Suspense fallback={<div className="route-loading" role="status" aria-busy="true">页面加载中…</div>}>
            <RouteCommit
              page={page}
              onCommit={onPageCommitted}
            >
              {pageIssue ? <p role="status" className="notice">{pageIssue}</p> : page === "remote-assist" ? null : page === "plans" ? (
                <MemoPlanCenter key={data.mode} initialRunId={id} />
              ) : page === "chat" ? (
                <MemoChatCreation key={data.mode} draft={creationEditors[data.mode] ?? emptyCreationEditor} update={updateCreation} />
              ) : page === "lyric-writing" ? (
                <MemoLyricWriting key={data.mode} onTransfer={transferLyric} />
              ) : page === "platform-management" ? (
                <MemoPlatformManagement key={data.mode} />
              ) : page === "overview" ? (
                <MemoOverview />
              ) : page === "track" ? (
                <MemoTrack key={id} id={id} />
              ) : page === "publish" ? (
                <MemoPublishCenter key={data.mode} />
              ) : page === "publish-preparation" ? (
                <MemoPublicationPreparation key={data.mode} />
              ) : page === "insights" ? (
                <MemoInsights />
              ) : page === "accounts" ? (
                <MemoConfigurationCenter initialCategory={configurationCategory} />
              ) : page === "platform-accounts" ? (
                <MemoPlatformAccounts key={data.mode + ":" + id} initialProvider={id}/>
              ) : (
                <MemoOverview />
              )}
            </RouteCommit>
          </Suspense>
        </div>
      </main>
      <footer className="studio-player">
        {audio && <div id="now" className="player-summary" data-testid="player-state">
          <span className="player-track" title={audio.title}>
            {audio.title + " · " + (audio.slot === "audio_B" ? "B版" : "A版")}
          </span>
          <HelpHint label="试听说明">受管本地文件 · 试听不改变发布音频</HelpHint>
        </div>}
        <audio
          ref={player}
          id="audio"
          controls={!!audio}
          hidden={!audio}
          src={audio ? studioMediaUrl("media://asset/" + audio.id) : undefined}
          onError={() =>
            audio && notify("音频缺失、损坏或格式不支持，请重新导入。")
          }
        />
        {audio && <span>本地试听 · 真实音频</span>}
      </footer>
      <div id="toast" role="status" className={toast ? "show" : ""}>
        {toast}
      </div>
    </Context.Provider>
  );
}

function RouteCommit({ page, onCommit, children }: React.PropsWithChildren<{ page: string; onCommit: (page: string) => void }>) {
  useEffect(() => onCommit(page), [onCommit, page]);
  return <>{children}</>;
}
const root = createRoot(document.getElementById("root")!);
if (document.querySelector('meta[name="rainfall-browser-studio"]') && !connectBrowserStudio()) {
  root.render(<div className="boot"><div className="brand">◒ Rainfall Studio</div>
    <p>请使用启动文件重新打开浏览器工作台。</p></div>);
} else {
  const workbench = document.querySelector('meta[name="rainfall-membership"]')
    ? <MembershipWorkspace><App /></MembershipWorkspace> : <App />;
  root.render(window.rainfall ? workbench : <Suspense fallback={<div className="route-loading" role="status" aria-busy="true">浏览器工作台加载中…</div>}><BrowserPublishWorkbench /></Suspense>);
}
installPerformanceObserver();
