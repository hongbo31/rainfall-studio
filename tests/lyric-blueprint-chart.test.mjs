import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const source = buildSync({
  stdin: {
    contents: "export { fetchLyricBlueprintChart } from './src/core/lyric-blueprint-chart'; export { nodeHttpsTransport } from './src/core/workflow/yourmusic';",
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const factory = compileFunction(source, ["module", "exports", "require"]);
const require = createRequire(import.meta.url);
let lookups = 0;
const compiled = { exports: {} };
factory(compiled, compiled.exports, name => {
  if (name === "node:dns") return { promises: { lookup() { lookups++; throw Error("UNEXPECTED_LOOKUP"); } } };
  return require(name);
});
const { fetchLyricBlueprintChart, nodeHttpsTransport } = compiled.exports;
const chartUrl = "https://music.163.com/discover/toplist?id=5059642708";
const chartResponse = (html, status = 200) => ({ status, headers: { "content-type": "text/html; charset=UTF-8" }, body: html });
const chartHtml = (rows, id = "5059642708") => [
  "<title>国风 &amp; 叙事 - 排行榜 - 网易云音乐</title>",
  '<div id="song-list-pre-cache" data-key="song_toplist-' + id + '"></div>',
  '<textarea id="song-list-pre-data">' + JSON.stringify(rows) + "</textarea>",
].join("\n");

test("reads ranked track identities from the public chart and uses Beijing's observation date", async () => {
  const calls = [];
  const rows = [
    { id: 79, name: "一页春", artists: [{ name: "甲" }, { name: "乙" }] },
    { id: 79, name: "重复", artists: [{ name: "重复歌手" }] },
    { id: 80, name: "缺少歌手", artists: [] },
    { id: 81, name: "两盏灯 &amp; 一面窗", artists: [{ name: "丙" }] },
  ];
  const tracks = await fetchLyricBlueprintChart(chartUrl, {
    now: new Date("2026-12-04T16:01:00Z"),
    transport: async request => {
      calls.push(request);
      return chartResponse(chartHtml(rows));
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].purpose, "lyric_blueprint_chart");
  assert.equal(calls[0].url, chartUrl);
  assert.equal(calls[0].headers, undefined);
  assert.equal(calls[0].body, undefined);
  assert.deepEqual(tracks, [
    {
      title: "一页春", artist: "甲 / 乙", trackUrl: "https://music.163.com/song?id=79",
      sourceUrl: chartUrl, sourceName: "国风 & 叙事", observedOn: "2026-12-05", rank: 1,
    },
    {
      title: "两盏灯 & 一面窗", artist: "丙", trackUrl: "https://music.163.com/song?id=81",
      sourceUrl: chartUrl, sourceName: "国风 & 叙事", observedOn: "2026-12-05", rank: 4,
    },
  ]);
});

test("rejects redirects, login and unexpected chart pages instead of replacing the pool", async () => {
  const rows = [{ id: 79, name: "一页春", artists: [{ name: "甲" }] }];
  await assert.rejects(fetchLyricBlueprintChart(chartUrl, {
    transport: async () => ({ status: 302, headers: { location: "https://music.163.com/login" }, body: null }),
  }), /LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED/);
  for (const response of [
    chartResponse("<title>登录 - 网易云音乐</title>"),
    chartResponse(chartHtml(rows, "3778678")),
    chartResponse(chartHtml([])),
    { ...chartResponse(chartHtml(rows)), headers: { "content-type": "application/json" } },
  ]) {
    await assert.rejects(fetchLyricBlueprintChart(chartUrl, { transport: async () => response }),
      /LYRIC_BLUEPRINT_SOURCE_INVALID/);
  }
});

test("only official HTTPS chart routes with one numeric id can reach the transport", async () => {
  const rejected = [
    "http://music.163.com/discover/toplist?id=5059642708",
    "https://music.163.com/playlist?id=5059642708",
    "https://music.163.com/song?id=5059642708",
    "https://music.163.com/discover/toplist?id=5059642708&next=https://localhost",
    "https://music.163.com/discover/toplist?id=5059642708&id=3778678",
    "https://music.163.com/discover/toplist?id=5059642708#",
    "https://music.163.com:444/discover/toplist?id=5059642708",
    "https://owner:token@music.163.com/discover/toplist?id=5059642708",
    "https://music.163.com.example.com/discover/toplist?id=5059642708",
    "https://127.0.0.1/discover/toplist?id=5059642708",
  ];
  let requests = 0;
  for (const url of rejected) {
    await assert.rejects(fetchLyricBlueprintChart(url, { transport: async () => { requests++; } }),
      /LYRIC_BLUEPRINT_SOURCE_UNSUPPORTED/);
  }
  assert.equal(requests, 0);
});

test("shared HTTPS boundary bars credentials, other methods and general access to the chart host", async () => {
  const request = { method: "GET", url: chartUrl, purpose: "lyric_blueprint_chart" };
  for (const input of [
    { ...request, purpose: undefined },
    { ...request, method: "POST" },
    { ...request, body: { action: "test" } },
    { ...request, binary: true },
    { ...request, headers: { Cookie: "fixture" } },
    { ...request, headers: { Authorization: "fixture" } },
    { ...request, url: "https://api.deepseek.com/models" },
  ]) {
    await assert.rejects(nodeHttpsTransport(input), /HTTP_HOST_REJECTED/);
  }
  assert.equal(lookups, 0);
});

test("aborted chart sync never asks the transport for metadata", async () => {
  const signal = AbortSignal.abort(Error("停止同步"));
  let requests = 0;
  await assert.rejects(fetchLyricBlueprintChart(chartUrl, { signal, transport: async () => { requests++; } }), /停止同步/);
  assert.equal(requests, 0);
});

test("copied chart link is normalized before fetching and tracks use shared field limits", async () => {
  const copiedLink = "https://music.163.com/#/discover/toplist?id=5059642708";
  const tracks = await fetchLyricBlueprintChart(copiedLink, {
    transport: async request => {
      assert.equal(request.url, chartUrl);
      return chartResponse(chartHtml([
        { id: 77, name: "歌".repeat(181), artists: [{ name: "甲" }] },
        { id: 79, name: "一页春", artists: [{ name: "甲" }] },
      ]));
    },
  });
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].rank, 2);
  assert.equal(tracks[0].sourceUrl, chartUrl);
});

test("keeps all valid source rows when they exceed the 500-track usage history", async () => {
  const rows = Array.from({ length: 501 }, (_, index) => ({
    id: index + 1, name: "曲目 " + (index + 1), artists: [{ name: "甲" }],
  }));
  const tracks = await fetchLyricBlueprintChart(chartUrl, { transport: async () => chartResponse(chartHtml(rows)) });
  assert.equal(tracks.length, 501);
  assert.equal(tracks.at(-1).rank, 501);
});
