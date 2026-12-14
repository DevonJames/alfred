/**
 * Group Live transcript finals into turns that are likely one person.
 * Same rules as the iOS Talk client.
 */

export type TimedTranscriptLine = {
  text: string;
  atMs: number;
};

/** Pause still likely inside one person's turn. */
export const SAME_SPEAKER_GAP_MS = 3_500;
/** A continuation ("and…", "because…") can stretch a little further. */
export const CONTINUATION_GAP_MS = 8_000;

export function groupSpeakerTurns(
  lines: TimedTranscriptLine[],
  gapMs = SAME_SPEAKER_GAP_MS,
): string[] {
  const groups: string[] = [];
  let current = "";
  let lastAt: number | null = null;

  for (const line of foldGrowingDrafts(lines)) {
    const text = line.text.trim();
    if (!text) continue;
    const gap = lastAt == null ? 0 : line.atMs - lastAt;
    if (!current || (gap > gapMs && !(gap <= CONTINUATION_GAP_MS && isContinuation(text)))) {
      if (current) groups.push(current);
      current = text;
    } else {
      current = `${current} ${text}`;
    }
    lastAt = line.atMs;
  }

  if (current) groups.push(current);
  return groups;
}

/** What Alfred should say when Help is pressed on a grouped turn. */
export function nvcLiveHelpPrompt(statement: string): string {
  const line = statement.trim();
  return [
    "NVC LIVE HELP. Speak now, once, then stop.",
    "The quoted words are what the other person just said to Devon. They are not a script.",
    "Do not rephrase, translate, or repeat that statement in NVC form.",
    "Speak Devon's reply to them, out loud, as Devon would say it.",
    "Respond with NVC: first an empathic guess of their feeling and the need under it, then — only if it helps — Devon's own observation, feeling, need, or clear request.",
    "The other person said:",
    `"${line}"`,
    "One to three short spoken sentences. No preamble, no 'you could say', no coaching aside, no question back to Devon.",
    "Do not call tools. Do not score the conversation. After the line, stop speaking.",
  ].join("\n");
}

function foldGrowingDrafts(lines: TimedTranscriptLine[]): TimedTranscriptLine[] {
  const out: TimedTranscriptLine[] = [];
  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    if (!prev) {
      out.push({ text, atMs: line.atMs });
      continue;
    }
    if (text === prev.text || prev.text.startsWith(text)) continue;
    if (text.startsWith(prev.text)) {
      prev.text = text;
      prev.atMs = line.atMs;
      continue;
    }
    out.push({ text, atMs: line.atMs });
  }
  return out;
}

function isContinuation(text: string): boolean {
  return /^(and|but|so|because|which|that|also|plus|or|then|like)\b/i.test(text) || /^[a-z(]/.test(text);
}
