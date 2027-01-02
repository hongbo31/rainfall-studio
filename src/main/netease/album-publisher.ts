import type { Page } from "playwright-core";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promises as fs, readFileSync, writeFileSync, renameSync } from "node:fs";
import type { NeteaseAlbumFailure, NeteaseAlbumStatus, NeteaseCredits, NeteaseTemplate } from "../../shared/netease-album";
import { neteaseCoverHint } from "../../shared/netease-album";
import { neteaseLoginMessages } from "../../shared/netease-login";
import { showBrowserPage } from "../browser-window";
import { captureAutomationFailure } from "../automation-diagnostics";
import { cleanupNeteaseBatch, type PlanAsset, albumFingerprint, assertNeteaseTracks, neteaseAudioDirectory, scanNeteaseTracks, type NeteaseTrack } from "./album-materials";
import { prepareNeteaseAlbum, neteaseSubmitted, fillNeteaseCode, neteaseCodeReady } from "./album-page";
import { officialStudio } from "./album-controls";

type Scope = {
  template: NeteaseTemplate; credits?: NeteaseCredits; revision: number; coverStyle: string; coverResolution?: number; coverPath?: string; coverAssetId?: string;
};
type Ports = {
  protectedRoot: string;
  workspace: () => string;
  choose: () => Promise<string | undefined>;
  scope: (selection: Pick<Source,"accountId" | "artistId">) => Promise<Scope>;
  preparePage: (accountId: string, guard: () => void, onPage: (page: Page) => void) => Promise<Page>;
  generate: (scope: Scope, check: () => Promise<void>, guard: () => void) => Promise<Buffer>;
  history: (accountId: string) => string;
};
type Job = {
  source: Source; runId?:string; pending:Set<string>;
  scope: Scope; status: NeteaseAlbumStatus; page?: Page;
  workspace: string; tracks: NeteaseTrack[]; timer?: NodeJS.Timeout; cover?: string;
  ledger: string; next: () => Promise<void>; checkScope: () => Promise<void>;
  polling?: Promise<void>; writingCode?: boolean; requestedCode?: boolean;
};

export const albumErrors: Record<string,string> = {
  ...neteaseLoginMessages,
  NETEASE_ALBUM_DIRECTORY: "请重新选择本地歌曲目录。",
  NETEASE_ALBUM_TEMPLATE_REQUIRED: "请在该网易账号下保存完整的专辑风格模板。",
  NETEASE_ALBUM_EMPTY: "目录下没有可上传的 MP3 或 WAV。",
  NETEASE_ALBUM_DUPLICATE: "有重复的同名歌曲或歌词，请保留唯一版本后重新预检。",
  NETEASE_ALBUM_TXT: "有歌曲缺少同名 TXT 歌词，请补齐后重新预检。",
  NETEASE_ALBUM_LYRICS: "歌词为空或编码不可读，请检查同名 TXT 并用 UTF-8 保存。",
  NETEASE_ALBUM_LYRICS_LIMIT: "有歌曲的歌词正文超过 1000 字，请核对同名 TXT 后重新预检。",
  NETEASE_ALBUM_FILE: "请检查文件可读性、链接和大小。音频需小于 200 MB，歌词需小于 1 MB。",
  NETEASE_ALBUM_CHANGED: "模板或歌曲文件已变化，请重新预检。",
  NETEASE_ALBUM_REVIEW: "请在官网核对待确认歌曲，确认尚未提交后再从平台管理预检。",
  NETEASE_ALBUM_BUSY: "当前账号有进行中的上传，请先核对该批次。",
  NETEASE_ALBUM_WAIT: "请先在官网核对本批协议、验证方式和授权页面。",
  NETEASE_ALBUM_COVER_RESOLUTION: neteaseCoverHint,
  NETEASE_ALBUM_COVER: "请在风格模板上传封面，或允许使用已配置的图片模型。",
  NETEASE_ALBUM_IMAGE: "生成专辑封面失败，请核对图片模型或配置模板封面。",
  NETEASE_ALBUM_RECEIPT: "目录中的歌曲在本账号该专辑下均有提交成功记录。",
  NETEASE_ALBUM_WINDOW: "官网页面已关闭或切换，请先核对本批草稿和发布结果。",
  NETEASE_ALBUM_FAILED: "网易上传已暂停，请核对官网页面及当前批次。",
  NETEASE_ALBUM_HISTORY: "无法核对本地上传记录，已暂停后续上传。",
  NETEASE_ALBUM_EXPIRED: "等待已满 24 小时，请核对官网结果。",
  STOP_REQUESTED: "本次已停止，请在官网核对本批进度。",
};

function reason(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (Object.hasOwn(albumErrors, code)) return albumErrors[code];
  if (code.startsWith("网易云：") && code.length <= 180) return code;
  return albumErrors.NETEASE_ALBUM_FAILED;
}

const empty: NeteaseAlbumStatus = { state:"idle", batch:0, batches:0, total:0, completed:0, message:"" };

const waitDuration = 24 * 60 * 60 * 1000;
function batchTracks(job: Job) { return job.tracks.slice(job.status.completed, job.status.completed + job.source.batchLimit); }
const active = (job?: Job) => job?.status.state === "running" || job?.status.state === "waiting";

async function submittedTracks(ledger: string) {
  const submitted = new Set<string>();
  try {
    await fs.mkdir(ledger, { recursive:true });
    for (const name of await fs.readdir(ledger)) {
      if (!/^batch-[a-f0-9-]+\.json$/u.test(name)) continue;
      const receipt = JSON.parse(await fs.readFile(path.join(ledger,name), "utf8"));
      if (!Array.isArray(receipt.keys) || !receipt.keys.length ||
          !receipt.keys.every((k: unknown) => typeof k === "string" && /^[a-f0-9]{64}$/u.test(k)))
        throw Error("NETEASE_ALBUM_HISTORY");
      for (const key of receipt.keys) submitted.add(key);
    }
  } catch { throw Error("NETEASE_ALBUM_HISTORY"); }
  return submitted;
}

type Source = { artistId:string; accountId:string; directory:string; batchLimit:number };
type AlbumHistory = { unconfirmed:string[]; lastFailure?:NeteaseAlbumFailure };

function readHistory(ledger: string): AlbumHistory | undefined {
  try {
    const data = JSON.parse(readFileSync(path.join(ledger,"progress.json"), "utf8"));
    if (!Array.isArray(data.unconfirmed) || !data.unconfirmed.every((k:unknown) =>
        typeof k === "string" && /^[a-f0-9]{64}$/u.test(k))) throw Error();
    const failed = data.lastFailure;
    if (failed !== undefined && (!failed || typeof failed.artistId !== "string" ||
        typeof failed.directory !== "string" || !path.isAbsolute(failed.directory) ||
        !Number.isInteger(failed.batchLimit) || failed.batchLimit < 1 || failed.batchLimit > 50 ||
        typeof failed.message !== "string" || typeof failed.at !== "string" || !Number.isFinite(Date.parse(failed.at)))) throw Error();
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("NETEASE_ALBUM_HISTORY");
  }
}

// Persist only source settings and title fingerprints, never song text or SMS codes.
function checkpoint(job: Job, message?:string) {
  const {artistId, directory, batchLimit} = job.source;
  const record:AlbumHistory = { unconfirmed:[...job.pending] };
  if (message) record.lastFailure = { artistId, directory, batchLimit, message, at:new Date().toISOString() };
  const target = path.join(job.ledger, "progress.json");
  const tmp = target + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(record), {flag:"wx", flush:true});
    renameSync(tmp, target);
    job.status.lastFailure = record.lastFailure;
  } catch { throw Error("NETEASE_ALBUM_HISTORY"); }
}

export type NeteasePlanSelection = Source & {
  runId:string; generatedFiles?:PlanAsset[]; revision:number; allowGenerateCover:boolean;
};

export class NeteaseAlbumPublisher {
  private readonly jobs = new Map<string, Job>();
  private readonly plans = new Map<string, Job>();
  private readonly choices = new Map<string, { workspace:string; directory:string; preview:string }>();
  constructor(private readonly ports: Ports) {}

  isBusy(accountId?: string) {
    return accountId ? active(this.jobs.get(accountId)) : [...this.jobs.values()].some(active);
  }
  private guard(job: Job) {
    if (!active(job) || this.ports.workspace() !== job.workspace) throw Error("STOP_REQUESTED");
    if (job.page?.isClosed()) throw Error("NETEASE_ALBUM_WINDOW");
    if (job.status.deadline && Date.parse(job.status.deadline) <= Date.now()) throw Error("NETEASE_ALBUM_EXPIRED");
  }
  private async captureFailure(job: Job, action: string, error: unknown) {
    if (!job.page || !active(job) || this.ports.workspace() !== job.workspace) return;
    const code = error instanceof Error && /^NETEASE_[A-Z_]{1,80}$/u.test(error.message)
      ? error.message : "NETEASE_ALBUM_FAILED";
    await captureAutomationFailure(this.ports.protectedRoot, "netease", action, job.page, code, job.runId);
  }
  private async fail(job: Job, error: unknown) {
    if (!active(job)) return;
    clearInterval(job.timer);
    const step = job.status.state === "waiting" ? "netease-album-receipt" : "netease-album-batch";
    await this.captureFailure(job, step, error).catch(() => undefined);
    if (active(job)) this.end(job, "failed", reason(error));
  }
  private end(job: Job, state: "stopped" | "failed" | "done", message: string) {
    clearInterval(job.timer);
    job.status = { ...job.status, state, message, deadline:undefined };
    try { checkpoint(job, state === "done" ? undefined : message); }
    catch { job.status.message += " " + albumErrors.NETEASE_ALBUM_HISTORY; }
    job.tracks = [];
  }
  close() {
    for (const job of this.jobs.values()) if (active(job)) this.end(job, "stopped", albumErrors.STOP_REQUESTED);
    this.plans.clear();
    this.jobs.clear();
    this.choices.clear();
  }
  private async selected(source: Source, generatedFiles?: PlanAsset[]) {
    const { accountId, artistId } = source;
    const [scope, dir] = await Promise.all([
      this.ports.scope({ accountId, artistId }),
      neteaseAudioDirectory(source.directory, this.ports.protectedRoot).catch(() => { throw Error("NETEASE_ALBUM_DIRECTORY"); }),
    ]);
    const ledger = this.ports.history(accountId);
    const submitted = await submittedTracks(ledger);
    const template = scope.template;
    const key = (title: string) => albumFingerprint([template.album, title]);
    const pending = readHistory(ledger);
    const tracks = await scanNeteaseTracks(dir, template.language === "纯音乐",
      [template.aName, template.bName], this.ports.protectedRoot, generatedFiles,
      title => submitted.has(key(title)));
    const uncertain = new Set(pending?.unconfirmed);
    const reviewTitles = tracks.filter(track => uncertain.has(key(track.title))).map(track => track.title);
    const hash = albumFingerprint([source, scope, tracks, reviewTitles]);
    return { scope, tracks, hash, ledger, reviewTitles, pending };
  }

  async startPlan(source: NeteasePlanSelection, isActive: () => Promise<boolean>): Promise<NeteaseAlbumStatus> {
    const { accountId, runId, artistId, directory, generatedFiles, revision, allowGenerateCover } = source;
    const current = this.plans.get(runId);
    if (current) return current.status;
    if (!Number.isInteger(source.batchLimit) || source.batchLimit < 1 || source.batchLimit > 50) throw Error("NETEASE_ALBUM_CHANGED");
    if (this.isBusy(accountId)) throw Error("NETEASE_ALBUM_BUSY");
    const workspace = this.ports.workspace();
    const input = {accountId, artistId, directory, batchLimit:source.batchLimit, allowGenerateCover};
    const loaded = await this.selected(input, generatedFiles);
    if (loaded.scope.revision !== revision) throw Error("NETEASE_ALBUM_CHANGED");
    if (loaded.reviewTitles.length) throw Error("NETEASE_ALBUM_REVIEW");
    if (!await isActive() || workspace !== this.ports.workspace()) throw Error("STOP_REQUESTED");
    return this.start(input, loaded, workspace, {runId, isActive});
  }

  stopPlan(runId: string) {
    const job = this.plans.get(runId);
    if (job && active(job)) this.end(job, "stopped", albumErrors.STOP_REQUESTED);
    this.plans.delete(runId);
  }

  async run(method: string, raw: unknown): Promise<unknown> {
    const input = raw as Source & { allowGenerateCover:boolean; code:string; reviewedUnsubmitted?:boolean };
    const {accountId, artistId, directory, batchLimit = 50} = input;
    const workspace = this.ports.workspace();
    const current = this.jobs.get(accountId);
    if (current && current.workspace !== workspace) throw Error("WORKSPACE_CHANGED");
    if (method === "netease.album.status") {
      if (current) return current.status;
      const lastFailure = readHistory(this.ports.history(accountId))?.lastFailure;
      return lastFailure ? { ...empty, lastFailure } : empty;
    }
    if (method === "netease.album.stop") {
      if (current && active(current)) this.end(current, "stopped", albumErrors.STOP_REQUESTED);
      return current?.status ?? empty;
    }
    if (method === "netease.album.show" || method === "netease.album.code" || method === "netease.album.check") {
      if (!current?.page || current.page.isClosed()) throw Error("NETEASE_ALBUM_WINDOW");
      try {
        if (method === "netease.album.show") await showBrowserPage(current.page);
        if (method === "netease.album.check") await this.check(current);
        if (method === "netease.album.code") await this.fillCode(current, input.code, current.status.batch);
      } catch (error) {
        await this.captureFailure(current, method.replaceAll(".", "-"), error).catch(() => undefined);
        throw error;
      }
      return current.status;
    }
    if (this.isBusy(accountId)) throw Error("NETEASE_ALBUM_BUSY");
    if (method === "netease.album.choose") {
      const picked = await this.ports.choose();
      if (!picked) return null;
      const directory = await neteaseAudioDirectory(picked, this.ports.protectedRoot);
      if (workspace !== this.ports.workspace()) throw Error("WORKSPACE_CHANGED");
      this.choices.delete(accountId);
      return { directory };
    }
    const source = {accountId, artistId, directory, batchLimit};
    const choice = this.choices.get(accountId);
    if (method === "netease.album.start" && (!choice || choice.workspace !== workspace || choice.directory !== directory))
      throw Error("NETEASE_ALBUM_CHANGED");
    const loaded = await this.selected(source);
    if (workspace !== this.ports.workspace()) throw Error("WORKSPACE_CHANGED");
    const { scope, tracks, hash, reviewTitles } = loaded;
    if (method === "netease.album.preview") {
      this.choices.set(accountId,{workspace, directory, preview:hash});
      return { titles:tracks.map(track => track.title), batches:Math.ceil(tracks.length / batchLimit),
        hasCover:!!scope.coverPath, reviewTitles };
    }
    if (method !== "netease.album.start" || !choice || this.choices.get(accountId) !== choice || choice.preview !== hash)
      throw Error("NETEASE_ALBUM_CHANGED");
    if (reviewTitles.length && !input.reviewedUnsubmitted) throw Error("NETEASE_ALBUM_REVIEW");
    this.choices.delete(accountId);
    return this.start({...source, allowGenerateCover:input.allowGenerateCover}, loaded, workspace);
  }

  private start(input: Source & {allowGenerateCover:boolean}, loaded: Awaited<ReturnType<NeteaseAlbumPublisher["selected"]>>,
    workspace: string, plan?: {runId:string; isActive:()=>Promise<boolean>}) {
    const {accountId,artistId,batchLimit} = input;
    if (this.isBusy(accountId)) throw Error("NETEASE_ALBUM_BUSY");
    const {scope,tracks,ledger,pending} = loaded;
    const incoming = new Set(tracks.map(track => track.stamp));
    const batches = Math.ceil(tracks.length / batchLimit);
    if ([...this.jobs.values()].some(job => active(job) && job.tracks.some(track => incoming.has(track.stamp))))
      throw Error("NETEASE_ALBUM_BUSY");
    const job: Job = {
      scope, tracks, workspace, ledger, source:input, runId:plan?.runId,
      pending:new Set(pending?.unconfirmed), next: () => prepare(),
      status: { ...empty, state:"running", total:tracks.length, batches, album:scope.template.album,
        verification:scope.template.verification },
      checkScope: async () => {
        this.guard(job);
        if (plan && !await plan.isActive()) throw Error("STOP_REQUESTED");
        const fresh = await this.ports.scope({accountId,artistId});
        this.guard(job);
        if (albumFingerprint(scope) !== albumFingerprint(fresh)) throw Error("NETEASE_ALBUM_CHANGED");
      },
    };
    checkpoint(job, "上次执行中断，请先核对官网草稿及提交记录。");
    this.jobs.set(accountId, job);
    if (plan) this.plans.set(plan.runId, job);
    const cover = async () => {
      this.guard(job);
      if (scope.coverPath) return scope.coverPath;
      if (!input.allowGenerateCover) throw Error("NETEASE_ALBUM_COVER");
      if (job.cover) return job.cover;
      await job.checkScope();
      const bytes = await this.ports.generate(scope, job.checkScope, () => this.guard(job));
      this.guard(job);
      const file = path.join(ledger, "cover-" + randomUUID() + ".jpg");
      await fs.writeFile(file, bytes, { flag:"wx" });
      job.cover = file;
      return file;
    };
    const prepare = async () => {
      job.requestedCode = false;
      job.status = { ...job.status, state:"running", batch:Math.floor(job.status.completed / batchLimit) + 1,
        deadline:undefined, message:"正在打开网易音乐人普通专辑上传页" };
      const batch = batchTracks(job);
      job.status.titles = batch.map(track => track.title);
      await job.checkScope();
      await assertNeteaseTracks(batch);
      this.guard(job);
      // Discard the previous batch's tab. Login can fail before preparePage returns.
      job.page = undefined;
      const page = await this.ports.preparePage(accountId, () => this.guard(job), tab => { job.page = tab; });
      job.page = page;
      this.guard(job);
      await prepareNeteaseAlbum(page, scope.template, batch, cover, message => {
        this.guard(job);
        job.status.message = message;
      }, () => this.guard(job), async () => {
        await job.checkScope();
        await assertNeteaseTracks(batch);
        this.guard(job);
        for (const track of batch) job.pending.add(albumFingerprint([scope.template.album,track.title]));
        checkpoint(job, "本批已进入上传步骤，请核对官网提交结果。");
      }, scope.credits, () => this.captureFailure(job, "netease-lyric-recognition", Error("NETEASE_LYRIC_IDLE")));
      this.guard(job);
      await job.checkScope();
      job.status = { ...job.status, state:"waiting", deadline:new Date(Date.now()+waitDuration).toISOString(),
        message:job.status.message.includes("协议") ? job.status.message + "。等待官网提交成功。" : "请在官网逐份阅读并确认协议，完成验证和签约。等待官网提交成功。" };
      await showBrowserPage(page);
      this.guard(job);
      job.timer = setInterval(() => { void this.check(job); }, 1500);
      job.timer.unref();
    };
    void prepare().catch(error => this.fail(job, error));
    return job.status;
  }

  private async check(job: Job) {
    if (job.status.state !== "waiting" || !job.page || job.writingCode) return;
    if (job.polling) return job.polling;
    const page = job.page;
    job.polling = (async () => {
      this.guard(job);
      if (!officialStudio(page)) throw Error("NETEASE_ALBUM_WINDOW");
      if (!await neteaseSubmitted(page)) {
        if (!job.requestedCode && job.scope.template.verification === "是" &&
            await neteaseCodeReady(page, job.scope.template.authorization)) {
          this.guard(job);
          job.requestedCode = true;
          void this.listenForCode(job, page);
        }
        return;
      }
      this.guard(job);
      clearInterval(job.timer);
      const batch = batchTracks(job);
      job.status.state = "running";
      job.status.deadline = undefined;
      job.status.message = "已收到官网提交成功回执，正在登记本批";
      const receipt = path.join(job.ledger, "batch-" + randomUUID() + ".json");
      const keys = batch.map(track => albumFingerprint([job.scope.template.album, track.title]));
      try {
        await fs.writeFile(receipt + ".tmp", JSON.stringify({ submitted:new Date().toISOString(), keys }), { flag:"wx", flush:true });
        await fs.rename(receipt + ".tmp", receipt);
      } catch { throw Error("NETEASE_ALBUM_HISTORY"); }
      this.guard(job);
      for (const key of keys) job.pending.delete(key);
      job.status.completed += batch.length;
      const cleanup = await cleanupNeteaseBatch(batch, () => this.guard(job));
      this.guard(job);
      job.status.removedFiles = (job.status.removedFiles ?? 0) + cleanup.removed;
      job.status.cleanupSkipped = (job.status.cleanupSkipped ?? 0) + cleanup.skipped;
      if (job.status.completed < job.status.total) checkpoint(job, "上批已提交，后续歌曲等待继续。");
      if (job.status.completed === job.status.total) this.end(job, "done", "全部批次均已在官网提交成功。");
      else void job.next().catch(error => this.fail(job, error));
    })().catch(error => this.fail(job, error)).finally(() => { job.polling = undefined; });
    return job.polling;
  }

  private async fillCode(job: Job, code: string, batch: number) {
    if (job.polling) await job.polling;
    if (job.status.batch !== batch || job.writingCode || !job.page || job.status.state !== "waiting" ||
        job.scope.template.verification !== "是") throw Error("NETEASE_ALBUM_WAIT");
    job.writingCode = true;
    try {
      this.guard(job);
      if (!await neteaseCodeReady(job.page,job.scope.template.authorization)) throw Error("NETEASE_ALBUM_WAIT");
      this.guard(job);
      await fillNeteaseCode(job.page, code, job.scope.template.authorization);
      job.status.message = "验证码已填写，请本人核对并在官网签约。";
    } finally { job.writingCode = false; }
  }

  private async listenForCode(job: Job, page: Page) {
    const batch = job.status.batch;
    // Let the official origin request a one-time SMS with the owner's browser/phone consent.
    // Keep the value out of RPC results, clipboard, diagnostics and persisted state.
    try {
      const code = await page.evaluate(async () => {
        if (location.origin !== "https://music.163.com" || !("OTPCredential" in window)) return;
        const result = await navigator.credentials.get({ otp:{ transport:["sms"] }, signal:AbortSignal.timeout(180_000) } as CredentialRequestOptions);
        return (result as (Credential & {code?:string}) | null)?.code;
      });
      if (!code || !/^\d{4,8}$/u.test(code) || job.page !== page || job.status.state !== "waiting") return;
      await this.fillCode(job, code, batch);
    } catch { /* Unsupported, declined or expired. The owner can enter it manually. */ }
  }
}
