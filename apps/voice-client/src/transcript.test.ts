import { describe, expect, it } from "vitest";
import { TranscriptThread } from "./transcript.js";

type StubEl = {
  tagName: string;
  className: string;
  textContent: string;
  innerHTML: string;
  value: string;
  children: StubEl[];
  appendChild(node: StubEl): StubEl;
  addEventListener(): void;
  setAttribute(): void;
  click(): void;
};

function stubEl(tagName: string): StubEl {
  const el: StubEl = {
    tagName,
    className: "",
    textContent: "",
    innerHTML: "",
    value: "",
    children: [],
    appendChild(node: StubEl) {
      el.children.push(node);
      return node;
    },
    addEventListener() {},
    setAttribute() {},
    click() {},
  };
  return el;
}

describe("TranscriptThread.load", () => {
  it("hydrates stored messages into the DOM", () => {
    const children: StubEl[] = [];
    const root = {
      scrollTop: 0,
      scrollHeight: 0,
      replaceChildren(...nodes: StubEl[]) {
        children.length = 0;
        children.push(...nodes);
      },
      appendChild(node: StubEl) {
        children.push(node);
      },
    } as unknown as HTMLElement;

    const original = globalThis.document;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        createElement(tag: string): StubEl {
          return stubEl(tag);
        },
      },
    });

    try {
      const thread = new TranscriptThread(root);
      thread.load([
        { id: "m1", role: "user", text: "Good morning" },
        { id: "m2", role: "assistant", text: "Good morning — ready when you are." },
      ]);
      expect(children[0]?.className).toContain("bubble-user");
      expect(children[0]?.textContent).toBe("Good morning");
      expect(children[1]?.className).toContain("bubble-row");
      expect(children[1]?.children[0]?.className).toContain("bubble-assistant");
      expect(children[1]?.children[0]?.innerHTML).toMatch(/ready when you are/);
      expect(children[1]?.children[1]?.className).toContain("bubble-download");
      thread.endStreaming();
      expect(children.filter((c) => c.className.includes("streaming"))).toHaveLength(0);

      thread.handleCaption({ type: "start", text: "" });
      thread.handleCaption({ type: "reveal", text: "I'm on" });
      thread.handleCaption({ type: "end", reason: "complete" });
      thread.handleCaption({ type: "reveal", text: "I'm on it. Give me a sec." });
      thread.handleCaption({ type: "end", reason: "complete" });
      thread.handleCaption({ type: "reveal", text: "Splendid." });
      const assistant = children
        .filter((c) => c.className.includes("bubble-row"))
        .map((c) => c.children[0]?.innerHTML);
      expect(assistant).toEqual([
        expect.stringMatching(/ready when you are/),
        expect.stringMatching(/Give me a sec/),
        expect.stringMatching(/Splendid\./),
      ]);
      expect(
        children
          .filter((c) => c.className.includes("bubble-row") && !c.className.includes("streaming"))
          .every((c) => c.children.some((child) => child.className.includes("bubble-download"))),
      ).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: original,
      });
    }
  });
});
