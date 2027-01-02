import path from "node:path";
import { type AlbumControls, exact, normalize } from "./album-controls";
import { assertNeteaseTracks } from "./album-materials";
import type { NeteaseTrack } from "./album-songs";

const retryLimit = 3;
const headerSelector = '[class*="barCtn--"]:visible';
export const audioName = '[class*="barMusicName--"]';

export function trackHeader(ui: AlbumControls, track: NeteaseTrack) {
  const names = ui.main.locator(audioName);
  return names.filter({ hasText: exact(track.title) }).or(names.filter({ hasText: exact(path.basename(track.path)) }));
}

// Budget belongs to a batch track, never to its DOM position or a particular render.
export function audioRecovery(ui: AlbumControls, tracks: NeteaseTrack[], progress: (step: string) => void,
  checkScope?: () => Promise<void>) {
  const attempts = new Map<NeteaseTrack, { count:number; next:number }>();
  const marker = ui.page.locator('span:visible:not([class*="barMusicName--"], [class*="barMusicName--"] *)')
    .filter({ hasText:/^\s*文件传输出错\s*$/u });
  const errors = ui.main.locator(headerSelector).filter({has:marker});

  async function retry(track: NeteaseTrack, position: number) {
    const prefix = "第" + position + "首歌曲";
    const previous = attempts.get(track);
    if (previous && Date.now() < previous.next) return;
    const name = trackHeader(ui, track);
    const row = name.locator('xpath=ancestor::*[contains(@class,"barCtn--")][1]');
    if (await name.count() !== 1 || await row.count() !== 1 || await row.locator(audioName).count() !== 1)
      throw Error(prefix + "上传行不唯一，已停止替换。");
    const failedRow = row.filter({has:marker});
    if (!await failedRow.count()) return;
    // A stale error may remain next to the progress indicator for the new transfer.
    if (await failedRow.getByText(/正在上传|上传中|排队中|正在传输|传输中/u).filter({visible:true}).count() ||
      await failedRow.locator('[aria-busy=true]:visible, .ant-progress-status-active:visible, ' +
        '[role=progressbar]:visible:not([aria-valuenow="100"])').count()) return;
    if (previous && previous.count >= retryLimit)
      throw Error(prefix + "文件传输出错，已重试3次，已暂停本批，请核对官网。");

    const replace = failedRow.locator('[class*="barOps--"] div').filter({
      has: ui.page.getByRole("button", { name: "替换", exact: true }),
    });
    const control = replace.locator('input[type=file][accept*="audio"]:not([multiple])');
    const reason = prefix + "文件传输出错，无法确认原行替换入口，已暂停本批。";
    if (await control.count() !== 1) throw Error(reason);
    if (!await control.isEnabled({timeout:1000})) return;
    await checkScope?.();
    if (track.stamp) await assertNeteaseTracks([{...track, stamp:track.stamp}]);
    ui.guard();
    if (!await failedRow.count()) return;
    const count = (previous?.count ?? 0) + 1;
    progress(prefix + "文件传输出错，正在重试（" + count + "/" + retryLimit + "）");
    // Bind the picker to the still-failed header even if React reorders the list.
    await ui.upload(control, track.path, reason, { reselect: true });
    // Old error text sometimes survives the change event. Do not send again on every poll.
    attempts.set(track, {count, next:Date.now() + 1000 * 2 ** (count - 1)});
  }

  // Sweep all affected headers together so one slow transfer cannot starve the other failures.
  return async function repair() {
    if (!await errors.count()) return true;
    const titles = (await errors.locator(audioName).allTextContents()).map(normalize);
    if (!titles.length || await ui.main.locator(audioName).count() !== tracks.length)
      throw Error("文件传输出错，上传列表已变化，请核对本批歌曲。");
    for (const title of new Set(titles)) {
      ui.guard();
      const matches = tracks.filter(track => normalize(track.title) === title || normalize(path.basename(track.path)) === title);
      if (matches.length !== 1) throw Error("文件传输出错，无法唯一匹配本地原曲，请核对官网。");
      await retry(matches[0], tracks.indexOf(matches[0]) + 1);
    }
    return false;
  };
}
