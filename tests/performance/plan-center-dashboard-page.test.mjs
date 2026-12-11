import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { CenterStore } from './src/core/plan-center/storage';
  export { PlanCenterPlanSchema } from './src/shared/plan-center';
  export { readPlanDashboardPage } from './src/core/plan-center-reads';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository, CenterStore, PlanCenterPlanSchema, readPlanDashboardPage } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("Plan Center dashboard pages 50 of 10k definitions using the created-order index", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const count = 10_000;
  const base = PlanCenterPlanSchema.parse({ id: randomUUID(), title: "fixture", artistId: randomUUID(),
    schedule: { kind: "daily", localTime: "09:00" }, material: { source: "manual" }, text: {}, music: { route: "manual" } });
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const id = randomUUID();
      const plan = { ...base, id, title: index === count - 1 ? "唯一目标词条" : `合成计划 ${String(index).padStart(5, "0")}` };
      repo.save("settings", { id: `plan-center:plan:${id}`, value: plan });
    }
  });

  const index = "settings_plan_center_definition_created_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${index}
    WHERE id GLOB 'plan-center:plan:*'
    ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC, rowid ASC
    LIMIT 50 OFFSET 0`).all().map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));
  assert.doesNotMatch(queryPlan, /TEMP B-TREE FOR ORDER BY/u);
  const countQueryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT count(*) FROM settings INDEXED BY ${index}
    WHERE id GLOB 'plan-center:plan:*'`).all().map(row => row.detail).join(" ");
  assert.match(countQueryPlan, new RegExp(index), "the exact total should scan the plan-only index");

  const prefixRead = repo.settingsByPrefix.bind(repo);
  let broadDefinitionReads = 0;
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-center:plan:") broadDefinitionReads++;
    return prefixRead(...args);
  });
  const store = new CenterStore(repo);
  const page = readPlanDashboardPage(store, 20, "");
  assert.equal(page.total, count);
  assert.equal(page.page, 20);
  assert.equal(page.rows.length, 50);
  const match = readPlanDashboardPage(store, 1, "唯一目标词条");
  assert.equal(match.total, 1);
  assert.equal(match.rows[0].plan.title, "唯一目标词条");
  assert.equal(broadDefinitionReads, 0, "the page query must not enumerate all plan definitions");

  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  const migrationFallback = readPlanDashboardPage(store, 1, "唯一目标词条");
  assert.equal(migrationFallback.total, 1, "query hint must be omitted while the large-library index is being built");
  assert.equal(migrationFallback.rows[0].plan.title, "唯一目标词条");
  repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${index} ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
    WHERE id GLOB 'plan-center:plan:*'`);

  const full = prefixRead("plan-center:plan:");
  assert.ok(JSON.stringify(page).length < JSON.stringify(full).length / 20,
    "the dashboard response should stay bounded to one page");
  const samples = [];
  for (let sample = 0; sample < 30; sample++) {
    const startedAt = performance.now();
    readPlanDashboardPage(store, sample % 200 + 1, "");
    samples.push(performance.now() - startedAt);
  }
  const pageP95Ms = percentile95(samples);
  t.diagnostic(`synthetic ${count} plan definitions: 50-row dashboard Core P95 ${pageP95Ms.toFixed(2)}ms`);
  assert.ok(pageP95Ms <= 50, `dashboard page P95 ${pageP95Ms.toFixed(2)}ms exceeds 50ms`);

  for (const pageSize of [10, 50, 100, 500]) {
    const result = readPlanDashboardPage(store, 20, "", undefined, { pageSize });
    assert.equal(result.pageSize, pageSize);
    assert.equal(result.rows.length, pageSize);
    assert.equal(result.total, count);
  }
});

test("Plan Center filters configured publication platforms and names before paging", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const store = new CenterStore(repo);
  const artistId = randomUUID();
  const accountId = randomUUID();
  const save = (title, day, fields) => store.put("plan", PlanCenterPlanSchema.parse({
    id: randomUUID(), title, artistId, createdAt: `2026-11-${String(day).padStart(2, "0")}T09:00:00.000Z`,
    schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "manual" }, text: {}, music: { route: "manual" }, ...fields,
  }));
  const workflow = { accountId, mode: "musician", inspiration: "", maxRewrites: 0 };
  const creation = { material: { source: "workflow" }, outputs: { lyrics: true, cover: false, music: true },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } } };
  const creationGraph = { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] };
  const album = { mode: "new", title: "测试专辑" };

  for (let day = 1; day <= 10; day++) {
    save(`Moon ${day}`, day, { publishTargets: [{ platform: "fanqie", accountId, album }, { platform: "qqmusic", accountId, album }] });
  }
  save("Moon 发布节点", 11, { ...creation, workflow: { ...workflow,
    graph: { nodes: [...creationGraph.nodes, "publish:fanqie", "publish:qqmusic"],
      edges: [...creationGraph.edges, { from: "creation", to: "publish:fanqie" }, { from: "creation", to: "publish:qqmusic" }] },
    publications: [{ platform: "fanqie", accountId }, { platform: "qqmusic", accountId }],
  } });
  save("Moon 番茄主平台", 12, { ...creation, workflow: { ...workflow, platform: "fanqie" } });
  save("晨雾", 13, { fanqie: { accountKey: "a".repeat(64), configurationHash: "b".repeat(64), materialsConsent: true } });
  save("Moon 咪咕直发", 14, { artistId: "", material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
    workflow: { ...workflow, platform: "migu", graph: { nodes: ["publish:migu"], edges: [] },
      publications: [{ platform: "migu", accountId, miguTemplateId: randomUUID() }] },
  });
  save("Moon 番茄目录", 15, { ...creation, workflow: { ...workflow, graph: creationGraph,
    downloadTarget: { platform: "fanqie", accountId },
  } });
  save("Moon 未指定", 16);

  const find = (page, query, platform) => readPlanDashboardPage(store, page, query, undefined, { platform, pageSize: 10 });
  const first = find(1, " moon ", "fanqie");
  assert.equal(first.total, 12);
  assert.equal(first.rows.length, 10);
  assert.deepEqual(first.rows.slice(0, 2).map(({ plan }) => plan.title), ["Moon 番茄主平台", "Moon 发布节点"]);

  const last = find(99, "moon", "fanqie");
  assert.equal(last.page, 2);
  assert.deepEqual(last.rows.map(({ plan }) => plan.title), ["Moon 2", "Moon 1"]);
  assert.deepEqual(find(1, "晨雾", "fanqie").rows.map(({ plan }) => plan.title), ["晨雾"]);
  assert.equal(find(1, "moon", "qqmusic").total, 11);
  assert.deepEqual(find(1, "moon", "migu").rows.map(({ plan }) => plan.title), ["Moon 咪咕直发"]);
  assert.deepEqual(find(99, "moon", "kugou"), { rows: [], total: 0, page: 1, pageSize: 10 });
  assert.equal(find(1, "moon").total, 15);
});

test("Plan Center finds Qishui creation-and-release plans under Qishui", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const store = new CenterStore(repo);
  const plan = PlanCenterPlanSchema.parse({
    id: randomUUID(), title: "汽水创作与发行", artistId: "", schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: true }, text: {}, music: { route: "manual" },
    workflow: { accountId: randomUUID(), platform: "qishui", graph: { nodes: ["music:qishui_studio"], edges: [] },
      qishuiStudio: { creationMode: "inspiration", inspiration: "海边晚风", style: "", lyrics: "" },
      mode: "musician", inspiration: "", maxRewrites: 0 },
  });
  const { publication, ...legacyStudio } = plan.workflow.qishuiStudio;
  repo.save("settings", { id: store.key("plan", plan.id), value: {
    ...plan, workflow: { ...plan.workflow, qishuiStudio: legacyStudio },
  } });
  const result = readPlanDashboardPage(store, 1, "", undefined, { platform: "qishui" });
  assert.deepEqual(result.rows.map(({ plan }) => plan.title), ["汽水创作与发行"]);
  assert.equal(readPlanDashboardPage(store, 1, "", undefined, { platform: "fanqie" }).total, 0);
});

test("Plan Center filters Miaoxiang by the selected release platform before paging", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const store = new CenterStore(repo);
  const fanqie = { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() };
  const migu = { platform: "migu", accountId: randomUUID(), templateId: randomUUID() };
  const makePlan = (title, publication, createdAt) => store.put("plan", PlanCenterPlanSchema.parse({
    id: randomUUID(), title, createdAt, artistId: "", schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: true }, text: {}, music: { route: "manual" },
    workflow: { accountId: randomUUID(), platform: "qishui", graph: { nodes: ["music:qishui_studio"], edges: [] },
      qishuiStudio: { creationMode: "inspiration", inspiration: "海边晚风", style: "", lyrics: "", publication },
      mode: "musician", inspiration: "", maxRewrites: 0 },
  }));
  const fanqiePlan = makePlan("妙响 6080 苦情女歌手", fanqie, "2026-12-11T03:37:00.000Z");
  const miguPlan = makePlan("妙响 咪咕国风", migu, "2026-12-11T03:38:00.000Z");
  const qishuiPlan = makePlan("妙响 汽水国风", { platform: "qishui" }, "2026-12-11T03:39:00.000Z");
  const find = (platform, query = "妙响") => readPlanDashboardPage(store, 99, query, undefined, { platform });
  const ids = result => result.rows.map(({ plan }) => plan.id);

  assert.deepEqual(ids(find("fanqie", "6080")), [fanqiePlan.id]);
  assert.equal(find("fanqie").total, 1);
  assert.equal(find("fanqie").page, 1);
  assert.deepEqual(ids(find("migu")), [miguPlan.id]);
  assert.deepEqual(ids(find("qishui")), [qishuiPlan.id]);
  assert.equal(find().total, 3);

  store.put("plan", { ...fanqiePlan, revision: fanqiePlan.revision + 1, workflow: {
    ...fanqiePlan.workflow, qishuiStudio: { ...fanqiePlan.workflow.qishuiStudio, publication: migu },
  } });
  assert.equal(find("fanqie").total, 0);
  assert.deepEqual(ids(find("migu")), [miguPlan.id, fanqiePlan.id]);
});
