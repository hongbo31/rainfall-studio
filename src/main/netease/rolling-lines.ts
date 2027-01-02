// Browser-side reader shared by Playwright and the temporary original-tab helper.
// It must serialize without any module-level bindings.
export function rollingLines(root: Element) {
  const result: { text: string; timed: boolean }[] = [];
  const timestamp = /^\[?\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]?$/u;
  const placeholder = /^(?:[-—–]+|--:--(?:[.:]---)?)$/u;
  const rows = root.querySelectorAll<HTMLElement>('[class*="lyricList--"] > li');
  const items = rows.length ? rows : root.querySelectorAll<HTMLElement>('[class*="lyricItem--"], [class*="lyricRow--"], [role=row], tr, li');
  for (const item of items) {
    if (!item.getClientRects().length || item.closest('[aria-hidden=true], [hidden]')) continue;
    const line = item.querySelector<HTMLElement>('[class*="lyric--"], [class*="lyricText--"], [data-lyric-text]');
    // A completed time cell can contain nested controls, or split seconds and
    // fractions into separate spans. Read the whole column, never a lyric or player.
    const clock = item.querySelector<HTMLElement>('[class*="time--"], [data-lyric-time]');
    if (line && clock && !line.contains(clock)) {
      const input = clock.querySelector<HTMLInputElement>("input");
      const value = input?.value || clock.innerText;
      const mark = value.replace(/[\s\u200b\ufeff]/gu, "").replace(/：/gu, ":").replace(/．/gu, ".");
      const text = line.innerText.trim();
      if (text) result.push({text, timed:timestamp.test(mark)});
      continue;
    }
    const parts = Array.from(item.querySelectorAll<HTMLElement>("span, div, time, input, td, [role=cell]"))
      .filter(node => !node.childElementCount && node.getClientRects().length && !line?.contains(node))
      .map(node => (node instanceof HTMLInputElement ? node.value : node.innerText).trim()).filter(Boolean);
    const full = item.innerText.trim();
    const mark = parts.find(value => timestamp.test(value) || placeholder.test(value)) ??
      full.match(/^(\[?\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]?|[-—–]+)\s+/u)?.[1];
    if (!line && !mark && !full.startsWith("[")) continue;
    const text = line?.innerText ?? (mark ? full.replace(mark, "") : full);
    if (!text.trim()) continue;
    result.push({ text, timed: mark ? timestamp.test(mark) : /^\[\d{1,3}:[0-5]\d[.:]\d{1,3}\]/u.test(full) });
  }
  // The studio also renders plain divs with hashed classes. Pair only sibling
  // timestamp/line cells; the player's two clocks have no lyric sibling.
  if (!result.length) {
    for (const node of root.querySelectorAll<HTMLElement>("div, span, time, input")) {
      if (node.childElementCount || !node.getClientRects().length || node.closest('[aria-hidden=true], [hidden]')) continue;
      const mark = (node instanceof HTMLInputElement ? node.value : node.innerText).trim();
      if (!timestamp.test(mark) && !placeholder.test(mark)) continue;
      const cell = node.nextElementSibling ?? (node.parentElement?.childElementCount === 1
        ? node.parentElement.nextElementSibling : null);
      if (!(cell instanceof HTMLElement) || !cell.getClientRects().length || cell.closest('[aria-hidden=true], [hidden]')) continue;
      const text = cell.innerText.trim();
      if (text && !timestamp.test(text) && !placeholder.test(text)) result.push({text, timed:timestamp.test(mark)});
    }
  }
  if (result.length) return result;
  // Older versions render the result as LRC text, without a separate time column.
  const preview = root.querySelector<HTMLElement>(".ql-editor, textarea");
  const value = preview instanceof HTMLTextAreaElement ? preview.value : preview?.innerText;
  if (!value || !/^\s*\[\d{1,3}:[0-5]\d[.:]\d{1,3}\]/mu.test(value)) return [];
  return value.split(/\r?\n/u).filter(line => line.trim()).map(text => ({
    text, timed: /^\s*\[\d{1,3}:[0-5]\d[.:]\d{1,3}\]/u.test(text),
  }));
}
