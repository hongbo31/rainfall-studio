import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
const outputDir = path.resolve(process.env.RAINFALL_PLAN_CENTER_TEST_OUTPUT_DIR ?? 'output/plan-center-build');
fs.mkdirSync(outputDir, { recursive: true });
const file = path.join(outputDir, 'center.cjs');
const entries = ['export {Repository} from "./src/core/database"; export {InboxId} from "./src/shared/inbox"; export {flowCandidate} from "./src/core/production-flow-local"; export {tickPlanCenter,executePlanCenter} from "./src/core/plan-center-integration"; export {validate} from "./src/shared/schemas";'];
for (const p of ['src/shared/plan-center.ts', 'src/core/plan-center/index.ts'])
  if (fs.existsSync(p)) entries.push(`export * from "./${p}";`);
await build({ stdin: { contents: entries.join('\n'), resolveDir: process.cwd() }, outfile: file,
  bundle: true, platform: 'node', format: 'cjs', packages: 'external' });
const tests = fs.readdirSync('tests').filter(p => /^plan-center.*\.test\.mjs$/.test(p)).map(p => path.resolve('tests', p));
const result = spawnSync(process.execPath, ['--require', path.resolve('tests/fixtures/plan-center-offline.cjs'), '--test', ...tests],
  { stdio: 'inherit', cwd: process.env.RAINFALL_PLAN_CENTER_TEST_CWD || process.cwd(),
    env: { ...process.env, NODE_PATH: [process.env.NODE_PATH, path.resolve('node_modules')].filter(Boolean).join(path.delimiter),
      RAINFALL_PLAN_CENTER_BUNDLE: file } });
process.exit(result.status ?? 1);
