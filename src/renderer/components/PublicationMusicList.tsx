import { studioMediaUrl } from "../browser-studio";
import React, { useCallback, useState } from "react";
import { useStudio, names } from "../context";
import type { PublishSelection } from "../../shared/platform-config";
import type { MaterialWorkbenchSnapshot } from "../../shared/material-workbench";
import { workRecordingSinger } from "../../shared/local-artist";
import { publicationState, publicationStates } from "../publication-status";
import { useWorkCatalog } from "../use-works";
import { useAssetsByIds } from "../use-assets";
import { useCenterQuery } from "../use-center-query";
import { usePublicationPlatforms } from "../use-publication-platforms";
import "../publication-workbench.css";
export { publicationState, publicationStates } from "../publication-status";
export function readyVersions(data: any, work: any) {
  return (["A", "B"] as const).flatMap((version) => {
    const asset = (data.assets ?? []).find(
      (a: any) => a.id === work.assets?.["audio_" + version],
    );
    return asset?.kind === "audio" && asset.bytes > 0 && asset.sha256
      ? [{ version, asset }]
      : [];
  });
}
export default function PublicationMusicList({
  selection,
  onChange,
  query,
  busy,
  onVersionBusy,
  browser=false,
}: {
  selection: PublishSelection;
  onChange: (s: PublishSelection) => void;
  query: string;
  busy: boolean;
  onVersionBusy: (value: boolean) => void;
  browser?: boolean;
}) {
  const { data, call, refresh, go } = useStudio();
  const publicationPlatforms = usePublicationPlatforms();
  const catalog = useWorkCatalog({ query });
  const publicationWorkIds = catalog.items.map((work: any) => work.id);
  const publicationWorkKey = publicationWorkIds.join(",");
  const loadPublicationJobs = useCallback(() => publicationWorkIds.length
    ? call("publicationPipeline.byWorks", { workIds: publicationWorkIds }, { refreshSnapshot: false })
    : Promise.resolve([]), [call, publicationWorkKey]);
  const publicationJobsQuery = useCenterQuery(publicationWorkIds.length ? loadPublicationJobs : null, {
    key: `publication-pipeline:${data.mode}:${publicationWorkKey}`, interval: publicationWorkIds.length ? 5000 : 0,
  });
  const publicationJobs = publicationJobsQuery.value ?? [];
  const loadMaterials = useCallback(
    (): Promise<MaterialWorkbenchSnapshot> => call("materials.list", undefined, { refreshSnapshot: false }),
    [call],
  );
  const materialsQuery = useCenterQuery(loadMaterials, {
    key: `material-workbench:${data.mode}`,
    interval: 0,
  });
  const materials = materialsQuery.value;
  const catalogAssetIds = catalog.items.flatMap((work: any) =>
    [work.assets?.audio_A, work.assets?.audio_B, work.assets?.cover].filter(Boolean));
  const assetQuery = useAssetsByIds(catalogAssetIds);
  const assets = assetQuery.value ?? [];
  const [requestedTarget, setTarget] = useState("qqmusic"),
    [state, setState] = useState(selection.workIds.length ? "all" : "unpublished"),
    [error, setError] = useState(""),
    [saving, setSaving] = useState("");
  const target = publicationPlatforms.some(({ id }) => id === requestedTarget) ? requestedTarget : publicationPlatforms[0]?.id ?? "";
  const works = catalog.items.filter(
    (w: any) =>
      (state === "needs_attention"
        ? !readyVersions({ assets }, w).length
        : readyVersions({ assets }, w).length > 0 ||
          (state === "all" && selection.workIds.includes(w.id))) &&
      w.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) &&
      (state === "all" ||
        state === "needs_attention" ||
        publicationState(publicationJobs, w.id, target) === state),
  );
  const selectVersion = async (workId: string, version: string) => {
    const work = works.find((row: any) => row.id === workId);
    if (!work) return;
    setSaving(workId);
    onVersionBusy(true);
    setError("");
    try {
      await call("work.selectAudioVersion", {
        workId,
        version,
        expectedRevision: work.revision,
        expectedAssetId: work.assets?.[`audio_${version}`],
      });
      await refresh();
      await catalog.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving("");
      onVersionBusy(false);
    }
  };
  return (
    <div className="publication-music-workbench">
      <div className="publication-music-filters">
        <label>
          平台状态
          <select
            aria-label="歌曲状态平台"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            {publicationPlatforms.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          发布状态
          <select
            aria-label="歌曲发布状态"
            value={state}
            onChange={(e) => setState(e.target.value)}
          >
            <option value="all">全部音频状态</option>
            <option value="needs_attention">待补充音频素材</option>
            {Object.entries(publicationStates).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="simple-song-list">
        {works.map((work: any) => {
          const versions = readyVersions({ assets }, work),
            material = materials?.materials.find(
              (m) =>
                m.workId === work.id ||
                m.versions.some((v) => v.workId === work.id),
            );
          const source = materials?.sources.find(
            (s) => s.id === material?.sourceId,
          );
          const chosen = work.selectedAudioVariant === "B" ? "B" : "A";
          const artist = data.artists?.find((a: { id: string }) => a.id === work.artistId);
          const singers = { A: workRecordingSinger(work, artist, "A"), B: workRecordingSinger(work, artist, "B") };
          const separateSingers = singers.A && singers.B && singers.A !== singers.B;
          const cover = assets.find(
            (a: any) => a.id === work.assets?.cover,
          );
          return (
            <article
              className={
                "publication-music-row" +
                (selection.workIds.includes(work.id) ? " is-selected" : "")
              }
              key={work.id}
              data-work-id={work.id}
            >
              <label className="inline-check">
                <input
                  type="checkbox"
                  aria-label={"选择歌曲 " + work.title}
                  disabled={busy}
                  checked={selection.workIds.includes(work.id)}
                  onChange={() =>
                    onChange({
                      ...selection,
                      workIds: selection.workIds.includes(work.id)
                        ? selection.workIds.filter((id) => id !== work.id)
                        : [...selection.workIds, work.id],
                    })
                  }
                />
                <b>{work.title}</b>
              </label>
              <small>
                {singers[chosen] ?? "未指定艺人"}{" "}
                · {names[target]}：
                {publicationStates[publicationState(publicationJobs, work.id, target)]}
              </small>
              {!browser && cover?.kind === "image" && (
                <details className="publication-cover">
                  <summary>
                    <img
                      alt={work.title + " 封面缩略图"}
                      src={studioMediaUrl("media://asset/" + cover.id)}
                    />
                    <span>
                      查看封面 · {cover.metadata?.width ?? "?"} ×{" "}
                      {cover.metadata?.height ?? "?"}
                    </span>
                  </summary>
                  <img
                    alt={work.title + " 发布封面"}
                    src={studioMediaUrl("media://asset/" + cover.id)}
                  />
                  <small>作品已绑定封面 · {cover.label ?? cover.id}</small>
                </details>
              )}
              <label>
                发布版本
                <select
                  aria-label={work.title + " 发布版本"}
                  value={chosen}
                  disabled={busy || saving === work.id || !versions.length}
                  onChange={(e) => void selectVersion(work.id, e.target.value)}
                >
                  {(["A", "B"] as const).map((v) => (
                    <option
                      value={v}
                      key={v}
                      disabled={!versions.some((x) => x.version === v)}
                    >
                      {v} 版
                      {separateSingers && " · " + singers[v]}
                      {!versions.some((x) => x.version === v) && "（无音频）"}
                    </option>
                  ))}
                </select>
              </label>
              {!browser&&<details className="publication-audio-details"><summary>试听与素材来源</summary>
              {versions.map(({ version, asset }) => (
                <div className="publication-audio-version" key={asset.id}>
                  <span>
                    {version} 版{chosen === version ? " · 用于发布" : ""}
                  </span>
                  <audio
                    controls
                    preload="none"
                    aria-label={work.title + " " + version + " 版试听"}
                    src={studioMediaUrl("media://asset/" + asset.id)}
                    onError={() =>
                      setError(
                        work.title +
                          " " +
                          version +
                          " 版音频不可读取，请检查本地素材。",
                      )
                    }
                  />
                </div>
              ))}
              {material ? (
                <div className="publication-material-origin">
                  <small>
                    来源：{source?.root ?? material.sourceId} ·{" "}
                    {material.number} · 修订 {material.revision}
                  </small>
                </div>
              ) : (
                <small>来源：现有作品库</small>
              )}
              </details>}
              {!browser&&<button
                type="button"
                className="text-button"
                onClick={() => go("track", work.id)}
              >
                查看素材
              </button>}
            </article>
          );
        })}
      </div>
      {!works.length && (
        <p role="status">
          暂无符合条件的本地音频。生成任务或排队记录不代表音频已就绪。
        </p>
      )}
      {catalog.hasMore && <button type="button" disabled={catalog.loadingMore} onClick={() => void catalog.loadMore()}>
        {catalog.loadingMore ? "正在读取…" : "加载更多作品"}
      </button>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
