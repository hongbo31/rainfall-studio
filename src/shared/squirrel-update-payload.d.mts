export interface SquirrelPayloadFingerprint {
  sha256: string;
  size: number;
  files: number;
}

export function fingerprintSquirrelPayload(filename: string, options?: {
  signal?: AbortSignal;
  maximumFiles?: number;
  maximumSize?: number;
}): Promise<SquirrelPayloadFingerprint>;
