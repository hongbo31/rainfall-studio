import type { RpcResult } from "../../shared/contracts";
import type { NeteaseAlbumStatus } from "../../shared/netease-album";
import { albumErrors, type NeteaseAlbumPublisher, type NeteasePlanSelection } from "./album-publisher";

type Ports = {
  publisher: Pick<NeteaseAlbumPublisher,"startPlan"|"stopPlan">;
  rpc: (method:string, input:unknown) => Promise<RpcResult>;
  available: () => boolean;
  generation: () => string | number;
};
type Scope = NeteasePlanSelection & { interrupted?:boolean; issue?:string };

function summarize(status:NeteaseAlbumStatus) {
  const { batch, batches, total, completed, message } = status;
  return { batch, batches, total, completed, detail:message.slice(0,1000),
    state:status.state === "done" && completed > 0 && total === completed ? "completed" :
      status.state === "running" || status.state === "waiting" || status.state === "stopped" ? status.state : "failed" };
}

/** Main owns the browser. Core owns the exact run, template revision and generated assets. */
export function createPlanNeteaseDirectoryPublisher({ publisher, rpc, available, generation }:Ports) {
  const started = new Map<string, string | number>();
  const sent = new Map<string,string>();
  let polling = false;
  async function call<T>(action:string, input:unknown={}) {
    const result = await rpc("internal.planNeteaseDirectory." + action, input);
    if (!result.ok) throw Error(result.error.code);
    return result.value as T;
  }
  async function pump() {
    if (polling || !available()) return;
    polling = true;
    const epoch = generation();
    const valid = () => available() && epoch === generation();
    try {
      const rows = await call<Scope[]>("list");
      if (!valid()) return;
      const active = new Set(rows.map(row => row.runId));
      for (const [runId, owner] of started) {
        if (owner !== epoch || !active.has(runId)) {
          if (owner === epoch) publisher.stopPlan(runId);
          started.delete(runId);
          sent.delete(runId);
        }
      }
      for (const { interrupted, issue, ...scope } of rows) {
        if (!valid()) return;
        const { runId } = scope;
        const guard = async () => valid() && await call<boolean>("active", { runId }) && valid();
        let update;
        try {
          if (issue) throw Error(issue);
          if (interrupted && !started.has(runId)) throw Error("NETEASE_ALBUM_REVIEW");
          if (!started.has(runId)) {
            if (!await call<boolean>("claim", { runId }) || !valid()) continue;
            started.set(runId, epoch);
          }
          const status = await publisher.startPlan(scope, guard);
          update = summarize(status);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "";
          const review = reason === "NETEASE_ALBUM_REVIEW";
          const busy = reason === "NETEASE_ALBUM_BUSY";
          if (busy) {
            await call("release", {runId});
            started.delete(runId);
          }
          update = { state: review ? "blocked" : busy ? "waiting" : "failed", completed:0, total:0, batch:0, batches:0,
            detail: albumErrors[reason] ?? "网易云计划素材或模板已变动，请核对本批作品。" };
        }
        if (!valid()) return;
        const fingerprint = JSON.stringify(update);
        if (sent.get(runId) === fingerprint) continue;
        await call("record", {runId, ...update});
        if (valid()) sent.set(runId, fingerprint);
      }
    } finally { polling = false; }
  }
  return { pump, stop:(runId:string) => publisher.stopPlan(runId) };
}
