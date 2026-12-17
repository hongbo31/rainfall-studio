import { workflowNodePlatformKey } from "../shared/membership-policy";
import type { PlanCenterPlan } from "../shared/plan-center";
import type { Repository } from "./database";

const legacyMusicProviders = {
  suno_official: "suno",
  pule: "yourmusic",
  pule_browser: "yourmusic",
  yourmusic: "yourmusic",
  suno_cn_browser: "suno_cn",
  manual: undefined,
};

export function planPolicyPlatformKeys(repo: Repository, plan: PlanCenterPlan) {
  const keys = new Set<string>();
  const add = (provider?: string | null) => {
    if (provider && !["text_pending", "image_pending", "unconfigured"].includes(provider)) keys.add(provider);
  };
  const graph = plan.workflow?.graph;
  for (const node of graph?.nodes ?? []) add(workflowNodePlatformKey(node));
  if (!graph) add(plan.workflow?.platform);
  for (const target of plan.publishTargets) if (target.enabled) add(target.platform);
  if (plan.fanqie) add("fanqie");
  if (plan.material.source === "pule_prompt") add("yourmusic");

  const routes = plan.routeSnapshot;
  if (plan.outputs.lyrics || plan.material.source === "provider" || plan.text.profileId) {
    const profile = plan.text.profileId && repo.maybe("settings", "api-profile:" + plan.text.profileId);
    add(routes?.text.providerId ?? (profile ? profile.providerId : undefined));
  }
  if (plan.outputs.cover) add(routes?.image.providerId);
  if (plan.outputs.music) add(routes?.music.providerId ?? legacyMusicProviders[plan.music.route]);
  return [...keys];
}
