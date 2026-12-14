/**
 * Talk "Live" mode: a browser transcriber listens until a wake phrase,
 * then the page opens the GPT-Live session. Same wake rules as live notes.
 */

export interface AlfredWake {
  nextIndex: number;
  prompt: string;
}

const GREETING = "hey|hi|ok|okay|good morning|good afternoon|good evening";
const WAKE = new RegExp(
  `(?:^|[.!?]\s+|\n|(?:${GREETING})[, ]+)((?:${GREETING})[, ]+)?alfred\\b(?!'s)\\s*[:,]?\\s*([^.\n!?]*)`,
  "i",
);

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

const CONTEXT_CHARS = 14_000;

/** Recent transcript before the wake, without the question itself. */
export function contextBeforeWake(transcript: string, prompt: string, maxChars = CONTEXT_CHARS): string {
  let source = transcript.replace(/\s+/g, " ").trim();
  const cue = prompt.replace(/\s+/g, " ").trim();
  if (cue) {
    const at = source.toLowerCase().lastIndexOf(cue.toLowerCase());
    if (at >= 0) source = source.slice(0, at).trim();
  }
  if (!source) return "";
  if (source.length <= maxChars) return source;
  const tail = source.slice(source.length - maxChars);
  const sentence = tail.search(/[.?!]\s+\S/);
  const body = sentence >= 0 && sentence < 500 ? tail.slice(sentence + 2).trim() : tail.trim();
  return body ? `…${body}` : "";
}
