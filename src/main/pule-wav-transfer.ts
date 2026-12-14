import fs from "node:fs/promises";
import type { Download, JSHandle, Page, Request, Response } from "playwright-core";
import { puleOrigin } from "../shared/pule-browser";
import { generatedAudioMaxBytes, generatedAudioSizeError } from "../shared/music-download";
import { browserConnectionFailure } from "./browser-navigation";

export type PuleWaveDownload = Pick<Download, "saveAs" | "cancel">;
export type PuleWavePreparationState = {
  requestObserved: () => boolean;
  responseStatus: () => number | undefined;
  downloadObserved: () => Download | undefined;
};

const wavMediaHosts = new Set(["oss.yourmusic.fun", "storage.googleapis.com"]);
const wavMimeTypes = new Set(["audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave"]);

function mediaUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 8192) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash) return url;
  } catch { /* The site may return an error instead of a URL. */ }
}

function waveResponseUrl(payload: unknown): URL | undefined {
  const direct = mediaUrl(payload);
  if (direct) return direct;
  if (!payload || typeof payload !== "object") return;
  const queue: unknown[] = [payload];
  const visited = new Set<object>();
  const urlKeys = ["url", "downloadUrl", "download_url", "audioUrl", "audio_url", "wavUrl", "wav_url",
    "fileUrl", "file_url", "href", "downloadLink", "download_link"];
  const containerKeys = ["data", "result", "file", "audio", "download"];
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) { queue.push(...value); continue; }
    const record = value as Record<string, unknown>;
    for (const key of urlKeys) {
      const candidate = mediaUrl(record[key]);
      if (candidate) return candidate;
      if (record[key] && typeof record[key] === "object") queue.push(record[key]);
    }
    for (const key of containerKeys) {
      const nested = record[key];
      const candidate = mediaUrl(nested);
      if (candidate) return candidate;
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
}

function isWaveLinkRequest(request: Request) {
  return request.method() === "POST" && request.url() === `${puleOrigin}/api/music/v2/wav/make`;
}

function waveLinkSongId(request: Request): string | undefined {
  try {
    const id = request.postDataJSON()?.songId;
    if (typeof id === "string" && /^[a-z0-9_-]{1,150}$/iu.test(id)) return id;
    if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) return String(id);
  } catch { /* The request does not identify a usable song. */ }
}

export async function preparePuleWave<T>(page: Page,
  prepare: (state: PuleWavePreparationState) => Promise<T | undefined>) {
  // The official WAV dialog may request musicSongId instead of the row's public songId.
  const ids = new Set<string>();
  const requests = new Set<Request>();
  let invalid = false;
  let preparedRequest: Request | undefined;
  let responseStatus: number | undefined;
  let requestFailed = false;
  const downloads: Download[] = [];
  const popups = new Set<Page>();
  const onRequest = (request: Request) => {
    if (!isWaveLinkRequest(request)) return;
    requests.add(request);
    const id = waveLinkSongId(request);
    if (id) { ids.add(id); preparedRequest ??= request; }
    else invalid = true;
  };
  const onResponse = (response: Response) => {
    if (requests.has(response.request())) responseStatus = response.status();
  };
  const onRequestFailed = (request: Request) => {
    if (requests.has(request)) requestFailed = true;
  };
  const onDownload = (download: Download) => { downloads.push(download); };
  const onPopup = (popup: Page) => {
    popups.add(popup);
    popup.on("download", onDownload);
  };
  const state: PuleWavePreparationState = {
    requestObserved: () => ids.size > 0 || invalid,
    responseStatus: () => responseStatus,
    downloadObserved: () => downloads.at(-1),
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onRequestFailed);
  page.on("download", onDownload);
  page.on("popup", onPopup);
  try {
    const control = await prepare(state);
    if (invalid || ids.size > 1) throw Error("PULE_WAV_IDENTITY_UNCONFIRMED");
    if (control === undefined) {
      if (responseStatus !== undefined && responseStatus >= 400) throw Error(linkError(responseStatus));
      if (requestFailed) throw Error("PULE_WAV_LINK_FAILED");
      const preparedDownload = downloads.at(-1);
      if (preparedDownload || (responseStatus !== undefined && preparedRequest))
        return { control, preparedSongId: ids.values().next().value, preparedRequest, preparedDownload, responseStatus };
      if (responseStatus !== undefined) throw Error("PULE_DOWNLOAD_CONFIRM_UNAVAILABLE");
      throw Error(ids.size ? "PULE_WAV_LINK_TIMEOUT" : "PULE_DOWNLOAD_CONFIRM_UNAVAILABLE");
    }
    return { control, preparedSongId: ids.values().next().value, preparedRequest, preparedDownload: downloads.at(-1), responseStatus };
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfailed", onRequestFailed);
    page.off("download", onDownload);
    page.off("popup", onPopup);
    for (const popup of popups) popup.off("download", onDownload);
  }
}

function linkError(status: number) {
  if (status === 402) return "PULE_INSUFFICIENT_CREDITS";
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "PULE_WAV_LINK_REJECTED";
  return "PULE_WAV_LINK_FAILED";
}

function originalUrl(request: Request): string {
  let source = request;
  for (let previous = source.redirectedFrom(); previous; previous = source.redirectedFrom()) source = previous;
  return source.url();
}

function knownMediaHost(hostname: string) {
  return wavMediaHosts.has(hostname) || hostname.endsWith(".storage.googleapis.com");
}

function responsePage(response: Response) {
  try { return response.frame().page(); }
  catch { return undefined; }
}

function inlineWaveUrl(response: Response, popup: Page) {
  const url = mediaUrl(response.url());
  if (!url || !knownMediaHost(url.hostname) || popup.url() !== url.href || ![200, 206].includes(response.status())) return;
  const headers = response.headers();
  const mime = headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
  if (mime && wavMimeTypes.has(mime) && !/attachment/i.test(headers["content-disposition"] ?? "")) return url.href;
}

type InlineWave = {
  href: string;
  error?: string;
  expectedLength?: number;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  pending?: Uint8Array;
};

const inlineBlockBytes = 1024 * 1024;

function inlineWaveDownload(popup: Page, href: string, timeout: number, guard: () => void | Promise<void>): PuleWaveDownload {
  let stream: JSHandle<InlineWave> | undefined;
  let cancelled = false;
  const release = () => {
    const opened = stream;
    stream = undefined;
    if (!opened) return;
    void opened.evaluate(state => { void state.reader?.cancel().catch(() => undefined); })
      .catch(() => undefined).finally(() => opened.dispose().catch(() => undefined));
  };
  const cancel = async () => { cancelled = true; release(); };

  return {
    cancel,
    async saveAs(target) {
      try {
        const opened = await popup.evaluateHandle(async ({ href, timeout, maxSize, sizeError }): Promise<InlineWave> => {
          const unavailable = { href, error: "PULE_WAV_TRANSFER_FAILED" };
          if (window !== window.top || window.location.href !== href) return unavailable;
          const response = await fetch(href, { mode: "same-origin", credentials: "omit", redirect: "error",
            signal: AbortSignal.timeout(timeout) });
          const body = response.body;
          if (response.status !== 200 || response.headers.has("content-range") || !body) return unavailable;
          const length = response.headers.get("content-length");
          const expectedLength = length === null ? undefined : Number(length);
          if (expectedLength !== undefined && (!Number.isSafeInteger(expectedLength) || expectedLength <= 0 || expectedLength > maxSize)) {
            void body.cancel().catch(() => undefined);
            return expectedLength > maxSize ? { href, error: sizeError } : unavailable;
          }
          return { href, expectedLength, reader: body.getReader() };
        }, { href, timeout, maxSize: generatedAudioMaxBytes, sizeError: generatedAudioSizeError })
          .catch(() => { throw Error("PULE_WAV_TRANSFER_FAILED"); });
        stream = opened;
        if (cancelled) throw Error("PULE_WAV_TRANSFER_FAILED");
        const { expectedLength, error } = await opened.evaluate(state => ({ expectedLength: state.expectedLength, error: state.error }));
        if (error) throw Error(error);

        await guard();
        const file = await fs.open(target, "wx");
        let bytes = 0;
        try {
          const limit = expectedLength ?? generatedAudioMaxBytes;
          for (;;) {
            await guard();
            if (cancelled) throw Error("PULE_WAV_TRANSFER_FAILED");
            // One serialized block is in transit at a time. The extra byte detects an overlong body.
            const next = Math.min(inlineBlockBytes, limit - bytes + 1);
            const block = await opened.evaluate(async (state, length) => {
              if (window !== window.top || window.location.href !== state.href || !state.reader) return;
              const buffer = new Uint8Array(length);
              let count = 0;
              while (count < length) {
                if (!state.pending?.byteLength) {
                  const chunk = await state.reader.read();
                  if (chunk.done) break;
                  state.pending = chunk.value;
                }
                const take = Math.min(length - count, state.pending.byteLength);
                buffer.set(state.pending.subarray(0, take), count);
                state.pending = state.pending.subarray(take);
                count += take;
              }
              return buffer.subarray(0, count);
            }, next).catch(() => undefined);
            if (!block || cancelled) throw Error("PULE_WAV_TRANSFER_FAILED");
            if (!block.byteLength) break;
            bytes += block.byteLength;
            if (bytes > generatedAudioMaxBytes) throw Error(generatedAudioSizeError);
            if (bytes > limit) throw Error("PULE_WAV_INCOMPLETE");
            await file.writeFile(block);
          }
          if (!bytes || expectedLength !== undefined && bytes !== expectedLength) throw Error("PULE_WAV_INCOMPLETE");
        } finally {
          await file.close();
        }
      } finally {
        release();
      }
    },
  };
}

/** Watch the official click's link request separately from Chromium's download event. */
export async function receivePuleWave(page: Page, options: {
  songId: string;
  preparedSongId?: string;
  preparedRequest?: Request;
  preparedDownload?: Download;
  requestDownloadFromLink?: boolean;
  deadline: number;
  poll: number;
  click: (remaining: number) => Promise<void>;
  guard: () => void | Promise<void>;
  receiving: () => void | Promise<void>;
  save: (file: PuleWaveDownload) => Promise<void>;
}) {
  const context = page.context();
  const popups = new Set<Page>();
  const downloads: { file: Download; at: number }[] = [];
  const responses: { response: Response; at: number }[] = [];
  const failedMediaGets: Request[] = [];
  let url: string | undefined;
  let inlineRead: { popup: Page; url: string } | undefined;
  let seenLink = false;
  let unboundRequest = false;
  let active = true;
  let receiving = false;
  let failure: string | undefined;
  let directDownloadStarted = false;
  const remainingTime = () => Math.ceil(options.deadline - performance.now());
  const hasBoundMediaDnsFailure = () => !!url && failedMediaGets.some(request => {
    try {
      const tab = request.frame().page();
      const source = originalUrl(request);
      return (source === url && (tab === page || popups.has(tab))) ||
        (tab === inlineRead?.popup && source === inlineRead.url);
    } catch { return false; }
  });
  const markReceiving = async () => {
    if (!receiving) { receiving = true; await options.receiving(); }
  };

  const resolveLink = async (request: Request) => {
    const response = await request.response();
    if (!active) return;
    if (!response || !response.ok()) { failure = linkError(response?.status() ?? 0); return; }
    if (await response.finished()) { if (active) failure = "PULE_WAV_LINK_FAILED"; return; }
    if ((await request.sizes()).responseBodySize > 32_768) { failure = "PULE_WAV_LINK_FAILED"; return; }
    const payload = await response.json();
    if (!active) return;
    if (typeof payload?.code === "number" && (payload.code < 200 || payload.code >= 300)) {
      failure = linkError(payload.code);
      return;
    }
    url = waveResponseUrl(payload)?.href;
    if (!url) failure = "PULE_WAV_LINK_FAILED";
  };
  const onRequest = (request: Request) => {
    if (seenLink || !isWaveLinkRequest(request)) return;
    if (waveLinkSongId(request) !== (options.preparedSongId ?? options.songId)) {
      unboundRequest = true;
      return;
    }
    seenLink = true;
    void resolveLink(request).catch(() => { if (active) failure = "PULE_WAV_LINK_FAILED"; });
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const source = mediaUrl(originalUrl(request));
    if (request.method() !== "GET" || !source) return;
    const tab = responsePage(response);
    if (tab !== page && !request.isNavigationRequest()) return;
    // The first response of a popup can precede its Page-level popup event.
    if (source.href !== url && !knownMediaHost(source.hostname)) return;
    responses.push({ response, at: performance.now() });
    if (responses.length > 24) responses.shift();
  };
  const onRequestFailed = (request: Request) => {
    if (request.method() !== "GET") return;
    const target = mediaUrl(request.url());
    const errorText = request.failure()?.errorText;
    if (!target || !knownMediaHost(target.hostname) || !errorText ||
        browserConnectionFailure(Error(errorText))?.code !== "DNS_FAILED") return;
    failedMediaGets.push(request);
    if (failedMediaGets.length > 24) failedMediaGets.shift();
  };
  const onDownload = (file: Download) => {
    downloads.push({ file, at: performance.now() });
    if (downloads.length > 24) downloads.shift();
  };
  const onPopup = (popup: Page) => {
    popups.add(popup);
    popup.on("download", onDownload);
  };

  page.on("request", onRequest);
  page.on("download", onDownload);
  page.on("popup", onPopup);
  context.on("response", onResponse);
  context.on("requestfailed", onRequestFailed);
  try {
    if (options.preparedDownload) {
      const downloadPage = options.preparedDownload.page();
      if (downloadPage !== page) {
        popups.add(downloadPage);
        downloadPage.on("download", onDownload);
      }
      downloads.push({ file: options.preparedDownload, at: performance.now() });
    }
    if (options.preparedRequest && !options.preparedDownload) onRequest(options.preparedRequest);
    const clickTime = remainingTime();
    if (clickTime <= 0) throw Error("PULE_DOWNLOAD_TIMEOUT");
    if (!options.preparedDownload) await options.click(clickTime);
    while (true) {
      await options.guard();
      if (failure) throw Error(failure === "PULE_WAV_TRANSFER_FAILED" && hasBoundMediaDnsFailure() ? "PULE_WAV_DNS_FAILED" : failure);
      const remaining = remainingTime();
      if (remaining <= 0) {
        if (url) throw Error(hasBoundMediaDnsFailure() ? "PULE_WAV_DNS_FAILED" : "PULE_DOWNLOAD_TIMEOUT");
        if (seenLink) throw Error("PULE_WAV_LINK_TIMEOUT");
        throw Error(unboundRequest ? "PULE_WAV_IDENTITY_UNCONFIRMED" : "PULE_DOWNLOAD_NOT_STARTED");
      }
      const media = url ? responses.find(entry => {
        const tab = responsePage(entry.response);
        return !!tab && (tab === page || popups.has(tab)) && originalUrl(entry.response.request()) === url &&
          (entry.response.ok() || entry.response.status() >= 400);
      }) : undefined;
      if (media && !media.response.ok()) throw Error("PULE_WAV_TRANSFER_FAILED");
      const native = options.preparedDownload ?? downloads.find(({ file, at }) => {
        const primary = file.page() === page;
        const downloadUrl = file.url();
        if (primary && !options.preparedSongId && !seenLink && !unboundRequest) return true;
        if (!url) return false;
        if (downloadUrl === url || downloadUrl === media?.response.url()) return true;
        return primary && media !== undefined && responsePage(media.response) === page && at >= media.at &&
          downloadUrl.startsWith(`blob:${puleOrigin}/`);
      })?.file;
      if (native) { await markReceiving(); await options.save(native); return; }
      if (!directDownloadStarted && options.requestDownloadFromLink && url) {
        const target = mediaUrl(url);
        if (!target || !knownMediaHost(target.hostname)) throw Error("PULE_WAV_LINK_FAILED");
        directDownloadStarted = true;
        await page.evaluate(href => {
          const anchor = document.createElement("a");
          anchor.href = href;
          anchor.download = "";
          anchor.rel = "noopener";
          anchor.style.display = "none";
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
        }, target.href);
      }
      if (media) {
        await markReceiving();
        const popup = responsePage(media.response);
        const source = !inlineRead && popup && popups.has(popup) ? inlineWaveUrl(media.response, popup) : undefined;
        if (source && popup) {
          inlineRead = { popup, url: source };
          try {
            await options.save(inlineWaveDownload(popup, source, remaining, options.guard));
          } catch (error) {
            if (error instanceof Error && error.message === "PULE_WAV_TRANSFER_FAILED" && hasBoundMediaDnsFailure())
              throw Error("PULE_WAV_DNS_FAILED");
            throw error;
          }
          return;
        }
      }
      await page.waitForTimeout(Math.min(options.poll, remaining));
    }
  } finally {
    active = false;
    page.off("request", onRequest);
    page.off("download", onDownload);
    page.off("popup", onPopup);
    context.off("response", onResponse);
    context.off("requestfailed", onRequestFailed);
    await Promise.allSettled(Array.from(popups, popup => {
      popup.off("download", onDownload);
      return popup.close();
    }));
  }
}
