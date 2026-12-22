const automaticUpdateRelaunchFlag = "--rainfall-automatic-update-relaunch";

export function canRelaunchUpdateInBackground(
  window: { isVisible(): boolean; isMinimized(): boolean }, backgroundEnabled: boolean,
) {
  return backgroundEnabled && (!window.isVisible() || window.isMinimized());
}

export function updateRelaunchArguments(root: string, automatic: boolean, background: boolean) {
  const args = ["--rainfall-data-root", root];
  if (automatic || background) args.push("--rainfall-background");
  if (automatic) args.push(automaticUpdateRelaunchFlag);
  return args;
}

export function showDesktopWindowOnStartup(argv: readonly string[], backgroundEnabled: boolean) {
  return !argv.includes(automaticUpdateRelaunchFlag) &&
    (!argv.includes("--rainfall-background") || !backgroundEnabled);
}
