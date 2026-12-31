// Install in the fixture's page. Each track has its own matching timeline lane.
export function installSplitAudio() {
  window.renderSplitAudio = () => {
    const tracks = document.querySelectorAll('[data-testid="track-volume-slider"]');
    const timeline = document.querySelector("[data-tracks-container]") ?? document.createElement("section");
    timeline.dataset.tracksContainer = "true";
    if (!timeline.isConnected) document.body.append(timeline);
    timeline.replaceChildren();
    tracks.forEach((volume, index) => {
      const header = volume.closest("[data-track-id]") ?? volume;
      header.dataset.trackId ||= "track-" + index;
      const lane = document.createElement("div");
      lane.dataset.trackId = header.dataset.trackId;
      lane.innerHTML = '<div data-clip-id="clip-' + index + '" aria-busy="false">' +
        '<canvas width="192" height="48" class="waveformCanvas-test"></canvas></div>';
      timeline.append(lane);
      const ctx = lane.querySelector("canvas").getContext("2d");
      ctx.fillRect(0, 24, 192, 1);
      ctx.fillRect(90, 16, 24, 16);
    });
  };
}
