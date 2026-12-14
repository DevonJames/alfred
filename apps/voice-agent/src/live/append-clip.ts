/** GPT-Live caps each appendThinking/appendCommentary at 500 tokens. Stay under. */
export const MAX_APPEND_TOKENS = 450;

/** Rough GPT-Live token estimate for append clipping (dense legal/research text). */
export function estimateAppendTokens(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words * 1.35 + text.length / 8));
}

export function clipAppend(text: string, maxTokens = MAX_APPEND_TOKENS): string {
  if (estimateAppendTokens(text) <= maxTokens) return text;
  const words = text.trim().split(/\s+/).filter(Boolean);
  let kept = "";
  for (const word of words) {
    const next = kept ? `${kept} ${word}` : word;
    if (estimateAppendTokens(`${next}\n…[truncated]`) > maxTokens) break;
    kept = next;
  }
  return kept ? `${kept}\n…[truncated]` : `${text.slice(0, 800)}\n…[truncated]`;
}

/** Split a long spoken brief into several GPT-Live appends under the token cap. */
export function chunkAppend(text: string, maxTokens = MAX_APPEND_TOKENS): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (estimateAppendTokens(trimmed) <= maxTokens) return [trimmed];
  const sentences = trimmed.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [trimmed];
  const chunks: string[] = [];
  let current = "";
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const next = current ? `${current} ${sentence}` : sentence;
    if (estimateAppendTokens(next) <= maxTokens) {
      current = next;
      continue;
    }
    if (current) chunks.push(current);
    if (estimateAppendTokens(sentence) <= maxTokens) {
      current = sentence;
    } else {
      chunks.push(clipAppend(sentence, maxTokens).replace(/\n…\[truncated]$/, "…"));
      current = "";
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
