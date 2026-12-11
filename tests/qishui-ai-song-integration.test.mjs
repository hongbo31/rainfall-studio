import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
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
          header.textContent = index ? '生成乙' : '生成甲';
          document.body.append(header);
          const slider = document.createElement('div');
          slider.dataset.testid = 'track-volume-slider';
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
                '<button>下载作品</button>';
              result.querySelector('.songTitle-test').textContent = title;
              result.querySelectorAll('button')[0].onclick = () => result.remove();
              result.querySelectorAll('button')[1].onclick = () => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob(['audio:' + title], { type: 'audio/mpeg' }));
                link.download = title + '.mp3';
                link.click();
              };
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

test("计划中心 AI 写歌通过 Main 一次发送、两首各归档、完成检查点", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  await page.route("https://music.douyin.com/**", route => route.fulfill({ status: 200,
    contentType: "text/html; charset=utf-8", body: html }));
  const accountId = "11111111-1111-4111-8111-111111111111";
  const requestId = "22222222-2222-4222-8222-222222222222";
  const settings = { accountId, promptTemplateId: null, songType: "vocal", region: "global",
    artistLink: "none", voice: "female" };
  const input = { accountId, requestId, writingMode: "ai", aiSong: { modelCategory: "auto",
    inspiration: "创作两首歌曲", materials: { referenceImages: [], characters: [], scenes: [] } },
  creationMode: "inspiration", inspiration: "", style: "", lyrics: "", titleA: "发布甲", titleB: "发布乙",
  exportMode: "mixing-mastering", masteringStyle: "standard",
  publication: { platform: "migu", accountId, templateId: "33333333-3333-4333-8333-333333333333" } };
  const checkpoints = [];
  const archived = [];
  const studio = new QishuiStudio(process.cwd(), async checkpoint => { checkpoints.push(checkpoint); });
  studio.start(input, settings, () => {}, async () => page, undefined, undefined, undefined,
    async (file, variant, title, lyrics) => {
      assert.ok((await fs.stat(file)).size > 0);
      archived.push({ variant, title, lyrics });
    });
  let status;
  const deadline = Date.now() + 20_000;
  do {
    status = studio.status(accountId);
    if (status?.state === "completed" || status?.state === "failed" || status?.state === "unknown") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.equal(status?.state, "completed", JSON.stringify(status));
  assert.equal(await page.locator("body").getAttribute("data-sends"), "1");
  assert.deepEqual(archived.map(item => [item.variant, item.title]), [["A", "发布甲"], ["B", "发布乙"]]);
  assert.deepEqual(checkpoints.map(item => item.phase), ["generating", "exporting", "exporting", "exported"]);
});
