import { createReplyDownloadSelect } from "./export-reply.js";

export type NvcRubricScore = {
  id: string;
  label: string;
  score: number;
  note: string;
};

export type NvcRubricDisplay = {
  when: string;
  mode: "coach-demo" | "me-practice";
  heat: "mild" | "warm" | "hot";
  topic: string;
  overall: number;
  scores: NvcRubricScore[];
  summary: string;
  markdown: string;
};

/**
 * On-screen NVC practice rubric (mirrors briefing HUD pattern).
 */
export class NvcHud {
  private active = false;
  private markdown = "";

  constructor(
    private readonly root: HTMLElement,
    private readonly captionEl: HTMLElement,
  ) {
    this.root.hidden = true;
  }

  get isActive(): boolean {
    return this.active;
  }

  get feedbackMarkdown(): string {
    return this.markdown;
  }

  show(display: NvcRubricDisplay): void {
    this.root.replaceChildren();
    this.markdown = display.markdown || display.summary;

    const head = document.createElement("div");
    head.className = "nvc-head";
    const title = document.createElement("h3");
    title.textContent = "NVC practice feedback";
    head.appendChild(title);
    head.appendChild(createReplyDownloadSelect(this.markdown));
    this.root.appendChild(head);

    const meta = document.createElement("p");
    meta.className = "nvc-meta";
    meta.textContent = `${display.when.slice(0, 10)} · ${display.mode} · ${display.heat} · ${display.topic || "topic invented"} · overall ${display.overall}/5`;
    this.root.appendChild(meta);

    const summary = document.createElement("p");
    summary.className = "nvc-summary";
    summary.textContent = display.summary;
    this.root.appendChild(summary);

    const list = document.createElement("ul");
    list.className = "nvc-scores";
    for (const score of display.scores) {
      if (score.id === "overall") continue;
      const li = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = `${score.label} ${score.score}/5`;
      li.appendChild(label);
      const note = document.createElement("span");
      note.textContent = score.note;
      li.appendChild(note);
      list.appendChild(li);
    }
    this.root.appendChild(list);

    this.active = true;
    this.root.hidden = false;
    this.captionEl.hidden = true;
    document.body.dataset.nvc = "1";
    this.root.scrollTop = 0;
  }

  clear(): void {
    if (!this.active && this.root.hidden) return;
    this.active = false;
    this.markdown = "";
    this.root.hidden = true;
    this.root.replaceChildren();
    this.captionEl.hidden = false;
    delete document.body.dataset.nvc;
  }
}

export function parseNvcRubricDisplay(raw: unknown): NvcRubricDisplay | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<NvcRubricDisplay>;
  if (typeof value.when !== "string" || !Array.isArray(value.scores)) return null;
  if (typeof value.summary !== "string") return null;
  if (value.mode !== "coach-demo" && value.mode !== "me-practice") return null;
  if (value.heat !== "mild" && value.heat !== "warm" && value.heat !== "hot") return null;
  if (typeof value.topic !== "string" || typeof value.overall !== "number") return null;
  const scores = [];
  for (const item of value.scores) {
    if (!item || typeof item !== "object") continue;
    const score = item as { id?: unknown; label?: unknown; score?: unknown; note?: unknown };
    if (typeof score.id !== "string" || typeof score.label !== "string") continue;
    if (typeof score.score !== "number" || typeof score.note !== "string") continue;
    scores.push({
      id: score.id,
      label: score.label,
      score: score.score,
      note: score.note,
    });
  }
  if (!scores.length) return null;
  return {
    when: value.when,
    mode: value.mode,
    heat: value.heat,
    topic: value.topic,
    overall: value.overall,
    scores,
    summary: value.summary,
    markdown: typeof value.markdown === "string" ? value.markdown : value.summary,
  };
}
