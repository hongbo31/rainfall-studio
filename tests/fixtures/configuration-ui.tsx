import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context } from "../../src/renderer/context";
import ConfigurationCenter from "../../src/renderer/pages/ConfigurationCenter";
import PlatformAccounts from "../../src/renderer/pages/PlatformAccounts";
const data = {
  mode: "production",
  works: [],
  artists: [{ id: "artist-a", name: "默认艺人甲" }],
  accounts: [
    { id: "fanqie", provider: "fanqie", name: "番茄测试账号", authStatus: "local_only" },
    {
      id: "net",
      provider: "netease",
      name: "云音乐账号",
      authStatus: "local_only",
    },
    {
      id: "tme",
      provider: "tme",
      name: "腾讯本地备注",
      authStatus: "not_connected",
    },
    {
      id: "qq",
      provider: "qqmusic",
      name: "QQ本地备注",
      authStatus: "local_only",
    },
    { id: "suno", provider: "suno", name: "生成平台不应出现" },
  ],
  platformConfigurations: [],
  batches: [],
  units: [],
  targets: [],
  exceptions: [],
  budget: { costLimit: 0, candidateLimit: 0 },
  resources: { submissions: [] },
  tools: {},
  bindings: [],
};
const value: any = {
  data,
  runtime: { mode: "production" },
  call: async () => {},
  notify: () => {},
  go: () => {},
  exportArtifact: () => {},
  importAsset: () => {},
};
export function renderConfiguration(initialCategory?: "models" | "inbox") {
  return renderToStaticMarkup(
    <Context.Provider value={value}>
      <ConfigurationCenter initialCategory={initialCategory} />
    </Context.Provider>,
  );
}
export function renderAccountManagement(provider = "tme") {
  return renderToStaticMarkup(
    <Context.Provider value={value}>
      <PlatformAccounts initialProvider={provider} />
    </Context.Provider>,
  );
}
