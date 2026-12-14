import { describe, expect, it } from "vitest";
import { layoutAgendaDay, blocksForDate } from "./agenda-layout";
import type { AgendaTimeBlock } from "./types";

const zone = "America/New_York";
const day = "2026-10-27"; // Tuesday

function block(partial: Partial<AgendaTimeBlock> & Pick<AgendaTimeBlock, "id" | "name" | "start" | "end">): AgendaTimeBlock {
  return {
    repeat: "all",
    days: [],
    calendarId: "cal",
    categoryIds: [],
    ...partial,
  };
}

function event(partial: {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
}) {
  return {
    allDay: false,
    ...partial,
    calendarId: "cal",
    calendarTitle: "Devon Personal",
    sourceTitle: "iCloud",
    writable: true,
  };
}

const morning = block({ id: "morning", name: "Morning", start: "06:45", end: "07:45" });
const usptoAm = block({ id: "uspto-am", name: "USPTO", start: "08:00", end: "12:00" });
const lunch = block({ id: "lunch", name: "Lunch", start: "12:00", end: "13:00" });
const usptoPm = block({ id: "uspto-pm", name: "USPTO", start: "13:00", end: "17:00" });
const evening = block({ id: "evening", name: "Evening", start: "17:15", end: "23:30" });

describe("blocksForDate", () => {
  it("sorts by start clock, not list order", () => {
    const ids = blocksForDate([usptoAm, lunch, morning, evening], day).map((b) => b.id);
    expect(ids).toEqual(["morning", "uspto-am", "lunch", "evening"]);
  });
});

describe("layoutAgendaDay", () => {
  it("nests events inside the blocks they overlap", () => {
    const rows = layoutAgendaDay({
      dayIso: day,
      timeZone: zone,
      blocks: [usptoAm, lunch, usptoPm, morning, evening],
      events: [
        event({
          id: "suit",
          title: "Pick up suit",
          // 7:30–8:00 ET → overlaps Morning only
          start: "2026-10-27T11:30:00.000Z",
          end: "2026-10-27T12:00:00.000Z",
        }),
        event({
          id: "office",
          title: "USPTO @ office",
          // 8:00–12:00 ET
          start: "2026-10-27T12:00:00.000Z",
          end: "2026-10-27T16:00:00.000Z",
        }),
      ],
    });

    const kinds = rows.map((row) =>
      row.kind === "block" ? `block:${row.block.id}:${row.events.map((e) => e.id).join(",")}` : row.kind,
    );
    expect(kinds).toEqual([
      "block:morning:suit",
      "block:uspto-am:office",
      "block:lunch:",
      "block:uspto-pm:",
      "block:evening:",
    ]);
  });

  it("lets an event appear in every overlapping block when it crosses a seam", () => {
    const rows = layoutAgendaDay({
      dayIso: day,
      timeZone: zone,
      blocks: [usptoAm, lunch],
      events: [
        event({
          id: "long",
          title: "Deep work",
          // 11:00–12:30 ET → USPTO morning + Lunch
          start: "2026-10-27T15:00:00.000Z",
          end: "2026-10-27T16:30:00.000Z",
        }),
      ],
    });
    const nested = rows.filter((row) => row.kind === "block");
    expect(nested).toHaveLength(2);
    expect(nested[0]).toMatchObject({ kind: "block", block: { id: "uspto-am" } });
    expect(nested[0]?.kind === "block" && nested[0].events.map((e) => e.id)).toEqual(["long"]);
    expect(nested[1]?.kind === "block" && nested[1].events.map((e) => e.id)).toEqual(["long"]);
  });

  it("keeps events with no block overlap between blocks in clock order", () => {
    const rows = layoutAgendaDay({
      dayIso: day,
      timeZone: zone,
      blocks: [morning, usptoAm],
      events: [
        event({
          id: "gap",
          title: "Coffee run",
          // 7:50–7:55 ET — between Morning and USPTO
          start: "2026-10-27T11:50:00.000Z",
          end: "2026-10-27T11:55:00.000Z",
        }),
      ],
    });
    expect(rows.map((row) => row.kind)).toEqual(["block", "event", "block"]);
    expect(rows[1]).toMatchObject({ kind: "event", event: { id: "gap" } });
  });
});
