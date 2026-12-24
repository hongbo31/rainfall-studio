import type { LyricStyleSource } from "../shared/lyric-styles";
import type { PromptSummary } from "../shared/prompt-library";

export function fanqieStyleName(source: LyricStyleSource, prompts?: PromptSummary[], error?: unknown) {
  if (source.lyricStyleId) return source.lyricStyleId;
  if (!source.promptTemplateId) return "未关联提示词";
  return prompts?.find(prompt => prompt.id === source.promptTemplateId)?.name
    ?? (error ? "提示词引擎读取失败" : prompts ? "提示词引擎不可用" : "正在读取提示词引擎…");
}
