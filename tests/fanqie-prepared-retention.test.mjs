import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import {buildSync} from 'esbuild';

const code=buildSync({stdin:{contents:`export * from './src/main/fanqie/prepared-retention';`,resolveDir:process.cwd()},
  bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};
compileFunction(code,['module','exports','require'])(mod,mod.exports,createRequire(import.meta.url));
const {writePreparedManifest,preparedFolderId,leasePreparedAssets,previewPreparedRetention,
  sweepPreparedRetention,cleanupPreparedAssets,linkPreparedAudio}=mod.exports;

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-prepared-retention-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const base=path.join(root,'prepared','fanqie');fs.mkdirSync(base,{recursive:true});
  const make=(createdAt,withManifest=true)=>{const folder=path.join(base,randomUUID());fs.mkdirSync(folder);
    const file=path.join(folder,'song.wav');fs.writeFileSync(file,'audio');
    if(withManifest)writePreparedManifest(root,folder,{createdAt,files:['song.wav']});
    return {folder,file,assets:{audio:{file,bytes:5,sha256:'a'.repeat(64)}}};};
  return {root,base,make};}

test('seven-day preview, lease and sweep retain active derivatives and remove only approved expired ones',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const old=f.make(new Date(now-7*86400000-1).toISOString());
  const boundary=f.make(new Date(now-7*86400000).toISOString());
  const fresh=f.make(new Date(now-7*86400000+1).toISOString());
  assert.equal(preparedFolderId(f.root,old.file),path.basename(old.folder));
  const release=leasePreparedAssets(f.root,boundary.assets);
  const preview=await previewPreparedRetention(f.root,{now,limit:10,canDelete:()=>true});
  assert.equal(preview.eligible,1);
  assert.equal(preview.active,1);
  const first=await sweepPreparedRetention(f.root,{now,limit:10,canDelete:()=>true});
  assert.equal(first.removed,1);assert.equal(fs.existsSync(old.folder),false);
  assert.equal(fs.existsSync(boundary.folder),true);assert.equal(fs.existsSync(fresh.folder),true);
  release();
  const second=await sweepPreparedRetention(f.root,{now,limit:10,canDelete:()=>true});
  assert.equal(second.removed,1);assert.equal(fs.existsSync(boundary.folder),false);
});

test('a missing manifest, unsafe contents and outside paths are never deleted',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const old=new Date(now-9*86400000).toISOString();
  const legacy=f.make(old,false),unexpected=f.make(old);
  fs.writeFileSync(path.join(unexpected.folder,'unknown.bin'),'keep');
  const other=path.join(f.root,'media','song.wav');fs.mkdirSync(path.dirname(other),{recursive:true});fs.writeFileSync(other,'keep');
  assert.equal(preparedFolderId(f.root,other),null);
  const result=await sweepPreparedRetention(f.root,{now,limit:10,canDelete:()=>true});
  assert.equal(result.removed,0);assert.equal(fs.existsSync(legacy.folder),true);
  assert.equal(fs.existsSync(unexpected.folder),true);assert.equal(fs.readFileSync(other,'utf8'),'keep');
  assert.equal(await cleanupPreparedAssets(f.root,{audio:{file:other,bytes:4,sha256:'a'.repeat(64)}},{canDelete:()=>true}),false);
});

test('terminal cleanup requires explicit approval and leaves an active lease intact',async t=>{
  const f=fixture(t),entry=f.make(new Date().toISOString());
  assert.equal(await cleanupPreparedAssets(f.root,entry.assets),false);
  const release=leasePreparedAssets(f.root,entry.assets);
  assert.equal(await cleanupPreparedAssets(f.root,entry.assets,{canDelete:()=>true}),false);
  release();
  assert.equal(await cleanupPreparedAssets(f.root,entry.assets,{canDelete:()=>true}),true);
  assert.equal(fs.existsSync(entry.folder),false);
});

test('legacy folders require explicit migration authorization and an expired file timestamp',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const legacy=f.make(new Date(now-8*86400000).toISOString(),false);
  fs.utimesSync(legacy.file,new Date(now-8*86400000),new Date(now-8*86400000));
  assert.equal((await sweepPreparedRetention(f.root,{now,allowLegacy:true,limit:10})).removed,0);
  const preview=await previewPreparedRetention(f.root,{now,allowLegacy:true,limit:10,canDelete:()=>true});
  assert.equal(preview.eligible,1);
  const result=await sweepPreparedRetention(f.root,{now,allowLegacy:true,limit:10,canDelete:()=>true});
  assert.equal(result.removed,1);
  assert.equal(fs.existsSync(legacy.folder),false);
});

test('validated prepared audio links share bytes while each job keeps its own path',t=>{
  const f=fixture(t),first=f.make(new Date().toISOString()),second=f.make(new Date().toISOString());
  fs.unlinkSync(second.file);
  const hash=createHash('sha256').update('audio').digest('hex');
  assert.equal(linkPreparedAudio(f.root,{file:first.file,bytes:5,sha256:hash},second.file),true);
  assert.equal(fs.statSync(first.file).nlink>=2,true);
  fs.unlinkSync(first.file);
  assert.equal(fs.readFileSync(second.file,'utf8'),'audio');
  const third=f.make(new Date().toISOString());fs.unlinkSync(third.file);
  assert.equal(linkPreparedAudio(f.root,{file:second.file,bytes:5,sha256:'0'.repeat(64)},third.file),false);
  assert.equal(fs.existsSync(third.file),false);
});

test('sweep checks approval once and commits before unlink; failed commit can retry',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const entry=f.make(new Date(now-8*86400000).toISOString());
  let checks=0,commits=0,journal='pending';
  const options={now,canDelete:()=>{checks++;return journal==='pending';},beforeDelete:()=>{
    commits++;journal='cleared';if(commits===1)throw Error('journal write failed');
  }};
  const first=await sweepPreparedRetention(f.root,options);
  assert.equal(first.removed,0);assert.equal(first.errors,1);
  assert.equal(checks,1);assert.equal(commits,1);assert.equal(fs.existsSync(entry.file),true);
  journal='pending';
  const second=await sweepPreparedRetention(f.root,options);
  assert.equal(second.removed,1);assert.equal(checks,2);assert.equal(commits,2);
  assert.equal(fs.existsSync(entry.folder),false);
});

test('abort after approval prevents commit and unlink, then allows retry',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const entry=f.make(new Date(now-8*86400000).toISOString());
  const controller=new AbortController();let commits=0;
  const first=await sweepPreparedRetention(f.root,{now,signal:controller.signal,
    canDelete:()=>{controller.abort();return true;},beforeDelete:()=>{commits++;}});
  assert.equal(first.removed,0);assert.equal(first.done,false);assert.equal(commits,0);
  assert.equal(fs.existsSync(entry.file),true);
  const second=await sweepPreparedRetention(f.root,{now,canDelete:()=>true,beforeDelete:()=>{commits++;}});
  assert.equal(second.removed,1);assert.equal(commits,1);
});

test('a lease acquired while committing the journal defers unlink until the next sweep',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const entry=f.make(new Date(now-8*86400000).toISOString());
  let release;
  const first=await sweepPreparedRetention(f.root,{now,canDelete:()=>true,
    beforeDelete:()=>{release=leasePreparedAssets(f.root,entry.assets);}});
  assert.equal(first.removed,0);assert.equal(first.active,1);
  assert.equal(fs.existsSync(entry.file),true);
  release();
  const second=await sweepPreparedRetention(f.root,{now,canDelete:()=>true});
  assert.equal(second.removed,1);
});

test('a partially removed folder without its manifest is reclaimed on the next legacy sweep',async t=>{
  const f=fixture(t),now=Date.parse('2026-12-03T00:00:00Z');
  const old=new Date(now-8*86400000),entry=f.make(old.toISOString());
  fs.utimesSync(entry.file,old,old);
  fs.unlinkSync(path.join(entry.folder,'.prepared.json'));
  const result=await sweepPreparedRetention(f.root,{now,allowLegacy:true,canDelete:()=>true});
  assert.equal(result.removed,1);
  assert.equal(fs.existsSync(entry.folder),false);
});
