export type NoteTitleRole = "now" | "before" | "after";

export interface NoteTitleEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
}

export interface NoteTitleOption {
  id: string;
  title: string;
  role: NoteTitleRole;
  start: string;
  end: string;
  allDay: boolean;
}

const ROLE_ORDER: Record<NoteTitleRole, number> = { now: 0, before: 1, after: 2 };

function eventTime(raw: string): number {
  const value = Date.parse(raw);
  return Number.isFinite(value) ? value : Number.NaN;
}

export function flattenAgendaEvents(
  calendars: Array<{ events?: NoteTitleEvent[] | null } | null | undefined> | null | undefined,
): NoteTitleEvent[] {
  const out: NoteTitleEvent[] = [];
  for (const calendar of calendars ?? []) {
    for (const event of calendar?.events ?? []) {
      if (!event?.id || !event.title?.trim()) continue;
      if (!Number.isFinite(eventTime(event.start)) || !Number.isFinite(eventTime(event.end))) continue;
      out.push(event);
    }
  }
  return out;
}

/**
 * Title choices for a new recording: whatever is on the agenda right now,
 * plus the timed event immediately before and after (early / late start).
 */
export function agendaNoteTitleOptions(
  events: NoteTitleEvent[],
  at: Date = new Date(),
): NoteTitleOption[] {
  const now = at.getTime();
  const timed = events
    .filter((event) => !event.allDay)
    .map((event) => ({ event, start: eventTime(event.start), end: eventTime(event.end) }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const currentTimed = timed.filter((item) => item.start <= now && now < item.end);
  currentTimed.sort((a, b) => b.start - a.start);

  const before = [...timed.filter((item) => item.end <= now)].sort((a, b) => b.end - a.end || b.start - a.start)[0];
  const after = timed.filter((item) => item.start > now)[0];

  const allDayNow = events.filter((event) => {
    if (!event.allDay) return false;
    const start = eventTime(event.start);
    const end = eventTime(event.end);
    return Number.isFinite(start) && Number.isFinite(end) && start <= now && now < end;
  });

  const picked = new Map<string, NoteTitleOption>();
  const add = (event: NoteTitleEvent, role: NoteTitleRole) => {
    if (picked.has(event.id)) return;
    picked.set(event.id, {
      id: event.id,
      title: event.title.trim(),
      role,
      start: event.start,
      end: event.end,
      allDay: Boolean(event.allDay),
    });
  };

  for (const item of currentTimed) add(item.event, "now");
  for (const event of allDayNow) add(event, "now");
  if (before) add(before.event, "before");
  if (after) add(after.event, "after");

  return [...picked.values()].sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.start.localeCompare(b.start));
}

export function defaultAgendaNoteTitle(options: NoteTitleOption[]): NoteTitleOption | null {
  return (
    options
      .filter((option) => option.role === "now")
      .sort((a, b) => b.start.localeCompare(a.start))[0] ?? null
  );
}

export function formatNoteTitleRange(option: Pick<NoteTitleOption, "start" | "end" | "allDay">): string {
  if (option.allDay) return "All day";
  const start = formatClock(option.start);
  const end = formatClock(option.end);
  if (!start || !end) return "";
  return `${start}–${end}`;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
  } catch {
    return iso.slice(11, 16);
  }
}

export function noteTitleRoleLabel(role: NoteTitleRole): string {
  if (role === "now") return "Now";
  if (role === "before") return "Before";
  return "After";
}
