/**
 * Seed Rock Hoppers campaign assertions into this clone's OIP memory.
 *
 *   pnpm --filter @alfred/desktop-client exec tsx src/seed-demo-memory.ts
 */
import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { defaultOipMemoryRoot, OipLocalMemoryProvider } from "@alfred/memory";

loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();

const ASSERTIONS: Array<{ name: string; text: string }> = [
  {
    name: "Fuel and Vesta Dock",
    text: "Fuel is low enough that the next long burn needs a stop. The nearest station is Vesta Dock, about 40 minutes off the safe route.",
  },
  {
    name: "Pirate contact near Pallas",
    text: "A pirate contact is nearby, two interceptors, confidence high, holding in the hot lane near Pallas. Ways out are change course, reduce signature, hail, or run. Point defense is available if the Captain wants it.",
  },
  {
    name: "Vein under the tether",
    text: "The vein under the tether is rich. Last cycle: depth 15.6 meters, yield 2.4 tonnes, bit wear 70 percent, hazard 12 percent.",
  },
  {
    name: "Hull and life support",
    text: "Hull is not critical yet. If it becomes critical, life support keeps its emergency power allocation and the drill is no longer the job.",
  },
  {
    name: "Crew roles",
    text: "MIRA plots and explains. BASH drills, flies up to the two interceptors aboard, and calls point defense. The Captain decides.",
  },
  {
    name: "Pallas near miss",
    text: "Yesterday's near miss on the Pallas lane is why MIRA is a little tight about the hot lane. The contract is still on schedule if they take the safe route.",
  },
];

async function main(): Promise<void> {
  const profileId = process.env.ALFRED_PROFILE_ID?.trim() || "profile.default";
  const provider = new OipLocalMemoryProvider(defaultOipMemoryRoot(profileId));
  const existing = await provider.inspect(200);
  const blob = existing.map((item) => item.content).join("\n");
  if (blob.includes("Vesta Dock") && blob.includes("hot lane near Pallas")) {
    console.log(`Campaign assertions already present under ${provider.path}`);
  } else {
    for (const item of ASSERTIONS) {
      const record = await provider.createRecord("Assertion", { text: item.text, name: item.name });
      console.log(`created ${record.id} ${item.name}`);
    }
  }
  await provider.rebuildIndexes();
  console.log(`reindexed ${provider.path}`);
  for (const query of ["fuel", "pirate", "vein", "hull"]) {
    const result = await provider.retrieve({ text: query, profileId, limit: 3 });
    const hit = result.items.some((item) => item.content.toLowerCase().includes(query));
    console.log(`retrieve ${query}: ${hit ? "hit" : "miss"} (${result.items.length})`);
    if (!hit) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
