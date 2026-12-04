import { useMemo } from "react";
import { publicationPlatformOptions, type WorkflowNodeDefinition } from "../shared/platform-directory";
import { useStudio } from "./context";

export function usePublicationPlatforms() {
  const { data } = useStudio();
  const nodes: readonly WorkflowNodeDefinition[] | undefined = data.platformWorkflow?.nodes;
  return useMemo(() => publicationPlatformOptions(nodes), [nodes]);
}
