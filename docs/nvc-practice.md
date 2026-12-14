# NVC practice mode

Practice Nonviolent Communication (Rosenberg) with Alfred in Talk.

## Modes

| Mode | You | Alfred |
| --- | --- | --- |
| **me-practice** | Practice NVC | Argumentative partner (heat: mild / warm / hot) |
| **coach-demo** | Argumentative / jackal | Models OFNR and briefly names moves |

**Beginner mode** (me-practice only, on by default on desktop): Alfred stays argumentative, then adds a short “Coach hint” that cues the OFNR sequence (Observation → Feeling → Need → Request) so you remember what to try next. Turn it off for a clean sparring partner with no mid-scene hints.

Topic: pick one in the dialog, or leave blank and Alfred invents a concrete conflict.

## How to start / end

- **Desktop Talk:** `NVC` button → mode / heat / topic → Start. Button becomes **End NVC**.
- **iOS Talk:** NVC control (same `alfred.control` packet).
- **Voice:** e.g. “Let’s practice NVC, me practice, mild, about the dishes” or “End the practice”.

Works on **cascade** and **GPT-Live** (`Settings → Voice`). `VOICE=live2` (Speech Engine) gets instruction inject + `/api/speech/nvc`; full rubric card is strongest on LiveKit stacks.

## Feedback

On end (button or natural wrap-up) Alfred calls `submit_nvc_feedback`:

1. Speaks a short debrief
2. Shows an on-screen rubric (Observation, Feeling, Need, Request, Empathy, Jackal awareness, Overall)
3. Download via the same reply download control as chat bubbles (iOS: Share sheet)
4. Saves a dated markdown doc under collection **NVC practice**, filename like  
   `NVC-Practice-YYYY-MM-DD-me-practice-<topic>.md`, plus a searchable memory note

Ask later: “Review all my NVC practice feedback and summarize how I’ve changed.”

## Reference manual

Technique source of truth in long-term memory:

`Non-Violent-Communication.rtf.rtfd.zip`

Prompts tell Alfred to `search_memory` for that artifact. Do not paste the book into the repo.
