import { describe, expect, it } from "vitest";
import { isChatUtterance, routeUtterance } from "./lookup-gate.js";

describe("routeUtterance", () => {
  it("routes writing requests to chat, not tools", () => {
    expect(routeUtterance("write me some text about my morning")).toBe("chat");
    expect(
      routeUtterance(
        "Ok, one more change I want you to make. Note wherever it's relevant in the plan.",
      ),
    ).toBe("chat");
    expect(routeUtterance("Here is my final version of the plan as it stands now.")).toBe("chat");
    expect(
      isChatUtterance(
        "I dont need all your disclaimers in my personal plan, I understand I need to get my bloodwork done already.",
      ),
    ).toBe(true);
  });

  it("still routes short lookup asks to tools", () => {
    expect(routeUtterance("What's the weather?")).toBe("lookup");
    expect(routeUtterance("Any weather alerts near home?")).toBe("lookup");
    expect(routeUtterance("brief me")).toBe("lookup");
    expect(routeUtterance("Turn on the lights")).toBe("lookup");
  });

  it("treats a pasted markdown plan as chat even if it mentions meal plans and warning signs", () => {
    const plan = `Ok, one more change I want you to make.
# My Plan
## 2. My conflict-interruption protocol
### My early warning signs
I will use FitnessAlly for making meal plans.
What outcome do I actually want here.
`;
    expect(routeUtterance(plan)).toBe("chat");
  });
});
