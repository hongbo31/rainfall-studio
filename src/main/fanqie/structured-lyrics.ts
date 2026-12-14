const section = /^(?:(?:intro|verse|chorus|pre[- ]?chorus|post[- ]?chorus|final chorus|bridge|outro|interlude|instrumental|solo)(?:\s+\d+)?|(?:前奏|主歌|副歌|预副歌|桥段|间奏|尾声|尾奏)(?:\s*\d+)?)(?:\s*[|·]\s*[^\[\]]+)?$/iu;
const energy = /^(?:energy|能量)\s*\d+$/iu;
const bracketLine = /^(?:\[[^\[\]]+\]\s*)+$/u;
const endDirection = /^(?:\(\s*收声\s*\)|（\s*收声\s*）)$/u;

function isProductionDirection(line: string) {
  const text = line.trim();
  if (endDirection.test(text)) return true;
  if (!bracketLine.test(text)) return false;
  return Array.from(text.matchAll(/\[([^\[\]]+)\]/gu), match => match[1].trim())
    .every(tag => section.test(tag) || energy.test(tag));
}

export function structuredLyricsForFanqie(lyrics: string) {
  return lyrics.replace(/\r\n?/gu, "\n").split("\n").filter(line => !isProductionDirection(line)).join("\n");
}
