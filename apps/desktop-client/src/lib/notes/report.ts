export interface NoteReportSource {
  title?: string | null;
  summary?: string | null;
  takeaways?: string[];
  nextSteps?: Array<{ text?: string; assignee?: string; dueDate?: string }>;
  openQuestions?: string[];
  attendees?: Array<string | { name?: string }>;
  location?: string | null;
  createdAt?: string | null;
  template?: string | null;
  expandedSummary?: string | null;
  expandedTakeaways?: string[];
}

export type NoteReportView = "brief" | "expanded";

function names(attendees: NoteReportSource["attendees"]): string[] {
  return (attendees ?? [])
    .map((item) => (typeof item === "string" ? item : item.name ?? ""))
    .map((name) => name.trim())
    .filter(Boolean);
}

function bullets(items: string[]): string {
  const clean = items.map((item) => item.trim()).filter(Boolean);
  if (!clean.length) return "None";
  return clean.map((item) => `- ${item}`).join("\n");
}

function formatAction(step: { text?: string; assignee?: string; dueDate?: string }): string {
  const text = step.text?.trim();
  if (!text) return "";
  const extra = [step.assignee?.trim(), step.dueDate?.trim()].filter(Boolean).join(" · ");
  return extra ? `- ${text} (${extra})` : `- ${text}`;
}

function formatWhen(value?: string | null): string {
  if (!value?.trim()) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.trim();
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function noteReportFilename(title?: string | null): string {
  const base = (title?.trim() || "meeting")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "meeting"} report.md`;
}

/** Readable markdown report of a finished meeting note. */
export function formatNoteReport(
  note: NoteReportSource,
  opts?: { view?: NoteReportView },
): { markdown: string; filename: string } {
  const useExpanded =
    opts?.view === "expanded" &&
    Boolean((note.expandedSummary || "").trim() || (note.expandedTakeaways || []).length);
  const summary = (useExpanded ? note.expandedSummary || note.summary : note.summary)?.trim() || "";
  const takeaways = useExpanded ? note.expandedTakeaways || [] : note.takeaways || [];
  const actions = (note.nextSteps ?? []).map(formatAction).filter(Boolean);
  const when = formatWhen(note.createdAt);
  const place = note.location?.trim();
  const people = names(note.attendees);
  const title = note.title?.trim() || "Meeting";

  const lines = [
    `# ${title}`,
    "",
    ...(when ? [`Recorded ${when}`] : []),
    ...(place ? [`Place: ${place}`] : []),
    "",
    "## Summary",
    "",
    summary || "None",
    "",
    "## Key takeaways",
    "",
    bullets(takeaways),
    "",
    "## Action items",
    "",
    actions.length ? actions.join("\n") : "None",
    "",
    "## Open questions",
    "",
    bullets(note.openQuestions ?? []),
    "",
    "## Attendees",
    "",
    people.length ? people.map((name) => `- ${name}`).join("\n") : "None",
    "",
  ];

  return {
    markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n"),
    filename: noteReportFilename(title),
  };
}
