import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context } from "../../src/renderer/context";
import { LyricsPublicationPanel } from "../../src/renderer/components/LyricsPublicationPanel";
export function renderLyrics() {
  return renderToStaticMarkup(
    <Context.Provider
      value={
        {
          data: { mode: "production", works: [{ id: "fixture-work", assets: {} }] },
          call: async () => {},
          importAsset: async () => {},
          notify: () => {},
        } as any
      }
    >
      <LyricsPublicationPanel workId="fixture-work" beforeAction={async () => {}} onChanged={async () => {}} />
    </Context.Provider>,
  );
}
