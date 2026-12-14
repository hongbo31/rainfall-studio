import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/main/qishui-browser-window.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { setQishuiWindowMode } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("Qishui keeps the same form window minimized until the user opens it", async () => {
  const states = [];
  let windowState = "normal";
  let detached = 0;
  const page = {
    context: () => ({ async newCDPSession(target) {
      assert.equal(target, page);
      return {
        async send(method, input) {
          if (method === "Browser.getWindowForTarget") return { windowId: 42, bounds: { windowState } };
          assert.equal(method, "Browser.setWindowBounds");
          assert.equal(input.windowId, 42);
          windowState = input.bounds.windowState;
          states.push(windowState);
        },
        async detach() { detached++; },
      };
    } }),
  };
  await setQishuiWindowMode(page, "background");
  await setQishuiWindowMode(page, "background");
  await setQishuiWindowMode(page, "visible");
  assert.deepEqual(states, ["minimized", "normal"]);
  assert.equal(detached, 3);
});
