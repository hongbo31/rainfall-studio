import { useCallback } from "react";
import type { QishuiStyleTemplate } from "../shared/qishui";
import { useStudio, useStudioRequest } from "./context";
import { useCenterQuery } from "./use-center-query";

export function useQishuiStyles(accountId?: string) {
  const request = useStudioRequest();
  const { data } = useStudio();
  const read = useCallback((): Promise<QishuiStyleTemplate[]> =>
    request("qishui.studio.styles.list", { accountId }), [request, accountId]);
  return useCenterQuery(accountId ? read : null, { key: `qishui-styles:${data.mode}:${accountId}`, interval: 0 });
}
