import { recordLegacyUpdate } from "./legacy-update-relaunch";

// Installation hooks must finish without acquiring the workbench instance lock.
if (require("electron-squirrel-startup")) {
  recordLegacyUpdate(process.execPath, process.argv.slice(1));
} else {
  require("./bootstrap");
}
