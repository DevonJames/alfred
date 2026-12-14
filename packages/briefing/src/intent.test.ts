import { describe, expect, it } from "vitest";
import {
  detectBriefingIntent,
  looksLikeInvalidateBriefingCache,
  wantsLaunches,
} from "./intent.js";

describe("wantsLaunches", () => {
  it("is false for a plain briefing ask", () => {
    expect(wantsLaunches("brief me bud")).toBe(false);
    expect(wantsLaunches("yes")).toBe(false);
    expect(wantsLaunches("daily briefing please")).toBe(false);
  });

  it("is true when the user asks for launches/rockets", () => {
    expect(wantsLaunches("brief me and include rocket launches")).toBe(true);
    expect(wantsLaunches("daily briefing with the launches")).toBe(true);
    expect(wantsLaunches("yes, and any SpaceX launches")).toBe(true);
  });
});

describe("detectBriefingIntent", () => {
  it("does not play the briefing when the user is adding a section", () => {
    expect(
      detectBriefingIntent(
        "Alright, um, I would like you to add upcoming rocket launches to my briefing, please",
        false,
      ),
    ).toBe("none");
  });

  it("does not play the briefing when the user clears the briefing cache", () => {
    expect(looksLikeInvalidateBriefingCache("clear the daily briefing cache")).toBe(true);
    expect(looksLikeInvalidateBriefingCache("invalidate the briefing cache please")).toBe(true);
    expect(looksLikeInvalidateBriefingCache("brief me")).toBe(false);
    expect(detectBriefingIntent("please invalidate the briefing cache", false)).toBe("none");
    expect(detectBriefingIntent("refresh the daily briefing cache", false)).toBe("none");
  });

  it("matches explicit asks with natural phrasing", () => {
    expect(detectBriefingIntent("ok id like to hear the briefing now", false)).toBe(
      "explicitAsk",
    );
    expect(detectBriefingIntent("ok, ready for the briefing", false)).toBe("explicitAsk");
    expect(detectBriefingIntent("brief me bud", false)).toBe("explicitAsk");
    expect(detectBriefingIntent("breif me please", false)).toBe("explicitAsk");
    expect(detectBriefingIntent("give me the rundown", false)).toBe("explicitAsk");
  });

  it("does not treat a long writing paste as a briefing ask", () => {
    const writing = `Ok, one more change. ${"Please revise this plan. ".repeat(50)} I dont need disclaimers.`;
    expect(writing.length).toBeGreaterThan(720);
    expect(detectBriefingIntent(writing, false)).toBe("none");
  });

  it("does not treat 'write me some text' as a briefing ask", () => {
    expect(detectBriefingIntent("write me some text about my briefing style", false)).toBe("none");
  });

  it("does not treat 'brief summary' as a daily-briefing ask", () => {
    expect(
      detectBriefingIntent(
        "can you give me a brief summary of the technique it describes",
        false,
      ),
    ).toBe("none");
    expect(
      detectBriefingIntent(
        "sorry i asked if you could give me a brief of the technique described in your memories about Non-Violent Communication",
        false,
      ),
    ).toBe("none");
  });

  it("ignores affirm/decline when no offer is pending", () => {
    expect(detectBriefingIntent("yes", false)).toBe("none");
    expect(detectBriefingIntent("no thanks", false)).toBe("none");
  });

  it("affirms or declines only when offer pending", () => {
    expect(detectBriefingIntent("yes", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("sure", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("go ahead", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("Yes, please", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("Yes, please. I would.", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("yes please I would", true)).toBe("affirmOffer");
    expect(detectBriefingIntent("no", true)).toBe("declineOffer");
    expect(detectBriefingIntent("not now", true)).toBe("declineOffer");
  });

  it("declines a pending headline offer with none-of-them", () => {
    expect(
      detectBriefingIntent("none of them", { newsOfferPending: true }),
    ).toBe("declineNewsOffer");
  });

  it("routes yes/no to the headline offer when that is pending", () => {
    expect(
      detectBriefingIntent("yes", { offerPending: false, newsOfferPending: true }),
    ).toBe("affirmNewsOffer");
    expect(
      detectBriefingIntent("sure", { newsOfferPending: true }),
    ).toBe("affirmNewsOffer");
    expect(
      detectBriefingIntent("no", { newsOfferPending: true }),
    ).toBe("declineNewsOffer");
  });

  it("prefers the news offer over a stale soft briefing offer", () => {
    expect(
      detectBriefingIntent("yes", { offerPending: true, newsOfferPending: true }),
    ).toBe("affirmNewsOffer");
  });

  it("prefers explicit ask over affirm when both could match", () => {
    expect(detectBriefingIntent("yes, briefing please", true)).toBe("explicitAsk");
  });
});
