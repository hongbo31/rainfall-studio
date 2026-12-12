import { COVER_API_IMAGE_MAX_BYTES } from "../shared/cover-handoff";
import { platformImageSchemas, type PlatformImageResult, type PlatformImageScope } from "../shared/platform-image";
import { safeWorkFilenameStem } from "../shared/work-analysis";
import type { ApiCredentials } from "./api-credentials";
import { resizeCover } from "./plan-cover-image";
import { randomUUID } from "node:crypto";
import { markBrowserStage, traceBrowserOperation, withBrowserStepLog } from "./browser-step-log";

export function createPlatformImageGenerator(options: {
  credentials: Pick<ApiCredentials, "generatePlanCover">;
  captureWorkspace: () => () => void;
  rpc: (method: string, input: unknown) => Promise<any>;
  stepLogRoot?: string;
}) {
  const generating = new Set<string>();
  const run = async (raw: unknown): Promise<PlatformImageResult> => {
    markBrowserStage("image-input-validation");
    const input = platformImageSchemas["platformImage.generate"].parse(raw);
    const guard = options.captureWorkspace();
    guard();
    if (generating.has(input.providerId)) throw Error("IMAGE_GENERATION_BUSY");
    generating.add(input.providerId);
    try {
      const readScope = async (): Promise<PlatformImageScope> => {
        guard();
        const result = await traceBrowserOperation("wait", "image-scope-check", "image-generation-scope", undefined,
          () => options.rpc("internal.platformImage.scope", input));
        guard();
        if (!result.ok) throw Error(result.error?.code ?? "IMAGE_OPERATION_FAILED");
        return result.value;
      };
      markBrowserStage("image-scope-check");
      const { artistName, resolution } = await readScope();
      const { profileId, expectedRevision, modelId } = input;
      markBrowserStage("image-provider-request");
      const bytes = await traceBrowserOperation("wait", "image-provider-request", "image-provider-response", undefined,
        () => options.credentials.generatePlanCover({ profileId, expectedRevision, modelId }, input.prompt,
          async () => { await readScope(); }, guard, resolution));
      guard();
      markBrowserStage("image-result-validation");
      const image = await resizeCover(bytes, resolution, "jpeg");
      guard();
      if (image.length > COVER_API_IMAGE_MAX_BYTES) throw Error("IMAGE_RESPONSE_INVALID");
      return { base64: image.toString("base64"), filename: safeWorkFilenameStem(artistName) + "-封面.jpg", resolution };
    } finally { generating.delete(input.providerId); }
  };
  return (raw: unknown) => options.stepLogRoot
    ? withBrowserStepLog(options.stepLogRoot, "image_api", randomUUID(), () => run(raw))
    : run(raw);
}
