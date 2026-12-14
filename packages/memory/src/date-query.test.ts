import { describe, expect, it } from "vitest";
import {
  calendarDayKey,
  expandDateSearchForms,
  isoInCalendarRange,
  isoOnCalendarDay,
  matchesDateHaystack,
  parseDateQuery,
} from "./date-query.js";

describe("date-query", () => {
  it("parses month names and numeric forms the same", () => {
    expect(parseDateQuery("August")).toEqual({ month: 8, day: null, year: null });
    expect(parseDateQuery("08")).toEqual({ month: 8, day: null, year: null });
    expect(parseDateQuery("aug")).toEqual({ month: 8, day: null, year: null });
    expect(parseDateQuery("August 15")).toEqual({ month: 8, day: 15, year: null });
    expect(parseDateQuery("8/15")).toEqual({ month: 8, day: 15, year: null });
    expect(parseDateQuery("1985-08-15")).toEqual({ month: 8, day: 15, year: 1985 });
    expect(parseDateQuery("--08-15")).toEqual({ month: 8, day: 15, year: null });
  });

  it("expands August to include 08 forms", () => {
    const forms = expandDateSearchForms("August");
    expect(forms).toEqual(expect.arrayContaining(["august", "aug", "08", "-08-", "--08"]));
  });

  it("matches haystacks regardless of formatting", () => {
    const indexed = "Devon James birthday 1985-08-15 august 15th";
    expect(matchesDateHaystack(indexed, "August")).toBe(true);
    expect(matchesDateHaystack(indexed, "08")).toBe(true);
    expect(matchesDateHaystack(indexed, "August 15")).toBe(true);
    expect(matchesDateHaystack(indexed, "8/15/1985")).toBe(true);
    expect(matchesDateHaystack(indexed, "March")).toBe(false);

    expect(matchesDateHaystack("March 15 birthday --03-15", "March")).toBe(true);
    expect(matchesDateHaystack("March 15 birthday --03-15", "03")).toBe(true);
    expect(matchesDateHaystack("March 15 birthday --03-15", "August")).toBe(false);
  });

  it("maps ISO timestamps to the local calendar day", () => {
    expect(calendarDayKey("2026-10-16")).toBe("2026-10-16");
    expect(calendarDayKey("")).toBe("");
    expect(calendarDayKey(null)).toBe("");
    const midday = "2026-10-16T16:00:00.000Z";
    const local = calendarDayKey(midday);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(isoOnCalendarDay(midday, local)).toBe(true);
    expect(isoOnCalendarDay(midday, "1999-01-01")).toBe(false);
    expect(isoOnCalendarDay("not-a-date", "2026-10-16")).toBe(false);
    expect(isoOnCalendarDay("2026-10-16", "2026-10-16")).toBe(true);
  });

  it("matches ISO timestamps against an inclusive local-day range", () => {
    const midday = "2026-10-16T16:00:00.000Z";
    const day = calendarDayKey(midday);
    expect(isoInCalendarRange(midday, { start: day, end: day })).toBe(true);
    expect(isoInCalendarRange(midday, { start: "1999-01-01", end: "1999-01-02" })).toBe(false);
    expect(isoInCalendarRange(midday, { start: day, end: "" })).toBe(true);
    expect(isoInCalendarRange(midday, { start: "", end: day })).toBe(true);
    expect(isoInCalendarRange(midday, { start: "2099-01-01", end: "" })).toBe(false);
    expect(isoInCalendarRange("2026-10-16", { start: "2026-10-01", end: "2026-10-31" })).toBe(true);
    expect(isoInCalendarRange("2026-09-30", { start: "2026-10-01", end: "2026-10-31" })).toBe(false);
    expect(isoInCalendarRange("", { start: "2026-10-01", end: "2026-10-31" })).toBe(false);
    expect(isoInCalendarRange(null, { start: "2026-10-01", end: "" })).toBe(false);
  });
});
