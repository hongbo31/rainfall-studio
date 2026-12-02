import { useCallback } from "react";
import { useStudio } from "./context";
import { useCenterQuery } from "./use-center-query";

export function useSeries() {
  const { call, data } = useStudio();
  const load = useCallback(() => call("series.list", {}, { refreshSnapshot: false }), [call]);
  return useCenterQuery(load, {
    key: `series.list:${data.mode}:${data.revisionToken ?? ""}`,
    interval: 0,
  });
}
