import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({ stdin: { contents: 'export { QishuiStudio } from "./src/main/qishui-studio";',
  resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm" });
const { QishuiStudio } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
  <div class="agentComposer-test"><div contenteditable="true" data-testid="agent-composer-editor"></div>
  <button aria-label="发送">发送</button></div>
  <script>
    document.querySelector('[aria-label="发送"]').onclick = () => {
      document.body.dataset.sends = String(Number(document.body.dataset.sends || 0) + 1);
      const row = document.createElement('div');
      row.className = 'assistantMessageRow-test';
      row.dataset.agentMessageId = 'generated-pair';
      row.innerHTML = '<div class="songCard-test songCompletedCard-test" role="button" aria-label="生成甲">' +
        '<button aria-label="更多操作">更多</button></div>' +
        '<div class="songCard-test songCompletedCard-test" role="button" aria-label="生成乙">' +
        '<button aria-label="更多操作">更多</button></div>';
      document.body.append(row);
      [...row.querySelectorAll('button')].forEach((button, index) => button.onclick = () => {
        const entry = document.createElement('div');
        entry.setAttribute('role', 'menuitem');
        entry.textContent = '编辑器';
        entry.onclick = () => {
          entry.remove();
          document.querySelectorAll('[data-testid="track-volume-slider"], [data-testid="track-header"], canvas, .editor-publish')
            .forEach(node => node.remove());
          const header = document.createElement('div');
          header.dataset.testid = 'track-header';
          const trackTitle = document.createElement('span');
          trackTitle.textContent = index ? '生成乙' : '生成甲';
          header.append(trackTitle);
          document.body.append(header);
          const slider = document.createElement('div');
          slider.dataset.testid = 'track-volume-slider';
          slider.style.height = '12px';
          document.body.append(slider);
          const canvas = document.createElement('canvas');
          canvas.width = 100;
          canvas.height = 100;
          canvas.oncontextmenu = event => {
            event.preventDefault();
            const split = document.createElement('div');
            split.setAttribute('role', 'menuitem');
            split.textContent = '音轨分离';
            split.onmouseover = () => {
              const two = document.createElement('div');
              two.setAttribute('role', 'menuitem');
              two.textContent = '2轨 (人声 + 伴奏)';
              two.onclick = () => {
                for (let count = 0; count < 2; count++) {
                  const stem = document.createElement('div');
                  stem.dataset.testid = 'track-volume-slider';
                  stem.style.height = '12px';
                  document.body.append(stem);
                }
                split.remove();
                two.remove();
              };
              document.body.append(two);
            };
            document.body.append(split);
          };
          document.body.append(canvas);
          const publish = document.createElement('button');
          publish.className = 'editor-publish';
          publish.textContent = '发布';
          publish.onclick = () => {
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.className = 'exportModal-test';
            dialog.innerHTML = '<div class="songNameSection-test"><input type="text"></div>' +
              '<button value="MixingAIMastering">智能混音</button>' +
              '<button value="AIMastering">母带</button>' +
              '<div role="radio" aria-label="标准风格">标准</div>' +
              '<div role="radio" aria-label="温暖风格">温暖</div>' +
              '<button>确认导出</button>';
            dialog.querySelector('button:last-child').onclick = () => {
              const title = dialog.querySelector('input').value;
              dialog.remove();
              const result = document.createElement('div');
              result.setAttribute('role', 'dialog');
              result.innerHTML = '<button aria-label="关闭导出弹窗">关闭</button>' +
                '<div data-testid="agent-export-result-card"><span class="songTitle-test"></span></div>' +
                '<button>下载作品</button><button>发布作品</button>';
              result.querySelector('.songTitle-test').textContent = title;
              result.querySelectorAll('button')[0].onclick = () => result.remove();
              result.querySelectorAll('button')[1].onclick = () => {
                const link = document.createElement('a');
                link.href = '/fixture-audio.mp3';
                link.download = title + '.mp3';
                link.click();
              };
              const exported = document.createElement('div');
              exported.className = 'assistantMessageRow-test';
              exported.dataset.agentMessageId = 'exported-' + index;
              const card = document.createElement('div');
              card.className = 'projectExportCard-test';
              card.setAttribute('aria-label', title);
              card.innerHTML = '<button aria-label="更多操作">更多</button>';
              card.querySelector('button').onclick = () => {
                const action = document.createElement('button');
                action.textContent = '发行歌曲';
                action.onclick = () => {
                  action.remove();
                  const reply = document.createElement('div');
                  reply.className = 'assistantMessageRow-test';
                  reply.dataset.agentMessageId = 'issued-' + index;
                  reply.innerHTML = '<span>已完成思考</span><p></p><a>发行链接</a>';
                  reply.querySelector('p').textContent = '《' + title + '》还没发行';
                  reply.querySelector('a').href = '/console/complete-publish-astra?enter_from=astra&issuedId=' + (8100 + index);
                  document.body.append(reply);
                };
                document.body.append(action);
              };
              exported.append(card);
              document.body.append(exported);
              document.body.append(result);
            };
            document.body.append(dialog);
          };
          document.body.append(publish);
        };
        document.body.append(entry);
      });
    };
  </script></body></html>`;

const projects = `<meta charset="utf-8"><span onclick="openProjects()">工程文件</span>
  <section id="projects"></section><script>
  function openProjects() {
    const list = document.querySelector('#projects');
    list.setAttribute('aria-busy', 'true');
    setTimeout(() => {
      for (const [name, id] of [['新项目', 'old'], ['保留的工程', 'keep'], ['新项目', 'current']]) {
        const card = document.createElement('article');
        card.setAttribute('aria-label', name);
        card.innerHTML = '<div></div><div></div><div><div aria-label="更多操作">更多</div></div>';
        card.querySelector('[aria-label="更多操作"]').onclick = () => {
          const menu = document.createElement('div');
          menu.innerHTML = '<span>删除</span>';
          menu.onclick = () => {
            menu.remove();
            setTimeout(() => {
              const dialog = document.createElement('div');
              dialog.setAttribute('role', 'dialog');
              dialog.innerHTML = '<p>确定删除工程吗？</p><button><span>确定</span></button>';
              dialog.querySelector('button').onclick = async () => {
                await deletedProject(id);
                dialog.remove();
                card.remove();
              };
              list.after(dialog);
            }, 150);
          };
          list.after(menu);
        };
        list.append(card);
      }
      list.removeAttribute('aria-busy');
    }, 650);
  }
  </script>`;

for (const [scenario, title] of [
  ["download", "AI 写歌两首归档后删除所有同名工程并关闭本次自动化页面"],
  ["link", "AI 写歌保存汽水发布链接后清理工程文件"],
  ["plan", "AI 写歌计划保存本次发行链接后清理工程并完成"],
  ["blocked", "清理遇到既有确认弹窗时保留导出结果，提示核对工程"],
  ["no-menu", "有新项目但没有匹配的更多操作时正常关页"],
]) test(title, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const otherTab = await context.newPage();
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => { pageErrors.push(error.message); });
  const archived = [];
  const deleted = [];
  const checkpoints = [];
  const releasePageRequests = [];
  await page.exposeFunction("deletedProject", id => {
    deleted.push(id);
    assert.equal(archived.length, scenario === "download" ? 2 : 0);
    assert.equal(checkpoints.at(-1).phase, "exported");
  });
  let sends = 0;
  await page.exposeFunction("sentGeneration", () => { sends++; });
  await page.route("https://music.douyin.com/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith("/console/")) releasePageRequests.push(pathname);
    if (pathname === "/fixture-audio.mp3") return route.fulfill({ status: 200, contentType: "audio/mpeg",
      headers: { "Content-Disposition": 'attachment; filename="fixture.mp3"' }, body: "fixture audio" });
    const assets = scenario === "blocked" ? projects + '<button onclick="deletedProject(\'wrong\')"><span>确定</span></button>'
      : scenario === "no-menu" ? projects.replaceAll("更多操作", "查看操作") : projects;
    const body = pathname === "/studio/assets" ? assets
      : html.replace("document.body.dataset.sends =", "sentGeneration(); document.body.dataset.sends =");
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
  });
  const accountId = "11111111-1111-4111-8111-111111111111";
  const requestId = "22222222-2222-4222-8222-222222222222";
  const settings = { accountId, promptTemplateId: null, songType: "vocal", region: "global",
    artistLink: "none", voice: "female" };
  const input = { accountId, requestId, writingMode: "ai", aiSong: { modelCategory: "auto",
    inspiration: "创作两首歌曲", materials: { referenceImages: [], characters: [], scenes: [] } },
  creationMode: "inspiration", inspiration: "", style: "", lyrics: "", titleA: "发布甲", titleB: "发布乙",
  exportMode: "mixing-mastering", masteringStyle: "standard",
  publication: scenario === "download" ? { platform: "migu", accountId, templateId: "33333333-3333-4333-8333-333333333333" }
    : { platform: "qishui" } };
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-qishui-export-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const studio = new QishuiStudio(root, async checkpoint => { checkpoints.push(checkpoint); });
  const plan = scenario === "plan" ? { runId: "fixture-plan", check: async () => {} } : undefined;
  studio.start(input, settings, () => {}, async () => page, plan, undefined, undefined,
    async (file, variant, title, lyrics) => {
      assert.ok((await fs.stat(file)).size > 0);
      archived.push({ variant, title, lyrics });
    });
  let status;
  const deadline = Date.now() + (scenario === "no-menu" ? 12_000 : 30_000);
  do {
    status = studio.status(accountId);
    if (status?.state === "completed" || status?.state === "failed" || status?.state === "unknown") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.equal(status?.state, "completed", JSON.stringify({ status, pageErrors,
    body: !page.isClosed() && await page.locator("body").innerText() }));
  assert.equal(sends, 1);
  assert.deepEqual(archived.map(item => [item.variant, item.title]), scenario === "download" ? [["A", "发布甲"], ["B", "发布乙"]] : []);
  assert.deepEqual(checkpoints.map(item => item.phase), ["generating", "exporting", "exported"]);
  if (scenario !== "download") {
    assert.equal(status.releaseUrl, "https://music.douyin.com/console/complete-publish-astra?enter_from=astra&issuedId=8100");
    assert.equal(checkpoints.at(-1).releaseUrl, status.releaseUrl);
  }
  assert.deepEqual(releasePageRequests, []);
  assert.deepEqual(deleted, ["blocked", "no-menu"].includes(scenario) ? [] : ["old", "current"]);
  assert.equal(status.warnings?.includes("QISHUI_PROJECT_CLEANUP_UNVERIFIED") ?? false, scenario === "blocked");
  assert.equal(page.isClosed(), true);
  assert.equal(otherTab.isClosed(), false);
});
