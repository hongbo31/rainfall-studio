import { comparableLyricTitle } from "../shared/lyric-writing";

export const lyricTitleSlots = ["title", "alternateTitle"] as const;
export type LyricTitles = Record<typeof lyricTitleSlots[number], string>;

export function retainUniqueLyricTitles(
  titles: Partial<LyricTitles>, history: readonly string[], rejected: readonly string[] = [],
) {
  const retained: Partial<LyricTitles> = {};
  const rejectedTitles = new Map(rejected.map(title => [comparableLyricTitle(title), title]));
  const used = new Set([...history.map(comparableLyricTitle), ...rejectedTitles.keys()]);
  for (const slot of lyricTitleSlots) {
    const title = titles[slot];
    if (!title) continue;
    const key = comparableLyricTitle(title);
    if (!key || used.has(key)) {
      // A repeated A/B name can still be legitimate in the first slot.
      if (!Object.values(retained).some(value => comparableLyricTitle(value) === key))
        rejectedTitles.set(key, title);
      continue;
    }
    retained[slot] = title;
    used.add(key);
  }
  return { retained, rejected: [...rejectedTitles.values()] };
}
