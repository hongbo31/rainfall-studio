import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {launchHeadlessChromium} from '../scripts/lib/headless-chromium.mjs';
import {createRequire} from 'node:module';

const {outputFiles} = await build({
  stdin: {contents: `export {FanqieCatalogSession} from './src/main/fanqie/catalog-session';
    export {withFanqieWorkIdPage, openFanqieWorkIdLogin} from './src/main/fanqie/work-id-page';`,
  resolveDir: path.resolve(import.meta.dirname, '..')}, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
});
const bundled = {exports: {}};
new Function('require', 'module', outputFiles[0].text)(createRequire(import.meta.url), bundled);
const {FanqieCatalogSession, withFanqieWorkIdPage, openFanqieWorkIdLogin} = bundled.exports;
const origin = 'https://www.novelfm.com';
const catalog = '/creator/music/finished/ugc';
const list = '/api/author/book/music/ugc_product_list/v0/';
const profile = '/creator/music/account/profile';
const home = '/creator/music/home';
const upload = catalog + '/uploadProduct';
const ids = ['7715212457572076569', '7715212457572076570'];
const key = uid => createHash('sha256').update('fanqie:' + uid).digest('hex');

async function fixture(t, {login = false, rateLimited = false, mode = 'background', onRequest} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-work-id-page-'));
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({serviceWorkers: 'block'});
  let uid = '12345678';
  const requests = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const contentType = 'text/html; charset=utf-8';
    function render(body) { return route.fulfill({contentType, body}); }
    if (url.pathname === upload) return render('未提交的上传页');
    if (url.pathname === home) return render(login ? `<input placeholder="请输入手机号"><input placeholder="请输入验证码"><button>登录/注册</button>` :
      `<button onclick="document.querySelector('a').hidden=false">作品管理</button><a href="${catalog}" hidden>成品发行</a>`);
    if (url.pathname === profile) return render(`<div class="profile-desc"><span>UID</span> ${uid}</div>`);
    if (url.pathname === list) {
      requests.push(url.searchParams.get('name'));
      onRequest?.();
      if (rateLimited) return route.fulfill({status: 429});
      const name = url.searchParams.get('name');
      const page = Number(url.searchParams.get('page_index'));
      const records = name === '酸梅' ? [{product_id: ids[page], name}] : [];
      // A response may encode the ID as a raw integer while the renderer shows the full string.
      const data = JSON.stringify({code: 0, data: {total_count: name === '酸梅' ? 2 : 0, music_ugc_product_list: records}});
      return route.fulfill({contentType: 'application/json', body: data.replace(/"(77\d{17})"/gu, '$1')});
    }
    if (url.pathname !== catalog) return route.abort();
    return render(`<div role="tab" aria-selected="true">全部·29336</div><input placeholder="请输入作品名称">
      <div role="tabpanel"><div class="arco-table-header"><table><thead><tr>${['作品信息','作品状态','创建时间','上架时间','操作'].map(h=>'<th>'+h+'</th>').join('')}</tr></thead></table></div>
      <div class="arco-table-body"><table><tbody></tbody></table></div><ul class="arco-table-pagination"><li aria-label="下一页" class="arco-pagination-item-next" hidden>下一页</li></ul></div>
      <script>
        const field = document.querySelector('input'), ids = ${JSON.stringify(ids)};
        const row = (id, title) => '<tr><td><div class="task-title-content-main"><span class="music-ellipsis-text">'+title+'</span></div><div class="task-title-content-desc"><span class="music-ellipsis-text">作品ID：'+id+'</span><span class="music-ellipsis-text music-ellipsis-holder" style="display:none">作品ID：999999</span></div></td><td>审核中</td><td>2026-12-04 06:44</td><td>-</td><td></td></tr>';
        const body=document.querySelector('tbody'), next=document.querySelector('li');
        body.innerHTML = row(ids[1], '旧列表');
        async function search(page) {
          const name=field.value;
          const query=new URLSearchParams({name,page_index:page,page_count:1});
          const response=await fetch('${list}?'+query);
          if(!response.ok)return;
          await response.json();
          await new Promise(resolve=>setTimeout(resolve,350));
          body.innerHTML = name === '酸梅' ? row(ids[page], name) : '';
          next.hidden = name !== '酸梅' || page !== 0;
        }
        field.addEventListener('input',()=>void search(0));
        next.addEventListener('click',()=>void search(1));
      </script>`);
  });
  await context.newPage();
  const session = new FanqieCatalogSession({root, available: () => true, generation: () => 1,
    launch: async () => context, getBrowserMode: () => mode});
  await session.ensureOpen();
  const editor = await context.newPage();
  await editor.goto(origin + upload);
  return {context, session, editor, requests, changeUid: () => {uid = '12345679';}};
}

const options = {check: () => {}, expectedAccountKey: key('12345678')};

test('work ID lookup waits for current rendered rows, follows every search page and preserves adjacent 64-bit IDs', {timeout: 30000}, async t => {
  const f = await fixture(t);
  const before = f.context.pages();
  await withFanqieWorkIdPage(f.session, options, async page => {
    assert.equal(page.accountKey, options.expectedAccountKey);
    const rows = await page.search('酸梅');
    assert.deepEqual(rows.map(row => [row.title, row.id, row.createdAtText]), ids.map(id => ['酸梅', id, '2026-12-04 06:44']));
    assert.deepEqual(await page.search('没有结果'), []);
    f.changeUid();
    await assert.rejects(page.verify(), /FANQIE_ACCOUNT_IDENTITY_MISMATCH/);
  });
  assert.deepEqual(f.requests, ['酸梅', '酸梅', '没有结果']);
  assert.deepEqual(f.context.pages(), before);
  assert.equal(f.editor.url(), origin + upload);
  await assert.rejects(openFanqieWorkIdLogin(f.session), /FANQIE_BROWSER_BUSY/);
});

test('lookup refuses an unbound account and redirects login recovery without searching', {timeout: 30000}, async t => {
  const f = await fixture(t);
  await assert.rejects(withFanqieWorkIdPage(f.session, {check: () => {}}, async () => assert.fail('unbound account searched')),
    /FANQIE_ACCOUNT_ID_UNVERIFIED/);
  assert.deepEqual(f.requests, []);
  const loggedOut = await fixture(t, {login: true});
  await assert.rejects(withFanqieWorkIdPage(loggedOut.session, options, async () => assert.fail('expired account searched')),
    /FANQIE_LOGIN_REQUIRED/);
  assert.equal(loggedOut.editor.url(), origin + upload);
});

test('the official rate-limit response is not an empty result', {timeout: 30000}, async t => {
  const f = await fixture(t, {rateLimited: true});
  await withFanqieWorkIdPage(f.session, options, async page => {
    await assert.rejects(page.search('酸梅'), /FANQIE_WORK_ID_RATE_LIMITED/);
  });
  assert.deepEqual(f.requests, ['酸梅']);
});

test('stopping during a search releases only its tab, and login recovery opens a separate page in visible mode', {timeout: 30000}, async t => {
  let stopped = false;
  const f = await fixture(t, {mode: 'visible', onRequest: () => {stopped = true;}});
  const before = f.context.pages();
  await assert.rejects(withFanqieWorkIdPage(f.session, {...options, check: () => {
    if (stopped) throw Error('FANQIE_WORK_ID_STOPPED');
  }}, page => page.search('酸梅')), /FANQIE_WORK_ID_STOPPED/);
  assert.deepEqual(f.context.pages(), before);
  await openFanqieWorkIdLogin(f.session);
  assert.deepEqual(f.context.pages().slice(0, -1), before);
  assert.equal(f.context.pages().at(-1).url(), origin + home);
  assert.equal(f.editor.url(), origin + upload);
});
