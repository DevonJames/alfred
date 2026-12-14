/**
 * Live notes: watch a rolling transcript for an address to Alfred, then
 * package the side conversation so it can be stitched back into the recording.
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

const GREETING = "hey|hi|hello|ok|okay|good morning|good afternoon|good evening";
const WAKE = new RegExp(
  `(?:^|[.!?]\s+|\n|(?:${GREETING})[, ]+)((?:${GREETING})[, ]+)?alfred\\b(?!'s)\\s*[:,]?\\s*([^.\n!?]*)`,
  "i",
);

/**
 * Find the next time the user addresses Alfred.
 * "Hey Alfred", "Hello Alfred", and "Good morning Alfred" can sit mid-sentence. A bare "Alfred"
 * has to start a clause, so mentioning him in the meeting does not open a session.
 * Same shape as desktop `apps/voice-client/src/live-standby.ts`, and it also accepts "hello".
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

/** Transcript before the wake, without the question. Same as desktop `contextBeforeWake`. */
export function contextBeforeWake(transcript: string, prompt: string, maxChars = MEETING_CONTEXT_CHARS): string {
  let source = transcript.replace(/\s+/g, " ").trim();
  const cue = prompt.replace(/\s+/g, " ").trim();
  if (cue) {
    const at = source.toLowerCase().lastIndexOf(cue.toLowerCase());
    if (at >= 0) source = source.slice(0, at).trim();
  }
  return clipMeetingContext(source, maxChars);
}

/** @deprecated Use `contextBeforeWake`. Kept for Live notes call sites. */
export function meetingContextBeforeWake(transcript: string, prompt: string, maxChars = MEETING_CONTEXT_CHARS): string {
  return contextBeforeWake(transcript, prompt, maxChars);
}

/**
 * Fold one recognizer result into the standby transcript.
 * iOS often delivers the whole phrase again, marked final, instead of only the new words.
 */
export function mergeHeardTranscript(committed: string, heard: string): string {
  const base = committed.replace(/\s+/g, " ").trim();
  const next = heard.replace(/\s+/g, " ").trim();
  if (!next) return base;
  if (!base) return next;
  const baseLower = base.toLowerCase();
  const nextLower = next.toLowerCase();
  if (nextLower.startsWith(baseLower) || baseLower.startsWith(nextLower)) {
    return next.length >= base.length ? next : base;
  }
  return `${base} ${next}`.replace(/\s+/g, " ").trim();
}

export function formatAsideTranscript(lines: Array<{ role: "you" | "alfred"; text: string }>): string {
  return lines
    .map((line) => `${line.role === "you" ? "You" : "Alfred"}: ${line.text.trim()}`)
    .filter((line) => !line.endsWith(":"))
    .join("\n");
}
