// Same offline guard, with only the shipped hidden exclusive File.Move primitive
// enabled for this suite's isolated output/test-runs sync directories.
const path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const native=cp.execFileSync;
const testRoot=path.resolve(process.env.RAINFALL_TEST_ROOT??path.resolve('..','rainfall-studio-build','test-data'));
const helper=path.join(path.dirname(path.resolve(process.env.RAINFALL_PLAN_DOT_BUNDLE)),'dot-rename-exclusive.ps1');
require('./offline-only.cjs');
cp.execFileSync=(command,args,options)=>{
 assert.equal(command,'pwsh.exe');assert.equal(options.windowsHide,true);
 assert.equal(args[4],helper);
 for(const flag of ['-Source','-Destination'])assert.ok(args[args.indexOf(flag)+1].startsWith(path.join(testRoot,'plan-dot-sync-')));
 return native(command,args,options);
};
