import HelpNote from "./HelpNote";
import React, { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useStudio, Badge } from "../context";
import { useCenterQuery } from "../use-center-query";
import { useWork } from "../use-works";
const sources: Record<string, string> = {
  manual: "用户编辑 / 导入",
  generation_input: "生成输入 · 演唱待核对",
  provider_actual: "提供方实际返回",
  legacy_unknown: "旧记录 · 来源未核实",
};
type LyricsPublicationPanelProps = {
  workId: string;
  currentWork?: {
    id: string;
    selectedAudioVariant?: string;
    lyricsVersionId?: string | null;
    assets?: { audio_A?: string; audio_B?: string };
    lyricsConfirmation?: { confirmedAt?: string } | null;
  };
  beforeAction: () => Promise<void>;
  onChanged: () => Promise<void>;
};

export function LyricsPublicationPanel({ currentWork, ...props }: LyricsPublicationPanelProps) {
  const { data } = useStudio();
  const { work: fetchedWork } = useWork(currentWork ? undefined : props.workId);
  const work = currentWork ?? fetchedWork;
  const slot = work?.selectedAudioVariant === "B" ? "audio_B" : "audio_A";
  const scope = JSON.stringify([data.mode, props.workId, work?.id, work?.lyricsVersionId,
    slot, work?.assets?.[slot], work?.lyricsConfirmation?.confirmedAt]);
  return <LyricsPublicationPreview key={scope} {...props} ready={!!work} />;
}

function LyricsPublicationPreview({ workId, beforeAction, onChanged, ready }: LyricsPublicationPanelProps & { ready: boolean }) {
  const { call, importAsset, notify } = useStudio();
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const load = useCallback(() => call("lyrics.preview", { workId }, { refreshSnapshot: false }), [call, workId]);
  // A remount or explicit refresh needs its own read even when an older request for this work is still running.
  const { value: preview, error } = useCenterQuery(ready ? load : null, { key: `lyrics.preview:${id}:${attempt}`, interval: 0 });
  const reload = () => setAttempt(value => value + 1);
  const act = async (fn: () => Promise<void | false>) => {
    setBusy(true);
    setChecked(false);
    try {
      await beforeAction();
      if (!active.current || await fn() === false) return;
      await onChanged();
      if (active.current) reload();
    } catch (e) {
      if (active.current) notify(e instanceof Error ? e.message : "操作未完成");
    } finally {
      if (active.current) setBusy(false);
    }
  };
  return (
    <section
      className="panel"
      id="track-lyrics"
      tabIndex={-1}
      data-testid="lyrics-publication"
    >
      <div className="section-title">
        <h2>歌词发布预览</h2>
        <Badge>
          {preview?.alignmentConfirmed ? "用户已确认匹配" : "歌词与音频待核对"}
        </Badge>
      </div>
      <HelpNote label="歌词整理规则">
        原稿和提示词分别保存。发布去掉已知结构 /
        人声提示标签，保留演唱文字、重复副歌与未知括号。没有同步时间戳。
      </HelpNote>
      <button
        disabled={busy}
        onClick={() =>
          act(async () => {
            await importAsset("lyrics", workId);
          })
        }
      >
        导入歌词 TXT
      </button>
      {preview ? (
        <>
          <Badge>{sources[preview.source.kind] || "来源待核实"}</Badge>
          <details>
            <summary>歌词来源与版本</summary>
            来源：{sources[preview.source.kind] || preview.source.kind} · 版本{" "}
            {preview.versionId?.slice(0, 8) || "未保存"}
            {preview.source.provider && " · " + preview.source.provider}
            {preview.source.version && " / " + preview.source.version}
          </details>
          <div className="compare lyric-compare">
            <label>
              保留的歌词原稿
              <textarea
                aria-label="发布歌词原稿"
                rows={10}
                readOnly
                value={preview.raw}
              />
            </label>
            <label>
              发布用纯文本
              <textarea
                aria-label="发布纯文本歌词"
                rows={10}
                readOnly
                value={preview.cleaned}
              />
            </label>
          </div>
          {preview.removed.length>0&&<Badge>已整理 {preview.removed.length} 行提示</Badge>}
          {preview.warnings.length>0&&<p className="notice">{preview.warnings.join("；")}</p>}
          {!preview.cleaned.trim() && (
            <p className="notice">缺少歌词</p>
          )}
          {!preview.audioHash && (
            <p className="notice">缺少音频 · 无法确认匹配</p>
          )}
          <label className="inline-check">
            <input
              type="checkbox"
              checked={checked}
              disabled={busy || !preview.audioHash || !preview.cleaned.trim()}
              onChange={(e) => setChecked(e.target.checked)}
            />
            已试听选定音频，确认当前纯文本歌词逐行匹配
          </label>
          <button
            disabled={
              busy || !checked || !preview.versionId || !preview.audioHash
            }
            onClick={() =>
              act(async () => {
                const current = await load();
                if (!active.current) return false;
                if (
                  current.versionId !== preview.versionId ||
                  current.plainHash !== preview.plainHash ||
                  current.audioHash !== preview.audioHash
                ) {
                  reload();
                  throw Error("歌词或音频已变化，请重新预览确认");
                }
                await call("lyrics.confirm", {
                  workId,
                  versionId: preview.versionId,
                  plainHash: preview.plainHash,
                  audioHash: preview.audioHash,
                  confirmed: true,
                });
              })
            }
          >
            保存本次匹配确认
          </button>
          <details>
            <summary>歌词版本与来源记录（{preview.versions.length}）</summary>
            {preview.versions.map((v: any) => (
              <p key={v.id}>
                {v.id.slice(0, 8)} · {sources[v.source.kind] || v.source.kind} ·{" "}
                {v.createdAt}
              </p>
            ))}
          </details>
        </>
      ) : error ? (
        <p role="status">歌词预览读取失败 <button onClick={reload}>重试</button></p>
      ) : (
        <p>正在读取歌词…</p>
      )}
    </section>
  );
}
