import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export function seedCoverInbox(studio, pendingEntries) {
  const base = path.join(studio.root, "cover-inbox");
  const createdAt = studio.now().toISOString();
  const insert = studio.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
  studio.repo.transaction(() => {
    for (let i = 0; i < pendingEntries; i++) {
      const requestId = randomUUID(), workId = randomUUID();
      const id = `cover-inbox:${requestId}`;
      const directory = path.join(base, workId, requestId);
      fs.mkdirSync(directory, { recursive: true });
      insert.run(id, JSON.stringify({ id, value: { requestId, workId, directory, state: "waiting", createdAt,
        expectedNames: ["cover.png", "cover.jpg", "cover.jpeg", "cover.webp"] } }));
    }
  });
  return { pendingEntries };
}

export async function exerciseCoverInbox(page, fixture, readEvents) {
  return exerciseBackgroundScan(page, fixture, readEvents, { key: "coverInbox", phase: "coverInbox.scan" });
}

export async function exerciseBackgroundScan(page, fixture, readEvents, { key, phase }) {
  const begin = Date.now();
  const startedAt = new Date(begin).toISOString();
  const latency = [];
  // Span one complete five-second scan interval, even if startup finished just after a scan.
  while (Date.now() - begin < 6_000) {
    latency.push(await page.evaluate(async () => {
      const start = performance.now();
      const [plans, tasks] = await Promise.all([
        window.rainfall.call("planCenter.dashboard", { query: "", page: 1, pageSize: 10 }),
        window.rainfall.call("publicationTasks.page", { query: "", page: 1, pageSize: 1 }),
      ]);
      if (!plans?.ok || !tasks?.ok) throw Error(`BACKGROUND_SCAN_DASHBOARD_REQUEST_FAILED ${plans?.error?.code ?? "plans-ok"} ${tasks?.error?.code ?? "tasks-ok"}`);
      return performance.now() - start;
    }));
    await delay(65);
  }
  assert.ok(latency.length, `no dashboard samples during ${phase}`);
  const endedAt = new Date().toISOString();
  const deadline = performance.now() + 4_000;
  let events;
  let background;
  do {
    events = readEvents(startedAt, endedAt).filter(event => event.source === "core" && event.at >= startedAt && event.at <= endedAt);
    background = events.filter(event => event.kind === "core-query-phase" && event.name === `${phase}.background`);
    if (background.length) break;
    await delay(100);
  } while (performance.now() < deadline);
  const oldScans = events.filter(event => event.kind === "core-tick-phase" && event.name === phase);
  const sorted = [...latency].sort((left, right) => left - right);
  const p95Ms = Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(1));
  const maxMs = Number(sorted.at(-1).toFixed(1));
  const budgets = { p95Ms: 250, maxMs: 500 };
  const failures = [
    ...(latency.length < 10 ? [{ name: `${key}.dashboard.samples`, measured: latency.length, budget: 10 }] : []),
    ...(!background.length ? [{ name: `${key}.backgroundScanObserved`, measured: 0, budget: 1 }] : []),
    ...(oldScans.length ? [{ name: `${key}.scansOnWriter`, measured: oldScans.length, budget: 0 }] : []),
    ...Object.entries({ p95Ms, maxMs }).flatMap(([name, measured]) => measured > budgets[name]
      ? [{ name: `${key}.dashboard.${name}`, measured, budget: budgets[name] }] : []),
  ];
  return { ...fixture, samples: sorted.length, p95Ms, maxMs, budgets, backgroundScans: background.length,
    scansOnWriter: oldScans.length, failures };
}
