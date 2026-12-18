import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import yauzl from "yauzl";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from './src/core/studio';
    export { startBrowserStudio } from './src/main/browser-studio';
    export { fanqieUploadHistory } from './src/core/fanqie-publication-history';
    export { readQishuiStudioRun, recordQishuiStudioCheckpoint } from './src/core/qishui-studio';
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio, startBrowserStudio, fanqieUploadHistory, readQishuiStudioRun, recordQishuiStudioCheckpoint } = mod.exports;

const now = "2026-11-27T08:00:00.000Z";
function setup(t, mode = "production") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-publication-history-"));
  const studio = new Studio(root, mode, { now: () => new Date(now) });
  t.after(() => studio.repo.close());
  const repo = studio.repo;
  const setting = (id, value) => repo.save("settings", { id, value });
  return { root, studio, repo, setting, read: (query = {}) => studio.call("publish.history", query) };
}

function json(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

test("Qishui Studio keeps dispatch intents out of history and records each confirmed review once", async t => {
  const { repo, read } = setup(t);
  const accountId = randomUUID(), otherAccount = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "qishui", name: "汽水账号" });
  repo.save("accounts", { id: otherAccount, provider: "qishui", name: "另一个汽水账号" });
  repo.save("promptTemplates", { id: promptTemplateId, name: "原提示词引擎" });
  const run = { accountId, requestId: randomUUID(), promptTemplateId, at: now };
  const record = (phase, title, scope = run) => recordQishuiStudioCheckpoint(repo, { ...scope, phase, title });

  assert.equal((await read({ platform: "qishui" })).total, 0);
  record("generating");
  assert.throws(() => record("generating"), /QISHUI_STUDIO_CHECKPOINT_CHANGED/u);
  assert.equal(readQishuiStudioRun(repo, accountId, run.requestId).state, "unknown");
  assert.equal(readQishuiStudioRun(repo, otherAccount, run.requestId), null);
  repo.save("promptTemplates", { id: promptTemplateId, name: "改名后的引擎" });
  record("submitting", "同名新歌");
  assert.equal((await read({ platform: "qishui" })).total, 0);
  assert.throws(() => record("reviewing", "别的歌"), /QISHUI_STUDIO_CHECKPOINT_CHANGED/u);
  record("reviewing", "同名新歌");
  assert.equal(readQishuiStudioRun(repo, accountId).state, "completed");
  assert.equal(record("reviewing", "同名新歌"), true);
  const second = { ...run, requestId: randomUUID() };
  record("generating", undefined, second);
  record("submitting", "同名新歌", second);
  record("reviewing", "同名新歌", second);
  const history = await read({ platform: "qishui", day: "2026-11-27", status: "reviewing", accountId });
  assert.deepEqual(history.rows.map(row => [row.title, row.accountName, row.time, row.timeSource]),
    Array.from({ length: 2 }, () => ["同名新歌", "汽水账号", "16:00:00", "recorded"]));
  assert.equal((await read({ platform: "qishui", promptEngine: "原提示词", accountId })).total, 1);
  assert.equal((await read({ platform: "qishui", accountId: otherAccount })).total, 0);
});

function firstWorksheet(bytes) {
  return new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    zip.on("error", reject);
    zip.on("end", () => reject(Error("Missing worksheet")));
    zip.on("entry", entry => {
      if (entry.fileName !== "xl/worksheets/sheet1.xml") return zip.readEntry();
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error);
        try {
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          resolve(Buffer.concat(chunks).toString("utf8"));
        } catch (error) { reject(error); }
        finally { zip.close(); }
      });
    });
    zip.readEntry();
  }));
}

test("Fanqie receipts join across directory, direct and planned uploads and retain their upload day when the status changes", async t => {
  const { root, repo, setting, read } = setup(t);
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "发行账号_甲" });
  const account = path.join(root, "production", "fanqie", "accounts", accountId);
  const batchId = randomUUID(), trackId = "b".repeat(64);
  const key = "c".repeat(64), firstId = "7619704199712094356";
  const first = { id: firstId, title: "晚风归来", stage: "contract_pending", createdAtText: "2026-11-26T16:03:00Z" };
  const upload = (jobId, officialRecord, download) => json(path.join(account, "uploads", jobId + ".json"), {
    id: jobId, accountKey: key, title: officialRecord?.title ?? "结果待核对", phase: "unknown", updatedAt: now,
    officialRecord, download, input: { scope: { accountId: "123456789" }, authors: { singer: "歌手_甲" }, workId: randomUUID() },
  });
  upload("a".repeat(64), first, { batchId, id: trackId });
  upload("b".repeat(64));
  json(path.join(account, "download-runs", batchId, "batch.json"), { id: batchId, accountKey: key, tracks: [
    { id: trackId, folder: "发行账号_甲_歌手_甲_台语_治愈", singer: "歌手_甲" },
  ] });
  const planId = "plan-fanqie:" + randomUUID();
  const planRow = { state: "unknown", accountId, accountKey: key, updatedAt: now,
    record: { ...first, stage: "reviewing" }, workId: randomUUID() };
  setting(planId, planRow);
  setting("plan-fanqie:" + randomUUID(), { state: "existing", accountId, accountKey: key, updatedAt: now,
    record: { ...first, id: "7619704199712094357", title: "预检查到的旧歌", stage: "published" } });
  const initial = await read({ day: "2026-11-27" });
  assert.equal(initial.total, 1);
  assert.equal(initial.today, "2026-11-27");
  assert.deepEqual(initial.rows.map(({ title, singer, promptEngine, platform, status, day }) =>
    [title, singer, promptEngine, platform, status, day]),
  [["晚风归来", "歌手_甲", "台语_治愈", "fanqie", "reviewing", "2026-11-27"]]);
  assert.equal((await read({ day: "2026-11-26" })).total, 0);
  const focusedHistory = await read({ platform: "fanqie", singer: "歌手_甲", promptEngine: "治愈", title: "晚风" });
  assert.equal(focusedHistory.total, 1, JSON.stringify(focusedHistory));
  assert.equal((await read({ platform: "fanqie", promptEngine: "晚风" })).total, 0);
  assert.equal((await read({ singer: "治愈" })).total, 0);
  setting(planId, { ...planRow, updatedAt: "2026-11-28T01:00:00.000Z",
    record: { ...planRow.record, stage: "published", createdAtText: "-" } });
  assert.equal((await read({ day: "2026-11-27", status: "published" })).rows[0].title, "晚风归来");
  assert.equal((await read({ day: "2026-11-28" })).total, 0);

  upload("d".repeat(64), { id: "7619704199712094358", title: "今天的新歌", stage: "published", createdAtText: "2026/11/27 09:00" },
    { batchId, id: trackId, promptEngine: "流行_深夜" });
  assert.deepEqual((await read({ day: "2026-11-27" })).rows.map(row => row.title), ["今天的新歌", "晚风归来"]);
  const otherId = randomUUID(), otherJobId = "e".repeat(64);
  repo.save("accounts", { id: otherId, provider: "fanqie", name: "发行账号乙" });
  json(path.join(root, "production", "fanqie", "accounts", otherId, "uploads", "opening-history", otherJobId + "-" + randomUUID() + ".json"), {
    id: otherJobId, accountKey: "f".repeat(64), title: first.title, updatedAt: now,
    officialRecord: { ...first, id: "7619704199712094359", stage: "published", createdAtText: "2026-11-25 23:50" },
    input: { authors: { singer: "歌手乙" }, workId: "bundle:" + otherJobId },
  });
  assert.equal((await read({ title: "晚风归来" })).total, 2);
  assert.equal((await read({ day: "2026-11-25" })).rows[0].accountName, "发行账号乙");
  const byId = await read({ platform: "fanqie", officialWorkId: ` ${firstId} `, accountId });
  assert.deepEqual(byId.rows.map(row => [row.title, row.officialWorkId]), [[first.title, firstId]]);
  assert.equal((await read({ platform: "fanqie", officialWorkId: firstId, accountId: otherId })).total, 0);
  assert.equal((await read({ platform: "fanqie", officialWorkId: firstId.slice(0, -1) })).total, 0);
  assert.equal((await read({ platform: "fanqie", accountId: otherId })).total, 1);
  assert.equal((await read({ day: "2026-11-27", page: 2 })).rows.length, 0);
  assert(!JSON.stringify(await read()).includes(root));

  const simulated = new Studio(root, "simulation", { now: () => new Date(now) });
  t.after(() => simulated.repo.close());
  assert.equal((await simulated.call("publish.history", {})).total, 0);
});

test("Fanqie directory history cache refreshes atomic changes and periodically revalidates in-place edits", async t => {
  const { root, repo } = setup(t);
  const accountId = randomUUID(), accountKey = "a".repeat(64), jobId = "b".repeat(64);
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "发行账号" });
  const folder = path.join(root, "production", "fanqie", "accounts", accountId, "uploads");
  const file = path.join(folder, jobId + ".json");
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const makeJob = (title) => ({ id: jobId, accountKey, title, phase: "unknown",
    officialRecord: { id: "7619704199712094356", title, stage: "published" }, updatedAt: "2026-12-02T00:00:00.000Z",
    input: { workId: randomUUID(), authors: { singer: "歌手甲" } } });
  const save = (target, title) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(makeJob(title)));
  };
  const read = () => fanqieUploadHistory(repo, root, new Map([[accountId, "发行账号"]]));
  save(file, "初始歌名");
  assert.equal((await read())[0].job.title, "初始歌名");

  const temporary = file + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(makeJob("原子更新歌名")));
  fs.renameSync(temporary, file);
  assert.equal((await read())[0].job.title, "原子更新歌名");

  save(file, "原位更新歌名");
  assert.equal((await read())[0].job.title, "原子更新歌名", "in-place writes are bounded by the periodic full revalidation window");
  now += 30_001;
  assert.equal((await read())[0].job.title, "原位更新歌名");

  const second = path.join(folder, "c".repeat(64) + ".json");
  fs.writeFileSync(second, JSON.stringify({ ...makeJob("新增歌名"), id: "c".repeat(64),
    officialRecord: { id: "7619704199712094357", title: "新增歌名", stage: "published" } }));
  assert.equal((await read()).length, 2, "new files invalidate the folder snapshot");
  fs.unlinkSync(second);
  assert.equal((await read()).length, 1, "removed files invalidate the folder snapshot");
});

test("automatic publication history refreshes reuse short-lived results and only history writes invalidate them", async t => {
  const { repo, read } = setup(t);
  const publicationId = "plan-workflow-publication:" + randomUUID();
  const runId = randomUUID();
  const initialJob = { accountId: "qishui-account", workId: "initial-work", variant: "A", submitted: true,
    submittedAt: now, submittedTitle: "汽水初始回执" };
  repo.save("settings", { id: publicationId, value: { runId, qishui: [initialJob] } });
  const original = repo.submittedWorkflowQishuiJobs.bind(repo);
  let sourceReads = 0;
  t.mock.method(repo, "submittedWorkflowQishuiJobs", (...args) => {
    sourceReads++;
    return original(...args);
  });

  const first = await read({ page: 1, fresh: false });
  assert.equal(first.total, 1);
  assert.equal((await read({ page: 1, title: "筛选条件变化", fresh: false })).total, 0);
  assert.equal(sourceReads, 1, "automatic filter changes should reuse the submitted Qishui source snapshot");
  const cached = await read({ page: 1, fresh: false });
  assert.deepEqual(cached, first);
  assert.equal(sourceReads, 1, "automatic refresh should reuse the result while publication history is unchanged");

  await read({ page: 1, fresh: true });
  assert.equal(sourceReads, 2, "manual refresh bypasses the short-lived cache");
  assert.equal((await read({ page: 1, title: "手动刷新后的筛选", fresh: false })).total, 0);
  assert.equal(sourceReads, 2, "automatic filters may reuse the source snapshot refreshed by a manual read");

  repo.save("settings", { id: "unrelated-setting", value: { updated: true } });
  repo.save("settings", { id: "plan-center:run:" + randomUUID(), value: { state: "running" } });
  repo.save("settings", { id: "plan-center:item:" + randomUUID(), value: { state: "running" } });
  await read({ page: 1, title: "汽水初始回执", fresh: false });
  assert.equal(sourceReads, 2, "high-frequency plan status writes should not evict publication history");

  const addedJob = { accountId: "qishui-account", workId: "added-work", variant: "A", submitted: true,
    submittedAt: now, submittedTitle: "汽水回执发生变化" };
  repo.save("settings", { id: publicationId, value: { runId, qishui: [initialJob, addedJob] } });
  assert.equal((await read({ page: 1, title: "汽水回执发生变化", fresh: false })).total, 1);
  assert.equal(sourceReads, 3, "a publication receipt write invalidates automatic history results");
});

test("the history uses saved singer and engine metadata for verified Tencent and confirmed Qishui submissions", async t => {
  const { repo, setting, read } = setup(t);
  const tmeAccount = randomUUID(), qishuiAccount = randomUUID(), artistId = randomUUID(), runId = randomUUID();
  const tmeWork = randomUUID(), qishuiWork = randomUUID(), qishuiRecordedTitleWork = randomUUID(), pending = randomUUID();
  const subject = "d".repeat(64), sha = "f".repeat(64);
  repo.save("accounts", { id: tmeAccount, provider: "tme", name: "腾讯发行账号", remoteSubject: subject });
  repo.save("accounts", { id: qishuiAccount, provider: "qishui", name: "汽水发行账号" });
  repo.save("artists", { id: artistId, name: "当前配置艺人" });
  repo.save("works", { id: tmeWork, artistId, title: "现有别名" });
  repo.save("works", { id: qishuiWork, artistId, title: "雨后", alternateTitle: "雨后的巷口", selectedAudioVariant: "B" });
  setting("plan-center:run:" + runId, { id: runId, snapshot: { workflowSnapshot: { template: { name: "叙事民谣" } } } });
  setting("plan-center:item:" + randomUUID(), { runId, workId: tmeWork });
  setting("plan-center:item:" + randomUUID(), { runId, workId: qishuiWork });
  const receipt = { source: "official", workId: tmeWork, title: "夜路", artistName: "已发行歌手",
    state: "published", externalSongRecordId: "18281901", albumId: "123", albumTitle: "夜色",
    audioSha256: sha, termsSha256: sha, explicitUserConsentAt: now, acceptedAt: now, submittedAt: "2026-11-26T13:34:00.000Z",
    observedAt: now, submittedAtSource: "official", officialStatusText: "审核通过", platformStatusText: "QQ音乐、酷狗音乐已上架",
    subjectHash: subject, sourceUrl: "https://y.tencentmusic.com/record" };
  setting("external-publication:tme:" + tmeWork, receipt);
  setting("plan-workflow-publication:" + runId, { runId, qishui: [
    { accountId: qishuiAccount, workId: qishuiWork, variant: "B", submitted: true, submittedAt: now, credits: { performer: "B 版歌手" } },
    { accountId: qishuiAccount, workId: qishuiRecordedTitleWork, variant: "A", submitted: true, submittedAt: now,
      submittedTitle: "汽水回执中的正式歌名", credits: { performer: "正式回执歌手" } },
    { accountId: qishuiAccount, workId: pending, variant: "A", submitted: false, credits: { performer: "待提交歌手" } },
  ] });

  const all = await read();
  assert.equal(all.total, 3);
  const tencent = (await read({ day: "2026-11-26", platform: "qqmusic", singer: "已发行歌手", promptEngine: "民谣" })).rows[0];
  assert.equal(tencent.status, "published");
  assert.equal(tencent.accountName, "腾讯发行账号");
  assert.equal((await read({ platform: "kugou" })).total, 1);
  let recordedTitleWorkReads = 0;
  const originalMaybe = repo.maybe.bind(repo);
  t.mock.method(repo, "maybe", (...args) => {
    if (args[0] === "works" && args[1] === qishuiRecordedTitleWork) recordedTitleWorkReads++;
    return originalMaybe(...args);
  });
  const qishuiRows = (await read({ platform: "qishui", day: "2026-11-27" })).rows;
  const qishui = qishuiRows.find(row => row.title === "雨后的巷口");
  assert.deepEqual([qishui.title, qishui.singer, qishui.promptEngine, qishui.status, qishui.timeSource],
    ["雨后的巷口", "B 版歌手", "叙事民谣", "submitted", "recorded"]);
  assert.equal(qishuiRows.find(row => row.title === "汽水回执中的正式歌名")?.singer, "正式回执歌手");
  assert.equal(recordedTitleWorkReads, 0, "a recorded submission title should not trigger a redundant works lookup");
  assert.equal((await read({ day: "2026-11-27", platform: "qqmusic" })).total, 0);
});

test("client Tencent receipts resolve only the unified task for the same submission and work", async t => {
  const { repo, setting, read } = setup(t);
  const accountId = randomUUID(), workId = randomUUID(), submissionJobId = randomUUID();
  const subject = "a".repeat(64), digest = "b".repeat(64);
  repo.save("accounts", { id: accountId, provider: "tme", name: "腾讯账号甲", remoteSubject: subject });
  const receipt = {
    source: "official-tencent-review-record", entityType: "song", remoteId: "18281999", title: "窗外有雨",
    artistName: "歌手甲", status: "reviewing", subjectHash: subject, scopeHash: digest,
    submittedAt: now, observedAt: now, evidenceHash: digest,
    url: "https://y.tencentmusic.com/#/user/manage/official-fixture",
  };
  setting("tme-ai-submission:" + submissionJobId, {
    id: submissionJobId, workId, submissionByClient: true, receipt,
  });
  setting("unified-publication:v1:" + randomUUID(), {
    id: randomUUID(), workId: randomUUID(), submissionJobId, accountId, targets: ["kugou"],
  });
  setting("unified-publication:v1:" + randomUUID(), {
    id: randomUUID(), workId, submissionJobId, accountId, targets: ["qqmusic", "kugou"],
  });

  const result = await read({ platform: "qqmusic" });
  assert.equal(result.total, 1);
  assert.deepEqual([result.rows[0].title, result.rows[0].accountName, result.rows[0].platform,
    result.rows[0].destinations], ["窗外有雨", "腾讯账号甲", "tme", ["qqmusic", "kugou"]]);
  assert.equal((await read({ platform: "kugou", singer: "不匹配歌手" })).total, 0);
});

test("publication history exports all filtered pages in the same order", async t => {
  const { studio, repo, setting, read } = setup(t);
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "qishui", name: "汽水账号" });
  const count = 123;
  for (let index = 0; index < count; index++) {
    const submittedAt = new Date(Date.UTC(2026, 10, 27, 8, 0, index)).toISOString();
    const runId = randomUUID();
    setting(`plan-workflow-publication:${runId}`, { runId, qishui: [{
      accountId, workId: randomUUID(), variant: "A", submitted: true, submittedAt,
      submittedTitle: `合成分页歌名 ${String(index).padStart(3, "0")}`,
    }] });
  }
  const pages = await Promise.all([1, 2, 3].map(page => read({ page })));
  const titles = pages.flatMap(page => page.rows.map(row => row.title));
  assert.deepEqual(pages.map(page => page.total), [count, count, count]);
  assert.deepEqual(pages.map(page => page.rows.length), [50, 50, 23]);
  assert.deepEqual(titles, Array.from({ length: count }, (_, index) =>
    `合成分页歌名 ${String(count - index - 1).padStart(3, "0")}`));
  const criteria = { title: "合成分页歌名 0", platform: "qishui", accountId };
  const exported = await studio.call("publish.history.export", criteria);
  assert.equal(exported.rowCount, 100);
  assert.match(exported.fileName, /\.xlsx$/u);
  const xml = await firstWorksheet(Buffer.from(exported.contentsBase64, "base64"));
  assert.equal([...xml.matchAll(/<row\b/gu)].length, 101);
  assert.deepEqual([...xml.matchAll(/>合成分页歌名 (\d\d\d)</gu)].map(match => match[1]),
    titles.filter(title => title.includes(criteria.title)).map(title => title.slice(-3)));
  assert.equal((await studio.call("publish.history.export", { ...criteria, accountId: randomUUID() })).rowCount, 0);
});

test("publication history timestamps preserve Shanghai time for ISO and epoch values", async t => {
  const { repo, setting, read } = setup(t);
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "qishui", name: "汽水账号" });
  const values = [
    ["UTC", "2026-11-26T16:03:00.000Z", "2026-11-27", "00:03:00", "recorded"],
    ["offset", "2026-11-27T09:04:05+08:00", "2026-11-27", "09:04:05", "recorded"],
    ["epoch", String(Date.parse("2026-11-27T10:05:06.000Z")), "2026-11-27", "18:05:06", "recorded"],
    ["invalid", "2026-02-29T08:00:00.000Z", null, null, "unknown"],
  ];
  const shanghai = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  for (const [index, submittedAt] of [
    "1900-01-01T00:00:00.000Z", "1928-01-01T00:00:00.000Z",
    "1986-05-03T17:59:00.000Z", "1986-05-03T17:59:30.000Z", "1986-05-03T18:00:00.000Z",
    "1986-05-03T18:00:30.000Z", "1986-09-13T16:59:00.000Z", "1986-09-13T17:00:00.000Z",
    "1991-09-14T16:59:00.000Z", "1991-09-14T17:00:00.000Z", "2026-12-01T00:00:59.999Z",
  ].entries()) {
    const parts = Object.fromEntries(shanghai.formatToParts(Date.parse(submittedAt)).map(part => [part.type, part.value]));
    values.push([`timezone sample ${index}`, submittedAt,
      `${String(parts.year).padStart(4, "0")}-${parts.month}-${parts.day}`,
      `${parts.hour}:${parts.minute}:${parts.second}`, "recorded"]);
  }
  for (const [title, submittedAt] of values) {
    const runId = randomUUID();
    setting(`plan-workflow-publication:${runId}`, { runId, qishui: [{
      accountId, workId: randomUUID(), variant: "A", submitted: true, submittedAt, submittedTitle: title,
    }] });
  }

  const rows = await read({ platform: "qishui" });
  assert.deepEqual(rows.rows.map(row => [row.title, row.day, row.time, row.timeSource]).sort((a, b) => a[0].localeCompare(b[0])),
    values.map(([title, , day, time, source]) => [title, day, time, source]).sort((a, b) => a[0].localeCompare(b[0])));
});

test("Migu history merges a stored receipt with legacy confirmed titles for the same batch", async t => {
  const { root, studio, repo, setting, read } = setup(t);
  const accountId = randomUUID(), otherId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "migu", name: "咪咕甲" });
  repo.save("accounts", { id: otherId, provider: "migu", name: "咪咕乙" });
  const directory = path.join(root, "production", "migu-publication");
  const startedAt = "2026-11-26T16:00:00.000Z", uploadedAt = "2026-11-26T16:03:00.000Z";
  json(path.join(directory, `${accountId}.status.json`), {
    state: "partial_failed", startedAt, finishedAt: "2026-11-26T16:05:00.000Z",
    publishedTitles: ["已经投稿"], failedTitles: ["被拒绝"],
  });
  json(path.join(directory, `${randomUUID()}.plan-status.json`), { accountId: otherId, status: {
    state: "completed", startedAt, finishedAt: uploadedAt, publishedTitles: ["计划投稿"], failedTitles: [],
  } });
  setting(`migu-upload-history:${accountId}:${startedAt}`, { accountId, startedAt, uploadedAt, titles: ["已经投稿"] });
  const history = await read({ platform: "migu", accountId, day: "2026-11-27" });
  assert.equal(history.total, 1);
  assert.deepEqual(history.rows.map(row => [row.title, row.platform, row.time]), [["已经投稿", "migu", "00:03:00"]]);
  const exported = await studio.call("publish.history.export", { platform: "migu", accountId });
  const worksheet = await firstWorksheet(Buffer.from(exported.contentsBase64, "base64"));
  assert.deepEqual([...worksheet.matchAll(/<t[^>]*>([^<]*)<\/t>/gu)].slice(0, 3).map(match => match[1]),
    ["歌曲", "发布平台", "上传时间（北京时间）"]);
  assert.equal(exported.rowCount, 1);
  assert.deepEqual((await read({ platform: "migu", accountId: otherId })).rows.map(row => row.title), ["计划投稿"]);
  assert.equal((await read({ platform: "fanqie" })).total, 0);
});

test("the browser dashboard refreshes confirmed uploads and combines independent search fields", async t => {
  const { root, studio, repo, setting } = setup(t);
  const accountId = randomUUID(), runId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "番茄账号" });
  const miguId = randomUUID();
  repo.save("accounts", { id: miguId, provider: "migu", name: "咪咕账号" });
  setting(`migu-upload-history:${miguId}:${now}`, { accountId: miguId, startedAt: now, uploadedAt: now, titles: ["咪咕的歌"] });
  setting("plan-center:run:" + runId, { id: runId, snapshot: { workflowSnapshot: { template: { name: "疗愈_民谣" } } } });
  const addSong = (id, title, date, singer, stage, withEngine) => setting("plan-fanqie:" + randomUUID(), {
    state: "uploaded", accountId, ...(withEngine ? { runId } : {}), workId: randomUUID(), updatedAt: now, singer,
    record: { id, title, stage, createdAtText: date },
  });
  addSong("7619704199712094351", "窗边有风", "2026-11-27 09:00", "歌手甲", "contract_pending", true);
  addSong("7619704199712094352", "昨日微雨", "2026-11-26 19:00", "歌手甲", "published", true);
  addSong("7619704199712094353", "清晨小路", "2026-11-27 07:00", "歌手乙", "published", false);
  const ui = path.join(root, "browser-ui");
  await build({ entryPoints: ["src/renderer/main.tsx"], outdir: path.join(ui, "assets"), entryNames: "app", bundle: true, format: "esm" });
  fs.writeFileSync(path.join(ui, "index.html"), `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div>
    <script type="module" src="/assets/app.js"></script></body></html>`);
  const historyFreshRequests = [];
  const workIdCalls = [];
  const emptyProgress = { accountId, runId, total: 3, checked: 0, filled: 0,
    notFound: 0, needsReview: 0, failed: 0, issues: [] };
  let progress = null;
  let lookupStatusError;
  let resolveManualRefresh;
  const manualRefreshObserved = new Promise(resolve => { resolveManualRefresh = resolve; });
  const server = startBrowserStudio(ui, {
    dispatch: async (channel, [method, input]) => {
      assert.equal(channel, "rainfall:call");
      if (method === "runtime") return { ok: true, value: {} };
      if (method === "publish.history") {
        historyFreshRequests.push({ fresh: input?.fresh ?? false, title: input?.title });
        if (input?.fresh === true) resolveManualRefresh();
      }
      if (method.startsWith("fanqie.workIds.")) {
        assert.deepEqual(input, { accountId });
        const action = method.split(".").at(-1);
        workIdCalls.push(action);
        if (action === "status" && lookupStatusError)
          return { ok: false, error: { code: lookupStatusError, message: "工作区状态已变化" } };
        if (action === "start") progress = progress
          ? { ...emptyProgress, phase: "completed", total: 0 }
          : { ...emptyProgress, phase: "login_required" };
        if (action === "resume") progress = { ...emptyProgress, phase: "running", currentTitle: "窗边有风" };
        if (action === "stop") progress = { ...emptyProgress, phase: "stopped", checked: 1, filled: 1 };
        return { ok: true, value: action === "openLogin" ? undefined : progress };
      }
      return { ok: true, value: await studio.call(method, input) };
    },
    media: async () => new Response(null, { status: 404 }),
  });
  t.after(() => server.close());
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1150, height: 880 } });
  await page.clock.install();
  await page.goto(await server.ready);
  await page.getByRole("button", { name: /数据看板/ }).click();
  const history = page.getByRole("region", { name: "歌曲上传记录" });
  await expect(history.getByRole("status")).toHaveText("共 3 条上传记录");
  await expect(history.getByLabel("发布平台", { exact: true })).toHaveValue("fanqie");
  const exportButton = history.getByRole("button", { name: "导出查询结果", exact: true });
  await history.getByLabel("账号", { exact: true }).selectOption(accountId);
  await history.getByLabel("作品ID", { exact: true }).fill("7619704199712094351");
  await expect(history.getByRole("status")).toHaveText("共 1 条上传记录");
  await expect(history.getByText("窗边有风", { exact: true })).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await exportButton.click({ timeout: 5_000 });
  const download = await downloaded;
  assert.match(download.suggestedFilename(), /\.xlsx$/u);
  const exportedSheet = await firstWorksheet(fs.readFileSync(await download.path()));
  assert.match(exportedSheet, /t="inlineStr"><is><t[^>]*>7619704199712094351<\/t>/u);
  assert.match(exportedSheet, /窗边有风/u);
  assert.doesNotMatch(exportedSheet, /昨日微雨|咪咕的歌/u);
  await history.getByLabel("发布平台", { exact: true }).selectOption("migu");
  await expect(history.getByRole("button", { name: "作品ID获取", exact: true })).toHaveCount(0);
  await expect(history.getByLabel("账号", { exact: true })).toHaveValue("");
  await expect(history.getByRole("columnheader")).toHaveText(["歌曲", "发布平台", "上传时间（北京时间）"]);
  await expect(history.getByText("咪咕的歌", { exact: true })).toBeVisible();
  await expect(history.getByLabel("作品ID", { exact: true })).toHaveCount(0);
  await history.getByRole("button", { name: "清空筛选", exact: true }).click();
  await expect(history.getByLabel("发布平台", { exact: true })).toHaveValue("fanqie");
  await expect(history.getByRole("status")).toHaveText("共 3 条上传记录");
  assert.equal(historyFreshRequests[0].fresh, false, "initial dashboard load should use the bounded automatic cache");
  await expect(history.getByRole("rowheader", { name: "2026-11-26" })).toBeVisible();
  await expect(history.getByRole("rowheader", { name: "2026-11-27" })).toBeVisible();
  await history.getByRole("button", { name: "刷新记录", exact: true }).click();
  await manualRefreshObserved;

  addSong("7619704199712094354", "刚上传的一首歌", "2026-11-27 11:00", "歌手甲", "published", true);
  await page.clock.fastForward(8_200);
  await expect(history.getByRole("status")).toHaveText("共 4 条上传记录");
  await history.getByRole("button", { name: "今天", exact: true }).click();
  await history.getByLabel("发布平台", { exact: true }).selectOption("fanqie");
  await history.getByLabel("歌手", { exact: true }).fill("歌手甲");
  await history.getByLabel("提示词引擎", { exact: true }).fill("民谣");
  await history.getByLabel("发布状态", { exact: true }).selectOption("published");
  await expect(history.getByRole("status")).toHaveText("共 1 条上传记录");
  await expect(history.getByText("刚上传的一首歌", { exact: true })).toBeVisible();
  await history.getByLabel("歌名", { exact: true }).fill("不存在的歌");
  await expect(history.getByText("当前筛选暂无上传记录")).toBeVisible();

  await history.getByRole("button", { name: "作品ID获取", exact: true }).click();
  const lookup = page.getByRole("dialog", { name: "番茄音乐作品ID获取", exact: true });
  const begin = lookup.getByRole("button", { name: "开始获取", exact: true });
  await expect(lookup.getByLabel("番茄账号", { exact: true })).toHaveValue("");
  await expect(lookup.getByRole("option")).toHaveText(["选择番茄账号", "番茄账号"]);
  await expect(begin).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(lookup).toHaveCount(0);
  assert.deepEqual(workIdCalls, []);

  await history.getByRole("button", { name: "作品ID获取", exact: true }).click();
  await lookup.getByLabel("番茄账号", { exact: true }).selectOption(accountId);
  await expect(begin).toBeEnabled();
  await begin.click();
  await lookup.getByRole("button", { name: "打开专属登录窗口", exact: true }).click();
  await lookup.getByRole("button", { name: "登录后继续", exact: true }).click();
  await expect(lookup.getByText("正在查询《窗边有风》", { exact: true })).toBeVisible();
  lookupStatusError = "WORKSPACE_UNAVAILABLE";
  await expect(lookup.getByRole("alert")).toHaveText("暂时无法读取最新进度。");
  await expect(lookup.getByText("正在查询《窗边有风》", { exact: true })).toBeVisible();
  lookupStatusError = undefined;
  progress = { ...progress, checked: 2, filled: 1, needsReview: 1,
    issues: [{ title: "昨日微雨", outcome: "needs_review", reason: "FANQIE_WORK_ID_LOCAL_TITLE_AMBIGUOUS" }] };
  await expect(lookup.getByText("已检查 2 / 3 首", { exact: true })).toBeVisible();
  await expect(lookup.getByText("昨日微雨", { exact: true })).toBeVisible();
  await lookup.getByRole("button", { name: "停止获取", exact: true }).click();
  await expect(lookup.getByText("已停止", { exact: true })).toBeVisible();
  await lookup.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(history.getByLabel("歌名", { exact: true })).toHaveValue("不存在的歌");
  await expect.poll(() => historyFreshRequests.some(({ fresh, title }) => fresh && title === "不存在的歌")).toBe(true);
  await page.setViewportSize({ width: 420, height: 760 });
  await history.getByRole("button", { name: "作品ID获取", exact: true }).click();
  await expect(lookup.getByLabel("番茄账号", { exact: true })).toHaveValue("");
  await lookup.getByLabel("番茄账号", { exact: true }).selectOption(accountId);
  await expect(lookup.getByText("已停止", { exact: true })).toBeVisible();
  await lookup.getByRole("button", { name: "重新获取", exact: true }).click();
  await expect(lookup.getByText("该账号没有待获取作品ID的上传记录。", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lookup).toHaveCount(0);

  progress = { ...emptyProgress, phase: "running", currentTitle: "窗边有风" };
  await history.getByRole("button", { name: "作品ID获取", exact: true }).click();
  await lookup.getByLabel("番茄账号", { exact: true }).selectOption(accountId);
  await expect(lookup.getByText("正在获取", { exact: true })).toBeVisible();
  lookupStatusError = "WORKSPACE_CHANGED";
  await expect(lookup.getByRole("alert")).toHaveText("当前工作区已变化，请重新打开数据看板。");
  await expect(lookup.getByText("正在获取", { exact: true })).toHaveCount(0);
  await expect(lookup.getByRole("button", { name: "停止获取", exact: true })).toHaveCount(0);
  const statusReads = workIdCalls.length;
  await page.clock.fastForward(5_000);
  assert.equal(workIdCalls.length, statusReads, "an invalidated workspace stops polling");
  await page.keyboard.press("Escape");
  assert.deepEqual(workIdCalls.filter(action => action !== "status"), ["start", "openLogin", "resume", "stop", "start"]);

  await expect(page.getByText("CSV 指标报表", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "＋ 导入 CSV 报表" })).toHaveCount(0);
});
