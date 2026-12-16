import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {generatedAudioMaxBytes,generatedAudioSizeError} from './music-download';
import {cleanLyricText} from './tme-lyrics';

export const planPuleScope=z.strictObject({
  runId:z.uuid(),
  itemId:z.string().min(1).max(500),
  stage:z.enum(['music_submit','music_assets']),
});
export const planPuleAttempt=planPuleScope.extend({attemptId:z.string().min(1).max(500)});
const wavHash = z.string().regex(/^[a-f0-9]{64}$/u).nullable();
export function sunoCreationTime(value: string) {
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})[\sT]+(\d{2}:\d{2}:\d{2})(?:(?:\s*[·•｜|]\s*|\s+)(?:时长\s*[:：]?\s*)?\d{1,3}:\d{2}(?::\d{2})?)?$/u.exec(value.trim());
  return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}` : undefined;
}
const sunoProviderRow = z.strictObject({
  // Treat provider IDs as opaque values. Recovery compares the DOM attribute by
  // exact string instead of interpolating it into a CSS selector.
  providerId: z.string().trim().min(1).max(500).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)).optional(),
  title: z.string().min(1).max(1000),
  createdAt: z.string().trim().min(1).max(100).optional(),
  coverKey: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
}).refine(row => !!row.providerId || !!row.createdAt);
const sunoProviderRowPair = z.tuple([sunoProviderRow, sunoProviderRow]).refine(rows => {
  if (rows[0].providerId && rows[1].providerId)
    return rows[0].providerId !== rows[1].providerId;
  return rows[0].title !== rows[1].title || rows[0].createdAt !== rows[1].createdAt ||
    !!rows[0].coverKey && !!rows[1].coverKey && rows[0].coverKey !== rows[1].coverKey;
});
export const planPuleSunoRows = sunoProviderRowPair;
export type PlanPuleSunoRows = z.infer<typeof planPuleSunoRows>;
export const planPuleReceipt=z.strictObject({
  trackingId:z.string().min(1).max(200).optional(),
  songIds:z.array(z.string().min(1).max(200)).length(2).refine(ids=>new Set(ids).size===2),
  sunoRows:planPuleSunoRows.optional(),
  sunoWavs:z.strictObject({ requestId: z.uuid(), sha256: z.tuple([wavHash, wavHash]) }).optional(),
}).refine(receipt => !receipt.sunoRows || (
  receipt.trackingId?.startsWith('suno-cn:') === true &&
  z.uuid().safeParse(receipt.trackingId.slice('suno-cn:'.length)).success &&
  receipt.songIds[0] === receipt.trackingId.slice('suno-cn:'.length) + ':A' &&
  receipt.songIds[1] === receipt.trackingId.slice('suno-cn:'.length) + ':B'
)).refine(receipt => !receipt.sunoWavs || (
  receipt.trackingId === "suno-cn:" + receipt.sunoWavs.requestId &&
  receipt.songIds[0] === receipt.sunoWavs.requestId + ":A" && receipt.songIds[1] === receipt.sunoWavs.requestId + ":B" &&
  receipt.sunoWavs.sha256.some(Boolean)
));
export type PlanPuleTask=z.infer<typeof planPuleScope>;
export type PlanPuleReceipt=z.infer<typeof planPuleReceipt>;
export const planPuleAssetProgress=z.enum([
  'MUSIC_ASSETS_CHECKING','MUSIC_ASSETS_PREPARING_A','MUSIC_ASSETS_PREPARING_B',
  'MUSIC_ASSETS_DOWNLOADING_A','MUSIC_ASSETS_DOWNLOADING_B','MUSIC_ASSETS_ARCHIVING',
  'MUSIC_ASSETS_SUNO_PROVIDER_COOLDOWN',
]);
export type PlanPuleAssetProgress=z.infer<typeof planPuleAssetProgress>;
export function readSunoBrowserReceipt(raw: unknown) {
  const result=planPuleReceipt.safeParse(raw);
  if(!result.success)return;
  const {trackingId,songIds}=result.data;
  if(!trackingId?.startsWith('suno-cn:'))return;
  const requestId=trackingId.slice('suno-cn:'.length);
  if(z.uuid().safeParse(requestId).success&&songIds[0]===requestId+':A'&&songIds[1]===requestId+':B')
    return {...result.data,trackingId};
}

type SunoBrowserReceipt = NonNullable<ReturnType<typeof readSunoBrowserReceipt>>;

function mergeSunoProviderRow(saved: PlanPuleSunoRows[number], incoming: PlanPuleSunoRows[number]) {
  if (saved.providerId) {
    if (!incoming.providerId) return saved;
    if (saved.providerId !== incoming.providerId) throw Error('MUSIC_RECEIPT_INVALID');
  } else {
    if (!incoming.createdAt) return saved;
    if (!saved.createdAt || (sunoCreationTime(saved.createdAt) ?? saved.createdAt) !==
        (sunoCreationTime(incoming.createdAt) ?? incoming.createdAt)) throw Error('MUSIC_RECEIPT_INVALID');
    if (saved.coverKey && saved.coverKey !== incoming.coverKey) throw Error('MUSIC_RECEIPT_INVALID');
  }
  if (!incoming.createdAt && saved.createdAt) return { ...incoming, createdAt: saved.createdAt };
  return incoming;
}

function mergeSunoWaveHash(saved: string | null, incoming: string | null) {
  if (saved && incoming && saved !== incoming) throw Error('MUSIC_RECEIPT_INVALID');
  return incoming ?? saved;
}

/** Merge another observation of the same submitted pair, retaining confirmed work and WAV evidence. */
export function mergeSunoBrowserReceipt(saved: SunoBrowserReceipt | undefined, incoming: SunoBrowserReceipt) {
  if (!saved) return incoming;
  if (saved.trackingId !== incoming.trackingId || saved.songIds.some((id, index) => id !== incoming.songIds[index]))
    throw Error('MUSIC_RECEIPT_INVALID');
  const sunoRows = saved.sunoRows && incoming.sunoRows
    ? [mergeSunoProviderRow(saved.sunoRows[0], incoming.sunoRows[0]), mergeSunoProviderRow(saved.sunoRows[1], incoming.sunoRows[1])]
    : incoming.sunoRows ?? saved.sunoRows;
  const sunoWavs = saved.sunoWavs && incoming.sunoWavs
    ? { requestId: saved.sunoWavs.requestId, sha256: [
      mergeSunoWaveHash(saved.sunoWavs.sha256[0], incoming.sunoWavs.sha256[0]),
      mergeSunoWaveHash(saved.sunoWavs.sha256[1], incoming.sunoWavs.sha256[1]),
    ] }
    : incoming.sunoWavs ?? saved.sunoWavs;
  const receipt = readSunoBrowserReceipt({ ...incoming, sunoRows, sunoWavs });
  if (!receipt) throw Error('MUSIC_RECEIPT_INVALID');
  return receipt;
}

const puleBrowserSongId=z.string().regex(/^[a-z0-9_-]{1,150}$/iu);
export const puleBrowserBeforeSongIds=z.array(puleBrowserSongId).max(250)
  .refine(ids=>new Set(ids).size===ids.length);
export const puleBrowserSongPair=z.tuple([puleBrowserSongId,puleBrowserSongId]).refine(([a,b])=>a!==b);
export const puleBrowserLookupStates=['not_found','ambiguous','unavailable','login_required'] as const;
export type PuleBrowserReceiptMatch={title:string;beforeSongIds:readonly string[]};
export type PuleBrowserReceiptLookup={state:'found';songIds:[string,string]}|{state:typeof puleBrowserLookupStates[number]};
export type PlanPuleCustomDraft={title:string;alternateTitle?:string;lyrics:string;style:string;instrumental:boolean;duration:number;vocalGender?:'male'|'female';creationMode?:'custom'|'text';inspiration?:string;preserveStyle?:true};
export type PlanPuleRetention = { kind: 'single'; preferredIndex: 0 | 1 } | { kind: 'pair' };
export const puleCustomLyricsLimit = 5_000;
export {generatedAudioMaxBytes as planPuleAudioLimit} from './music-download';

/** Names of files owned by a plan attempt, or by the existing Suno WAV checkpoint. */
export function planPuleAudioParts(scope: Pick<z.infer<typeof planPuleAttempt>, 'runId' | 'attemptId'>,
  version: 'A' | 'B', sunoRequestId?: string, extension: 'audio' | 'wav' = 'audio') {
  return sunoRequestId
    ? ['suno-cn', sunoRequestId, version + '.wav']
    : ['plan-pule-assets', scope.runId, createHash('sha256').update(scope.attemptId).digest('hex'), version + '.' + extension];
}

function stagedAudioStamp(file: string) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) throw Error('PLAN_MUSIC_STAGING_INVALID');
  if (stat.size < 1n || stat.size > BigInt(generatedAudioMaxBytes)) throw Error(generatedAudioSizeError);
  return { bytes: Number(stat.size), identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') };
}

/** Verify the exact staged bytes, keeping the read bounded even if the file changes. */
export async function verifyPlanPuleAudioFile(staging: string, parts: readonly string[],
  evidence: { sha256: string; bytes?: number }, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!fs.lstatSync(staging, { throwIfNoEntry: false })?.isDirectory()) throw Error('PLAN_MUSIC_STAGING_INVALID');
  const root = fs.realpathSync.native(staging);
  const file = path.join(root, ...parts);
  const start = stagedAudioStamp(file);
  if (evidence.bytes !== undefined && evidence.bytes !== start.bytes ||
      path.relative(file, fs.realpathSync.native(file)) !== '') throw Error('PLAN_MUSIC_STAGING_INVALID');

  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file, { end: start.bytes - 1, highWaterMark: 1024 * 1024, signal })) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  signal?.throwIfAborted();
  if (bytes !== start.bytes || digest.digest('hex') !== evidence.sha256 || stagedAudioStamp(file).identity !== start.identity ||
      path.relative(file, fs.realpathSync.native(file)) !== '') throw Error('PLAN_MUSIC_STAGING_INVALID');
  return { file, bytes };
}


export const planPuleHistoryMatch=z.array(z.strictObject({
  id:z.string().min(1).max(200),createdAt:z.iso.datetime({offset:true}),
})).length(2).refine(songs=>songs[0].id!==songs[1].id&&Math.abs(Date.parse(songs[0].createdAt)-Date.parse(songs[1].createdAt))<=10000);
export type PlanPuleHistoryMatch=z.infer<typeof planPuleHistoryMatch>;
export const puleSubmissionText=(value:string)=>value.replace(/\r\n?/gu,'\n').trim();
export function withinPuleSubmissionWindow(submittedAt:string,createdAt:string) {
  const elapsed=Date.parse(createdAt)-Date.parse(submittedAt);
  // The provider clock can drift slightly. Allow up to five minutes for delayed creation.
  return elapsed>=-5000&&elapsed<=300000;
}

export function planPuleReleaseIndex(songs:ReadonlyArray<{title?:string|null;lyrics?:string}|null>,mode:boolean|'provided'=false){
  return songs.findIndex(song=>{
    if(mode==='provided')return !!song;
    if(mode)return !!song&&!cleanLyricText(song.lyrics??'').cleaned.trim();
    const title=song?.title?.trim();
    return !!title&&Array.from(title).length<=40&&!!song?.lyrics&&!!cleanLyricText(song.lyrics).cleaned.trim();
  });
}
