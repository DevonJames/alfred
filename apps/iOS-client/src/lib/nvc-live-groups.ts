/**
 * Group Live transcript finals into turns that are likely one person.
 * Speech-to-text often closes a turn at each sentence. A short gap is the
 * same person continuing; a longer gap is someone else taking the floor.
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
