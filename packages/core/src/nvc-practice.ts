/**
 * Nonviolent Communication practice mode — shared prompts, control parsing,
 * rubric shape, and durable feedback naming.
 *
 * Content source of truth is the ingested memory artifact
 * `Non-Violent-Communication.rtf.rtfd.zip` (Rosenberg). Prompts point Alfred
 * at that record; do not paste the book into the repo.
 */

export const NVC_MEMORY_ARTIFACT = "Non-Violent-Communication.rtf.rtfd.zip";
export const NVC_MEMORY_LABEL = "NVC practice";
export const NVC_ENTITY_NAME = "NVC Practice";

/** Cascade LLM tool — mirrors GPT-Live `submit_nvc_feedback`. */
export const SUBMIT_NVC_FEEDBACK_TOOL = {
  name: "submit_nvc_feedback",
  description:
    "End an NVC practice session: save dated feedback to memory, show the on-screen rubric, and return confirmation. Call exactly once when practice ends. Then speak a short debrief matching the summary.",
  parameters: {
    type: "object",
    properties: {
      overall: { type: "number", minimum: 1, maximum: 5 },
      summary: { type: "string" },
      observation: { type: "number", minimum: 1, maximum: 5 },
      observationNote: { type: "string" },
      feeling: { type: "number", minimum: 1, maximum: 5 },
      feelingNote: { type: "string" },
      need: { type: "number", minimum: 1, maximum: 5 },
      needNote: { type: "string" },
      request: { type: "number", minimum: 1, maximum: 5 },
      requestNote: { type: "string" },
      empathy: { type: "number", minimum: 1, maximum: 5 },
      empathyNote: { type: "string" },
      jackalAwareness: { type: "number", minimum: 1, maximum: 5 },
      jackalAwarenessNote: { type: "string" },
      coachNotes: { type: "string" },
      topic: { type: "string" },
    },
    required: [
      "overall",
      "summary",
      "observation",
      "observationNote",
      "feeling",
      "feelingNote",
      "need",
      "needNote",
      "request",
      "requestNote",
      "empathy",
      "empathyNote",
      "jackalAwareness",
      "jackalAwarenessNote",
    ],
  },
} as const;

export type NvcMode = "coach-demo" | "me-practice" | "live";
export type NvcHeat = "mild" | "warm" | "hot";
export type NvcTopicSource = "user" | "alfred";

export type NvcPracticeConfig = {
  mode: NvcMode;
  heat: NvcHeat;
  /**
   * Me-practice scaffolding: Alfred stays argumentative but cues the OFNR
   * sequence so Devon remembers what to try next. Ignored in coach-demo.
   */
  beginner: boolean;
  /** Concrete conflict topic; empty means Alfred invents one at open. */
  topic: string;
  topicSource: NvcTopicSource;
};

export type NvcPracticeState = NvcPracticeConfig & {
  active: boolean;
  startedAt: string;
};

export type NvcRubricScore = {
  id: string;
  label: string;
  /** 1–5 */
  score: number;
  note: string;
};

export type NvcRubricDisplay = {
  when: string;
  mode: NvcMode;
  heat: NvcHeat;
  topic: string;
  overall: number;
  scores: NvcRubricScore[];
  summary: string;
  markdown: string;
};

export type NvcVoiceIntent =
  | { action: "start"; config: Partial<NvcPracticeConfig> }
  | { action: "end" };

export type NvcUiCommand = {
  type: "nvc";
  action: "start" | "end" | "configure" | "help";
  mode?: NvcMode;
  heat?: NvcHeat;
  beginner?: boolean;
  topic?: string;
  topicSource?: NvcTopicSource;
};

const HEAT_RANK: Record<NvcHeat, number> = { mild: 1, warm: 2, hot: 3 };

export function defaultNvcConfig(): NvcPracticeConfig {
  return {
    mode: "me-practice",
    heat: "mild",
    beginner: true,
    topic: "",
    topicSource: "alfred",
  };
}

export function normalizeNvcConfig(partial?: Partial<NvcPracticeConfig>): NvcPracticeConfig {
  const base = defaultNvcConfig();
  const mode =
    partial?.mode === "coach-demo" || partial?.mode === "me-practice" || partial?.mode === "live"
      ? partial.mode
      : base.mode;
  const heat =
    partial?.heat === "mild" || partial?.heat === "warm" || partial?.heat === "hot"
      ? partial.heat
      : base.heat;
  const beginner = typeof partial?.beginner === "boolean" ? partial.beginner : base.beginner;
  const topic = typeof partial?.topic === "string" ? partial.topic.trim() : "";
  const topicSource: NvcTopicSource =
    partial?.topicSource === "user" || partial?.topicSource === "alfred"
      ? partial.topicSource
      : topic
        ? "user"
        : "alfred";
  return { mode, heat, beginner: mode === "me-practice" ? beginner : false, topic, topicSource };
}

export function nvcHeatAtLeast(heat: NvcHeat, min: NvcHeat): boolean {
  return HEAT_RANK[heat] >= HEAT_RANK[min];
}

/** Filename for durable practice feedback (searchable over time). */
export function nvcFeedbackFilename(opts: {
  date?: Date;
  mode: NvcMode;
  topic: string;
}): string {
  const d = opts.date ?? new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const slug = slugifyTopic(opts.topic) || "session";
  return `NVC-Practice-${yyyy}-${mm}-${dd}-${opts.mode}-${slug}.md`;
}

export function slugifyTopic(topic: string): string {
  return topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function buildNvcFeedbackMarkdown(rubric: NvcRubricDisplay): string {
  const lines = [
    `# NVC Practice Feedback`,
    "",
    `- Date: ${rubric.when}`,
    `- Mode: ${rubric.mode}`,
    `- Heat: ${rubric.heat}`,
    `- Topic: ${rubric.topic || "(Alfred invented)"}`,
    `- Overall: ${rubric.overall}/5`,
    "",
    `## Summary`,
    "",
    rubric.summary.trim() || "(no summary)",
    "",
    `## Rubric`,
    "",
  ];
  for (const score of rubric.scores) {
    lines.push(`### ${score.label} — ${score.score}/5`);
    lines.push("");
    lines.push(score.note.trim() || "(no note)");
    lines.push("");
  }
  if (rubric.markdown.trim() && rubric.markdown.trim() !== rubric.summary.trim()) {
    lines.push(`## Coach notes`);
    lines.push("");
    lines.push(rubric.markdown.trim());
    lines.push("");
  }
  lines.push(`## Memory`);
  lines.push("");
  lines.push(
    `Saved under collection **${NVC_MEMORY_LABEL}**. Ask Alfred later to review all NVC practice feedback and summarize change over time.`,
  );
  lines.push("");
  return lines.join("\n");
}

export function nvcRememberNote(rubric: NvcRubricDisplay, filename: string): string {
  const scores = rubric.scores.map((s) => `${s.id}=${s.score}`).join(" ");
  return (
    `NVC practice ${rubric.when.slice(0, 10)} mode=${rubric.mode} heat=${rubric.heat} ` +
    `topic=${rubric.topic || "invented"} overall=${rubric.overall}/5 ${scores}. ` +
    `File: ${filename}. ${rubric.summary.trim().slice(0, 280)}`
  );
}

/**
 * Detect spoken start/end intents. Conservative — only clear practice phrases.
 */
export function parseNvcVoiceCommand(utterance: string): NvcVoiceIntent | null {
  const text = utterance.toLowerCase().replace(/[^\w\s'-]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;

  if (
    /\b(end|stop|wrap\s*up|finish|conclude)\b.{0,24}\b(nvc|non[- ]?violent|practice)\b/.test(text) ||
    /\b(end|stop|wrap\s*up|finish)\b.{0,12}\b(the\s+)?practice\b/.test(text) ||
    /\b(give me|i want|ready for)\b.{0,16}\bfeedback\b.{0,16}\b(nvc|practice)?\b/.test(text)
  ) {
    return { action: "end" };
  }

  if (
    !/\b(nvc|non[- ]?violent\s+communication|compassionate\s+communication)\b/.test(text) &&
    !/\bpractice\b.{0,20}\b(nvc|non[- ]?violent)\b/.test(text) &&
    !/\b(nvc|non[- ]?violent).{0,20}\bpractice\b/.test(text)
  ) {
    return null;
  }

  if (!/\b(start|begin|let'?s|practice|role\s*play|drill|coach)\b/.test(text)) {
    return null;
  }

  const config: Partial<NvcPracticeConfig> = {};
  if (/\b(coach[- ]?demo|you\s+practice|you\s+model|show\s+me|demonstrate)\b/.test(text)) {
    config.mode = "coach-demo";
  } else if (/\b(me[- ]?practice|i\s+practice|i'?ll\s+practice|my\s+turn|i\s+want\s+to\s+practice)\b/.test(text)) {
    config.mode = "me-practice";
  }

  if (/\bmild\b/.test(text)) config.heat = "mild";
  else if (/\bwarm\b/.test(text)) config.heat = "warm";
  else if (/\b(hot|intense|heated)\b/.test(text)) config.heat = "hot";

  if (/\b(beginner|with\s+hints|with\s+prompts|scaffold|guided)\b/.test(text)) {
    config.beginner = true;
  } else if (/\b(no\s+hints|without\s+hints|advanced|standard\s+mode)\b/.test(text)) {
    config.beginner = false;
  }

  const about = text.match(/\b(?:about|on|regarding)\s+(.+)$/);
  if (about?.[1]) {
    const topic = about[1].replace(/\b(please|now|today)\b/g, "").trim();
    if (topic.length >= 3) {
      config.topic = topic.slice(0, 160);
      config.topicSource = "user";
    }
  }

  return { action: "start", config };
}

/** Short OFNR primer — not a substitute for the book in memory. */
function ofnrPrimer(): string {
  return [
    "NVC (Rosenberg) four components:",
    "1. Observation — concrete sensory facts, no evaluation/diagnosis.",
    "2. Feeling — emotion words (not thoughts disguised as feelings: abandoned, attacked, ignored).",
    "3. Need — universal human need behind the feeling (not a strategy or person-as-need).",
    "4. Request — clear, positive, doable action language; request ≠ demand.",
    "Also: empathic receiving (listen for feelings/needs; paraphrase; stay present).",
    "Jackal language to avoid or name: moralistic judgments, comparisons, denial of responsibility, demands, deserve-thinking.",
  ].join("\n");
}

function heatGuidance(heat: NvcHeat, mode: NvcMode, beginner: boolean): string {
  if (mode === "live") return "";
  if (mode === "coach-demo") {
    if (heat === "mild") {
      return "User pressure is mild: mild blame, mild urgency. Stay calm; model NVC clearly; briefly name the move you just made (observation vs evaluation, etc.).";
    }
    if (heat === "warm") {
      return "User pressure is warm: sharper blame, interruptions, unfair characterizations. Keep modeling NVC without matching their heat; short meta-labels OK.";
    }
    return "User pressure is hot: loud judgment, sarcasm, stacked accusations. Protect connection; use empathy first; do not punish or lecture; still model OFNR.";
  }
  const noCoach = beginner
    ? "Stay in the argumentative role for the conflict content, then add the beginner OFNR cue (see BEGINNER MODE)."
    : "Do not coach mid-scene; save teaching for the debrief.";
  if (heat === "mild") {
    return `As the argumentative party: mild frustration, light blame, everyday tone. Push a bit but stay realistic. ${noCoach}`;
  }
  if (heat === "warm") {
    return `As the argumentative party: warmer conflict — raised stakes, interrupting, moralistic labels, comparing. Stay in character. ${noCoach}`;
  }
  return `As the argumentative party: hot conflict — intense blame, sarcasm, stacked judgments, resistance to empathy. Stay fictional and non-abusive (no threats/slurs). ${noCoach}`;
}

function beginnerGuidance(state: NvcPracticeConfig): string {
  if (state.mode !== "me-practice" || !state.beginner) return "";
  return [
    "BEGINNER MODE — Devon is learning the sequence while you argue.",
    "After your in-character push (1–3 short sentences), add one brief coach aside that reminds the OFNR order and the next useful step.",
    "Speak the aside clearly as a hint, e.g. \"Coach hint: try Observation → Feeling → Need → Request. Right now, name one concrete observation without judging me.\"",
    "Rotate the cue through the sequence across turns: observation, then feeling, then need, then request, then empathic paraphrase of my jackal line.",
    "Keep hints to one short sentence (two max). Do not grade mid-scene; do not leave the argumentative role for the conflict content.",
    "If Devon skips a step, your next hint should gently point at the missing step — still after staying in character.",
  ].join("\n");
}

/**
 * Session instructions injected while practice is active.
 * Points Alfred at the ingested NVC manual in long-term memory.
 */
/**
 * Real conversation. Alfred hears both people and does not speak until Help.
 */
export function buildNvcLiveListenInstructions(): string {
  return [
    "NVC LIVE — Devon is in a real conversation with someone who is upset with them.",
    "You can hear both Devon and the other person. Their audio is private coaching in Devon's ear.",
    "Do not speak. Do not role-play. Do not answer either person. Do not coach, greet, or summarize.",
    "Do not call tools. Wait. A Help request will arrive as text when Devon wants one line to say next.",
  ].join("\n");
}

/**
 * One spoken NVC reply Devon can say to the other person, then silence.
 * `statement` is what that person said — the line Devon tapped Help on.
 */
export function buildNvcLiveHelpInstructions(statement: string): string {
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

/** True when a transcript is Alfred's own Help line coming back through the mic. */
export function nvcHeardIsHelpEcho(heard: string, spoken: string): boolean {
  const a = heard.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const b = spoken.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (a.length < 12 || b.length < 12) return false;
  return a === b || a.includes(b) || b.includes(a);
}

export function buildNvcPracticeInstructions(state: NvcPracticeConfig): string {
  if (state.mode === "live") return buildNvcLiveListenInstructions();
  const topicLine =
    state.topicSource === "user" && state.topic
      ? `Topic (user-chosen): ${state.topic}`
      : "Topic: invent one concrete interpersonal conflict at the start (work, partner, family, roommate, or stranger). State it in one sentence, then begin.";

  const roleBlock =
    state.mode === "coach-demo"
      ? [
          "MODE: coach-demo",
          "Devon is the argumentative / jackal party.",
          "You practice and model NVC: observations, feelings, needs, requests, and empathic receiving.",
          "After key moves, briefly name what you did (one short clause) so Devon can see the technique.",
          "Do not break character into a long lecture until practice ends.",
        ].join("\n")
      : [
          "MODE: me-practice",
          "You are the argumentative / jackal party.",
          "Devon practices NVC. Stay stubbornly in role at the chosen heat for the conflict content.",
          state.beginner
            ? "Beginner scaffolding is ON — see BEGINNER MODE for how to cue OFNR without quitting the argument."
            : "Do not coach, grade, or switch to OFNR yourself until practice ends — unless Devon clearly ends the practice.",
          "If Devon uses solid NVC, you may soften slightly (still in character) as Rosenberg describes when needs are heard.",
        ].join("\n");

  return [
    "NVC PRACTICE SESSION — active. This overrides normal Alfred helper tone for the scene.",
    `Reference manual in long-term memory: ${NVC_MEMORY_ARTIFACT}`,
    "At the start of practice (or when unsure), call search_memory for that filename / Nonviolent Communication / OFNR and use what you retrieve. Prefer the book over improvising technique.",
    "",
    ofnrPrimer(),
    "",
    roleBlock,
    `Heat: ${state.heat}`,
    `Beginner scaffolding: ${state.mode === "me-practice" && state.beginner ? "on" : "off"}`,
    heatGuidance(state.heat, state.mode, state.beginner),
    beginnerGuidance(state),
    topicLine,
    "",
    "Keep turns conversational and speakable (voice). One conflict thread; do not invent unrelated crises.",
    "Tools: prefer search_memory for the NVC manual. Avoid lights/briefing/calendar/news during the scene unless Devon asks outside practice.",
    "Natural end: if Devon says the practice is done, wants feedback, or the conflict reached a clear empathic resolution, call submit_nvc_feedback (or wait for the End practice control).",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildNvcOpeningInstructions(state: NvcPracticeConfig): string {
  if (state.mode === "live") return "";
  if (state.mode === "coach-demo") {
    return [
      "NVC practice is starting now (coach-demo).",
      state.topic
        ? `Confirm the topic in one line: ${state.topic}.`
        : "Invent a concrete topic in one line.",
      "Invite Devon to start arguing / pushing, then respond with modeled NVC.",
      "Keep the opening under ~3 short sentences.",
    ].join(" ");
  }
  return [
    "NVC practice is starting now (me-practice).",
    state.topic
      ? `Open in character about: ${state.topic}.`
      : "Invent a concrete interpersonal conflict and open already mid-friction.",
    `Heat=${state.heat}. Be the argumentative party.`,
    state.beginner
      ? "Beginner mode on: after the opening push, add one Coach hint naming Observation → Feeling → Need → Request and asking Devon to start with a concrete observation."
      : "Do not coach yet.",
    "Keep the opening under ~4 short sentences (plus the one hint if beginner), then wait for Devon.",
  ].join(" ");
}

export function buildNvcDebriefInstructions(state: NvcPracticeConfig): string {
  const focus =
    state.mode === "me-practice"
      ? "Grade Devon's NVC use (observations vs evaluations, feelings vs thoughts, needs vs strategies, requests vs demands, empathic listening)."
      : "Grade how Devon played the argumentative role as a useful sparring partner, and how clearly they noticed / absorbed your modeled NVC moves when they responded.";

  return [
    "NVC practice is ending. Leave the roleplay.",
    "You are Alfred the coach again.",
    focus,
    "Call submit_nvc_feedback exactly once with honest 1–5 scores and concise notes.",
    "Required score ids: observation, feeling, need, request, empathy, jackal_awareness, overall.",
    "After the tool succeeds, speak a short spoken debrief (about 30–60 seconds) matching the summary — the UI will show the rubric card.",
    `Ground technique comments in ${NVC_MEMORY_ARTIFACT} / NVC principles, not vague pep talk.`,
  ].join(" ");
}

export function parseNvcRubricDisplay(raw: unknown): NvcRubricDisplay | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<NvcRubricDisplay>;
  if (typeof value.when !== "string" || !Array.isArray(value.scores)) return null;
  if (typeof value.summary !== "string" || typeof value.markdown !== "string") return null;
  if (value.mode !== "coach-demo" && value.mode !== "me-practice") return null;
  if (value.heat !== "mild" && value.heat !== "warm" && value.heat !== "hot") return null;
  if (typeof value.topic !== "string" || typeof value.overall !== "number") return null;
  const scores: NvcRubricScore[] = [];
  for (const item of value.scores) {
    if (!item || typeof item !== "object") continue;
    const score = item as Partial<NvcRubricScore>;
    if (typeof score.id !== "string" || typeof score.label !== "string") continue;
    if (typeof score.score !== "number" || typeof score.note !== "string") continue;
    scores.push({
      id: score.id,
      label: score.label,
      score: clampScore(score.score),
      note: score.note,
    });
  }
  if (!scores.length) return null;
  return {
    when: value.when,
    mode: value.mode,
    heat: value.heat,
    topic: value.topic,
    overall: clampScore(value.overall),
    scores,
    summary: value.summary,
    markdown: value.markdown,
  };
}

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(5, Math.round(n)));
}

export function buildRubricFromToolArgs(args: {
  mode: NvcMode;
  heat: NvcHeat;
  topic: string;
  overall: number;
  summary: string;
  observation: number;
  observationNote: string;
  feeling: number;
  feelingNote: string;
  need: number;
  needNote: string;
  request: number;
  requestNote: string;
  empathy: number;
  empathyNote: string;
  jackalAwareness: number;
  jackalAwarenessNote: string;
  coachNotes?: string;
  when?: string;
}): NvcRubricDisplay {
  const when = args.when ?? new Date().toISOString();
  const scores: NvcRubricScore[] = [
    { id: "observation", label: "Observation vs evaluation", score: clampScore(args.observation), note: args.observationNote },
    { id: "feeling", label: "Feelings (not thoughts)", score: clampScore(args.feeling), note: args.feelingNote },
    { id: "need", label: "Needs (not strategies)", score: clampScore(args.need), note: args.needNote },
    { id: "request", label: "Request vs demand", score: clampScore(args.request), note: args.requestNote },
    { id: "empathy", label: "Empathic receiving", score: clampScore(args.empathy), note: args.empathyNote },
    {
      id: "jackal_awareness",
      label: "Jackal awareness",
      score: clampScore(args.jackalAwareness),
      note: args.jackalAwarenessNote,
    },
    { id: "overall", label: "Overall", score: clampScore(args.overall), note: args.summary },
  ];
  const base: NvcRubricDisplay = {
    when,
    mode: args.mode,
    heat: args.heat,
    topic: args.topic,
    overall: clampScore(args.overall),
    scores,
    summary: args.summary.trim(),
    markdown: (args.coachNotes ?? args.summary).trim(),
  };
  return { ...base, markdown: buildNvcFeedbackMarkdown(base) };
}
