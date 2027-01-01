import path from 'node:path';
import type {BrowserContext, Page, Locator} from 'playwright-core';
import {fanqieOrigin,fanqieRoles,type FanqieInput} from '../../shared/fanqie';
import {openBackgroundOfficialPage} from '../background-page';
import {navigatePlatformPage} from '../browser-navigation';
import {traceBrowserOperation} from '../browser-step-log';
import {readFanqieAccountUid} from './identity';
import {fanqieHomeUrl} from './directory-page';
import {chooseFanqieFile, fanqieFileControl} from './form';
import {readFanqieVisibleForm, selectFanqieCredit, confirmFanqieFirstStep, assertFanqieFirstStepReadback, fanqieTransferVerified, type FanqieExpectedForm} from './first-step';
import type {FanqieDirectoryTracePort} from './directory-trace';

/** Translate the calibrated locator surface to Playwright's native timeout spelling. */
function locatorAdapter(locator: Locator): any {
  return new Proxy(locator, {get(target, property) {
    if (property === 'waitFor') return ({timeoutMs, ...options}: any) => target.waitFor({...options, timeout: timeoutMs});
    if (property === 'filter') return (options: any) => locatorAdapter(target.filter({...options,
      ...(options.has ? {has:options.has.__nativeLocator ?? options.has} : {}),
      ...(options.hasNot ? {hasNot:options.hasNot.__nativeLocator ?? options.hasNot} : {})}));
    if (['locator','getByRole','getByText'].includes(String(property)))
      return (...args: any[]) => locatorAdapter((target as any)[property](...args.map(a => a?.__nativeLocator ?? a)));
    if (property === '__nativeLocator') return target;
    const value = (target as any)[property]; return typeof value === 'function' ? value.bind(target) : value;
  }});
}
export function nativeFanqiePage(page: Page): any {
  return {url: async () => page.url(),
    readSongCount: () => page.locator('label[for]').evaluateAll(labels => labels.filter(label => /^songs_\d+_name_input$/.test(label.getAttribute('for') ?? '')).length),
    playwright: {
    domSnapshot: () => page.locator('body').ariaSnapshot(),
    locator: (selector: string) => locatorAdapter(page.locator(selector)),
    getByRole: (role: any, options: any) => locatorAdapter(page.getByRole(role, options)),
    getByText: (text: string, options: any) => locatorAdapter(page.getByText(text, options)),
    waitForEvent: (event: 'filechooser', options: {timeoutMs: number}) => page.waitForEvent(event, {timeout: options.timeoutMs}),
  }};
}
const sizeText = (bytes: number) => {
  if(bytes>=1024*1024)return (bytes/1024/1024).toFixed(1)+'MB';
  if(bytes>=1024)return (bytes/1024).toFixed(1)+'KB';
  return bytes.toFixed(1)+'B';
};
const coverCropWaitTimeoutMs = 60_000;
export function expectedFanqieForm(input: FanqieInput): FanqieExpectedForm {
  const lyrics=input.assets.lyrics;
  const audioFileName = path.basename(input.assets.audio.file);
  return {title: input.title, authors: input.authors, ai: input.ai, musicType: input.musicType,
    // The uploaded attachment name must be derived from the verified local asset, never the editable work title.
    audio: {displayName: path.parse(audioFileName).name, format: path.extname(audioFileName).toLowerCase() === '.wav' ? 'WAV' : 'MP3', displaySize: sizeText(input.assets.audio.bytes), bytes: input.assets.audio.bytes},
    ...(lyrics?{lyrics:{fileName:path.basename(lyrics.file),displaySize:sizeText(lyrics.bytes),bytes:lyrics.bytes}}:{})};
}
export async function executeFanqieNativeUpload(context: BrowserContext, input: FanqieInput,
  callbacks: {guard: () => void; intent: (step: string) => Promise<void>; progress: (step: string) => void; diagnostic?:(value:unknown)=>void;
    trace?:FanqieDirectoryTracePort}) {
  const page = await context.newPage(), adapter = nativeFanqiePage(page);
  const formUrl = 'https://www.novelfm.com/creator/music/finished/ugc/uploadProduct';
  const assertScope = async () => {
    callbacks.guard();
    if (page.isClosed() || page.url() !== formUrl) throw Error('FANQIE_PAGE_SCOPE_CHANGED');
  };
  let accountProbe: Page | undefined;
  let checkingAccount = false;
  const account = async () => {
    checkingAccount = true;
    const read = async () => {
      callbacks.guard();
      const probe = accountProbe ??= await openBackgroundOfficialPage(page);
      await probe.goto('https://www.novelfm.com/creator/music/account/profile', {waitUntil:'commit', timeout:20000});
      return readFanqieAccountUid(nativeFanqiePage(probe));
    };
    const current = await read().catch(async error => {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      // Only repeat this read-only account check, before dispatching the pending action.
      await accountProbe?.close().catch(() => {});
      accountProbe = undefined;
      return read();
    });
    callbacks.guard();
    if (current.accountId !== input.scope.accountId) throw Error('FANQIE_CATALOG_SCOPE_CHANGED');
    checkingAccount = false;
  };
  let checkpoint='browser:home';
  const intent = async (step: string) => {checkpoint=step; await account(); await callbacks.intent(step); callbacks.guard();};
  const expected = {...expectedFanqieForm(input), omitLyricist: !input.assets.lyrics};
  // Keep this page on success or failure so the user can inspect the exact upload/contract boundary.
  try {
  await account(); callbacks.progress('正在打开新作品表单');
  await navigatePlatformPage(page,fanqieHomeUrl,20_000,{platform:'FANQIE',origin:fanqieOrigin,guard:callbacks.guard});
  await intent('open-release');
  callbacks.diagnostic?.({stage:'home-release',controls:await page.getByText('发布作品',{exact:true}).evaluateAll(elements=>elements.map(element=>({tag:element.tagName,role:element.getAttribute('role'),className:element.getAttribute('class'),visible:!!(element as HTMLElement).offsetWidth&&!!(element as HTMLElement).offsetHeight,ancestors:[element.parentElement,element.parentElement?.parentElement].filter(Boolean).map(parent=>({tag:parent!.tagName,role:parent!.getAttribute('role'),className:parent!.getAttribute('class')}))})))});
  const release=page.locator('.sidebar-menu .publish-works .publish-works__title').filter({hasText:/^发布作品$/});
  await traceBrowserOperation('wait','fanqie-release-ready','publish-works-entry',15000,
    ()=>release.waitFor({state:'visible',timeout:15000}));
  if(await release.count()!==1)throw Error('FANQIE_RELEASE_ENTRY_AMBIGUOUS');
  await traceBrowserOperation('click','fanqie-open-release','publish-works-entry',30000,()=>release.click());
  await intent('open-finished-release');
  await traceBrowserOperation('click','fanqie-open-finished-release','finished-release-button',30000,
    ()=>page.locator('.release-info-container').filter({hasText:'成品发行'}).getByRole('button', {name:'发布作品', exact:true}).click());
  await intent('add-song'); await traceBrowserOperation('click','fanqie-add-song','add-song-button',30000,
    ()=>page.getByText('点击添加歌曲', {exact:true}).click());
  await assertScope();
  const before = await readFanqieVisibleForm(adapter);
  if (before.title || Object.values(before.authors).some(v => v.length) || before.coverPreview.length || /上传完成/.test(before.audioText + before.lyricsText))
    throw Error('FANQIE_EXISTING_FORM_REQUIRES_RECONCILIATION');
  if (before.musicType !== '原创' || input.musicType !== 'original') throw Error('FANQIE_MUSIC_TYPE_UNSUPPORTED');
  await intent('fill-title'); await traceBrowserOperation('fill','fanqie-fill-title','song-title-input',30000,
    ()=>page.getByRole('textbox', {name:'作品名称', exact:true}).fill(input.title));
  if (before.ai !== (input.ai ? '是' : '否')) {
    const ai = page.locator('.arco-form-item').filter({has:page.locator('label[for="songs_0_ai_usage_type_input"]')});
    await intent('declare-ai'); await traceBrowserOperation('click','fanqie-declare-ai','ai-declaration-option',30000,
      ()=>ai.getByText(input.ai ? '是' : '否', {exact:true}).click());
  }
  for (const role of ['lyricist','composer','singer'] as const) {
    if (role === 'lyricist' && expected.omitLyricist) continue;
    callbacks.progress('正在填写署名');
    await selectFanqieCredit(adapter, role, input.authors[role], intent, assertScope);
  }
  const waitReadback = async (
    role: 'audio' | 'lyrics' | 'cover',
    test: (state: Awaited<ReturnType<typeof readFanqieVisibleForm>>) => boolean,
  ) => {
    const end = Date.now() + 120000;
    let state: Awaited<ReturnType<typeof readFanqieVisibleForm>> | undefined;
    while (Date.now() < end) {
      await assertScope();
      if (role === 'cover' && await page.locator('#songs_0_coverImage .upload-img-item-mask').getByText('上传失败', {exact:true}).count())
        throw Error('FANQIE_COVER_UPLOAD_FAILED');
      state = await readFanqieVisibleForm(adapter);
      if (test(state)) return state;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    callbacks.diagnostic?.({stage:'material-readback', role,
      acknowledgement: role === 'cover' ? state?.coverPreview :
        (role === 'audio' ? state?.audioText : state?.lyricsText)?.trim().slice(0, 240)});
    throw Error('FANQIE_UPLOAD_READBACK_TIMEOUT');
  };
  for (const role of fanqieRoles(!!input.assets.lyrics)) {
    callbacks.progress({audio:'正在上传音频',lyrics:'正在上传歌词',cover:'正在上传封面'}[role]);
    const asset=input.assets[role];
    if(!asset)throw Error('FANQIE_ASSET_INVALID');
    if (role === 'cover') {
      let retries=0;
      let retryAfterCropTimeout=false;
      let control=await fanqieFileControl(adapter, role);
      for (;;) {
        try {
          await intent(retries ? `upload:cover:retry:${retries}` : 'upload:cover');
          await assertScope();
          if (retries) {
            const failed=page.locator('#songs_0_coverImage .upload-img-item-mask').getByText('上传失败',{exact:true});
            if(retryAfterCropTimeout&&await failed.count()===0) control=await fanqieFileControl(adapter,role);
            else {
              if (await failed.count()!==1) throw Error('FANQIE_COVER_RETRY_CONTROL_UNVERIFIED');
              await failed.hover();
              control=adapter.playwright.locator('#songs_0_coverImage .upload-img-item-btns-replace-text').getByText('重新上传',{exact:true});
              if (await control.count()!==1||!await control.isVisible()) throw Error('FANQIE_COVER_RETRY_CONTROL_UNVERIFIED');
            }
            retryAfterCropTimeout=false;
          }
          await chooseFanqieFile(adapter, control, asset, assertScope);
          const crop=page.getByRole('dialog',{name:'裁剪图片 (1/1)',exact:true});
          const failed=page.locator('#songs_0_coverImage .upload-img-item-mask').getByText('上传失败',{exact:true});
          try { await traceBrowserOperation('wait','fanqie-cover-crop-ready','cover-crop-or-failure',coverCropWaitTimeoutMs,
            ()=>crop.or(failed).first().waitFor({state:'visible',timeout:coverCropWaitTimeoutMs})); }
          catch(error) {
            if(error instanceof Error&&error.name==='TimeoutError')throw Error('FANQIE_COVER_CROP_TIMEOUT',{cause:error});
            throw error;
          }
          if (await failed.count()) throw Error('FANQIE_COVER_UPLOAD_FAILED');
          await intent('confirm-square-crop'); await assertScope();
          const confirm=crop.getByRole('button',{name:'确定',exact:true});
          try {
            await traceBrowserOperation('wait','fanqie-cover-confirm-ready','cover-crop-confirm',coverCropWaitTimeoutMs,
              ()=>confirm.waitFor({state:'visible',timeout:coverCropWaitTimeoutMs}));
            await traceBrowserOperation('click','fanqie-confirm-cover-crop','cover-crop-confirm',coverCropWaitTimeoutMs,
              ()=>confirm.click({timeout:coverCropWaitTimeoutMs}));
            await traceBrowserOperation('wait','fanqie-cover-crop-closed','cover-crop-dialog',coverCropWaitTimeoutMs,
              ()=>crop.waitFor({state:'hidden',timeout:coverCropWaitTimeoutMs}));
          } catch(error) {
            if(error instanceof Error&&error.name==='TimeoutError')throw Error('FANQIE_COVER_CROP_TIMEOUT',{cause:error});
            throw error;
          }
          await traceBrowserOperation('wait','fanqie-cover-upload-readback','cover-upload-result',120000,
            ()=>waitReadback(role, s => s.coverPreview.length === 1 && s.coverPreview[0].complete && s.coverPreview[0].width > 0 && s.coverPreview[0].width === s.coverPreview[0].height));
          break;
        } catch(error) {
          if (!(error instanceof Error)||!['FANQIE_COVER_UPLOAD_FAILED','FANQIE_COVER_CROP_TIMEOUT'].includes(error.message)) throw error;
          if (retries>=3) throw Error('FANQIE_COVER_UPLOAD_RETRIES_EXHAUSTED',{cause:error});
          retries++;
          if(error.message==='FANQIE_COVER_CROP_TIMEOUT') {
            retryAfterCropTimeout=true;
            const crop=page.getByRole('dialog',{name:'裁剪图片 (1/1)',exact:true});
            if(await crop.count()===1) {
              const close=crop.locator('.arco-modal-close-icon, .arco-modal-close');
              if(await close.count()!==1)throw Error('FANQIE_COVER_CROP_CLOSE_UNVERIFIED');
              await intent(`close-cover-crop:retry:${retries}`); await assertScope();
              await traceBrowserOperation('click','fanqie-close-cover-crop','cover-crop-close',coverCropWaitTimeoutMs,
                ()=>close.click({timeout:coverCropWaitTimeoutMs}));
              await traceBrowserOperation('wait','fanqie-cover-crop-closed','cover-crop-dialog',coverCropWaitTimeoutMs,
                ()=>crop.waitFor({state:'hidden',timeout:coverCropWaitTimeoutMs}));
            }
          }
        }
      }
    } else {
      await intent('upload:'+role); await assertScope();
      await chooseFanqieFile(adapter, await fanqieFileControl(adapter, role),asset,assertScope);
      if (role === 'audio') await traceBrowserOperation('wait','fanqie-audio-upload-readback','audio-upload-result',120000,
        ()=>waitReadback(role, s => fanqieTransferVerified(s.audioText, expected.audio)));
      else await traceBrowserOperation('wait','fanqie-lyrics-upload-readback','lyrics-upload-result',120000,
        ()=>waitReadback(role, s => fanqieTransferVerified(s.lyricsText, expected.lyrics!)));
    }
  }
  assertFanqieFirstStepReadback(await readFanqieVisibleForm(adapter), expected);
  callbacks.progress('正在确认上传结果');
  const uploaded=await confirmFanqieFirstStep(adapter, expected, intent, assertScope);
  return {...uploaded,uploadPage:page,closeUploadPage:async()=>{
    if(!page.isClosed()&&page.url()===formUrl&&await page.getByRole('heading',{name:'选择签约模式',exact:true}).isVisible())
      await page.close();
  }};
  } catch(error) {
    // The detached identity probe may be the only tab that has finished navigating.
    const probe = checkingAccount && accountProbe && !accountProbe.isClosed() ? accountProbe : undefined;
    const failedStep = probe && checkpoint === 'browser:home' ? 'catalog:account' : checkpoint;
    await Promise.resolve(callbacks.trace?.trace(failedStep,'error',probe ?? page,undefined,error))
      .catch(()=>{});
    throw error;
  } finally {
    await accountProbe?.close().catch(() => {});
  }
}
