import React, { useCallback, useState } from "react";
import QuickPublish from "../components/QuickPublish";
import ManualReport from "../components/ManualReport";
import HelpNote from "../components/HelpNote";
import { useStudio, useStudioRequest, PageHead, Badge, names, label, date } from "../context";
import { useCenterQuery } from "../use-center-query";

export default function PublicationPreparation() {
  const { data, go, exportArtifact, notify, call } = useStudio();
  const request = useStudioRequest();
  const [active, setActive] = useState("");
  const [approval, setApproval] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [manualUnit, setManualUnit] = useState<any>(null);
  const loadBatch = useCallback(() => request("publicationDiagnostics.read", { batchId: active }), [request, active]);
  const { value, loading, error, refresh } = useCenterQuery(active ? loadBatch : null,
    { key: `publication-preparation:${data.mode}:${data.revisionToken ?? ""}:${active}`, interval: 5000 });
  const batch = value?.batches.find((b: any) => b.id === active);
  const units = value?.units.filter((u: any) => u.kind !== "tme_uia" && u.batchId === active) ?? [];
  return (
    <>
      <PageHead title="发布材料" action={<button type="button" onClick={() => go("chat")}>返回创作中心</button>} />
      <QuickPublish onBatch={setActive} />
      {loading && <p role="status">正在读取预检结果…</p>}
      {!!error && <p role="status">无法读取预检结果。<button type="button" onClick={() => void refresh()}>重试</button></p>}
      {batch && (
        <section className="panel">
          <div className="section-title">
            <div>
              <h2>预检批次</h2>
              <p>
                批次 {batch.id.slice(0, 8)} · {units.length} 次提交单元 ·{" "}
                {
                  value.targets.length
                }{" "}
                个目标
              </p>
            </div>
            <Badge>{label(batch.state)}</Badge>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>作品 / 账号</th>
                  <th>平台与类型</th>
                  <th>处理状态</th>
                  <th>审核</th>
                  <th>上线</th>
                  <th>详情与操作</th>
                </tr>
              </thead>
              <tbody>
                {units.map((u: any) => (
                  <tr key={u.id}>
                    <td>
                      <b>
                        {u.snapshot.title} ·{" "}
                        {u.recordingSlot === "audio_B" ? "B 版" : "A 版"}
                      </b>
                      <small>
                        {
                          data.accounts.find(
                            (a: any) => a.id === u.accountId,
                          )?.name
                        }
                      </small>
                      <small>快照 v{u.snapshot.revision}</small>
                    </td>
                    <td>
                      {u.destinations.map((d: any) => (
                        <div key={d.target}>
                          {names[d.target]}
                          <small>
                            {d.kind === "video_post" ? "视频" : "音频发行"}
                          </small>
                        </div>
                      ))}
                    </td>
                    <td>
                      <Badge>{label(u.state)}</Badge>
                      {data.mode === "simulation" && (
                        <small>模拟状态</small>
                      )}
                    </td>
                    <td>{label(u.review)}</td>
                    <td>{label(u.publication)}</td>
                    <td className="actions-cell">
                      {u.issues.map((x: string, i: number) => (
                        <small className="error" key={i}>
                          {x}
                        </small>
                      ))}
                      {u.reason && <small>{u.reason}</small>}
                      {u.receipt && (
                        <small>
                          {u.receipt.remoteId} ·{" "}
                          {date(u.receipt.acceptedAt)} · {u.receipt.source}
                        </small>
                      )}
                      {u.state === "SUBMISSION_UNKNOWN" && (
                        <button
                          onClick={async () =>
                            notify(
                              (
                                await call("publish.reconcile", {
                                  id: u.id,
                                })
                              ).reason,
                            )
                          }
                        >
                          核对投稿
                        </button>
                      )}
                      {data.mode === "simulation" &&
                        u.state === "READY" && (
                          <select
                            aria-label={"演练故障 " + u.snapshot.title}
                            value={u.fault || ""}
                            onChange={(e) =>
                              e.target.value &&
                              call("publish.simulateFault", {
                                id: u.id,
                                kind: e.target.value,
                              })
                            }
                          >
                            <option value="">演练：正常路径</option>
                            <option value="network">
                              演练：明确未受理失败
                            </option>
                            <option value="unknown">演练：回执丢失</option>
                            <option value="rejected">演练：审核驳回</option>
                          </select>
                        )}
                      {![
                        "COMMITTING",
                        "UPLOADING",
                        "UPLOADED",
                        "PREPARING",
                      ].includes(u.state) && (
                        <button onClick={() => setManualUnit(u)}>
                          人工登记回执与状态
                        </button>
                      )}
                      <button onClick={() => go("track", u.workId)}>
                        作品与素材
                      </button>
                      {u.destinations.some(
                        (d: any) => d.kind === "video_post",
                      ) &&
                        !u.snapshot.assets.video && (
                          <button
                            onClick={() =>
                              call("video.prepare", {
                                workId: u.workId,
                                recordingSlot: u.recordingSlot || "audio_A",
                              })
                            }
                          >
                            本地生成{" "}
                            {u.recordingSlot === "audio_B" ? "B" : "A"} 版
                            MP4
                          </button>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="quick-advanced">
            <summary>高级批次操作 · 回执、重试与材料导出</summary>
            <div className="button-row">
              <button
                className="primary"
                disabled={
                  data.mode !== "simulation" ||
                  !units.some((u: any) => u.state === "READY")
                }
                onClick={() => {
                  setApproval(true);
                  setConfirmed(false);
                }}
              >
                确认演练范围
              </button>
              {data.mode === "simulation" &&
                units.some((u: any) => u.state === "PAUSED") && (
                  <button
                    onClick={() =>
                      call("publish.revalidate", { id: batch.id })
                    }
                  >
                    重新预检，作废旧确认
                  </button>
                )}
              <button
                onClick={() =>
                  exportArtifact("materials", { batchId: batch.id })
                }
              >
                导出人工材料包
              </button>
              <button
                onClick={() => call("publish.pause", { id: batch.id })}
              >
                暂停
              </button>
              <button
                disabled={!batch.approved}
                onClick={() => call("publish.start", { id: batch.id })}
              >
                继续已确认演练
              </button>
              <button
                onClick={() => call("publish.retry", { id: batch.id })}
              >
                只重试安全失败项
              </button>
              <button
                onClick={() => call("publish.cancel", { id: batch.id })}
              >
                取消尚未提交项
              </button>
            </div>
          </details>
          <HelpNote label="回执与审核说明">
            “已提交”仅代表收到回执；审核通过和已上线分别需要独立证据。未知结果不会加入批量重试。
          </HelpNote>
        </section>
      )}
      {manualUnit && (
        <ManualReport unit={manualUnit} onClose={() => setManualUnit(null)} />
      )}
      {approval && batch && (
        <div>
          <section aria-labelledby="approval-title" className="panel">
            <h2 id="approval-title">确认本次模拟演练</h2>
            <div className="notice">
              不会真实上传、扣费或发布。仅运行以下快照的本地演练。
            </div>
            {units
              .filter((u: any) => u.state === "READY")
              .map((u: any) => (
                <div className="row" key={u.id}>
                  <div>
                    <b>
                      {u.snapshot.title} · v{u.snapshot.revision}
                    </b>
                    <small>
                      {
                        data.accounts.find((a: any) => a.id === u.accountId)
                          ?.name
                      }{" "}
                      →{" "}
                      {u.destinations
                        .map((d: any) => names[d.target])
                        .join(" / ")}
                    </small>
                    <small>
                      来源：{u.snapshot.ai}；权益：{u.snapshot.rights}
                    </small>
                    <small>
                      发布载荷：封面{" "}
                      {u.payload?.cover?.sha256?.slice(0, 8) || "缺失"} · 歌词{" "}
                      {u.payload?.lyrics?.versionId?.slice(0, 8) ||
                        "来源待核实"}{" "}
                      ·{" "}
                      {u.payload?.lyrics?.alignmentConfirmed
                        ? "用户已确认音频匹配"
                        : "歌词 / 音频匹配待确认"}
                    </small>
                  </div>
                </div>
              ))}
            <p>快照 {batch.snapshotHash.slice(0, 24)}… · 费用 ¥0（仅模拟）</p>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              我已核对本次作品、版本、身份、目标与演练范围
            </label>
            <div className="button-row">
              <button
                className="primary"
                disabled={!confirmed}
                onClick={async () => {
                  await call("publish.approve", {
                    id: batch.id,
                    snapshotHash: batch.snapshotHash,
                  });
                  await call("publish.start", { id: batch.id });
                  setApproval(false);
                }}
              >
                开始已确认演练
              </button>
              <button onClick={() => setApproval(false)}>返回检查</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
