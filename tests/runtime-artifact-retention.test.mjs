import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import {buildSync} from 'esbuild';

const code=buildSync({stdin:{contents:"export {cleanupExpiredCrashReports} from './src/main/runtime-artifact-retention';",resolveDir:process.cwd()},
  bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};
compileFunction(code,['module','exports','require'])(mod,mod.exports,createRequire(import.meta.url));

test('removes only expired regular Crashpad report files',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-crash-retention-'));
  const reports=path.join(root,'runtime','crashes','reports');
  const now=Date.parse('2026-12-03T00:00:00Z');
  fs.mkdirSync(reports,{recursive:true});
  const put=(name,ageDays)=>{
    const file=path.join(reports,name);
    fs.writeFileSync(file,'x');
    const at=new Date(now-ageDays*86400000);
    fs.utimesSync(file,at,at);
    return file;
  };
  const oldDump=put('old.dmp',8),oldMeta=put('old.meta',8);
  const freshDump=put('fresh.dmp',6),unknown=put('keep.json',8);
  const nested=path.join(reports,'nested');
  fs.mkdirSync(nested);fs.writeFileSync(path.join(nested,'old.dmp'),'x');
  try{
    const report=await mod.exports.cleanupExpiredCrashReports(root,now);
    assert.equal(report.removed,2);
    assert.equal(fs.existsSync(oldDump),false);
    assert.equal(fs.existsSync(oldMeta),false);
    assert.equal(fs.existsSync(freshDump),true);
    assert.equal(fs.existsSync(unknown),true);
    assert.equal(fs.existsSync(path.join(nested,'old.dmp')),true);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('does not follow a linked crash reports directory',async(t)=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-crash-link-'));
  const external=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-crash-external-'));
  const target=path.join(external,'outside.dmp');fs.writeFileSync(target,'x');
  const at=new Date('2026-11-01T00:00:00Z');fs.utimesSync(target,at,at);
  const crashes=path.join(root,'runtime','crashes');fs.mkdirSync(crashes,{recursive:true});
  try{
    try{fs.symlinkSync(external,path.join(crashes,'reports'),'junction');}
    catch(error){if(error.code==='EPERM'){t.skip('junction privilege unavailable');return;}throw error;}
    const report=await mod.exports.cleanupExpiredCrashReports(root,Date.parse('2026-12-03T00:00:00Z'));
    assert.equal(report.removed,0);
    assert.equal(fs.existsSync(target),true);
  }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(external,{recursive:true,force:true});}
});

test('does not follow a linked data root parent',async(t)=>{
  const physical=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-crash-physical-'));
  const wrapper=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-crash-wrapper-'));
  const reports=path.join(physical,'data','runtime','crashes','reports');
  fs.mkdirSync(reports,{recursive:true});
  const dump=path.join(reports,'old.dmp');fs.writeFileSync(dump,'x');
  const at=new Date('2026-11-01T00:00:00Z');fs.utimesSync(dump,at,at);
  const link=path.join(wrapper,'linked');
  try{
    try{fs.symlinkSync(physical,link,'junction');}
    catch(error){if(error.code==='EPERM'){t.skip('junction privilege unavailable');return;}throw error;}
    const report=await mod.exports.cleanupExpiredCrashReports(path.join(link,'data'),Date.parse('2026-12-03T00:00:00Z'));
    assert.equal(report.removed,0);
    assert.equal(fs.existsSync(dump),true);
  }finally{fs.rmSync(wrapper,{recursive:true,force:true});fs.rmSync(physical,{recursive:true,force:true});}
});
