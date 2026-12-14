# @alfred/companion

Light Alfred runtime for another application. It keeps a local memory store, a persona, and a model session. It does not open calendars, mail, reminders, or the desktop UI.

MIRA and BASH are two profiles of this package. Pass a different `dataDir` and `voiceId` for each. The game owns the microphone and the speaker. Call `say` with the transcript and play the returned text with the companion's `voiceId`.

```ts
import { createCompanion } from "@alfred/companion";

const mira = await createCompanion({
  profile: "mira",
  dataDir: "/var/game/mira",
  voiceId: process.env.MIRA_VOICE_ID,
  apiKey: process.env.OPENAI_API_KEY,
});

mira.setSituation("Fuel is low. Vesta Dock is forty minutes off the safe route.");
const reply = await mira.say("What should we do?");
```

Existing `SOUL.md`, `IDENTITY.md`, and `USER.md` files in the data directory are left alone. A new directory gets the ship persona. Memory stays in that directory and is not part of the Alfred git history.

The full Alfred app uses the same memory and session packages, and adds the desktop tools on top. This package leaves those tools off.
