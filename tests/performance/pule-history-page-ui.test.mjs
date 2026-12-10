import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {build} from 'esbuild';
import {launchHeadlessChromium} from '../../scripts/lib/headless-chromium.mjs';

const origin='http://127.0.0.1:9088';
const {outputFiles:[bundle]}=await build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {Context} from './src/renderer/context';
  import PuleBrowserGeneration from './src/renderer/components/PuleBrowserGeneration';
  const archive=window.fixtureArchive=Array.from({length:120},(_,index)=>({
    id:'historical-'+index,accountId:'fixture',title:'歌曲 '+index,status:'completed',
    step:'cover',updatedAt:'2026-12-08T00:00:00.000Z',files:[]}));
  const calls=window.fixtureHistoryCalls=[];
  window.fixtureStatus=[];
  window.fixtureExpireNext=false;
  window.rainfall={call:async(method,input={})=>{
    if(method.endsWith('.status'))return {ok:true,value:window.fixtureStatus};
    if(method.endsWith('.historyPage')){
      calls.push({method,input});
      if(input.cursor&&window.fixtureExpireNext){
        window.fixtureExpireNext=false;
        return {ok:false,error:{code:'PULE_HISTORY_CURSOR_EXPIRED',message:'PULE_HISTORY_CURSOR_EXPIRED'}};
      }
      const start=input.cursor?Number(input.cursor):0;
      return {ok:true,value:{rows:archive.slice(start,start+50),total:archive.length,
        ...(start+50<archive.length?{nextCursor:String(start+50)}:{})}};
    }
    throw Error(method);
  }};
  const value={data:{mode:'production',accounts:[],artists:[]},runtime:{},
    call:async()=>{},go:()=>{},refresh:async()=>{},notify:()=>{},play:()=>{},
    selected:[],setSelected:()=>{},importAsset:async()=>{},exportArtifact:async()=>{}};
  createRoot(document.getElementById('root')).render(<Context.Provider value={value}>
    <PuleBrowserGeneration node={{id:'yourmusic',label:'谱乐 AI',available:true}} accounts={[]}/>
  </Context.Provider>);
`},bundle:true,write:false});

test('history modal renders 50 at a time and keeps active jobs unique while paging',async t=>{
  const browser=await launchHeadlessChromium(chromium);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.request().url()===origin+'/'
    ?route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><div id="root"></div>'})
    :route.abort());
  await page.goto(origin+'/');
  await page.addScriptTag({content:bundle.text});
  await page.getByRole('button',{name:'执行'}).click();
  await page.getByRole('button',{name:'执行记录'}).click();
  const dialog=page.getByRole('dialog',{name:'谱乐 AI · 执行记录'});
  const list=dialog.getByRole('list',{name:'谱乐 AI 制作任务'});
  await expect(list.getByRole('listitem')).toHaveCount(50);
  assert.equal(await page.evaluate(()=>window.fixtureHistoryCalls.length),1);
  const more=dialog.getByRole('button',{name:'加载更多'});
  await more.evaluate(button=>{button.click();button.click();});
  await expect(list.getByRole('listitem')).toHaveCount(100);
  assert.equal(await page.evaluate(()=>window.fixtureHistoryCalls.length),2,'same-tick double click loads one page');
  await page.evaluate(()=>{
    window.fixtureStatus=[{...window.fixtureArchive[110],status:'running',step:'generation'}];
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(list.getByRole('listitem')).toHaveCount(101);
  await more.click();
  await expect(list.getByRole('listitem')).toHaveCount(120);
  await expect(list.getByText('歌曲 110',{exact:true})).toHaveCount(1);
  assert.equal(await page.evaluate(()=>window.fixtureHistoryCalls.length),3);
  await dialog.getByRole('button',{name:'刷新记录'}).click();
  await expect(list.getByRole('listitem')).toHaveCount(51,'refresh starts a new 50-row history snapshot plus active job');
  assert.equal(await page.evaluate(()=>window.fixtureHistoryCalls.length),4);
  await page.evaluate(()=>{window.fixtureExpireNext=true;});
  await more.click();
  await page.waitForFunction(()=>window.fixtureHistoryCalls.length===6);
  await expect(list.getByRole('listitem')).toHaveCount(51,'expired cursor restarts from a fresh first page');
  assert.deepEqual(errors,[]);
});
