import {setTimeout as delay} from 'node:timers/promises';
import type {Locator, Page, Request, Response} from 'playwright-core';
import {z} from 'zod';
import {fanqieOrigin} from '../../shared/fanqie';
import {fanqieCatalogPath, FanqieCatalogRowError, type FanqieCatalogRow} from '../../shared/fanqie-catalog';
import {isOfficialSignInRoute} from '../browser-accounts';
import {navigatePlatformPage} from '../browser-navigation';
import {traceBrowserOperation} from '../browser-step-log';
import type {FanqieCatalogSession} from './catalog-session';
import {readFanqieCatalogWork} from './catalog';
import {fanqieHomeUrl} from './directory-page';
import type {FanqieDirectoryTracePort} from './directory-trace';

const catalogUrl = fanqieOrigin + fanqieCatalogPath;
const listPath = '/api/author/book/music/ugc_product_list/v0/';
const maxResults = 100;
const timeout = 18_000;
const headerNames = ['作品信息', '作品状态', '创建时间', '上架时间', '操作'];
const idSchema = z.string().regex(/^[1-9]\d{4,24}$/u);
const countSchema = z.union([z.number(), z.string().regex(/^\d+$/u).transform(Number)])
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER));
const resultSchema = z.object({code: z.literal(0), data: z.object({total_count: countSchema,
  music_ugc_product_list: z.array(z.object({product_id: idSchema, name: z.string().trim().min(1)})).nullish()})});

export interface FanqieWorkIdPage {
  accountKey: string;
  search(title: string): Promise<FanqieCatalogRow[]>;
  verify(): Promise<void>;
}

type Options = {check: () => void; expectedAccountKey?: string; trace?: FanqieDirectoryTracePort};
const searchUnverified = () => Error('FANQIE_WORK_ID_SEARCH_UNVERIFIED');

function statusForResponse(status: number) {
  if (status === 401) throw Error('FANQIE_LOGIN_REQUIRED');
  if (status === 429 || status === 403) throw Error('FANQIE_WORK_ID_RATE_LIMITED');
  if (status < 200 || status >= 300) throw Error('FANQIE_WORK_ID_SEARCH_FAILED');
}

async function checkLogin(page: Page) {
  if (page.isClosed()) throw Error('FANQIE_BROWSER_PAGE_CLOSED');
  if (isOfficialSignInRoute(page.url(), fanqieOrigin) || (page.url().startsWith(fanqieOrigin + '/') &&
    await page.getByPlaceholder('请输入验证码', {exact: true}).filter({visible: true}).count() &&
    await page.getByPlaceholder('请输入手机号', {exact: true}).filter({visible: true}).count())) throw Error('FANQIE_LOGIN_REQUIRED');
}

function checkCatalogScope(page: Page) {
  if (page.isClosed()) throw Error('FANQIE_BROWSER_PAGE_CLOSED');
  if (isOfficialSignInRoute(page.url(), fanqieOrigin)) throw Error('FANQIE_LOGIN_REQUIRED');
  if (page.url() !== catalogUrl) throw Error('FANQIE_PAGE_SCOPE_CHANGED');
}

async function until<T>(read: () => Promise<T | undefined>, guard: () => void, budget: number) {
  const deadline = performance.now() + budget;
  do {
    guard();
    const value = await read();
    guard();
    if (value !== undefined) return value;
    await delay(100);
  } while (performance.now() < deadline);
}

async function visible(locator: Locator, guard: () => void, error: string) {
  const found = await until(async () => await locator.count() === 1 ? locator : undefined, guard, timeout);
  if (!found) throw Error(error);
  return found;
}

function requestPageSize(request: Request, title: string, index: number) {
  const url = new URL(request.url());
  if (request.method() !== 'GET' || url.origin !== fanqieOrigin || url.pathname !== listPath ||
    url.searchParams.get('name') !== title || url.searchParams.get('page_index') !== String(index)) return;
  const count = url.searchParams.get('page_count') ?? '';
  if (!/^(?:[1-9]\d?|100)$/u.test(count)) return;
  return Number(count);
}

// Listen to requests caused by the UI action. A response from an earlier UI state is never evidence.
async function readSearchResponse(page: Page, title: string, index: number, guard: () => void,
  change: () => Promise<void>, submit?: () => Promise<void>) {
  const requested = new Map<Request, number>();
  let response: Response | undefined;
  const onRequest = (request: Request) => {
    const size = requestPageSize(request, title, index);
    if (size === undefined || request.serviceWorker()) return;
    try { if (request.frame() === page.mainFrame()) requested.set(request, size); }
    catch { /* A request without a frame cannot prove the lookup page owns it. */ }
  };
  const onResponse = (result: Response) => { if (requested.has(result.request())) response = result; };
  page.on('request', onRequest);
  page.on('response', onResponse);
  try {
    guard();
    await change();
    if (submit && !await until(async () => requested.size ? true : undefined, guard, 1800)) await submit();
    const current = await until(async () => {
      await checkLogin(page);
      return response;
    }, guard, timeout);
    if (!current) throw Error('FANQIE_WORK_ID_SEARCH_TIMEOUT');
    statusForResponse(current.status());
    const size = requested.get(current.request())!;
    let body: {text?: string} | undefined;
    void current.text().then(text => {body = {text};}, () => {body = {};});
    const bytes = await until(async () => body, guard, timeout);
    if (!bytes) throw Error('FANQIE_WORK_ID_SEARCH_TIMEOUT');
    if (bytes.text === undefined) throw Error('FANQIE_WORK_ID_SEARCH_FAILED');
    let decoded: unknown;
    try {
      decoded = JSON.parse(bytes.text, (field, value: unknown, context?: {source: string}) =>
        field === 'product_id' && typeof value === 'number' ? context?.source ?? '' : value);
    } catch { throw searchUnverified(); }
    guard();
    if (typeof decoded === 'object' && decoded !== null && 'code' in decoded && decoded.code === -2) throw Error('FANQIE_LOGIN_REQUIRED');
    const result = resultSchema.safeParse(decoded);
    if (!result.success) throw searchUnverified();
    const {total_count: total, music_ugc_product_list: products} = result.data.data;
    const entries = products ?? [];
    if (total > maxResults) throw Error('FANQIE_WORK_ID_SEARCH_TOO_BROAD');
    if (entries.length !== Math.min(size, total - index * size)) throw searchUnverified();
    return {total, size, entries};
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
  }
}

async function searchCatalog(page: Page, title: string, guard: () => void) {
  const scope = () => {guard(); checkCatalogScope(page);};
  const panel = page.getByRole('tabpanel').filter({visible: true});
  const allTab = page.getByRole('tab', {name: /^全部(?:[·・]\d+)?$/u}).filter({visible: true});
  const search = page.getByPlaceholder('请输入作品名称', {exact: true}).filter({visible: true});
  const next = panel.locator('.arco-table-pagination').getByRole('listitem', {name: '下一页', exact: true})
    .and(panel.locator('.arco-pagination-item-next:not(.arco-pagination-item-disabled)')).filter({visible: true});
  const domRows = panel.locator('.arco-table-body tbody tr').filter({visible: true});
  const verifyFilter = async () => {
    scope();
    if (await allTab.count() !== 1 || await allTab.getAttribute('aria-selected') !== 'true' ||
      await search.count() !== 1 || await search.inputValue() !== title) throw searchUnverified();
    scope();
  };
  await visible(search, scope, 'FANQIE_CATALOG_LAYOUT_CHANGED');
  if (await allTab.count() !== 1 || await allTab.getAttribute('aria-selected') !== 'true') throw Error('FANQIE_CATALOG_LAYOUT_CHANGED');
  const first = await readSearchResponse(page, title, 0, scope, async () => {
    if (await search.inputValue() === title) await traceBrowserOperation('fill','fanqie-clear-work-search','work-search-input',30000,
      ()=>search.fill(''));
    scope();
    await traceBrowserOperation('fill','fanqie-fill-work-search','work-search-input',30000,
      ()=>search.fill(title));
  }, () => search.press('Enter'));
  const rows: FanqieCatalogRow[] = [], seen = new Set<string>();
  for (let index = 0; index === 0 || seen.size < first.total; index++) {
    const result = index === 0 ? first : await readSearchResponse(page, title, index, scope, async () => {
      await verifyFilter();
      await traceBrowserOperation('click','fanqie-work-search-next','catalog-next-page',30000,async()=>
        (await visible(next, scope, 'FANQIE_WORK_ID_SEARCH_UNVERIFIED')).click());
    });
    if (first.total !== result.total || first.size !== result.size) throw searchUnverified();
    const dom = await until(async () => {
      await verifyFilter();
      const headers = await panel.locator('.arco-table-header').getByRole('columnheader').allInnerTexts();
      if (headers.map(name => name.trim()).join('|') !== headerNames.join('|')) return;
      if (await domRows.count() !== result.entries.length) return;
      const current: FanqieCatalogRow[] = [];
      for (const [i, entry] of result.entries.entries()) {
        const row = domRows.nth(i);
        try {
          const cells = row.getByRole('cell');
          if (await cells.count() !== headerNames.length) return;
          const work = await readFanqieCatalogWork(row);
          if (work.id !== entry.product_id || work.title !== entry.name) return;
          current.push({...work, createdAtText: (await cells.nth(2).innerText()).trim(), publishedAtText: (await cells.nth(3).innerText()).trim()});
        } catch (error) {
          if (error instanceof FanqieCatalogRowError || error instanceof Error && error.name === 'TimeoutError') return;
          throw error;
        }
      }
      await verifyFilter();
      return current;
    }, scope, timeout);
    if (!dom) throw searchUnverified();
    for (const work of dom) {
      if (seen.has(work.id)) throw searchUnverified();
      seen.add(work.id);
      if (work.title.normalize('NFKC') === title.normalize('NFKC')) rows.push(work);
    }
  }
  return rows;
}

export async function openFanqieWorkIdLogin(session: FanqieCatalogSession) {
  await session.openWorkIdLogin();
}

export async function withFanqieWorkIdPage<T>(session: FanqieCatalogSession, options: Options,
  action: (page: FanqieWorkIdPage) => Promise<T>): Promise<T> {
  const {check, trace, expectedAccountKey} = options;
  let startup: Page | undefined;
  check();
  await session.ensureOpen(undefined, page => { startup = page; }, true);
  return session.run(async (context, sessionGuard) => {
    const guard = () => {check(); sessionGuard();};
    guard();
    const page = startup && !startup.isClosed() && context.pages().includes(startup) ? startup : await context.newPage();
    page.setDefaultTimeout(3500);
    const unwatch = trace?.watch(page);
    let step = 'work-id:open-catalog';
    try {
      if (page !== startup) {
        const response = await navigatePlatformPage(page, fanqieHomeUrl, timeout, {platform: 'FANQIE', origin: fanqieOrigin, guard});
        if (response) statusForResponse(response.status());
      }
      const home = () => {guard(); if (page.url() !== fanqieHomeUrl) throw Error('FANQIE_PAGE_SCOPE_CHANGED');};
      const works = page.getByText('作品管理', {exact: true}).filter({visible: true});
      const release = page.locator(`a[href="${fanqieCatalogPath}"]`).filter({hasText: /^成品发行$/u, visible: true});
      await checkLogin(page);
      await trace?.trace(step, 'begin', page);
      await until(async () => {
        await checkLogin(page);
        home();
        return await release.count() === 1 || await works.count() === 1 ? true : undefined;
      }, guard, timeout).then(ready => { if (!ready) throw Error('FANQIE_CATALOG_LAYOUT_CHANGED'); });
      if (!await release.count()) await traceBrowserOperation('click','fanqie-expand-works','works-menu',30000,
        ()=>works.click());
      await traceBrowserOperation('click','fanqie-open-catalog','finished-release-entry',30000,async()=>
        (await visible(release, home, 'FANQIE_CATALOG_LAYOUT_CHANGED')).click());
      const arrived = await until(async () => {
        await checkLogin(page);
        return page.url() === catalogUrl ? true : undefined;
      }, guard, timeout);
      if (!arrived) throw Error('FANQIE_PAGE_SCOPE_CHANGED');
      const accountKey = await session.verifyWorkIdPageAccount(page, guard, expectedAccountKey);
      await trace?.trace(step, 'ok', page);
      const verify = async () => {
        step = 'work-id:verify-account';
        await checkLogin(page);
        checkCatalogScope(page);
        await session.verifyWorkIdPageAccount(page, guard, accountKey);
        checkCatalogScope(page);
      };
      const search = async (title: string) => {
        step = 'work-id:search';
        await checkLogin(page);
        await trace?.trace(step, 'begin', page, undefined, undefined, {songTitle: title});
        try {
          const rows = await searchCatalog(page, title, guard);
          await trace?.trace(step, 'ok', page, undefined, undefined, {songTitle: title});
          return rows;
        } catch (error) {
          await trace?.trace(step, 'error', error instanceof Error && error.message === 'FANQIE_LOGIN_REQUIRED' ? undefined : page, undefined, error, {songTitle: title});
          throw error;
        }
      };
      return await action({accountKey, search, verify});
    } catch (error) {
      if (step !== 'work-id:search')
        await trace?.trace(step, 'error', error instanceof Error && error.message === 'FANQIE_LOGIN_REQUIRED' ? undefined : page, undefined, error);
      throw error;
    } finally {
      unwatch?.();
      await session.closeWorkIdPage(page, page === startup).catch(() => {});
    }
  }, {independentDirectory: true});
}
