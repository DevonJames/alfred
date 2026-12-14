/**
 * Background research for GPT-Live.
 *
 * Jev (System One) decides whether a turn is a request to think hard or
 * research. A reasoning model with web search does the work. When it finishes,
 * Alfred offers the result at the end of the reply already in progress.
 */

export const RESEARCH_OFFER =
  "I've got the results of the research you asked for. Can I share them with you?";

const DEFAULT_JEV_MODEL = "jev-latest";
const DEFAULT_CONFIDENCE = 0.62;
const DEFAULT_RESEARCH_MODEL = "gpt-5.6-terra";
const DEFAULT_RESEARCH_EFFORT = "high";
const SPOKEN_FINDINGS_CHARS = 1_600;

export type ResearchIntent = {
  research: boolean;
  share: boolean;
  decline: boolean;
};

type ChoiceAnswer = {
  type?: string;
  choice?: string;
  confidence?: number;
};

type JobStatus = "running" | "ready" | "offered" | "delivered" | "declined" | "failed";

type Job = {
  id: string;
  query: string;
  status: JobStatus;
  findings: string;
  heardOffer: boolean;
  offerAttempts: number;
  lastOffer: "reply" | "now" | null;
};

export type ResearchBridge = {
  /** Silent context for the voice model. */
  appendThinking(text: string): void;
  /** Text for the voice model to fold into the reply it is already speaking. */
  appendCommentary(text: string): void;
  /** Start a short spoken turn when nobody is mid-reply. */
  speakNow(instructions: string): void;
  /** Talk HUD light while a research job is still running. */
  setResearching?(active: boolean): void;
};

export type DeepResearchOptions = {
  bridge: ResearchBridge;
  classify?: (
    text: string,
    opts: { hasOffer: boolean },
  ) => Promise<ResearchIntent>;
  research?: (query: string) => Promise<string>;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => () => void;
  /** How long after the user stops before a reply is no longer "about to start". */
  replyWindowMs?: number;
  /** Ignore brief speaking dropouts before deciding the reply has ended. */
  settleMs?: number;
};

function confidentChoice(answer: ChoiceAnswer | undefined, min: number): string | null {
  if (!answer || answer.type !== "choice" || typeof answer.choice !== "string") return null;
  if (typeof answer.confidence !== "number" || answer.confidence < min) return null;
  return answer.choice;
}

export function jevResearchState(text: string, hasOffer: boolean): string {
  const said = text.trim();
  if (!hasOffer) return said;
  return (
    "Alfred just asked whether the user wants to hear research that has finished.\n" +
    `User: ${said}`
  );
}

export function jevResearchQuestions(hasOffer: boolean): Record<string, unknown> {
  const questions: Record<string, unknown> = {
    research_request: {
      type: "choice",
      instructions:
        "Is the user asking Alfred to go and research, investigate, or think hard about a question and report back later?",
      criteria: {
        research:
          "They want depth: look something up, think it through, compare options, or investigate and come back with findings. Not a quick fact.",
        converse:
          "Ordinary conversation, a quick fact, chit-chat, or something Alfred answers immediately such as the time, weather, lights, reminders, headlines, or the daily briefing. Also a yes or no to hearing results already offered.",
      },
    },
  };
  if (hasOffer) {
    questions.share_results = {
      type: "choice",
      instructions:
        "Alfred just offered finished research and asked if the user wants to hear it. How is the user answering that offer?",
      criteria: {
        share: "They agree to hear the results, or they ask what the research found.",
        decline: "They refuse the results or ask Alfred to hold them for later.",
        unrelated: "They are not answering the offer. They continue some other topic.",
      },
    };
  }
  return questions;
}

/** Ask Jev whether this turn should start research, or answer an open offer. */
export async function classifyResearchTurn(
  text: string,
  opts: {
    hasOffer: boolean;
    fetchImpl?: typeof fetch;
    apiKey?: string;
    model?: string;
    minConfidence?: number;
  },
): Promise<ResearchIntent> {
  const empty: ResearchIntent = { research: false, share: false, decline: false };
  const said = text.trim();
  if (!said) return empty;
  const apiKey = (opts.apiKey ?? process.env.TYPESAFE_API_KEY ?? "").trim();
  if (!apiKey) return empty;
  if (/^sk-or-v1-/i.test(apiKey)) {
    console.warn(
      "[voice:live] TYPESAFE_API_KEY looks like an OpenRouter key (sk-or-v1-…). Use a TypeSafe key from https://typesafe.ai",
    );
    return empty;
  }
  const min = opts.minConfidence ?? DEFAULT_CONFIDENCE;
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        state: jevResearchState(said, opts.hasOffer),
        model: opts.model?.trim() || process.env.ALFRED_JEV_MODEL?.trim() || DEFAULT_JEV_MODEL,
        questions: jevResearchQuestions(opts.hasOffer),
      }),
    });
    if (!res.ok) {
      const hint =
        res.status === 401
          ? " — check TYPESAFE_API_KEY (TypeSafe key from typesafe.ai, not OpenRouter/OpenAI)"
          : "";
      console.warn(`[voice:live] jev research decision failed (${res.status})${hint}`);
      return empty;
    }
    const data = (await res.json()) as { answers?: Record<string, ChoiceAnswer> };
    const researchChoice = confidentChoice(data.answers?.research_request, min);
    const shareChoice = opts.hasOffer
      ? confidentChoice(data.answers?.share_results, min)
      : null;
    return {
      research: researchChoice === "research",
      share: shareChoice === "share",
      decline: shareChoice === "decline",
    };
  } catch (err) {
    console.warn("[voice:live] jev research decision failed:", err);
    return empty;
  }
}

function spokenFromResponse(data: {
  output_text?: string;
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
}): string {
  const direct = data.output_text?.trim();
  if (direct) return direct;
  const parts: string[] = [];
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if ((part.type === "output_text" || part.type === "text") && part.text?.trim()) {
        parts.push(part.text.trim());
      }
    }
  }
  return parts.join(" ").trim();
}

/** Run a reasoning model with web search. Returns a short spoken brief. */
export async function conductDeepResearch(
  query: string,
  opts?: { fetchImpl?: typeof fetch; apiKey?: string; model?: string; effort?: string },
): Promise<string> {
  const asked = query.trim();
  if (!asked) throw new Error("empty research query");
  const { completeChatIfLocal } = await import("@alfred/provider-local");
  const local = await completeChatIfLocal({
    messages: [
      { role: "system", content: "Answer from what you know. You do not have web search. Say when you are unsure. Keep it brief enough to say aloud." },
      { role: "user", content: asked },
    ],
  }).catch((err: unknown) => {
    throw err instanceof Error ? err : new Error(String(err));
  });
  if (local !== undefined) return local;
  const apiKey = (opts?.apiKey ?? process.env.OPENAI_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is required for deep research");
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const res = await fetchImpl("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: opts?.model?.trim() || process.env.ALFRED_RESEARCH_MODEL?.trim() || DEFAULT_RESEARCH_MODEL,
      reasoning: {
        effort: opts?.effort?.trim() || process.env.ALFRED_RESEARCH_EFFORT?.trim() || DEFAULT_RESEARCH_EFFORT,
      },
      tools: [{ type: "web_search" }],
      tool_choice: "auto",
      input: [
        {
          role: "system",
          content:
            "You research for a voice assistant. Search the web. Answer in spoken English, about six to ten sentences, with concrete facts. No markdown, bullets, or emoji. Name sources the way a person would say them.",
        },
        { role: "user", content: asked },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`research failed (${res.status}): ${detail.slice(0, 180)}`);
  }
  const spoken = spokenFromResponse(
    (await res.json()) as {
      output_text?: string;
      output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
    },
  );
  if (!spoken) throw new Error("research returned no text");
  if (spoken.length <= SPOKEN_FINDINGS_CHARS) return spoken;
  return `${spoken.slice(0, SPOKEN_FINDINGS_CHARS - 1).trim()}…`;
}

/**
 * One live session's research queue. Jev classifies each user turn. Finished
 * work is offered at the end of the reply in progress, or spoken at once if
 * Alfred is idle.
 */
export class DeepResearch {
  private readonly bridge: ResearchBridge;
  private readonly classify: NonNullable<DeepResearchOptions["classify"]>;
  private readonly research: NonNullable<DeepResearchOptions["research"]>;
  private readonly now: () => number;
  private readonly schedule: NonNullable<DeepResearchOptions["schedule"]>;
  private readonly replyWindowMs: number;
  private readonly settleMs: number;
  private jobs: Job[] = [];
  private seq = 0;
  private speaking = false;
  private userTalking = false;
  private lastUserFinalAt = 0;
  private offeringId: string | null = null;
  private offerNextWhenQuiet = false;
  private settleCancel: (() => void) | null = null;

  constructor(opts: DeepResearchOptions) {
    this.bridge = opts.bridge;
    this.classify = opts.classify ?? ((text, turn) => classifyResearchTurn(text, turn));
    this.research = opts.research ?? ((query) => conductDeepResearch(query));
    this.now = opts.now ?? Date.now;
    this.schedule =
      opts.schedule ??
      ((fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      });
    this.replyWindowMs = opts.replyWindowMs ?? 1_500;
    this.settleMs = opts.settleMs ?? 1_200;
  }

  noteSpeaking(speaking: boolean): void {
    this.speaking = speaking;
    if (speaking) {
      this.settleCancel?.();
      this.settleCancel = null;
      if (this.offeringId) {
        const job = this.job(this.offeringId);
        if (job?.status === "ready") this.speakOfferOnCurrentReply(job);
      }
      return;
    }
    this.settleCancel?.();
    this.settleCancel = this.schedule(() => {
      this.settleCancel = null;
      if (this.speaking) return;
      this.onReplySettled();
    }, this.settleMs);
  }

  noteUserPartial(): void {
    this.userTalking = true;
  }

  noteAssistantText(text: string): void {
    const job = this.offeringId ? this.job(this.offeringId) : undefined;
    if (!job || job.status !== "offered") return;
    if (/results of the research you asked for/i.test(text)) job.heardOffer = true;
  }

  onUserTurn(text: string): void {
    const said = text.trim();
    if (!said) return;
    this.userTalking = false;
    this.lastUserFinalAt = this.now();
    const hasOffer = Boolean(this.offeringId && this.job(this.offeringId)?.status === "offered");
    void this.classify(said, { hasOffer })
      .then((intent) => {
        if (intent.share && this.offeringId) this.deliver(this.offeringId);
        else if (intent.decline && this.offeringId) this.decline(this.offeringId);
        if (intent.research) this.start(said);
      })
      .catch((err) => console.warn("[voice:live] research classify failed:", err));
  }

  private start(query: string): void {
    const key = query.trim().toLowerCase();
    if (this.jobs.some((job) => job.status === "running" && job.query.trim().toLowerCase() === key)) {
      return;
    }
    const job: Job = {
      id: `research_${++this.seq}`,
      query,
      status: "running",
      findings: "",
      heardOffer: false,
      offerAttempts: 0,
      lastOffer: null,
    };
    this.jobs.push(job);
    this.syncResearchLight();
    console.log(`[voice:live] research started ${job.id}`);
    this.bridge.appendThinking(
      `The user asked you to research this and report back later: "${query}". ` +
        "Acknowledge in one short sentence that you will look into it. Do not invent findings. Then continue the conversation.",
    );
    void this.research(query)
      .then((findings) => {
        job.findings = findings;
        job.status = "ready";
        this.syncResearchLight();
        console.log(`[voice:live] research ready ${job.id} (${findings.length} chars)`);
        this.armOffer();
      })
      .catch((err) => {
        job.status = "failed";
        this.syncResearchLight();
        console.warn(`[voice:live] research failed ${job.id}:`, err);
        this.bridge.appendThinking(
          "The research you started did not finish. If you have not already said so, say once that you could not finish that look-up.",
        );
      });
  }

  private armOffer(): void {
    if (this.offeringId) {
      const current = this.job(this.offeringId);
      if (current && (current.status === "offered" || current.status === "ready")) return;
    }
    const next = this.jobs.find((job) => job.status === "ready");
    if (!next) return;
    this.offeringId = next.id;
    if (this.speaking) {
      this.speakOfferOnCurrentReply(next);
      return;
    }
    if (this.userTalking || this.now() - this.lastUserFinalAt < this.replyWindowMs) {
      this.schedule(() => {
        if (this.speaking || this.userTalking) return;
        const pending = this.offeringId ? this.job(this.offeringId) : undefined;
        if (pending?.status === "ready") this.speakOfferNow(pending);
      }, this.replyWindowMs);
      return;
    }
    this.speakOfferNow(next);
  }

  private speakOfferOnCurrentReply(job: Job): void {
    if (job.status !== "ready" && job.offerAttempts > 0) return;
    job.offerAttempts += 1;
    job.status = "offered";
    job.lastOffer = "reply";
    this.bridge.appendCommentary(
      `Finish the sentence you are already speaking. Then say exactly: ${RESEARCH_OFFER} ` +
        "Do not share the findings until they agree.",
    );
    console.log(`[voice:live] research offer appended to current reply ${job.id}`);
  }

  private speakOfferNow(job: Job): void {
    job.offerAttempts += 1;
    job.status = "offered";
    job.lastOffer = "now";
    this.bridge.speakNow(`Say only this, then wait: ${RESEARCH_OFFER}`);
    console.log(`[voice:live] research offer spoken ${job.id}`);
  }

  private onReplySettled(): void {
    const job = this.offeringId ? this.job(this.offeringId) : undefined;
    if (job?.status === "ready") {
      if (this.speaking) this.speakOfferOnCurrentReply(job);
      else this.speakOfferNow(job);
      return;
    }
    if (
      job?.status === "offered" &&
      !job.heardOffer &&
      job.lastOffer === "reply" &&
      job.offerAttempts < 2
    ) {
      this.speakOfferNow(job);
      return;
    }
    if (this.offerNextWhenQuiet) {
      this.offerNextWhenQuiet = false;
      this.offeringId = null;
      this.armOffer();
    }
  }

  private deliver(id: string): void {
    const job = this.job(id);
    if (!job || !job.findings || (job.status !== "offered" && job.status !== "ready")) return;
    job.status = "delivered";
    this.offeringId = null;
    const lead = this.speaking
      ? "The user wants the research. Finish your current sentence, then share these findings in a short spoken answer:\n"
      : "";
    const body = `${lead}${job.findings}`;
    if (this.speaking) this.bridge.appendCommentary(body);
    else this.bridge.speakNow(`Share these research findings in a short spoken answer, then stop:\n${job.findings}`);
    console.log(`[voice:live] research delivered ${job.id}`);
    if (this.jobs.some((item) => item.status === "ready")) this.offerNextWhenQuiet = true;
  }

  private decline(id: string): void {
    const job = this.job(id);
    if (!job || job.status === "delivered" || job.status === "declined") return;
    job.status = "declined";
    this.offeringId = null;
    console.log(`[voice:live] research declined ${job.id}`);
    this.armOffer();
  }

  private job(id: string): Job | undefined {
    return this.jobs.find((item) => item.id === id);
  }

  private syncResearchLight(): void {
    this.bridge.setResearching?.(this.jobs.some((job) => job.status === "running"));
  }
}
