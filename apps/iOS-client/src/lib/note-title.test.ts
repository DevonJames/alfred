import { describe, expect, it } from "vitest";
import {
  agendaNoteTitleOptions,
  defaultAgendaNoteTitle,
  flattenAgendaEvents,
} from "./note-title";

const at = new Date("2026-10-20T15:10:00.000Z");

function event(partial: { id: string; title: string; start: string; end: string; allDay?: boolean }) {
  return partial;
}

describe("agendaNoteTitleOptions", () => {
  it("returns the current event plus the one before and after", () => {
    const options = agendaNoteTitleOptions(
      [
        event({ id: "1", title: "1:1", start: "2026-10-20T13:00:00.000Z", end: "2026-10-20T13:30:00.000Z" }),
        event({ id: "2", title: "Standup", start: "2026-10-20T15:00:00.000Z", end: "2026-10-20T15:30:00.000Z" }),
        event({ id: "3", title: "Design review", start: "2026-10-20T16:00:00.000Z", end: "2026-10-20T17:00:00.000Z" }),
      ],
      at,
    );
    expect(options.map((item) => `${item.role}:${item.title}`)).toEqual([
      "now:Standup",
      "before:1:1",
      "after:Design review",
    ]);
    expect(defaultAgendaNoteTitle(options)?.title).toBe("Standup");
  });

  it("uses the newest overlapping meeting as the default now", () => {
    const options = agendaNoteTitleOptions(
      [
        event({ id: "a", title: "Block", start: "2026-10-20T14:00:00.000Z", end: "2026-10-20T16:00:00.000Z" }),
        event({ id: "b", title: "Overlap", start: "2026-10-20T15:00:00.000Z", end: "2026-10-20T15:20:00.000Z" }),
      ],
      at,
    );
    expect(options.filter((item) => item.role === "now").map((item) => item.title)).toEqual([
      "Block",
      "Overlap",
    ]);
    expect(defaultAgendaNoteTitle(options)?.id).toBe("b");
  });

  it("still offers neighbors when nothing is on the calendar this minute", () => {
    const options = agendaNoteTitleOptions(
      [
        event({ id: "1", title: "Morning", start: "2026-10-20T13:00:00.000Z", end: "2026-10-20T14:00:00.000Z" }),
        event({ id: "2", title: "Evening", start: "2026-10-20T18:00:00.000Z", end: "2026-10-20T19:00:00.000Z" }),
      ],
      at,
    );
    expect(options.map((item) => `${item.role}:${item.title}`)).toEqual([
      "before:Morning",
      "after:Evening",
    ]);
    expect(defaultAgendaNoteTitle(options)).toBeNull();
  });

  it("includes an all-day event that covers now", () => {
    const options = agendaNoteTitleOptions(
      [
        event({
          id: "offsite",
          title: "Offsite",
          start: "2026-10-20T00:00:00.000Z",
          end: "2026-10-21T00:00:00.000Z",
          allDay: true,
        }),
        event({ id: "2", title: "Standup", start: "2026-10-20T15:00:00.000Z", end: "2026-10-20T15:30:00.000Z" }),
      ],
      at,
    );
    expect(options.some((item) => item.id === "offsite" && item.role === "now")).toBe(true);
  });

  it("flattens events from every calendar column", () => {
    const events = flattenAgendaEvents([
      { events: [event({ id: "1", title: "Work", start: "2026-10-20T15:00:00.000Z", end: "2026-10-20T16:00:00.000Z" })] },
      { events: [event({ id: "2", title: "Home", start: "2026-10-20T18:00:00.000Z", end: "2026-10-20T19:00:00.000Z" })] },
    ]);
    expect(events.map((item) => item.id)).toEqual(["1", "2"]);
  });
});
