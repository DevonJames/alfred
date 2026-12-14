import { describe, expect, it, vi } from "vitest";
import {
  DeepResearch,
  RESEARCH_OFFER,
  classifyResearchTurn,
  type ResearchIntent,
} from "./deep-research.js";

function jevResponse(choice: string, confidence: number, share?: string) {
  return {
    ok: true,
    json: async () => ({
      answers: {
        research_request: { type: "choice", choice, confidence },
        ...(share
          ? { share_results: { type: "choice", choice: share, confidence } }
          : {}),
      },
    }),
  };
}

describe("classifyResearchTurn", () => {
  it("accepts a confident research decision from Jev", async () => {
    const fetchImpl = vi.fn(async () => jevResponse("research", 0.9));
    const intent = await classifyResearchTurn("Look into how solid-state batteries are doing", {
      hasOffer: false,
      apiKey: "ts-test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(intent).toEqual({ research: true, share: false, decline: false });
    const body = JSON.parse(
      ((fetchImpl.mock.calls[0]?.[1] as { body?: string } | undefined)?.body ?? "{}"),
    ) as { model?: string; questions?: { research_request?: { type?: string } } };
    expect(body.model).toBe("jev-latest");
    expect(body.questions?.research_request?.type).toBe("choice");
  });

  it("ignores a low-confidence choice", async () => {
    const intent = await classifyResearchTurn("maybe think about dinner", {
      hasOffer: false,
      apiKey: "ts-test",
      fetchImpl: (async () => jevResponse("research", 0.2)) as unknown as typeof fetch,
    });
    expect(intent.research).toBe(false);
  });

  it("reads a yes to an open offer", async () => {
    const intent = await classifyResearchTurn("Yes, go ahead", {
      hasOffer: true,
      apiKey: "ts-test",
      fetchImpl: (async () => jevResponse("converse", 0.95, "share")) as unknown as typeof fetch,
    });
    expect(intent).toMatchObject({ research: false, share: true });
  });
});

describe("DeepResearch", () => {
  function harness(intent: ResearchIntent) {
    const thinking: string[] = [];
    const commentary: string[] = [];
    const spoken: string[] = [];
    const researching: boolean[] = [];
    const pending: Array<() => void> = [];
    let now = 10_000;
    let finish: (text: string) => void = () => {};
    const research = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const session = new DeepResearch({
      bridge: {
        appendThinking: (text) => thinking.push(text),
        appendCommentary: (text) => commentary.push(text),
        speakNow: (text) => spoken.push(text),
        setResearching: (active) => researching.push(active),
      },
      classify: async () => intent,
      research,
      now: () => now,
      schedule: (fn) => {
        pending.push(fn);
        return () => {
          const index = pending.indexOf(fn);
          if (index >= 0) pending.splice(index, 1);
        };
      },
    });
    return {
      session,
      thinking,
      commentary,
      spoken,
      researching,
      research,
      finish: (text: string) => finish(text),
      advance: (ms: number) => {
        now += ms;
      },
      flush: () => {
        const fns = pending.splice(0);
        for (const fn of fns) fn();
      },
    };
  }

  async function settle() {
    await Promise.resolve();
    await Promise.resolve();
  }

  it("offers finished research at the end of the reply in progress", async () => {
    const h = harness({ research: true, share: false, decline: false });
    h.session.noteSpeaking(true);
    h.session.onUserTurn("Research the state of solid-state batteries");
    await settle();
    expect(h.thinking[0]).toMatch(/solid-state batteries/);
    h.advance(20_000);
    h.finish("Solid-state cells are shipping in small pilots.");
    await settle();
    expect(h.commentary[0]).toContain(RESEARCH_OFFER);
    expect(h.spoken).toHaveLength(0);
    expect(h.researching).toEqual([true, false]);
    expect(h.research).toHaveBeenCalledTimes(1);
  });

  it("speaks the offer at once when Alfred is idle", async () => {
    const h = harness({ research: true, share: false, decline: false });
    h.session.onUserTurn("Think hard about grid storage");
    await settle();
    h.advance(20_000);
    h.finish("Pumped hydro still dominates.");
    await settle();
    expect(h.spoken[0]).toContain(RESEARCH_OFFER);
    expect(h.commentary).toHaveLength(0);
  });

  it("shares the findings when Jev says the user wants them", async () => {
    const intent: ResearchIntent = { research: true, share: false, decline: false };
    const h = harness(intent);
    h.session.noteSpeaking(true);
    h.session.onUserTurn("Research grid storage");
    await settle();
    h.advance(20_000);
    h.finish("Pumped hydro still dominates long-duration storage.");
    await settle();
    h.session.noteAssistantText(`The weather is clear. ${RESEARCH_OFFER}`);
    intent.research = false;
    intent.share = true;
    h.session.onUserTurn("Yes, share them");
    await settle();
    expect(h.commentary.some((line) => line.includes("Pumped hydro"))).toBe(true);
  });

  it("does not start a second job for the same request while one is running", async () => {
    const h = harness({ research: true, share: false, decline: false });
    h.session.onUserTurn("Research fusion timelines");
    h.session.onUserTurn("Research fusion timelines");
    await settle();
    expect(h.research).toHaveBeenCalledTimes(1);
  });
});
