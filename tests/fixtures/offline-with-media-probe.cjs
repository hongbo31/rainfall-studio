const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const execFile = childProcess.execFile;
const execFileSync = childProcess.execFileSync;
require("./offline-only.cjs");

const allowed = process.env.RAINFALL_TEST_ALLOWED_FFPROBE;
const dataRoot = process.env.RAINFALL_TEST_MEDIA_PROBE_ROOT;
if (!allowed || !path.isAbsolute(allowed) || !/^ffprobe(?:\.exe)?$/u.test(path.basename(allowed)) ||
    !dataRoot || !path.isAbsolute(dataRoot))
  throw Error("INVALID_OFFLINE_MEDIA_PROBE");
const verifiedRoot = fs.realpathSync(dataRoot);
const probeFlags = [
  "-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist",
  "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff,ape,asf,ac3,amr,caf,dts,wv,tta,tak,au,voc",
  "-show_format", "-show_streams", "-of", "json",
];

const permit = execute => (file, args, options, ...callbacks) => {
  const input = Array.isArray(args) && args.at(-1);
  if (file !== allowed || typeof input !== "string" || !path.isAbsolute(input) ||
      args.length !== probeFlags.length + 1 || !probeFlags.every((flag, i) => args[i] === flag))
    throw Error("OFFLINE_MEDIA_COMMAND_FORBIDDEN");
  const relative = path.relative(verifiedRoot, fs.realpathSync(input));
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    throw Error("OFFLINE_MEDIA_INPUT_FORBIDDEN");
  return execute(file, args, { ...options, windowsHide: true, shell: false }, ...callbacks);
};
childProcess.execFile = permit(execFile);
childProcess.execFile[promisify.custom] = permit(execFile[promisify.custom]);
childProcess.execFileSync = permit(execFileSync);
