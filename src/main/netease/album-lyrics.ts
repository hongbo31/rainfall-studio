import type { Locator } from "playwright-core";
import { type AlbumControls, field, normalize, uploadTimeout, visible } from "./album-controls";

const editorSelector = 'textarea:visible, [contenteditable=true]:visible, [contenteditable="plaintext-only"]:visible';
const invisible = /[\u200b\ufeff]/gu;

// Preserve the original TXT and sung lines. Normalize only editor formatting on readback.
export function sungText(lyrics: string) {
  return lyrics.replace(/\[(?:声音断裂|换气哽咽|轻声|哭腔)\]/gu, "").replace(invisible, "")
    .replace(/\r\n?/gu, "\n").replace(/[ \t]+$/gmu, "").trim();
}

export function lyricBody(value: string) {
  return value.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/gu, "").replace(invisible, "").replace(/\s+/gu, "");
}

export function lyricLines(value: string) {
  return value.replace(invisible, "").replace(/\r\n?/gu, "\n").split("\n")
    .map(line => line.trim().replace(/[ \t\u00a0]+/gu, " ")).filter(Boolean).join("\n");
}

export function lyricInput(editor: Locator) {
  return editor.locator(editorSelector).and(editor.locator(
    ':not(.ql-clipboard, .ql-clipboard *, [aria-hidden=true], [aria-hidden=true] *, [hidden], [hidden] *)'));
}

export function readLyric(input: Locator) {
  return input.evaluate(node => {
    if (node instanceof HTMLTextAreaElement) return node.value;
    // Quill keeps its instructions in an empty editor. A pending render may expose text
    // but still show the placeholder: wait for the controlled component to commit it.
    if (node.classList.contains("ql-blank")) return "";
    // Quill uses one paragraph per line. innerText alone can add a second newline between paragraphs.
    if (node.matches(".ql-editor") && node.children.length && Array.from(node.childNodes).every(
      child => child instanceof HTMLParagraphElement)) {
      return Array.from(node.children, paragraph => (paragraph as HTMLElement).innerText.trimEnd()).join("\n");
    }
    return (node as HTMLElement).innerText;
  }, undefined, { timeout: 2000 });
}

// Only the editor write is repeatable. Never retry a song upload, recognition or save here.
export async function writeLyric(ui: AlbumControls, form: Locator, songTitle: string, text: string, position: number,
  progress: (message: string) => void, uploaded: () => Promise<boolean>) {
  const row = field(form, "lyricObj", "歌词");
  const input = lyricInput(row);
  const title = form.locator('input[placeholder*="输入歌曲名"]:visible');
  const expected = lyricLines(text);
  const prefix = `第${position}首歌词`;
  const editable = async () => {
    // The row can be rebuilt after upload, including while applying the template.
    await ui.wait(async () => {
      if (!await uploaded() || await title.count() !== 1) return false;
      if (normalize(await title.inputValue({ timeout: 1500 })) !== normalize(songTitle))
        throw Error(prefix + "所在表单歌曲名已变化，请核对当前歌曲。");
      const count = await input.count();
      if (count > 1) throw Error(prefix + "匹配到多个编辑框，请核对本首歌曲。");
      return count === 1 && await input.isEditable({ timeout: 1000 }).catch(() => false);
    }, prefix + "等待歌曲上传成功和编辑框就绪超时，请核对本首上传状态。", uploadTimeout);
  };
  const read = async () => lyricLines(await readLyric(input));
  const stable = async () => {
    let consecutive = 0;
    return ui.until(async () => {
      if (await input.count() !== 1 || await read().catch(() => null) !== expected) consecutive = 0;
      else consecutive++;
      return consecutive >= 3;
    }, 2500);
  };
  if (!lyricBody(text)) throw Error(prefix + "缺少正文，请检查同名 TXT。");
  for (let attempt = 0; attempt < 3; attempt++) {
    await editable();
    await input.scrollIntoViewIfNeeded({ timeout: 5000 });
    ui.guard();
    const limit = await input.evaluate(node => node instanceof HTMLTextAreaElement ? node.maxLength : -1);
    if (limit >= 0 && text.length > limit)
      throw Error(`${prefix}共${text.length}字符，官网允许${limit}字符，请核对同名 TXT。`);
    let previous = await read();
    if (previous === expected) {
      if (await stable()) return;
      previous = await read();
    }
    if (previous && (!attempt || !expected.startsWith(previous) && lyricBody(previous) !== lyricBody(text)))
      throw Error(prefix + "已有其他内容，已保留原表单，请核对同名 TXT。");
    if (attempt) progress(`${prefix}回读异常，正在原表单修复（${attempt}/2）`);
    else progress(prefix + "正在填写同名 TXT 并核对分行");
    ui.guard();
    try {
      if (!attempt) {
        await input.fill(text, { timeout: 5000 });
      } else {
        // Reselect the live editor after a controlled form replaces its DOM on blur.
        await input.focus({ timeout: 3000 });
        await input.selectText({ timeout: 3000 });
        ui.guard();
        if (await read() !== previous || !await input.evaluate(node => {
          if (node !== document.activeElement) return false;
          if (node instanceof HTMLTextAreaElement)
            return node.selectionStart === 0 && node.selectionEnd === node.value.length;
          const selection = window.getSelection();
          return node instanceof HTMLElement && (!node.innerText.trim() ||
            !!selection && node.contains(selection.anchorNode) && node.contains(selection.focusNode) &&
              selection.toString().replace(/\s+/gu, "") === node.innerText.replace(/\s+/gu, ""));
        })) continue;
        ui.guard();
        const quill = await input.evaluate(node => node.matches(".ql-editor[contenteditable=true]"));
        if (quill && text.includes("\n")) {
          // Rebuild individual Quill paragraphs when a single multiline insertion gets flattened.
          for (const [i, line] of text.split("\n").entries()) {
            ui.guard();
            if (!await input.evaluate(node => node === document.activeElement))
              throw Error("LYRIC_FOCUS_LOST");
            if (i) await input.press("Enter", { timeout: 2000 });
            if (line) await ui.page.keyboard.insertText(line);
          }
        } else {
          await ui.page.keyboard.insertText(text);
        }
      }
      await input.blur({ timeout: 2000 });
    } catch {
      ui.guard();
      if (ui.page.isClosed()) throw Error("NETEASE_ALBUM_WINDOW");
      if (attempt === 2 && !await input.count()) throw Error(prefix + "编辑器已消失，请核对本首歌曲。");
    }
    if (await stable()) return;
    if (await visible(row.getByText(/超出字数|超出长度|超过字数|歌词过长|超过上限/u)).count())
      throw Error(prefix + "超过官网提示的长度限制，请核对同名 TXT。");
  }
  await editable();
  const actual = (await read()).length;
  throw Error(`${prefix}两次补填后仍不一致，正文${expected.length}字，官网回读${actual}字。请核对当前页，勿重复上传。`);
}
