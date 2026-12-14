/**
 * Live notes wake + aside text. Same rules as the iOS client
 * (`apps/iOS-client/src/lib/live-notes.ts`). The Notes page keeps a copy of
 * these functions in `src/ui/notes.html` because that page is plain script.
 */

export interface LiveNoteAside {
  offsetSeconds: number;
  audioFileOffsetSeconds: number;
  durationSeconds: number;
  transcript: string;
}

export interface AlfredWake {
  /** Index just after the matched utterance, so the same line is not fired twice. */
  nextIndex: number;
  /** What to send into the voice session so Alfred answers out loud. */
  prompt: string;
}

const GREETING = "hey|hi|ok|okay|good morning|good afternoon|good evening";
const WAKE = new RegExp(
  `(?:^|[.!?]\\s+|\\n|(?:${GREETING})[, ]+)((?:${GREETING})[, ]+)?alfred\\b(?!'s)\\s*[:,]?\\s*([^.\\n!?]*)`,
  "i",
);

/**
 * Find the next time the user addresses Alfred.
 * "Hey Alfred" can sit mid-sentence. A bare "Alfred" has to start a clause,
 * so mentioning him in the meeting does not open a session.
 */
export function findAlfredWake(buffer: string, fromIndex = 0): AlfredWake | null {
  const slice = buffer.slice(Math.max(0, fromIndex));
  const match = WAKE.exec(slice);
  if (!match || match.index == null) return null;
  const localStart = match.index;
  const tail = (match[2] ?? "").trim();
  const addressed = slice.slice(localStart, match.index + match[0].length).replace(/\s+/g, " ").trim();
  const prompt = tail ? addressed : /^alfred\b/i.test(addressed) ? "Hey Alfred" : addressed;
  return {
    nextIndex: Math.max(0, fromIndex) + localStart + match[0].length,
    prompt,
  };
}

/** Last stretch of the meeting. "That" and "he" point at what was just said. */
export const MEETING_CONTEXT_CHARS = 14_000;

export function clipMeetingContext(transcript: string, maxChars = MEETING_CONTEXT_CHARS): string {
  const cleaned = transcript.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  const tail = cleaned.slice(cleaned.length - maxChars);
  const sentence = tail.search(/[.?!]\s+\S/);
  const body = sentence >= 0 && sentence < 500 ? tail.slice(sentence + 2).trim() : tail.trim();
  return body ? `…${body}` : "";
}

/** Meeting text up to the cut-in, without the question itself. */
export function meetingContextBeforeWake(
  transcript: string,
  prompt: string,
  maxChars = MEETING_CONTEXT_CHARS,
): string {
  let source = transcript.replace(/\s+/g, " ").trim();
  const cue = prompt.replace(/\s+/g, " ").trim();
  if (cue) {
    const at = source.toLowerCase().lastIndexOf(cue.toLowerCase());
    if (at >= 0) source = source.slice(0, at).trim();
  }
  return clipMeetingContext(source, maxChars);
}

export function formatAsideTranscript(lines: Array<{ role: "you" | "alfred"; text: string }>): string {
  return lines
    .map((line) => `${line.role === "you" ? "You" : "Alfred"}: ${line.text.trim()}`)
    .filter((line) => !line.endsWith(":"))
    .join("\n");
}
