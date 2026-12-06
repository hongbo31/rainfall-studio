export type LyricSimilarityMatch = { referenceTitle: string; matchedLines: string[] };
export type LyricSimilarityCandidate = { title: string; lyrics: string };

type LyricLine = { original: string; normalized: string; han: number; words: number };

function parseLines(lyrics: string): LyricLine[] {
  return lyrics.split(/\r?\n/u).flatMap(line => {
    const original = line.trim().replace(/^[>\-*•\s]+/u, "").replace(/[\s>*•]+$/u, "");
    if (!original || /^\s*[\[【(（].*[\]】)）]\s*$/u.test(original)) return [];
    const normalized = original.normalize("NFKC").toLocaleLowerCase("zh-CN")
      .replace(/[\p{P}\p{Z}\p{S}\s]/gu, "");
    if (!normalized || /^(?:verse|chorus|bridge|intro|outro|hook|prechorus|interlude|主歌|副歌|桥段|前奏|间奏|尾声)\d*$/iu.test(normalized)) return [];
    const han = (normalized.match(/\p{Script=Han}/gu) ?? []).length;
    const words = normalized.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0;
    return [{ original, normalized, han, words }];
  });
}

function lineHasEnoughSignal(line: LyricLine) {
  // One distinctive Chinese line or a substantial Latin line is high confidence.
  if (line.han >= 7) return new Set([...line.normalized.matchAll(/\p{Script=Han}/gu)].map(match => match[0])).size >= 5;
  return line.words >= 9 && new Set(line.normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).size >= 6;
}

function pairHasEnoughSignal(first: LyricLine, second: LyricLine) {
  return first.han + second.han >= 12 || first.words + second.words >= 12;
}

/**
 * Conservative local comparison: only exact, substantial lyric lines or two
 * adjacent lines are reported. No historical lyrics are returned to a model.
 */
export function findLyricSimilarity(lyrics: string, candidates: readonly LyricSimilarityCandidate[]): LyricSimilarityMatch | undefined {
  const current = parseLines(lyrics);
  if (!current.length) return;
  const currentLines = new Map(current.map(line => [line.normalized, line]));
  const currentPairs = new Map<string, [LyricLine, LyricLine]>();
  for (let index = 0; index + 1 < current.length; index++) {
    const first = current[index]!, second = current[index + 1]!;
    if (pairHasEnoughSignal(first, second)) currentPairs.set(`${first.normalized}\n${second.normalized}`, [first, second]);
  }

  for (const candidate of candidates) {
    const previous = parseLines(candidate.lyrics);
    for (let index = 0; index + 1 < previous.length; index++) {
      const first = previous[index]!, second = previous[index + 1]!;
      const pair = currentPairs.get(`${first.normalized}\n${second.normalized}`);
      if (pair) return { referenceTitle: candidate.title, matchedLines: pair.map(line => line.original) };
      const single = currentLines.get(first.normalized);
      if (single && lineHasEnoughSignal(first)) return { referenceTitle: candidate.title, matchedLines: [single.original] };
    }
    const last = previous.at(-1);
    if (last) {
      const single = currentLines.get(last.normalized);
      if (single && lineHasEnoughSignal(last)) return { referenceTitle: candidate.title, matchedLines: [single.original] };
    }
  }
  return;
}
