/**
 * Nest timed calendar events inside named time blocks the way the desktop
 * Agenda board does: blocks are containers; events land in every block they
 * overlap (so a real calendar item can cross a seam), and events with no
 * overlap sit between blocks in clock order.
 */
import type { AgendaCalendarEvent, AgendaTimeBlock } from "./types";

export type AgendaDayEvent = AgendaCalendarEvent & { writable: boolean };

export type AgendaDayRow =
  | { kind: "block"; block: AgendaTimeBlock; events: AgendaDayEvent[] }
  | { kind: "event"; event: AgendaDayEvent }
  | { kind: "allDay"; event: AgendaDayEvent };

export function parseClockMinutes(hhmm: string): number {
  const [hour, minute] = String(hhmm || "0:0").split(":").map(Number);
  return (hour || 0) * 60 + (minute || 0);
}

export function localMinutes(iso: string, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(iso));
    const bag = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const hour = bag.hour === "24" ? 0 : Number(bag.hour);
    return hour * 60 + Number(bag.minute || 0);
  } catch {
    const match = /T(\d{2}):(\d{2})/.exec(iso);
    if (!match) return 0;
    return Number(match[1]) * 60 + Number(match[2]);
  }
}

export function dayKey(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function endMinutes(event: { end: string; allDay?: boolean }, timeZone: string, dayIso: string): number {
  if (dayKey(event.end, timeZone) !== dayIso) return 24 * 60;
  const end = localMinutes(event.end, timeZone);
  return end === 0 ? 24 * 60 : end;
}

export function blockRunsOn(
  block: Pick<AgendaTimeBlock, "repeat" | "days">,
  isoDate: string,
): boolean {
  const weekday = new Date(`${isoDate}T12:00:00Z`).getUTCDay();
  if (block.repeat === "weekdays") return weekday >= 1 && weekday <= 5;
  if (block.repeat === "weekends") return weekday === 0 || weekday === 6;
  if (block.repeat === "custom") return (block.days || []).includes(weekday);
  return true;
}

function overlapMinutes(
  eventStart: number,
  eventEnd: number,
  block: Pick<AgendaTimeBlock, "start" | "end">,
): number {
  const start = parseClockMinutes(block.start);
  const end = parseClockMinutes(block.end);
  return Math.max(0, Math.min(eventEnd, end) - Math.max(eventStart, start));
}

/** Blocks that run on this date, earliest start first. */
export function blocksForDate(blocks: AgendaTimeBlock[], dayIso: string): AgendaTimeBlock[] {
  return blocks
    .filter((block) => blockRunsOn(block, dayIso))
    .slice()
    .sort((a, b) => parseClockMinutes(a.start) - parseClockMinutes(b.start));
}

/**
 * Chronological day rows: all-day first, then time blocks (with nested events)
 * interleaved with free-floating events that sit outside every block.
 * An event that overlaps several blocks is listed inside each of them.
 */
export function layoutAgendaDay(input: {
  events: AgendaDayEvent[];
  blocks: AgendaTimeBlock[];
  timeZone: string;
  dayIso: string;
}): AgendaDayRow[] {
  const dayBlocks = blocksForDate(input.blocks, input.dayIso);
  const allDay: AgendaDayRow[] = input.events
    .filter((event) => event.allDay)
    .map((event) => ({ kind: "allDay" as const, event }));

  const timed = input.events
    .filter((event) => !event.allDay)
    .slice()
    .sort((a, b) => a.start.localeCompare(b.start));

  if (!dayBlocks.length) {
    return [...allDay, ...timed.map((event) => ({ kind: "event" as const, event }))];
  }

  const grouped = new Map<string, AgendaDayEvent[]>();
  const outside: AgendaDayEvent[] = [];
  for (const event of timed) {
    const start = localMinutes(event.start, input.timeZone);
    const end = endMinutes(event, input.timeZone, input.dayIso);
    const hosts = dayBlocks.filter((block) => overlapMinutes(start, end, block) > 0);
    if (!hosts.length) {
      outside.push(event);
      continue;
    }
    for (const block of hosts) {
      const list = grouped.get(block.id) ?? [];
      list.push(event);
      grouped.set(block.id, list);
    }
  }

  const sequence: Array<
    | { kind: "block"; at: number; block: AgendaTimeBlock }
    | { kind: "event"; at: number; event: AgendaDayEvent }
  > = [
    ...dayBlocks.map((block) => ({
      kind: "block" as const,
      at: parseClockMinutes(block.start),
      block,
    })),
    ...outside.map((event) => ({
      kind: "event" as const,
      at: localMinutes(event.start, input.timeZone),
      event,
    })),
  ].sort((a, b) => a.at - b.at || (a.kind === "block" ? -1 : 1));

  const rows: AgendaDayRow[] = [...allDay];
  for (const item of sequence) {
    if (item.kind === "block") {
      rows.push({
        kind: "block",
        block: item.block,
        events: (grouped.get(item.block.id) ?? [])
          .slice()
          .sort((a, b) => a.start.localeCompare(b.start)),
      });
      continue;
    }
    rows.push({ kind: "event", event: item.event });
  }
  return rows;
}

/** Group week events by local calendar day, then nest each day. */
export function layoutAgendaBoard(input: {
  view: "today" | "week";
  events: AgendaDayEvent[];
  blocks: AgendaTimeBlock[];
  timeZone: string;
  focusDate: string;
}): Array<{ dayIso: string; rows: AgendaDayRow[] }> {
  if (input.view === "today") {
    return [
      {
        dayIso: input.focusDate,
        rows: layoutAgendaDay({
          events: input.events,
          blocks: input.blocks,
          timeZone: input.timeZone,
          dayIso: input.focusDate,
        }),
      },
    ];
  }

  const byDay = new Map<string, AgendaDayEvent[]>();
  for (const event of input.events) {
    const key = dayKey(event.start, input.timeZone);
    const list = byDay.get(key) ?? [];
    list.push(event);
    byDay.set(key, list);
  }
  // Keep empty focus day visible when the week has blocks but no events yet.
  if (!byDay.has(input.focusDate) && input.blocks.some((block) => blockRunsOn(block, input.focusDate))) {
    byDay.set(input.focusDate, []);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dayIso, events]) => ({
      dayIso,
      rows: layoutAgendaDay({
        events,
        blocks: input.blocks,
        timeZone: input.timeZone,
        dayIso,
      }),
    }));
}
